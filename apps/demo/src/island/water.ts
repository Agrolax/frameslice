/**
 * The sea and the pond: one big plane with Bruno Simon's water surface from
 * folio-2025 (MIT, see THIRD_PARTY_NOTICES.md), through the main app's port
 * in scene/water.ts. The colour comes from the seabed under it (sand,
 * turquoise, then deep blue), and the surface adds his ripple lines rolling
 * to the shore and a white rim where water meets land. The surface needs the
 * water depth at every vertex: the "sea" job measures it a few rows per turn,
 * nearest rows first; a row not measured yet is not drawn.
 */
import { BufferAttribute, BufferGeometry, Float32BufferAttribute, Mesh, type Node } from 'three/webgpu';
import { waterMaterial } from '../scene/water';
import type { DayCycle } from '../scene/daycycle';
import type { FolioFoliage } from '../scene/foliage';
import { height, SEA_LEVEL, SPOTS } from './world';

const HALF = 180;
const STEP = 2;
const N = (2 * HALF) / STEP + 1;

export class Water {
  readonly mesh: Mesh;
  private readonly depth: BufferAttribute;
  private readonly rows: number[];
  private dirty = false;
  sink = 0;
  /** Where heavy copies re-measure once every row is done, so pressure still costs. */
  private probe = 0;

  constructor(cycle: DayCycle, foliage: FolioFoliage, fogFactor: Node<'float'>) {
    const pos = new Float32Array(N * N * 3);
    const depth = new Float32Array(N * N).fill(-1);
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) pos.set([-HALF + i * STEP, SEA_LEVEL, -HALF + j * STEP], (j * N + i) * 3);
    const idx = new Uint32Array((N - 1) * (N - 1) * 6);
    let p = 0;
    for (let j = 0; j < N - 1; j++)
      for (let i = 0; i < N - 1; i++) {
        const a = j * N + i;
        idx.set([a, a + N, a + 1, a + 1, a + N, a + N + 1], p);
        p += 6;
      }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    this.depth = new Float32BufferAttribute(depth, 1);
    g.setAttribute('depth', this.depth);
    g.setIndex(new BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    this.mesh = new Mesh(g, waterMaterial({ cycle, perlin: foliage.perlin, time: foliage.wind.localTime, fogFactor }));
    this.mesh.name = 'sea';
    this.mesh.renderOrder = 2;
    this.mesh.matrixAutoUpdate = false;
    const z0 = SPOTS.spawn.z;
    this.rows = [...Array(N).keys()].sort((a, b) => Math.abs(-HALF + a * STEP - z0) - Math.abs(-HALF + b * STEP - z0));
  }

  hasWork(): boolean {
    return this.rows.length > 0;
  }

  get pending(): number {
    return this.rows.length;
  }

  /** The "sea" job: measures the water depth along a few rows of the plane. */
  bake(rows: number, extra = false): void {
    const d = this.depth.array as Float32Array;
    for (let r = 0; r < rows; r++) {
      const j = extra ? (this.rows[0] ?? (this.probe = (this.probe + 1) % N)) : this.rows.shift();
      if (j === undefined) break;
      const z = -HALF + j * STEP;
      for (let i = 0; i < N; i++) {
        const x = -HALF + i * STEP;
        // Far out the sea is deep everywhere; skip the island maths there.
        const h = Math.hypot(x, z) > 110 ? -6 : height(x, z);
        if (extra) this.sink += h;
        else d[j * N + i] = SEA_LEVEL - h;
      }
      if (!extra) this.dirty = true;
    }
  }

  /** Uploads the depths if any row changed. */
  flush(): void {
    if (!this.dirty) return;
    this.depth.needsUpdate = true;
    this.dirty = false;
  }
}
