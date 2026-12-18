import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Mesh } from 'three/webgpu';
import { JeepModel } from '../../apps/demo/src/scene/jeep';
import { jeepBody } from '../../apps/demo/src/scene/jeepbody';

const bin = readFileSync(new URL('../../apps/demo/src/scene/assets/jeep.bin', import.meta.url));
const data = () => bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength);

/** The old body from Md's game was 2,244 triangles; his four wheels add 784. */
const OLD_TOTAL = 2244 + 4 * 196;

describe('jeep model', () => {
  it('keeps Md\'s four wheels and stays under the old triangle count', () => {
    const j = new JeepModel(data());
    expect(j.fromFile).toBe(true);
    expect(j.triangles).toBeLessThanOrEqual(OLD_TOTAL);
    let meshes = 0;
    j.root.traverse((o) => { if (o instanceof Mesh) meshes++; });
    // Body, four wheels, two front guards.
    expect(meshes).toBe(7);
    j.dispose();
  });

  it('builds a body that fits around the wheels', () => {
    const g = jeepBody(null);
    g.computeBoundingBox();
    const b = g.boundingBox!;
    expect(b.max.x).toBeLessThan(1.7);
    expect(b.min.x).toBeGreaterThan(-1.7);
    expect(b.max.y).toBeLessThan(1);
    expect(b.min.y).toBeGreaterThan(-0.95); // nothing below the tyres
    expect(Math.max(b.max.z, -b.min.z)).toBeLessThan(0.85);
  });

  it('turns the front wheels with their guards and spins only the wheel', () => {
    const j = new JeepModel(data());
    j.sync({ x: 0, y: 0, z: 0, heading: 0, pitch: 0, roll: 0, steerAngle: 0.4, wheelSpin: 1 } as never);
    const holders = j.root.children[0]!.children.filter((c) => !(c instanceof Mesh));
    expect(holders).toHaveLength(4);
    const fronts = holders.filter((h) => h.children.length === 2);
    expect(fronts).toHaveLength(2);
    for (const h of fronts) expect(h.rotation.y).toBeCloseTo(0.4);
    for (const h of holders) expect(h.children[0]!.rotation.z).toBeCloseTo(-1);
    j.dispose();
  });
});
