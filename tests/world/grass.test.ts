import { describe, expect, it } from 'vitest';
import { DataUtils, Group } from 'three/webgpu';
import { float, vec3 } from 'three/tsl';
import { Wind, perlinTexture } from '../../apps/demo/src/scene/foliage';
import { GRASS_CELL, GRASS_MAP, Grass, grassKey } from '../../apps/demo/src/scene/grass';
import { World } from '../../apps/demo/src/scene/terrain';

const shading = { lightDir: vec3(0, 1, 0), fogFactor: float(0), fogColor: vec3(1, 1, 1), bounceColor: vec3(0, 0, 0) };

function makeGrass() {
  const world = new World(1337);
  const perlin = perlinTexture();
  const grass = new Grass(world, new Group(), { size: 40, subdivisions: 60, shading, wind: new Wind(perlin), perlin });
  return { world, grass };
}

const texel = (i: number, j: number) => {
  const w = (n: number) => ((n % GRASS_MAP) + GRASS_MAP) % GRASS_MAP;
  return w(j) * GRASS_MAP + w(i);
};

describe("Bruno Simon's grass on our hills", () => {
  it('lays out his field: three vertices per blade', () => {
    const { grass } = makeGrass();
    expect(grass.blades).toBe(60 * 60);
    expect(grass.mesh.geometry.getAttribute('position').count).toBe(60 * 60 * 3);
  });

  it('bakes the ground map around the view and only the new strip when it moves', () => {
    const { world, grass } = makeGrass();
    grass.focusOn(100, -250);
    expect(grass.pending).toBeGreaterThan(0);
    grass.layout(Infinity);
    expect(grass.pending).toBe(0);

    // A cell near the centre holds the height (whole metres + rest) and its square's key.
    const i = Math.floor(103 / GRASS_CELL);
    const j = Math.floor(-247 / GRASS_CELL);
    const t = texel(i, j);
    const h = DataUtils.fromHalfFloat(grass.data[t * 4]!) + DataUtils.fromHalfFloat(grass.data[t * 4 + 2]!);
    expect(h).toBeCloseTo(world.height((i + 0.5) * GRASS_CELL, (j + 0.5) * GRASS_CELL), 2);
    expect(DataUtils.fromHalfFloat(grass.data[t * 4 + 3]!)).toBe(grassKey(i, j));

    // Moving 3 m forward queues only about a 6-cell strip, not the whole map.
    grass.focusOn(100, -247);
    const strip = grass.pending;
    expect(strip).toBeGreaterThan(0);
    expect(strip).toBeLessThan(6);
  });

  it('keys tell the 64 m squares apart, also below zero', () => {
    expect(grassKey(0, 0)).toBe(0);
    expect(grassKey(-1, 0)).toBe(3);
    expect(grassKey(GRASS_MAP, 0)).toBe(1);
    expect(grassKey(0, -1)).toBe(12);
    expect(grassKey(5, 5)).not.toBe(grassKey(5 + GRASS_MAP, 5));
  });
});
