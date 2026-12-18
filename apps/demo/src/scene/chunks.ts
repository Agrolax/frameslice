/**
 * Terrain chunks streamed around the jeep. The world is cut into 64 m
 * squares; the ones within `radius` chunks of the jeep should exist. Missing
 * ones wait in a build queue, nearest first, and the "terrain" job builds a
 * few per run (heights, normals and colours on the CPU, then one upload).
 * Chunks that fall behind are dropped at once and their GPU buffers freed.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Mesh,
  type Group,
  type Material,
} from "three/webgpu";
import { PALETTE, linear, mixRgb } from "./palette";
import { LAKE_CELL, type Lake, type World } from "./terrain";

export const CHUNK_SIZE = 64;

export interface Chunk {
  cx: number;
  cz: number;
  key: string;
  mesh: Mesh | null;
  /** Set by the props job once trees and rocks stand on this chunk. */
  propsPlaced: boolean;
  /** Set by the landmarks job once turbines, ramps and cameras stand on this chunk. */
  landmarksPlaced: boolean;
  /** How much snow the seasons job has laid on this chunk so far (0..1). */
  snow: number;
}

// Bruno Simon's floor colours (folio-2025 Terrain.js, MIT): his grass, and the dry end of his dirt gradient.
const C = {
  grass: linear(0xb8b62e),
  dirt: linear(0xffa94e),
  // His water gradient (by depth): dirt at the shore, then turquoise, then deep blue.
  shallow: linear(0x5bc2b9),
  deep: linear(0x13375f),
  rock: linear(PALETTE.rock),
  rockDark: linear(PALETTE.rockDark),
};

export const chunkKey = (cx: number, cz: number) => `${cx},${cz}`;

/** Builds one chunk's geometry: (segments + 1)^2 vertices, shared edges line up with the neighbours exactly. */
export function buildChunkGeometry(
  world: World,
  cx: number,
  cz: number,
  segments: number,
): BufferGeometry {
  const n = segments + 1;
  const step = CHUNK_SIZE / segments;
  const x0 = cx * CHUNK_SIZE;
  const z0 = cz * CHUNK_SIZE;
  // Heights with a one-vertex border, for normals by central differences.
  const m = n + 2;
  const h = new Float32Array(m * m);
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < m; i++)
      h[j * m + i] = world.height(x0 + (i - 1) * step, z0 + (j - 1) * step);
  }
  // Lakes reaching into this chunk (usually none).
  const lakes: Lake[] = [];
  const lc0x = Math.floor((x0 - 120) / LAKE_CELL);
  const lc1x = Math.floor((x0 + CHUNK_SIZE + 120) / LAKE_CELL);
  const lc0z = Math.floor((z0 - 120) / LAKE_CELL);
  const lc1z = Math.floor((z0 + CHUNK_SIZE + 120) / LAKE_CELL);
  for (let j = lc0z; j <= lc1z; j++) {
    for (let i = lc0x; i <= lc1x; i++) {
      const l = world.lakeIn(i, j);
      if (!l) continue;
      const nx = Math.max(x0, Math.min(x0 + CHUNK_SIZE, l.x));
      const nz = Math.max(z0, Math.min(z0 + CHUNK_SIZE, l.z));
      if ((nx - l.x) ** 2 + (nz - l.z) ** 2 < (l.r * 1.3) ** 2) lakes.push(l);
    }
  }
  /** Water depth at each vertex (level - ground), and which lake's level, when lakes is not empty. */
  const wdepth = lakes.length ? new Float32Array(n * n).fill(-99) : null;
  const wlevel = lakes.length ? new Float32Array(n * n) : null;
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
      if (wdepth && wlevel) {
        let best: Lake | null = null;
        let bd = Infinity;
        for (const l of lakes) {
          const dd = ((x - l.x) ** 2 + (z - l.z) ** 2) / (l.r * l.r);
          if (dd < bd) {
            bd = dd;
            best = l;
          }
        }
        if (best) {
          // Only inside the lake's basin; ground lower than the lake elsewhere
          // (down the hill from it) stays dry.
          const inside = world.water(x, z);
          wdepth[k] =
            inside && inside.lake === best && inside.d < 1.05
              ? best.level - y
              : Math.min(-0.3, best.level - y);
          wlevel[k] = best.level;
        }
      }
      let c: [number, number, number];
      if (kind === "water") {
        const b = Math.min(1, Math.max(0, (wdepth?.[k] ?? 0) / 3.6));
        c =
          b < 0.3
            ? mixRgb(C.dirt, C.shallow, b / 0.3)
            : mixRgb(C.shallow, C.deep, Math.min(1, (b - 0.3) / 0.6));
      } else if (kind === "dirt") c = C.dirt;
      else if (kind === "rock") c = mixRgb(C.rock, C.rockDark, mt);
      else c = C.grass;
      grs[k] = kind === "grass" || kind === "dry" ? 1 : 0;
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
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("normal", new BufferAttribute(nor, 3));
  g.setAttribute("color", new BufferAttribute(col, 3));
  g.setAttribute("grass", new BufferAttribute(grs, 1));
  // Snow cover, 0..1 per vertex, written later by the seasons job (see snow.ts).
  g.setAttribute("snow", new BufferAttribute(new Float32Array(n * n), 1));
  g.setIndex(new BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  g.userData.water =
    wdepth && wlevel ? buildWaterGeometry(pos, wdepth, wlevel, segments) : null;
  return g;
}

/**
 * The lake surface over one chunk: the chunk's own grid at the lake's level,
 * only the squares that have water under at least one corner. Each vertex
 * carries the water depth under it; the shader drops what lies over dry
 * ground, so the shore follows the terrain's own triangles.
 */
function buildWaterGeometry(
  ground: Float32Array,
  depth: Float32Array,
  level: Float32Array,
  segments: number,
): BufferGeometry | null {
  const n = segments + 1;
  const keep: number[] = [];
  for (let j = 0; j < segments; j++) {
    for (let i = 0; i < segments; i++) {
      const a = j * n + i;
      if (
        depth[a]! > 0 ||
        depth[a + 1]! > 0 ||
        depth[a + n]! > 0 ||
        depth[a + n + 1]! > 0
      )
        keep.push(a);
    }
  }
  if (keep.length === 0) return null;
  const pos = new Float32Array(n * n * 3);
  for (let k = 0; k < n * n; k++) {
    pos[k * 3] = ground[k * 3]!;
    pos[k * 3 + 1] = depth[k]! > -50 ? level[k]! : ground[k * 3 + 1]!;
    pos[k * 3 + 2] = ground[k * 3 + 2]!;
  }
  const idx = new Uint16Array(keep.length * 6);
  keep.forEach((a, o) =>
    idx.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], o * 6),
  );
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute(
    "depth",
    new BufferAttribute(
      depth.map((d) => Math.max(d, -1.5)),
      1,
    ),
  );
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
  /** Called when a chunk's mesh is built, so the snow on it can match the season from the start. */
  onBuild: ((c: Chunk) => void) | null = null;
  /** Lake surfaces, drawn as a child of the chunk that holds them. */
  waterMaterial: Material | null = null;
  /** Extra load for the scheduler demo: build each chunk's geometry this many
   * more times and throw the copies away. Real work, same result. */
  extraBuilds = 0;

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
          const c: Chunk = {
            cx: cx + i,
            cz: cz + j,
            key,
            mesh: null,
            propsPlaced: false,
            landmarksPlaced: false,
            snow: 0,
          };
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
    this.queue = this.queue.filter(
      (c) => this.chunks.get(c.key) === c && !c.mesh,
    );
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
      for (const child of [...c.mesh.children]) {
        const wm = child as Mesh;
        wm.geometry.dispose();
        wm.dispatchEvent({ type: "dispose" });
        c.mesh.remove(wm);
      }
      // The renderer keeps per-object state (uniform buffers, bindings) for
      // every pass that drew this mesh until the object itself says it is
      // disposed. Without this the GPU buffer count grows with every chunk.
      c.mesh.dispatchEvent({ type: "dispose" });
      c.mesh = null;
    }
    this.onDrop?.(c);
    this.dropped++;
  }

  get pending(): number {
    return this.queue.length;
  }

  /** Built chunks that hold some lake. */
  get lakesInView(): number {
    let n = 0;
    for (const c of this.chunks.values())
      if (c.mesh && c.mesh.children.length > 0) n++;
    return n;
  }

  /** Builds queued chunks, nearest first, until `count` are built or `maxMs` has passed. Returns how many. */
  build(count: number, maxMs = Infinity): number {
    const t0 = performance.now();
    let done = 0;
    while (done < count && this.queue.length > 0) {
      const c = this.queue.shift()!;
      if (this.chunks.get(c.key) !== c || c.mesh) continue;
      const g = buildChunkGeometry(this.world, c.cx, c.cz, this.segments);
      for (let k = 0; k < this.extraBuilds; k++) {
        const copy = buildChunkGeometry(this.world, c.cx, c.cz, this.segments);
        (copy.userData.water as BufferGeometry | null)?.dispose();
        copy.dispose();
      }
      const mesh = new Mesh(g, this.material);
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      const wg = g.userData.water as BufferGeometry | null;
      if (wg && this.waterMaterial) {
        const water = new Mesh(wg, this.waterMaterial);
        water.matrixAutoUpdate = false;
        water.renderOrder = 1;
        mesh.add(water);
      } else wg?.dispose();
      delete g.userData.water;
      c.mesh = mesh;
      this.onBuild?.(c);
      this.group.add(mesh);
      this.built++;
      done++;
      if (performance.now() - t0 > maxMs) break;
    }
    return done;
  }

  /** Whether the chunk under (x, z) has a mesh yet. */
  hasGround(x: number, z: number): boolean {
    return !!this.chunks.get(
      chunkKey(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE)),
    )?.mesh;
  }

  dispose(): void {
    for (const c of [...this.chunks.values()]) this.drop(c);
    this.queue = [];
  }
}
