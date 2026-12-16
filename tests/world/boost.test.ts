import { describe, expect, it } from 'vitest';
import { Group, Vector3 } from 'three/webgpu';
import { World } from '../../apps/demo/src/scene/terrain';
import { Autopilot, MAX_BOOST_SPEED, Vehicle } from '../../apps/demo/src/scene/vehicle';
import { Boost } from '../../apps/demo/src/scene/boost';

/** Full throttle down the road for `seconds`, the autopilot steering. */
function drive(seconds: number, boost: boolean) {
  const w = new World(1337);
  const v = new Vehicle(w);
  const pilot = new Autopilot(w);
  v.placeOnRoad(0);
  let top = 0;
  for (let i = 0; i < seconds * 60; i++) {
    const steer = pilot.input(v).steer;
    v.update(1 / 60, { throttle: 1, steer, brake: false, boost });
    top = Math.max(top, v.speed);
  }
  return { v, top, w, pilot };
}

describe("Bruno Simon's boost port", () => {
  it('pulls harder and goes faster while held, never past the boost top speed', () => {
    const plain = drive(4, false);
    const boosted = drive(4, true);
    expect(boosted.v.odometer).toBeGreaterThan(plain.v.odometer * 1.3);
    expect(boosted.top).toBeGreaterThan(24);
    expect(boosted.top).toBeLessThanOrEqual(MAX_BOOST_SPEED);
    expect(boosted.v.boosting).toBe(true);
    expect(plain.v.boosting).toBe(false);
  });

  it('coasts back down to the normal top speed once let go, without a jump', () => {
    const { v, pilot } = drive(6, true);
    let prev = v.speed;
    let biggestDrop = 0;
    for (let i = 0; i < 6 * 60; i++) {
      v.update(1 / 60, { throttle: 1, steer: pilot.input(v).steer, brake: false });
      biggestDrop = Math.max(biggestDrop, prev - v.speed);
      prev = v.speed;
    }
    expect(v.speed).toBeLessThanOrEqual(24.01);
    expect(biggestDrop).toBeLessThan(0.5);
    expect(v.boosting).toBe(false);
  });

  it('starts each ribbon where the jeep is, so no segment reaches back to the origin', () => {
    const b = new Boost(new Group());
    b.left.position.set(500, 30, 900);
    b.left.alpha = 1;
    b.left.update(1 / 60);
    for (let i = 1; i < 32; i++) {
      expect(new Vector3(b.left.data[i * 4], b.left.data[i * 4 + 1], b.left.data[i * 4 + 2]).distanceTo(b.left.position)).toBe(0);
      expect(b.left.data[i * 4 + 3]).toBe(0);
    }
    expect(b.left.data[3]).toBe(1);
  });
});
