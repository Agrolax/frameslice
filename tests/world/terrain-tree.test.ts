import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Group } from 'three/webgpu';
import { float, vec3 } from 'three/tsl';
import { parseTerrainTree } from '../../apps/demo/src/scene/kiiatkin';
import { Props } from '../../apps/demo/src/scene/props';
import { World } from '../../apps/demo/src/scene/terrain';
import type { Chunk } from '../../apps/demo/src/scene/chunks';

const file = readFileSync(new URL('../../apps/demo/src/scene/assets/kiiatkin-tree.bin', import.meta.url));
const buf = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);

function chunks(): Chunk[] {
  const out: Chunk[] = [];
  for (let cz = 0; cz < 6; cz++) {
    for (let cx = -3; cx <= 3; cx++) out.push({ cx, cz, key: `${cx},${cz}`, propsPlaced: false } as Chunk);
  }
  return out;
}

function props(withTree: boolean) {
  return new Props(new World(1337), new Group(), {
    maxChunks: 50,
    density: 1,
    shadows: false,
    shading: { lightDir: vec3(0, 1, 0), fogFactor: float(0), fogColor: vec3(1), bounceColor: vec3(0) },
    night: float(0),
    terrainTree: withTree ? parseTerrainTree(buf) : null,
  });
}

describe("Misha Kiiatkin's tree", () => {
  it('reads the converted model: trunk, leaf cards and the cut-out', () => {
    const t = parseTerrainTree(buf)!;
    expect(t).not.toBeNull();
    const part = t.geometry.getAttribute('part');
    let leaves = 0;
    for (let i = 0; i < part.count; i++) if (part.getX(i) === 2) leaves++;
    expect(part.count).toBe(3988);
    expect(leaves).toBe(2592);
    expect(t.geometry.index!.count).toBe(3122 * 3);
    expect(t.height).toBeGreaterThan(4.5);
    expect(t.height).toBeLessThan(5.2);
    const a = t.alpha.image.data as Uint8Array;
    expect(a.some((v) => v > 230)).toBe(true);
    expect(a.some((v) => v < 20)).toBe(true);
    expect(parseTerrainTree(new ArrayBuffer(8))).toBeNull();
  });

  it('grows next to Bruno Simon trees and gives its slots back', () => {
    const p = props(true);
    const cs = chunks();
    for (const c of cs) p.place(c);
    const n = p.counts();
    expect(n.terrainTree).toBeGreaterThan(0);
    expect(n.oak + n.birch + n.cherry).toBeGreaterThan(n.terrainTree);
    expect(p.overflow).toBe(0);
    for (const c of cs) p.release(c);
    expect(p.counts().terrainTree).toBe(0);
    p.dispose();
  });

  it('places the same trees in the same spots, with or without it', () => {
    const a = props(true);
    const b = props(false);
    for (const c of chunks()) a.place(c);
    for (const c of chunks()) b.place(c);
    const na = a.counts();
    const nb = b.counts();
    expect(na.oak + na.birch + na.cherry + na.terrainTree).toBe(nb.oak + nb.birch + nb.cherry);
    expect(nb.terrainTree).toBe(0);
    a.dispose();
    b.dispose();
  });
});
