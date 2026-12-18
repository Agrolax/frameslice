/**
 * The "seasons" job's work: it lays snow on the ground chunks and turns the
 * leaves, a little each run. Each run it picks the two chunks nearest the jeep
 * whose snow is furthest from what the season asks for, moves them one step
 * towards it and rewrites their per-vertex snow (flat ground first, steep
 * slopes and the road last). So a snowfall spreads out from the jeep over a
 * few seconds of frames, and a starved job leaves the ground as it was.
 * A chunk built while the season holds still starts at the season's level.
 *
 * The leaf colour, the frost on the grass and trees, and the snow on the jeep's
 * own chunk are uniforms the materials read; the job eases them too.
 */
import type { BufferAttribute } from "three/webgpu";
import { uniform } from "three/tsl";
import { CHUNK_SIZE, type Chunk } from "./chunks";
import { ROAD_HALF_WIDTH, hash2, type World } from "./terrain";

/** How far a chunk's snow moves in one visit. */
const STEP = 0.1;
/** Chunks rewritten per run. */
const PER_RUN = 2;

/** Leaves turned (0 green, 1 full autumn), read by the tree and bush materials. */
export const leafAutumn = uniform(0);
/** Snow on the grass and on top of the leaves, read by their materials. */
export const frost = uniform(0);

/** Smooth value noise, 0..1, about `cell` metres across. */
function noise(x: number, z: number, cell: number, seed: number): number {
  const fx = x / cell;
  const fz = z / cell;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx);
  const sz = tz * tz * (3 - 2 * tz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Snow at one ground point for a cover level L (pure, for tests). */
export function snowAt(
  world: World,
  x: number,
  z: number,
  normalY: number,
  level: number,
): number {
  if (level <= 0.001) return 0;
  const n =
    noise(x, z, 7, world.seed + 991) * 0.7 +
    noise(x, z, 2.3, world.seed + 992) * 0.3;
  // Low cover shows first as patches; full cover is white almost everywhere.
  let s = smoothstep(0, 1, level * 1.5 - n * 0.55 - 0.05);
  s *= smoothstep(0.6, 0.86, normalY);
  // Wheels and the road's camber keep the road darker.
  if (Math.abs(world.roadDistance(x, z)) < ROAD_HALF_WIDTH) s *= 0.45;
  return s;
}

export class SnowCover {
  /** Chunk rewrites done so far. */
  rewrites = 0;

  constructor(private readonly world: World) {}

  /** Whether any chunk's snow, or the leaves or frost, still differ from the season. */
  pending(chunks: Iterable<Chunk>, level: number, autumn: number): boolean {
    if (Math.abs(leafAutumn.value - autumn) > 0.005) return true;
    for (const c of chunks)
      if (c.mesh && Math.abs(c.snow - level) > 0.01) return true;
    return false;
  }

  /** One run of the job: a step for the nearest out-of-date chunks, and for the leaves. */
  run(
    chunks: Iterable<Chunk>,
    level: number,
    autumn: number,
    x: number,
    z: number,
    dt: number,
  ): void {
    leafAutumn.value += (autumn - leafAutumn.value) * Math.min(1, dt * 0.8);
    if (Math.abs(leafAutumn.value - autumn) < 0.005) leafAutumn.value = autumn;
    const todo: [number, Chunk][] = [];
    let here: Chunk | null = null;
    for (const c of chunks) {
      if (!c.mesh) continue;
      const cxm = (c.cx + 0.5) * CHUNK_SIZE;
      const czm = (c.cz + 0.5) * CHUNK_SIZE;
      if (
        Math.abs(x - cxm) <= CHUNK_SIZE / 2 &&
        Math.abs(z - czm) <= CHUNK_SIZE / 2
      )
        here = c;
      if (Math.abs(c.snow - level) > 0.01)
        todo.push([(x - cxm) ** 2 + (z - czm) ** 2, c]);
    }
    todo.sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < Math.min(PER_RUN, todo.length); i++)
      this.lay(todo[i]![1], level);
    // The grass and the trees follow the snow on the jeep's own chunk.
    if (here) frost.value = here.snow;
  }

  /** Warm-up: the whole neighbourhood at the season's state at once. */
  settle(
    chunks: Iterable<Chunk>,
    level: number,
    autumn: number,
    x: number,
    z: number,
  ): void {
    leafAutumn.value = autumn;
    for (const c of chunks) {
      if (!c.mesh) continue;
      c.snow = level;
      this.lay(c, level);
    }
    this.run(chunks, level, autumn, x, z, 0);
  }

  /**
   * A chunk that was just built gets the snow the season holds now, so land
   * coming into view far ahead is already white in winter. Only a change of
   * level (a snowfall, a thaw) spreads out from the jeep chunk by chunk.
   */
  born(c: Chunk, level: number): void {
    if (!c.mesh) return;
    c.snow = level;
    if (level > 0.001) this.write(c);
  }

  private lay(c: Chunk, level: number): void {
    const d = level - c.snow;
    c.snow = Math.abs(d) <= STEP ? level : c.snow + Math.sign(d) * STEP;
    this.write(c);
  }

  private write(c: Chunk): void {
    const g = c.mesh!.geometry;
    const pos = g.getAttribute("position") as BufferAttribute;
    const nor = g.getAttribute("normal") as BufferAttribute;
    const snow = g.getAttribute("snow") as BufferAttribute | undefined;
    if (!snow) return;
    const p = pos.array as Float32Array;
    const nr = nor.array as Float32Array;
    const out = snow.array as Float32Array;
    for (let k = 0; k < out.length; k++)
      out[k] = snowAt(
        this.world,
        p[k * 3]!,
        p[k * 3 + 2]!,
        nr[k * 3 + 1]!,
        c.snow,
      );
    snow.needsUpdate = true;
    this.rewrites++;
  }
}
