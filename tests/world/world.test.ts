import { describe, expect, it } from 'vitest';
import { Group, MeshBasicMaterial } from 'three';
import { World } from '../../apps/demo/src/scene/terrain';
import { Autopilot, Vehicle } from '../../apps/demo/src/scene/vehicle';
import { CHUNK_SIZE, ChunkField } from '../../apps/demo/src/scene/chunks';

describe('infinite world', () => {
  it('gives finite heights everywhere, far from the start too', () => {
    const w = new World(1337);
    for (const z of [0, 500, 5000, 50_000, -20_000]) {
      for (const x of [-300, 0, 300]) {
        const h = w.height(w.roadX(z) + x, z);
        expect(Number.isFinite(h)).toBe(true);
        expect(Math.abs(h)).toBeLessThan(200);
      }
    }
  });

  it('is the same world for the same seed', () => {
    const a = new World(7);
    const b = new World(7);
    expect(a.height(123.4, 987.6)).toBe(b.height(123.4, 987.6));
  });

  it('keeps the autopilot on the road for two minutes of driving', () => {
    const w = new World(1337);
    const v = new Vehicle(w);
    const pilot = new Autopilot(w);
    v.placeOnRoad(0);
    let worst = 0;
    for (let i = 0; i < 120 * 60; i++) {
      v.update(1 / 60, pilot.input(v));
      if (i > 120) worst = Math.max(worst, w.roadDistance(v.x, v.z));
    }
    expect(v.odometer).toBeGreaterThan(300);
    expect(worst).toBeLessThan(3);
  });

  it('frees every chunk it drops and keeps a bounded number alive', () => {
    const w = new World(1337);
    const field = new ChunkField(w, new Group(), new MeshBasicMaterial(), 3, 8);
    let freed = 0;
    let disposed = 0;
    field.onDrop = c => {
      freed++;
      if (c.mesh) throw new Error('mesh still attached after drop');
    };
    let peak = 0;
    for (let z = 0; z < 40 * CHUNK_SIZE; z += 16) {
      field.focus(w.roadX(z), z);
      for (const c of field.chunks.values()) {
        if (c.mesh && !(c.mesh.geometry as { __watched?: boolean }).__watched) {
          (c.mesh.geometry as { __watched?: boolean }).__watched = true;
          c.mesh.geometry.addEventListener('dispose', () => disposed++);
        }
      }
      field.build(100);
      for (const c of field.chunks.values()) {
        if (c.mesh && !(c.mesh.geometry as { __watched?: boolean }).__watched) {
          (c.mesh.geometry as { __watched?: boolean }).__watched = true;
          c.mesh.geometry.addEventListener('dispose', () => disposed++);
        }
      }
      peak = Math.max(peak, field.chunks.size);
    }
    expect(field.dropped).toBeGreaterThan(50);
    expect(freed).toBe(field.dropped);
    expect(disposed).toBe(field.dropped);
    expect(peak).toBeLessThanOrEqual(Math.ceil(Math.PI * (3 + 1.5) ** 2) + 4);
    field.dispose();
    expect(field.chunks.size).toBe(0);
  });
});

describe('lakes', () => {
  const w = new World(1337);
  const lakes: { x: number; z: number; level: number; r: number }[] = [];
  for (let i = -6; i <= 6; i++) for (let j = 0; j <= 20; j++) {
    const l = w.lakeIn(i, j);
    if (l) lakes.push(l);
  }

  it('puts lakes here and there, never on the road', () => {
    expect(lakes.length).toBeGreaterThan(10);
    for (let z = 0; z < 5000; z += 7) {
      const wet = w.water(w.roadX(z), z);
      expect(!wet || wet.d > 1.2).toBe(true);
    }
  });

  it('leaves the road bed flat where it passes a lake', () => {
    for (let z = 0; z < 5000; z += 3) {
      expect(Math.abs(w.height(w.roadX(z), z) - (w.roadHeight(z) - 0.05))).toBeLessThan(0.15);
    }
  });

  it('keeps the water inside its basin: the ground at the rim is above the water', () => {
    for (const l of lakes.slice(0, 20)) {
      expect(w.height(l.x, l.z)).toBeLessThan(l.level);
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
        const x = l.x + Math.cos(a) * l.r * 1.15;
        const z = l.z + Math.sin(a) * l.r * 1.15;
        if (w.water(x, z)) continue; // another lake next to it
        expect(w.height(x, z)).toBeGreaterThanOrEqual(l.level - 0.05);
      }
    }
  });
});
