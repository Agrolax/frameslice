/**
 * Trees, bushes, flowers and rocks, placed per ground tile by a job once that
 * tile exists. The trees, bushes and flowers are Bruno Simon's from
 * folio-2025 (MIT, see THIRD_PARTY_NOTICES.md), through the main app's port
 * in scene/foliage.ts: his oak, cherry and birch trunks with their leaf balls
 * of camera-facing planes, his bushes and flowers, his wind and his
 * see-through hole around the player. Here they are sized for Pip (a tree
 * is about 4 to 6 m tall) and placed by our own rules. Rocks stay ours.
 */
import { BufferGeometry, Euler, Group, IcosahedronGeometry, Matrix4, Mesh, Quaternion, Vector3, type Material } from 'three/webgpu';
import { FOLIO_TREES } from '../scene/folio-data';
import type { FolioFoliage, InstancePool, TreeKind } from '../scene/foliage';
import { TILE, type Tile } from './terrain';
import { Merger, hash } from './merge';
import { fbm, groundAt, height, inForest, inPass, anyPathDist, PASS, ROAD_HALF, roadNear, SPOTS, WOOD, woodRim, noise, type Colliders } from './world';

/**
 * A boulder: a once-subdivided icosahedron, each corner pushed in or out by a
 * hash and the top a little flattened, with flat faces. Same recipe as the
 * main scene's rocks. Corners that share a spot move together, so no cracks.
 */
export function rockGeometry(seed: number): BufferGeometry {
  const g = new IcosahedronGeometry(1, 1);
  const a = g.getAttribute('position');
  const v = new Vector3();
  for (let i = 0; i < a.count; i++) {
    v.fromBufferAttribute(a, i);
    const k = 0.74 + 0.46 * hash(Math.round(v.x * 100), Math.round(v.z * 100) + Math.round(v.y * 37), seed);
    const top = v.y > 0.3 ? 0.82 : 1;
    a.setXYZ(i, v.x * k, v.y * k * top, v.z * k);
  }
  g.computeVertexNormals();
  return g;
}
const ROCKS = [rockGeometry(1), rockGeometry(2), rockGeometry(3), rockGeometry(4)];
const STONE = [0xb4aca2, 0xa49b91, 0xc2b9ad];
const MOSSY = [0x9a9a7c, 0x8e9078, 0xa8a48e];

/** Places that stay clear of trees, with a radius. */
const CLEAR: { x: number; z: number; r: number }[] = [
  { ...SPOTS.spawn, r: 7 },
  { ...SPOTS.lighthouse, r: 10 },
  { ...SPOTS.lumen, r: 5 },
  { ...SPOTS.dock, r: 9 },
  { ...SPOTS.kettle, r: 5 },
  { ...SPOTS.garden, r: 10 },
  { ...SPOTS.pond, r: 10 },
  { ...SPOTS.tock, r: 6 },
  { ...SPOTS.ruins, r: 11 },
  { ...SPOTS.can, r: 4 },
  { ...SPOTS.jeep, r: 7 },
  ...SPOTS.shells.map(s => ({ ...s, r: 3 })),
  ...SPOTS.chests.map(c => ({ ...c, r: 3 })),
  { x: -14, z: 22, r: 3 },
  { x: 30, z: -18, r: 3 },
  { ...WOOD.entry, r: 6 },
  { ...WOOD.gate, r: 4 },
  { ...WOOD.shrine, r: 6 },
  { x: WOOD.beams.x + 4.5, z: WOOD.beams.z + 1.5, r: 7.5 },
  { x: WOOD.blocks.x + 3.75, z: WOOD.blocks.z + 3, r: 6.5 },
  ...WOOD.chests.map(c => ({ ...c, r: 3 })),
  ...WOOD.goons.map(g => ({ ...g, r: 4.5 })),
  ...PASS.bombards.map(b => ({ ...b, r: 4 })),
  { ...PASS.depot, r: 12 },
];

const rp = { d: 0, s: 0, x: 0, z: 0, tx: 0, tz: 1 };

function clear(x: number, z: number): boolean {
  for (const c of CLEAR) if ((x - c.x) ** 2 + (z - c.z) ** 2 < c.r * c.r) return false;
  return true;
}

const m = new Matrix4();
const q = new Quaternion();
const e = new Euler();
const s = new Vector3();
const p = new Vector3();

function place(x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0, rx = 0): Matrix4 {
  return m.compose(p.set(x, y, z), q.setFromEuler(e.set(rx, ry, 0)), s.set(sx, sy, sz));
}

function pick<T>(list: T[], r: number): T {
  return list[Math.floor(r * list.length) % list.length]!;
}

export class Props {
  readonly group = new Group();
  private readonly queue: Tile[] = [];
  trees = 0;
  bushes = 0;
  flowers = 0;
  /** Trees left out because a pool was full. */
  overflow = 0;
  count = 0;

  constructor(
    private readonly colliders: Colliders,
    readonly foliage: FolioFoliage,
    private readonly rockMaterial: Material,
  ) {
    this.group.name = 'props';
  }

  /** Called when a ground tile is ready. */
  enqueue(t: Tile): void {
    this.queue.push(t);
  }

  hasWork(): boolean {
    return this.queue.length > 0;
  }

  get pending(): number {
    return this.queue.length;
  }

  buildNext(extra = false): void {
    const t = extra ? this.queue[0] : this.queue.shift();
    if (!t) return;
    if (extra) {
      // Load test: the same placement maths, thrown away.
      let sink = 0;
      for (let a = 0; a < TILE; a += 1.5) for (let b = 0; b < TILE; b += 1.5) sink += groundAt(t.x0 + a, t.z0 + b).length;
      if (sink < 0) console.log(sink);
      return;
    }
    const rocks = new Merger();
    const forest = inForest(t.x0);
    const pass = inPass(t.x0);
    const step = forest ? 2.6 : pass ? 3.4 : 3.2;
    for (let a = 0; a < TILE; a += step)
      for (let b = 0; b < TILE; b += step) {
        const x = t.x0 + a + (hash(t.x0 + a, t.z0 + b) - 0.5) * step * 0.9;
        const z = t.z0 + b + (hash(t.x0 + a, t.z0 + b, 1) - 0.5) * step * 0.9;
        if (forest) this.forestSpot(rocks, x, z);
        else if (pass) this.passSpot(rocks, x, z);
        else this.islandSpot(rocks, x, z);
      }
    if (rocks.empty) return;
    const mesh = new Mesh(rocks.build(), this.rockMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.name = `rocks ${t.i},${t.j}`;
    this.group.add(mesh);
    this.count++;
  }

  private islandSpot(rocks: Merger, x: number, z: number): void {
    const h = height(x, z);
    if (h < 0.4) return;
    const g = groundAt(x, z, h);
    const r = hash(x, z, 2);
    const pd = anyPathDist(x, z);
    if (g === 'grass' && pd > 2.4) {
      if (!clear(x, z)) {
        if (r < 0.25) this.flower(x, h, z, hash(x, z, 8));
        return;
      }
      const wood = fbm(x * 0.045 + 11, z * 0.045 - 4);
      if (wood > 0.52 && r < 0.62) {
        // Cherry trees grow in their own groves, birches here and there.
        const grove = noise(x * 0.05 - 7, z * 0.05 + 2);
        const kind: TreeKind = grove > 0.66 ? 'cherry' : hash(x, z, 9) > 0.9 ? 'birch' : 'oak';
        this.tree(kind, x, z, 0.55 + hash(x, z, 3) * 0.3, hash(x, z, 4) * Math.PI * 2);
      } else if (wood > 0.44 && r < 0.3) {
        this.bush(x, h, z, hash(x, z, 4));
      } else if (r < 0.05) {
        this.bush(x, h, z, hash(x, z, 4));
      } else if (r > 0.97) {
        this.rock(rocks, x, h, z, hash(x, z, 5), 0.45, STONE);
      } else if (r > 0.55 && r < 0.75) {
        this.flower(x, h, z, hash(x, z, 8));
        if (r < 0.62) this.flower(x + 0.7, height(x + 0.7, z + 0.4), z + 0.4, hash(x, z, 18));
      }
    } else if (g === 'rock' && r < 0.35 && clear(x, z)) {
      this.rock(rocks, x, h, z, hash(x, z, 5), 0.9, STONE);
    } else if (g === 'sand' && r < 0.03 && h > 0.2 && clear(x, z)) {
      this.rock(rocks, x, h, z, hash(x, z, 6), 0.55, STONE);
    }
  }

  private forestSpot(rocks: Merger, x: number, z: number): void {
    const h = height(x, z);
    const rim = woodRim(x, z);
    const r = hash(x, z, 2);
    const pd = anyPathDist(x, z);
    if (rim > 48) return;
    if (!clear(x, z)) {
      if (r < 0.35 && rim < 24) this.flower(x, h, z, hash(x, z, 8));
      return;
    }
    if (rim > 22.5) {
      // The wall of the bowl: packed trees, a few boulders.
      if (r < 0.82) {
        const kind: TreeKind = hash(x, z, 9) > 0.82 ? 'birch' : hash(x, z, 10) > 0.9 ? 'cherry' : 'oak';
        this.tree(kind, x, z, 0.75 + hash(x, z, 3) * 0.45, hash(x, z, 4) * Math.PI * 2);
      } else if (r < 0.92) this.rock(rocks, x, h, z, hash(x, z, 5), 1.1, MOSSY);
      return;
    }
    if (pd < 2.2) return;
    // Inside the bowl: clumps of trees to hide behind, bushes and flowers.
    const clump = fbm((x - 1000) * 0.09 + 5, z * 0.09 - 2);
    if (clump > 0.56 && r < 0.55) {
      const kind: TreeKind = hash(x, z, 9) > 0.8 ? 'birch' : 'oak';
      this.tree(kind, x, z, 0.6 + hash(x, z, 3) * 0.3, hash(x, z, 4) * Math.PI * 2);
    } else if (r < 0.22) this.bush(x, h, z, hash(x, z, 4));
    else if (r < 0.26) this.rock(rocks, x, h, z, hash(x, z, 5), 0.6, MOSSY);
    else if (r > 0.6) {
      this.flower(x, h, z, hash(x, z, 8));
      if (r > 0.8) this.flower(x - 0.6, height(x - 0.6, z + 0.5), z + 0.5, hash(x, z, 19));
    }
  }

  /** Ember Pass: boulders on the canyon walls, scrub and a few trees on the high ground, nothing on the road. */
  private passSpot(rocks: Merger, x: number, z: number): void {
    const h = height(x, z);
    const d = roadNear(x, z, rp).d;
    if (d < ROAD_HALF + 1.2 || h < -6 || !clear(x, z)) return;
    const g = groundAt(x, z, h);
    const r = hash(x, z, 2);
    if (g === 'rock') {
      if (r < 0.3) this.rock(rocks, x, h, z, hash(x, z, 5), 0.7 + hash(x, z, 6) * 0.8, STONE);
    } else if (g === 'grass') {
      if (d > 14 && r < 0.14) this.tree(hash(x, z, 9) > 0.85 ? 'birch' : 'oak', x, z, 0.6 + hash(x, z, 3) * 0.35, hash(x, z, 4) * Math.PI * 2);
      else if (r < 0.24) this.bush(x, h, z, hash(x, z, 4));
      else if (r > 0.9) this.flower(x, h, z, hash(x, z, 8));
    }
  }

  /** One of Bruno's trees: his trunk mesh and its leaf balls, as he places them. */
  private tree(kind: TreeKind, x: number, z: number, scale: number, yaw: number): void {
    const f = this.foliage;
    const y = height(x, z) - 0.15;
    const leaves = FOLIO_TREES[kind].leaves;
    // Check room first so a tree never shows without its leaves.
    if (f.trunks[kind].used >= f.trunks[kind].capacity || f.leaves[kind].used + leaves.length > f.leaves[kind].capacity) {
      this.overflow++;
      return;
    }
    f.trunks[kind].set(slot(f.trunks[kind]), x, y, z, scale, yaw, y);
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    let i = 0;
    for (const [lx, ly, lz, ls] of leaves) {
      const wx = x + (lx * c + lz * sn) * scale;
      const wz = z + (lz * c - lx * sn) * scale;
      const roll = hash(x + i, z, 911) * Math.PI * 2;
      f.leaves[kind].set(slot(f.leaves[kind]), wx, y + ly * scale, wz, ls * scale, roll, y);
      i++;
    }
    this.colliders.add({ x, z, r: 0.42 * scale + 0.1 });
    this.trees++;
  }

  private bush(x: number, y: number, z: number, r: number): void {
    const pool = this.foliage.leaves.bush;
    const scale = 0.5 + r * 0.25;
    const at = slot(pool);
    if (at < 0) return;
    pool.set(at, x, y + 0.35 * scale, z, scale, r * Math.PI * 2, y);
    if (r > 0.6) {
      const b = slot(pool);
      if (b >= 0) pool.set(b, x + 0.6, height(x + 0.6, z - 0.3) + 0.3 * scale, z - 0.3, scale * 0.7, r * 9, y);
    }
    this.bushes++;
  }

  private flower(x: number, y: number, z: number, r: number): void {
    const pool = this.foliage.flowers;
    const at = slot(pool);
    if (at < 0) return;
    pool.set(at, x, y + 0.2, z, 0.45 + 0.3 * r, r * Math.PI * 2, y);
    this.flowers++;
  }

  private rock(g: Merger, x: number, y: number, z: number, r: number, size: number, colors: number[]): void {
    const k = size * (0.7 + r * 0.6);
    g.add(pick(ROCKS, r * 13), place(x, y + 0.12 * k, z, k, k * 0.7, k * 0.88, r * 6, r * 0.25), pick(colors, r * 9), 0.3);
    this.colliders.add({ x, z, r: k * 0.85 });
  }
}

function slot(pool: InstancePool): number {
  return pool.alloc();
}
