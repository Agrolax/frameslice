import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Group, InstancedMesh, Matrix4, Mesh, Vector3 } from 'three/webgpu';
import { JeepModel } from '../../apps/demo/src/scene/jeep';
import { WHEEL, jeepBody } from '../../apps/demo/src/scene/jeepbody';
import { WHEEL_REST_Y } from '../../apps/demo/src/scene/vehicle';

const bin = readFileSync(new URL('../../apps/demo/src/scene/assets/jeep.bin', import.meta.url));
const data = () => bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength);

/**
 * The first jeep (Dec 18) was 2,928 triangles. The detailed one adds bevels,
 * lamps, underbody parts, bigger guards on all four wheels and the visible
 * suspension; it is allowed to grow, but stays well inside a phone's budget.
 */
const BUDGET = 12000;

const pose = (extra: Record<string, unknown> = {}) =>
  ({ x: 0, y: 0, z: 0, heading: 0, pitch: 0, roll: 0, steerAngle: 0, wheelSpin: 0, ...extra }) as never;

describe('jeep model', () => {
  it('keeps Md\'s four wheels, adds guards and suspension, and stays in budget', () => {
    const j = new JeepModel(data());
    expect(j.fromFile).toBe(true);
    expect(j.triangles).toBeGreaterThan(2928);
    expect(j.triangles).toBeLessThanOrEqual(BUDGET);
    let meshes = 0;
    let instanced = 0;
    j.root.traverse((o) => {
      if (o instanceof InstancedMesh) instanced++;
      else if (o instanceof Mesh) meshes++;
    });
    // Body, four wheels, four guards; coils and arms are one draw each.
    expect(meshes).toBe(9);
    expect(instanced).toBe(2);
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
    // Wide, out towards the wheels, but nothing past the tyres' outer faces.
    expect(Math.max(b.max.z, -b.min.z)).toBeGreaterThan(0.75);
    expect(Math.max(b.max.z, -b.min.z)).toBeLessThan(WHEEL.z + 0.125);
  });

  it('steers the front wheels, spins every wheel and moves them with the springs', () => {
    const j = new JeepModel(data());
    const holders = j.root.children[0]!.children.filter((c): c is Group => c instanceof Group);
    expect(holders).toHaveLength(4);
    for (const h of holders) expect(h.children).toHaveLength(2); // wheel + guard
    j.sync(pose({ steerAngle: 0.4, wheelSpin: 1, suspension: [0.1, 0.28, 0.28, 0.4] }));
    expect(holders[0]!.rotation.y).toBeCloseTo(0.4);
    expect(holders[1]!.rotation.y).toBeCloseTo(0.4);
    expect(holders[2]!.rotation.y).toBeCloseTo(0);
    for (const h of holders) expect(h.children[0]!.rotation.z).toBeCloseTo(-1);
    // A short spring lifts the wheel into the arch; a long one drops it.
    expect(holders[0]!.position.y).toBeGreaterThan(WHEEL_REST_Y + 0.1);
    expect(holders[1]!.position.y).toBeCloseTo(WHEEL_REST_Y);
    expect(holders[3]!.position.y).toBeLessThan(WHEEL_REST_Y - 0.1);
    // The coil over the lifted wheel is shorter than the one over the dropped wheel.
    const coils = j.root.children[0]!.children.find((c) => c instanceof InstancedMesh) as InstancedMesh;
    const m = new Matrix4();
    const s3 = new Vector3();
    coils.getMatrixAt(0, m);
    coils.getMatrixAt(3, m);
    s3.setFromMatrixScale(m);
    expect(new Vector3().setFromMatrixScale((coils.getMatrixAt(0, m), m)).y).toBeLessThan(s3.y);
    j.dispose();
  });

  it('copies the vehicle\'s orientation, upside down included', () => {
    const j = new JeepModel(data());
    // Upside down about the long axis.
    j.sync(pose({ quaternion: [0, 0, 1, 0] }));
    const up = new Vector3(0, 1, 0).applyQuaternion(j.root.quaternion);
    expect(up.y).toBeCloseTo(-1);
    j.dispose();
  });
});
