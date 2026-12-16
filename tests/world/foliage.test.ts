import { describe, expect, it } from 'vitest';
import { Group } from 'three/webgpu';
import { float, vec3 } from 'three/tsl';
import { alea, flowerGeometry, foliageGeometry, perlinValue } from '../../apps/demo/src/scene/foliage';
import { Props } from '../../apps/demo/src/scene/props';
import { World } from '../../apps/demo/src/scene/terrain';
import type { Chunk } from '../../apps/demo/src/scene/chunks';

const FOLIAGE_FIRST = [0.5758000863716006, 0.2922935781534761, 0.5000422713346779];

describe("Bruno Simon's foliage port", () => {
  it('alea gives the same numbers as the seedrandom package', () => {
    // Values printed by seedrandom 3.0.5's lib/alea.js.
    expect(alea('hello.')()).toBe(0.4783254903741181);
    const r = alea('foliage');
    expect([r(), r(), r()]).toEqual(FOLIAGE_FIRST);
  });

  it('builds his foliage ball and flower shapes', () => {
    const ball = foliageGeometry();
    expect(ball.getAttribute('position').count).toBe(80 * 4);
    expect(ball.index!.count).toBe(80 * 6);
    const flower = flowerGeometry();
    expect(flower.getAttribute('position').count).toBe(8 * 4);
  });

  it('bakes a tiling perlin texture', () => {
    for (const [u, v] of [[0.1, 0.2], [0.5, 0.9], [0.77, 0.33]] as const) {
      expect(perlinValue(u, v)).toBeCloseTo(perlinValue(u + 1, v + 1), 6);
      expect(perlinValue(u, v)).toBeGreaterThan(-0.5);
      expect(perlinValue(u, v)).toBeLessThan(1.5);
    }
  });

  it('gives every slot back when chunks are dropped', () => {
    const world = new World(1337);
    const props = new Props(world, new Group(), {
      maxChunks: 30,
      density: 1,
      shadows: false,
      shading: { lightDir: vec3(0, 1, 0), fogFactor: float(0), fogColor: vec3(1), bounceColor: vec3(0) },
      night: float(0),
    });
    const chunks: Chunk[] = [];
    for (let cz = 0; cz < 5; cz++) {
      for (let cx = -2; cx <= 2; cx++) chunks.push({ cx, cz, key: `${cx},${cz}`, propsPlaced: false } as Chunk);
    }
    for (const c of chunks) props.place(c);
    const placed = Object.values(props.counts()).reduce((a, b) => a + b, 0);
    expect(placed).toBeGreaterThan(50);
    expect(props.counts().oak + props.counts().birch + props.counts().cherry).toBeGreaterThan(0);
    expect(props.overflow).toBe(0);
    for (const c of chunks) props.release(c);
    expect(Object.values(props.counts()).every(n => n === 0)).toBe(true);
    const leaves = props.foliage.leaves;
    expect(leaves.oak.used + leaves.birch.used + leaves.cherry.used + leaves.bush.used).toBe(0);
    props.dispose();
  });
});
