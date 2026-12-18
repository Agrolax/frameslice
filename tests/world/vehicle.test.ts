import { describe, expect, it } from 'vitest';
import { World } from '../../apps/demo/src/scene/terrain';
import { Autopilot, SUSPENSION_REST, Vehicle } from '../../apps/demo/src/scene/vehicle';

const DT = 1 / 60;
const idle = { throttle: 0, steer: 0, brake: false };

describe('vehicle physics', () => {
  it('settles on its springs at rest', () => {
    const w = new World(1337);
    const v = new Vehicle(w);
    v.placeOnRoad(0);
    const y0 = v.y;
    for (let i = 0; i < 180; i++) v.update(DT, { ...idle, brake: true });
    expect(Math.abs(v.y - y0)).toBeLessThan(0.05);
    expect(v.contact.every(Boolean)).toBe(true);
    for (const s of v.suspension) expect(s).toBeCloseTo(SUSPENSION_REST, 1);
    expect(v.upright).toBeGreaterThan(0.95);
  });

  it('keeps the autopilot on the road with almost no air time', () => {
    const w = new World(1337);
    const v = new Vehicle(w);
    const p = new Autopilot(w);
    v.placeOnRoad(0);
    let air = 0;
    let worst = 0;
    for (let i = 0; i < 60 * 60; i++) {
      v.update(DT, p.input(v));
      if (v.airborne) air += DT;
      if (i > 120) worst = Math.max(worst, w.roadDistance(v.x, v.z));
    }
    expect(v.odometer).toBeGreaterThan(400);
    expect(air).toBeLessThan(1);
    expect(worst).toBeLessThan(1.5);
    expect(v.flips).toBe(0);
  });

  it('leaves the ground off a ramp, compresses its springs on landing and stays upright', () => {
    const w = new World(1337);
    const v = new Vehicle(w);
    const p = new Autopilot(w);
    v.placeOnRoad(0);
    const rz = 60;
    v.lift = (x, z) => (z > rz && z < rz + 6 && Math.abs(x - w.roadX(z)) < 1.9 ? ((z - rz) / 6) * 1.15 : 0);
    let maxAir = 0;
    let minSpring = 9;
    let flew = false;
    for (let i = 0; i < 10 * 60; i++) {
      v.update(DT, { throttle: 1, steer: p.input(v).steer, brake: false, boost: true });
      maxAir = Math.max(maxAir, v.airTime);
      if (v.z > rz + 6 && v.airTime > 0.3) flew = true;
      // The first touchdown after the jump.
      if (flew && v.sinceLanding < 0.3) minSpring = Math.min(minSpring, ...v.suspension);
    }
    expect(maxAir).toBeGreaterThan(0.3);
    expect(minSpring).toBeLessThan(SUSPENSION_REST - 0.08);
    expect(v.upright).toBeGreaterThan(0.8);
    expect(v.flips).toBe(0);
  });

  it('falls from a height under gravity and lands on its wheels', () => {
    const w = new World(1337);
    const v = new Vehicle(w);
    v.placeOnRoad(0);
    v.y += 4;
    let wasAirborne = false;
    for (let i = 0; i < 4 * 60; i++) {
      v.update(DT, idle);
      if (i === 10) wasAirborne = v.airborne;
    }
    expect(wasAirborne).toBe(true);
    expect(v.airborne).toBe(false);
    expect(v.upright).toBeGreaterThan(0.9);
  });

  it('flips itself back over when it lands on its roof or side', () => {
    for (const roll of [Math.PI, Math.PI * 0.6]) {
      const w = new World(1337);
      const v = new Vehicle(w);
      v.placeOnRoad(0);
      v.tip(roll, 1);
      let upAt = -1;
      for (let i = 0; i < 6 * 60; i++) {
        v.update(DT, idle);
        if (upAt < 0 && i > 30 && v.upright > 0.9 && !v.airborne) upAt = i * DT;
      }
      // On its roof it needs the flip; tipped on its side it may simply fall back.
      if (roll === Math.PI) expect(v.flips).toBeGreaterThanOrEqual(1);
      expect(upAt).toBeGreaterThan(0);
      expect(upAt).toBeLessThan(5);
      expect(v.upright).toBeGreaterThan(0.9);
    }
  });
});

describe('air roll (hold R)', () => {
  /** Drops the jeep from a height and waits until it is properly in the air. */
  const drop = (h: number) => {
    const v = new Vehicle(new World(1337));
    v.placeOnRoad(0);
    v.y += h;
    while (v.airTime < 0.15) v.update(DT, idle);
    return v;
  };
  /** Rolls while the hold says so, until it lands; tracks the lowest upright and the top height. */
  const run = (v: Vehicle, hold: (v: Vehicle, i: number) => boolean, frames = 20 * 60) => {
    const y0 = v.y;
    let lowest = 1;
    let top = 0;
    const steps: number[] = [];
    let rolls = v.barrelRolls;
    for (let i = 0; i < frames; i++) {
      v.update(DT, { ...idle, roll: v.airborne && hold(v, i) });
      if (v.airborne) lowest = Math.min(lowest, v.upright);
      top = Math.max(top, v.y - y0);
      // Height as each full turn finishes.
      if (v.barrelRolls > rolls) steps.push(v.y - y0);
      rolls = v.barrelRolls;
    }
    return { lowest, top, steps };
  };

  it('does nothing on the ground', () => {
    const v = new Vehicle(new World(1337));
    v.placeOnRoad(0);
    for (let i = 0; i < 30; i++) v.update(DT, idle);
    for (let i = 0; i < 30; i++) v.update(DT, { ...idle, roll: true });
    expect(v.barrelRolls).toBe(0);
    expect(v.rolling).toBe(false);
    expect(v.upright).toBeGreaterThan(0.95);
  });

  it('rolls only while held, at a steady rate, and stops where it is when let go', () => {
    const v = drop(14);
    for (let i = 0; i < 15; i++) v.update(DT, { ...idle, roll: true });
    expect(v.rolling).toBe(true);
    const turned = Math.abs(v.roll);
    // A quarter second held: part of a turn, not a whole one.
    expect(turned).toBeGreaterThan(0.8);
    expect(turned).toBeLessThan(2.4);
    expect(v.barrelRolls).toBe(0);
    v.update(DT, idle);
    expect(v.rolling).toBe(false);
    const after = Math.abs(v.roll);
    for (let i = 0; i < 3; i++) v.update(DT, idle);
    // No coasting on: it stays put, then eases back towards level.
    expect(Math.abs(v.roll)).toBeLessThanOrEqual(after + 0.02);
    expect(after - Math.abs(v.roll)).toBeLessThan(0.25);
  });

  it('held for a full turn, it goes upside down, counts one roll and lands on its wheels', () => {
    const v = drop(8);
    const r = run(v, (q) => q.barrelRolls === 0);
    expect(v.barrelRolls).toBe(1);
    expect(r.lowest).toBeLessThan(-0.8);
    expect(v.upright).toBeGreaterThan(0.9);
    expect(v.flips).toBe(0);
  });

  it('either way: steering picks which side it rolls to', () => {
    const turn = (steer: number) => {
      const v = drop(14);
      for (let i = 0; i < 12; i++) v.update(DT, { ...idle, steer, roll: true });
      return v.roll;
    };
    expect(Math.sign(turn(1))).toBe(-Math.sign(turn(-1)));
  });

  it('each half turn pushes it up, so holding the roll climbs the air', () => {
    const hold = (n: number) => {
      const v = drop(3);
      // Hold for n turns, then let go as it comes round level.
      const r = run(v, (q) => q.barrelRolls < n || (q.rolling && q.upright < 0.97 && q.barrelRolls < n + 1));
      return { ...r, v };
    };
    const none = run(drop(3), () => false);
    const one = hold(1);
    const many = hold(4);
    expect(one.top).toBeGreaterThan(none.top + 1.5);
    expect(many.top).toBeGreaterThan(2 * one.top);
    expect(many.steps.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < 4; i++) expect(many.steps[i]).toBeGreaterThan(many.steps[i - 1]! + 0.5);
    for (const r of [one, many]) {
      // On its wheels (the road here runs uphill, so not quite level).
      expect(r.v.upright).toBeGreaterThan(0.8);
      expect(r.v.flips).toBe(0);
    }
    // Letting go square after a full turn is a clean roll.
    expect(many.v.perfectRolls).toBeGreaterThanOrEqual(1);
  });

  const air = (input: Partial<typeof idle>, frames = 30) => {
    const v = new Vehicle(new World(1337));
    v.placeOnRoad(0);
    v.airControl = true;
    v.y += 12;
    v.update(DT, idle);
    const p0 = v.pitch;
    for (let i = 0; i < frames; i++) v.update(DT, { ...idle, ...input });
    return { v, dp: v.pitch - p0 };
  };

  it('in the air, S tips the nose up, W tips it down, left and right tilt it that way', () => {
    const s = air({ throttle: -1 });
    const wv = air({ throttle: 1 });
    expect(s.v.airborne).toBe(true);
    expect(s.dp).toBeGreaterThan(0.6);
    expect(wv.dp).toBeLessThan(-0.6);
    const left = air({ steer: 1 }, 20).v;
    const right = air({ steer: -1 }, 20).v;
    expect(Math.abs(left.roll)).toBeGreaterThan(0.6);
    expect(Math.sign(left.roll)).toBe(-Math.sign(right.roll));
    // Steering in the air tilts; it doesn't turn the heading.
    expect(Math.abs(left.heading - right.heading)).toBeLessThan(0.3);
  });

  it('ignores W held since the take-off, and the autopilot gets no air control', () => {
    const v = new Vehicle(new World(1337));
    v.placeOnRoad(0);
    v.airControl = true;
    for (let i = 0; i < 10; i++) v.update(DT, { ...idle, throttle: 1 });
    v.y += 12;
    const p0 = v.pitch;
    for (let i = 0; i < 30; i++) v.update(DT, { ...idle, throttle: 1 });
    expect(Math.abs(v.pitch - p0)).toBeLessThan(0.2);
    // Let go and press again: now it tips.
    v.update(DT, idle);
    for (let i = 0; i < 30; i++) v.update(DT, { ...idle, throttle: 1 });
    expect(v.pitch - p0).toBeLessThan(-0.6);
    const q = new Vehicle(new World(1337));
    q.placeOnRoad(0);
    q.y += 12;
    const p1 = q.pitch;
    for (let i = 0; i < 30; i++) q.update(DT, { ...idle, throttle: -1 });
    expect(Math.abs(q.pitch - p1)).toBeLessThan(0.2);
  });

  it('boost in the air pushes along the nose, so nose up and boost climbs, for a short while', () => {
    const climb = (boost: boolean) => {
      const v = new Vehicle(new World(1337));
      v.placeOnRoad(0);
      v.airControl = true;
      v.y += 12;
      v.update(DT, idle);
      // Nose up first, then boost.
      for (let i = 0; i < 18; i++) v.update(DT, { ...idle, throttle: -1 });
      const y0 = v.y;
      let top = 0;
      for (let i = 0; i < 120; i++) {
        v.update(DT, { ...idle, throttle: -1, boost });
        top = Math.max(top, v.y - y0);
      }
      return { top, v };
    };
    const on = climb(true);
    const off = climb(false);
    expect(on.v.pitch).toBeGreaterThan(0);
    expect(on.top).toBeGreaterThan(off.top + 1.5);
    expect(on.v.airBoostLeft).toBeLessThanOrEqual(0);
  });

  it('does no rolls while stunts are off (a bench run)', () => {
    const v = new Vehicle(new World(1337));
    v.placeOnRoad(0);
    v.y += 7;
    v.stunts = false;
    for (let i = 0; i < 90; i++) v.update(DT, { ...idle, roll: v.airTime > 0.15 });
    expect(v.barrelRolls).toBe(0);
    expect(v.rolling).toBe(false);
  });
});
