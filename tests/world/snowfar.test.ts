import { describe, expect, it } from "vitest";
import { Group, MeshBasicMaterial, type BufferAttribute } from "three";
import { World } from "../../apps/demo/src/scene/terrain";
import { ChunkField } from "../../apps/demo/src/scene/chunks";
import { SnowCover } from "../../apps/demo/src/scene/snow";

const snowSum = (field: ChunkField, far: boolean, z: number) => {
  let s = 0;
  for (const c of field.chunks.values()) {
    if (!c.mesh) continue;
    if (far !== Math.abs(c.cz * 64 - z) > 128) continue;
    const a = (c.mesh.geometry.getAttribute("snow") as BufferAttribute)
      .array as Float32Array;
    for (const v of a) s += v;
  }
  return s;
};

describe("snow on far ground", () => {
  it("lays the season's snow on chunks built after the warm-up", () => {
    const w = new World(1337);
    const field = new ChunkField(w, new Group(), new MeshBasicMaterial(), 3, 8);
    const snow = new SnowCover(w);
    field.onBuild = (c) => snow.born(c, 1);
    field.focus(0, 0);
    field.build(Infinity);
    snow.settle(field.chunks.values(), 1, 0, 0, 0);
    // Drive 400 m on: the chunks that come into view ahead are built later.
    field.focus(0, 400);
    field.build(Infinity);
    const ahead = [...field.chunks.values()].filter((c) => c.cz >= 8);
    expect(ahead.length).toBeGreaterThan(0);
    for (const c of ahead) expect(c.snow).toBe(1);
    expect(snowSum(field, true, 400)).toBeGreaterThan(0);
  });

  it("leaves new chunks bare outside winter", () => {
    const w = new World(1337);
    const field = new ChunkField(w, new Group(), new MeshBasicMaterial(), 2, 8);
    const snow = new SnowCover(w);
    field.onBuild = (c) => snow.born(c, 0);
    field.focus(0, 0);
    field.build(Infinity);
    for (const c of field.chunks.values()) expect(c.snow).toBe(0);
    expect(snow.rewrites).toBe(0);
  });
});
