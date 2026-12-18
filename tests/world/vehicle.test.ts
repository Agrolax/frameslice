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
