/**
 * Terrain chunks streamed around the jeep. The world is cut into 64 m
 * squares; the ones within `radius` chunks of the jeep should exist. Missing
 * ones wait in a build queue, nearest first, and the "terrain" job builds a
 * few per run (heights, normals and colours on the CPU, then one upload).
 * Chunks that fall behind are dropped at once and their GPU buffers freed.
 */
import { BufferAttribute, BufferGeometry, Mesh, type Group, type Material } from 'three/webgpu';
import { PALETTE, linear, mixRgb } from './palette';
import type { World } from './terrain';

export const CHUNK_SIZE = 64;

export interface Chunk {
  cx: number;
  cz: number;
  key: string;
  mesh: Mesh | null;
  /** Set by the props job once trees and rocks stand on this chunk. */
  propsPlaced: boolean;
}

// Bruno Simon's floor colours (folio-2025 Terrain.js, MIT): his grass, and the dry end of his dirt gradient.
const C = {
  grass: linear(0xb8b62e),
  dirt: linear(0xffa94e),
  rock: linear(PALETTE.rock),
  rockDark: linear(PALETTE.rockDark),
};

export const chunkKey = (cx: number, cz: number) => `${cx},${cz}`;

/** Builds one chunk's geometry: (segments + 1)^2 vertices, shared edges line up with the neighbours exactly. */
export function buildChunkGeometry(world: World, cx: number, cz: number, segments: number): BufferGeometry {
  const n = segments + 1;
  const step = CHUNK_SIZE / segments;
  const x0 = cx * CHUNK_SIZE;
  const z0 = cz * CHUNK_SIZE;
  // Heights with a one-vertex border, for normals by central differences.
  const m = n + 2;
  const h = new Float32Array(m * m);
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < m; i++) h[j * m + i] = world.height(x0 + (i - 1) * step, z0 + (j - 1) * step);
  }
  const pos = new Float32Array(n * n * 3);
  const nor = new Float32Array(n * n * 3);
  const col = new Float32Array(n * n * 3);
  // How much grass grows here, 0..1 (his terrain data's green channel): the floor under the blades is in shade.
  const grs = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const x = x0 + i * step;
      const z = z0 + j * step;
      const y = h[(j + 1) * m + (i + 1)]!;
      pos[k * 3] = x;
      pos[k * 3 + 1] = y;
      pos[k * 3 + 2] = z;
      const dx = (h[(j + 1) * m + (i + 2)]! - h[(j + 1) * m + i]!) / (2 * step);
      const dz = (h[(j + 2) * m + (i + 1)]! - h[j * m + (i + 1)]!) / (2 * step);
      const len = Math.sqrt(dx * dx + 1 + dz * dz);
      nor[k * 3] = -dx / len;
      nor[k * 3 + 1] = 1 / len;
      nor[k * 3 + 2] = -dz / len;
      const kind = world.ground(x, z, 1 / len);
      const mt = world.mottle(x, z);
      let c: [number, number, number];
      if (kind === 'dirt') c = C.dirt;
      else if (kind === 'rock') c = mixRgb(C.rock, C.rockDark, mt);
      else c = C.grass;
      grs[k] = kind === 'grass' || kind === 'dry' ? 1 : 0;
      col[k * 3] = c[0];
      col[k * 3 + 1] = c[1];
      col[k * 3 + 2] = c[2];
    }
  }
  const idx = new Uint16Array(segments * segments * 6);
  let o = 0;
  for (let j = 0; j < segments; j++) {
    for (let i = 0; i < segments; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      // Alternate the diagonal so the low-poly facets do not all lean one way.
      if ((i + j) % 2 === 0) {
        idx.set([a, c, b, b, c, d], o);
      } else {
        idx.set([a, c, d, a, d, b], o);
      }
      o += 6;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('normal', new BufferAttribute(nor, 3));
  g.setAttribute('color', new BufferAttribute(col, 3));
  g.setAttribute('grass', new BufferAttribute(grs, 1));
  g.setIndex(new BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  return g;
}

export class ChunkField {
  readonly chunks = new Map<string, Chunk>();
  /** Chunks waiting for a mesh, nearest to the focus first. */
  private queue: Chunk[] = [];
  private fx = Number.NaN;
  private fz = Number.NaN;
  /** Chunks built so far and dropped so far, for the soak log. */
  built = 0;
  dropped = 0;
  /** Called when a chunk is dropped, so the props on it can be freed too. */
  onDrop: ((c: Chunk) => void) | null = null;

  constructor(
    private readonly world: World,
    private readonly group: Group,
    private readonly material: Material,
    public radius: number,
    public segments: number,
  ) {
    this.maxRadius = radius;
  }

  /** The radius the field was built for; setRadius() can only go down to here or below. */
  readonly maxRadius: number;

  /** Changes the view distance; takes effect on the next focus(). */
  setRadius(r: number): void {
    this.radius = Math.max(1, Math.min(this.maxRadius, Math.round(r)));
    this.fx = this.fz = Number.NaN;
  }

  /**
   * Called every frame with the jeep's position (cheap): works out which
   * chunks should exist, queues the missing ones and drops the far ones.
   */
  focus(x: number, z: number): void {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    if (cx === this.fx && cz === this.fz) return;
    this.fx = cx;
    this.fz = cz;
    const r = this.radius;
    for (let j = -r; j <= r; j++) {
      for (let i = -r; i <= r; i++) {
        if (i * i + j * j > (r + 0.5) * (r + 0.5)) continue;
        const key = chunkKey(cx + i, cz + j);
        if (!this.chunks.has(key)) {
          const c: Chunk = { cx: cx + i, cz: cz + j, key, mesh: null, propsPlaced: false };
          this.chunks.set(key, c);
          this.queue.push(c);
        }
      }
    }
    // Keep one ring of slack so driving along a chunk edge does not thrash.
    const keep = (r + 1.5) * (r + 1.5);
    for (const c of [...this.chunks.values()]) {
      const di = c.cx - cx;
      const dj = c.cz - cz;
      if (di * di + dj * dj > keep) this.drop(c);
    }
    this.queue = this.queue.filter(c => this.chunks.get(c.key) === c && !c.mesh);
    this.queue.sort((a, b) => this.dist2(a) - this.dist2(b));
  }

  private dist2(c: Chunk): number {
    return (c.cx - this.fx) ** 2 + (c.cz - this.fz) ** 2;
  }

  private drop(c: Chunk): void {
    this.chunks.delete(c.key);
    if (c.mesh) {
      this.group.remove(c.mesh);
      c.mesh.geometry.dispose();
      // The renderer keeps per-object state (uniform buffers, bindings) for
      // every pass that drew this mesh until the object itself says it is
      // disposed. Without this the GPU buffer count grows with every chunk.
      c.mesh.dispatchEvent({ type: 'dispose' });
      c.mesh = null;
    }
    this.onDrop?.(c);
    this.dropped++;
  }

  get pending(): number {
    return this.queue.length;
  }

  /** Builds queued chunks, nearest first, until `count` are built or `maxMs` has passed. Returns how many. */
  build(count: number, maxMs = Infinity): number {
    const t0 = performance.now();
    let done = 0;
    while (done < count && this.queue.length > 0) {
      const c = this.queue.shift()!;
      if (this.chunks.get(c.key) !== c || c.mesh) continue;
      const g = buildChunkGeometry(this.world, c.cx, c.cz, this.segments);
      const mesh = new Mesh(g, this.material);
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      c.mesh = mesh;
      this.group.add(mesh);
      this.built++;
      done++;
      if (performance.now() - t0 > maxMs) break;
    }
    return done;
  }

  /** Whether the chunk under (x, z) has a mesh yet. */
  hasGround(x: number, z: number): boolean {
    return !!this.chunks.get(chunkKey(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE)))?.mesh;
  }

  dispose(): void {
    for (const c of [...this.chunks.values()]) this.drop(c);
    this.queue = [];
  }
}
