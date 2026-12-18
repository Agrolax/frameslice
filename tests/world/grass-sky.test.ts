import { describe, expect, it } from 'vitest';
import { DataUtils, Group } from 'three/webgpu';
import { float, vec3 } from 'three/tsl';
import { Wind, perlinTexture } from '../../apps/demo/src/scene/foliage';
import { GRASS_CELL, GRASS_MAP, Grass, grassKey } from '../../apps/demo/src/scene/grass';
import { World } from '../../apps/demo/src/scene/terrain';

/**
 * Driving fast, blades showed up in the sky and then dropped. The blade's height
 * is read from the ground map with linear filtering, so it blends the 2 x 2
 * cells around it, while the shader only checked that the blade's own cell was
 * baked. This replays the shader's lookup on the CPU while the jeep outruns the
 * "grass" job, with the old check and the new one.
 */
const shading = { lightDir: vec3(0, 1, 0), fogFactor: float(0), fogColor: vec3(1, 1, 1), bounceColor: vec3(0, 0, 0) };
const M = GRASS_MAP;
const wrap = (n: number) => ((n % M) + M) % M;

function texel(data: Uint16Array, i: number, j: number, c: number) {
  return DataUtils.fromHalfFloat(data[(wrap(j) * M + wrap(i)) * 4 + c]!);
}
const baked = (data: Uint16Array, i: number, j: number) => texel(data, i, j, 3) === grassKey(i, j);

/** The shader's lookup: bilinear height and grass, and the validity rule. */
function blade(data: Uint16Array, x: number, z: number, fourCells: boolean) {
  const u = x / GRASS_CELL - 0.5;
  const v = z / GRASS_CELL - 0.5;
  const i0 = Math.floor(u);
  const j0 = Math.floor(v);
  const fu = u - i0;
  const fv = v - j0;
  let h = 0;
  let g = 0;
  for (const [di, dj, w] of [[0, 0, (1 - fu) * (1 - fv)], [1, 0, fu * (1 - fv)], [0, 1, (1 - fu) * fv], [1, 1, fu * fv]] as const) {
    h += w * (texel(data, i0 + di, j0 + dj, 0) + texel(data, i0 + di, j0 + dj, 2));
    g += w * texel(data, i0 + di, j0 + dj, 1);
  }
  const valid = fourCells
    ? baked(data, i0, j0) && baked(data, i0 + 1, j0) && baked(data, i0, j0 + 1) && baked(data, i0 + 1, j0 + 1)
    : baked(data, Math.floor(x / GRASS_CELL), Math.floor(z / GRASS_CELL));
  return { h, shown: valid && g > 0.5 };
}

describe('grass while driving fast', () => {
  it('never lifts a shown blade off the ground when the bake lags behind', () => {
    const world = new World(1337);
    const grass = new Grass(world, new Group(), { size: 40, subdivisions: 40, shading, wind: new Wind(perlinTexture()), perlin: perlinTexture() });
    let z = 0;
    grass.focusOn(world.roadX(z), z);
    grass.layout(Infinity);
    let oldFloating = 0;
    let newFloating = 0;
    // 30 m/s at 60 fps, with the job starved to one batch every few frames.
    for (let f = 0; f < 240; f++) {
      z += 0.5;
      const x = world.roadX(z);
      grass.focusOn(x, z);
      if (f % 4 === 0) grass.layout(1);
      if (f % 20 !== 0) continue;
      for (let a = -18; a <= 18; a += 0.37)
        for (let b = -18; b <= 18; b += 0.41) {
          const px = x + a;
          const pz = z + b;
          const truth = world.height(px, pz);
          const before = blade(grass.data, px, pz, false);
          const after = blade(grass.data, px, pz, true);
          if (before.shown && Math.abs(before.h - truth) > 1) oldFloating++;
          if (after.shown && Math.abs(after.h - truth) > 1) newFloating++;
        }
    }
    // The old check lets blades float; the new one never does.
    expect(oldFloating).toBeGreaterThan(0);
    expect(newFloating).toBe(0);
  });
});
