/**
 * Trees, bushes and rocks, placed per terrain tile by the "props" job once
 * that tile's ground exists. Each tile's props become one merged mesh.
 */
import {
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  Euler,
  Group,
  IcosahedronGeometry,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three/webgpu';
import { TILE, type Tile } from './terrain';
import { Merger, hash } from './merge';
import { fbm, groundAt, height, pathDist, SPOTS, type Colliders } from './world';

const TRUNK = new CylinderGeometry(0.13, 0.2, 1, 6);
const BLOB = new IcosahedronGeometry(1, 0);
const CONE = new ConeGeometry(1, 1, 7);
const ROCK = new DodecahedronGeometry(1, 0);

const LEAF = [0x6fae4a, 0x80bd55, 0x5f9e44, 0x93c75c, 0xa8c955];
const PINE = [0x4f8f52, 0x5c9c5a, 0x47854a];
const STONE = [0xb4aca2, 0xa49b91, 0xc2b9ad];

/** Places that stay clear of props, with a radius. */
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
  ...SPOTS.shells.map(s => ({ ...s, r: 3 })),
];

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
  readonly material = new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 });
  private readonly queue: Tile[] = [];
  count = 0;

  constructor(private readonly colliders: Colliders) {
    this.group.name = 'props';
  }

  /** Called when a ground tile is ready. */
  enqueue(t: Tile): void {
    this.queue.push(t);
  }

  hasWork(): boolean {
    return this.queue.length > 0;
  }

  buildNext(extra = false): void {
    const t = extra ? this.queue[0] : this.queue.shift();
    if (!t) return;
    const merger = new Merger();
    const circles: { x: number; z: number; r: number }[] = [];
    const step = 3.1;
    for (let a = 0; a < TILE; a += step)
      for (let b = 0; b < TILE; b += step) {
        const x = t.x0 + a + (hash(t.x0 + a, t.z0 + b) - 0.5) * step * 0.9;
        const z = t.z0 + b + (hash(t.x0 + a, t.z0 + b, 1) - 0.5) * step * 0.9;
        if (!clear(x, z)) continue;
        const h = height(x, z);
        if (h < 0.4) continue;
        const g = groundAt(x, z, h);
        const r = hash(x, z, 2);
        const pd = pathDist(x, z);
        if (g === 'grass' && pd > 2.6) {
          const forest = fbm(x * 0.045 + 11, z * 0.045 - 4);
          if (forest > 0.5 && r < 0.75) {
            this.tree(merger, x, h, z, hash(x, z, 3));
            circles.push({ x, z, r: 0.55 });
          } else if (r < 0.06) {
            this.bush(merger, x, h, z, hash(x, z, 4));
          } else if (r > 0.97) {
            this.rock(merger, x, h, z, hash(x, z, 5), 0.45);
            circles.push({ x, z, r: 0.5 });
          }
        } else if (g === 'rock' && r < 0.35) {
          this.rock(merger, x, h, z, hash(x, z, 5), 0.9);
          circles.push({ x, z, r: 0.9 });
        } else if (g === 'sand' && r < 0.04 && h > 0.2) {
          this.rock(merger, x, h, z, hash(x, z, 6), 0.55);
          circles.push({ x, z, r: 0.55 });
        }
      }
    if (extra) {
      if (!merger.empty) merger.build().dispose();
      return;
    }
    for (const c of circles) this.colliders.add(c);
    if (merger.empty) return;
    const mesh = new Mesh(merger.build(), this.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = `props ${t.i},${t.j}`;
    this.group.add(mesh);
    this.count++;
  }

  private tree(g: Merger, x: number, y: number, z: number, r: number): void {
    const size = 0.85 + r * 0.6;
    const ry = r * 6.28;
    if (r > 0.7) {
      // A round pine: two stacked cones.
      g.add(TRUNK, place(x, y + 0.45 * size, z, size, 0.9 * size, size, ry), 0x8a6142);
      const c = pick(PINE, r * 7);
      g.add(CONE, place(x, y + 1.5 * size, z, 1.15 * size, 1.6 * size, 1.15 * size, ry), c, 0.25);
      g.add(CONE, place(x, y + 2.35 * size, z, 0.8 * size, 1.3 * size, 0.8 * size, ry + 0.5), c, 0.2);
    } else {
      // A puffy broadleaf: a trunk and two or three blobs.
      g.add(TRUNK, place(x, y + 0.6 * size, z, size, 1.2 * size, size, ry), 0x8a6142);
      const c = pick(LEAF, r * 11);
      g.add(BLOB, place(x, y + 1.75 * size, z, 1.05 * size, 0.95 * size, 1.05 * size, ry), c, 0.3);
      g.add(BLOB, place(x + 0.45 * size, y + 2.25 * size, z - 0.2 * size, 0.7 * size, 0.62 * size, 0.7 * size, ry + 1), c, 0.25);
      if (r < 0.35) g.add(BLOB, place(x - 0.5 * size, y + 1.55 * size, z + 0.3 * size, 0.6 * size, 0.55 * size, 0.6 * size, ry + 2), c, 0.3);
    }
  }

  private bush(g: Merger, x: number, y: number, z: number, r: number): void {
    const c = pick(LEAF, r * 5);
    g.add(BLOB, place(x, y + 0.25, z, 0.55, 0.42, 0.55, r * 6), c, 0.3);
    g.add(BLOB, place(x + 0.35, y + 0.2, z + 0.15, 0.38, 0.32, 0.38, r * 3), c, 0.3);
  }

  private rock(g: Merger, x: number, y: number, z: number, r: number, size: number): void {
    const k = size * (0.7 + r * 0.6);
    g.add(ROCK, place(x, y + 0.15 * k, z, k, k * 0.62, k * 0.85, r * 6, r * 0.4), pick(STONE, r * 9), 0.25);
  }
}
