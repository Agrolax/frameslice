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

describe('barrel roll', () => {
  it('does nothing on the ground', () => {
    const w = new World(1337);
    const v = new Vehicle(w);
    v.placeOnRoad(0);
    for (let i = 0; i < 30; i++) v.update(DT, idle);
    v.update(DT, { ...idle, roll: true });
    expect(v.barrelRolls).toBe(0);
    expect(v.rollLeft).toBe(0);
  });

  it('turns all the way over in the air, adds speed and lands on its wheels', () => {
    const w = new World(1337);
    const v = new Vehicle(w);
    v.placeOnRoad(0);
    v.y += 7;
    let lowest = 1;
    let pressed = false;
    let speedAfter = 0;
    for (let i = 0; i < 5 * 60; i++) {
      const press = !pressed && v.airTime > 0.15;
      v.update(DT, { ...idle, roll: press });
      if (press) {
        pressed = true;
        speedAfter = v.speed;
      }
      if (v.airborne) lowest = Math.min(lowest, v.upright);
    }
    expect(v.barrelRolls).toBe(1);
    expect(speedAfter).toBeGreaterThan(2.5);
    // Upside down halfway through the roll.
    expect(lowest).toBeLessThan(-0.8);
    // Back on its wheels without the self-righting hop.
    expect(v.upright).toBeGreaterThan(0.9);
    expect(v.flips).toBe(0);
  });

  it('chains a second roll when pressed again', () => {
    const w = new World(1337);
    const v = new Vehicle(w);
    v.placeOnRoad(0);
    v.y += 14;
    let n = 0;
    for (let i = 0; i < 6 * 60; i++) {
      const press = v.airborne && v.airTime > 0.15 && n < 2 && i % 20 === 0;
      if (press) n++;
      v.update(DT, { ...idle, roll: press });
      if (!press) v.update(0, idle);
    }
    expect(v.barrelRolls).toBe(2);
    expect(v.upright).toBeGreaterThan(0.9);
  });

  it('on a short hop, mashing the button still lands on its wheels', () => {
    const w = new World(1337);
    const v = new Vehicle(w);
    v.placeOnRoad(0);
    v.y += 2.5;
    let held = false;
    let landed = false;
    // Each roll kicks it up again, so the flight runs a few seconds.
    for (let i = 0; i < 8 * 60; i++) {
      // Press every other frame until it first lands.
      if (!v.airborne && v.barrelRolls > 0) landed = true;
      held = !landed && v.airTime > 0.1 && !held;
      v.update(DT, { ...idle, roll: held });
    }
    expect(v.barrelRolls).toBeGreaterThan(0);
    expect(v.barrelRolls).toBeLessThanOrEqual(10);
    expect(v.upright).toBeGreaterThan(0.9);
    expect(v.flips).toBe(0);
  });

  it('a well-timed chain of rolls flies far higher than one roll or mashing, and still lands', () => {
    const fly = (mode: 'one' | 'mash' | 'timed') => {
      const v = new Vehicle(new World(1337));
      v.placeOnRoad(0);
      v.y += 3;
      const y0 = v.y;
      let held = false;
      let landed = false;
      let top = 0;
      for (let i = 0; i < 14 * 60; i++) {
        if (!v.airborne && v.barrelRolls > 0) landed = true;
        let press = false;
        if (!landed && v.airborne && v.airTime > 0.1) {
          if (mode === 'one') press = v.barrelRolls === 0;
          if (mode === 'mash') press = !held;
          if (mode === 'timed')
            press = v.rollLeft > 0 ? v.rollLeft < 0.4 * Math.PI && !held : !held && Math.abs(v.verticalSpeed) < 2;
        }
        held = press;
        v.update(DT, { ...idle, roll: press });
        top = Math.max(top, v.y - y0);
      }
      return { top, v };
    };
    const one = fly('one');
    const mash = fly('mash');
    const timed = fly('timed');
    expect(timed.top).toBeGreaterThan(2 * mash.top);
    expect(mash.top).toBeGreaterThan(one.top);
    expect(timed.v.perfectRolls).toBeGreaterThan(3);
    for (const r of [one, mash, timed]) {
      expect(r.v.upright).toBeGreaterThan(0.9);
      expect(r.v.flips).toBe(0);
    }
  });

  it('can be steered in the air', () => {
    const v = new Vehicle(new World(1337));
    v.placeOnRoad(0);
    v.y += 8;
    const h0 = v.heading;
    for (let i = 0; i < 40; i++) v.update(DT, { ...idle, steer: 1 });
    expect(v.airborne).toBe(true);
    expect(v.heading - h0).toBeGreaterThan(0.5);
  });

  it('does no rolls while stunts are off (a bench run)', () => {
    const v = new Vehicle(new World(1337));
    v.placeOnRoad(0);
    v.y += 7;
    v.stunts = false;
    for (let i = 0; i < 60; i++) v.update(DT, { ...idle, roll: i % 2 === 0 && v.airTime > 0.15 });
    expect(v.barrelRolls).toBe(0);
  });
});
