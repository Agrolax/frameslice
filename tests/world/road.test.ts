import { describe, expect, it } from "vitest";
import { World } from "../../apps/demo/src/scene/terrain";
import {
  CAMERA_STEP,
  RAMP_HEIGHT,
  RAMP_LENGTH,
  RAMP_STEP,
  cameraZ,
  featuresIn,
  rampIndex,
  rampLift,
  rampZ,
} from "../../apps/demo/src/scene/road";
import { planLandmarks } from "../../apps/demo/src/scene/kit";

const world = new World(1337);

describe("road features", () => {
  it("puts ramps and cameras along the first 10 km", () => {
    expect(
      featuresIn(world, 0, 10_000, RAMP_STEP, rampZ).length,
    ).toBeGreaterThan(10);
    expect(
      featuresIn(world, 0, 10_000, CAMERA_STEP, cameraZ).length,
    ).toBeGreaterThan(5);
  });

  it("finds the same features again (no shared state)", () => {
    const a = featuresIn(world, 0, 5000, CAMERA_STEP, cameraZ);
    const b = featuresIn(new World(1337), 0, 5000, CAMERA_STEP, cameraZ);
    expect(a).toEqual(b);
  });

  it("lifts the road on a ramp only once the ramp is built", () => {
    const z = featuresIn(world, 0, 5000, RAMP_STEP, rampZ)[0]!;
    const x = world.roadX(z + 5);
    expect(rampLift(world, x, z + 5, () => false)).toBe(0);
    const top = rampLift(world, x, z + 5, (i) => i === rampIndex(z));
    expect(top).toBeGreaterThan(0.6 * RAMP_HEIGHT);
    expect(top).toBeLessThanOrEqual(RAMP_HEIGHT);
    expect(rampLift(world, x + 4, z + 5, () => true)).toBe(0);
    expect(rampLift(world, x, z - 1, () => true)).toBe(0);
  });

  it("plans ramps and gantries into the chunks that hold them", () => {
    const kinds = new Set<string>();
    for (let cz = 0; cz < 160; cz++)
      for (let cx = -3; cx <= 3; cx++)
        for (const p of planLandmarks(world, cx, cz, 64)) kinds.add(p.kind);
    for (const k of ["ramp", "gantry", "turbine"])
      expect(kinds.has(k)).toBe(true);
    expect(kinds.has("tunnel")).toBe(false);
  });
});
