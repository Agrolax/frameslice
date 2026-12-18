/**
 * The ground, built one 20 m tile at a time by a job, the nearest tiles
 * first. Smooth hills (one shared vertex grid per tile with normals from the
 * height field, so tiles meet without seams) painted with Bruno Simon's
 * ground colours and shaded with his floor material (folio-2025 Floor.js,
 * MIT, via the main app's port; see THIRD_PARTY_NOTICES.md): the ground under
 * the grass field sits in his shade colour, which is what makes the blades
 * read as a lawn. A `grass` vertex attribute says where grass grows.
 */
import { BufferAttribute, BufferGeometry, Color, Float32BufferAttribute, Group, Mesh, type Material } from 'three/webgpu';
import { anyPathDist, fbm, groundFrom, height, inForest, noise, type Ground } from './world';

export const TILE = 20;
const SEG = 32;

export interface Tile {
  i: number;
  j: number;
  x0: number;
  z0: number;
  mesh: Mesh | null;
}

/** A square area of tiles: the island, or the forest. */
export interface Region {
  name: string;
  cx: number;
  cz: number;
  /** Half width in metres. */
  span: number;
  /** Tiles are built nearest to this first. */
  start: { x: number; z: number };
}

export class Terrain {
  readonly group = new Group();
  readonly tiles: Tile[] = [];
  private queue: Tile[] = [];
  /** Called with each finished tile (props wait for their tile). */
  onBuilt: ((t: Tile) => void) | null = null;

  constructor(
    readonly region: Region,
    private readonly material: Material,
  ) {
    this.group.name = `ground: ${region.name}`;
    const n = (2 * region.span) / TILE;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const x0 = region.cx - region.span + i * TILE;
        const z0 = region.cz - region.span + j * TILE;
        // Skip tiles that are deep sea everywhere.
        let max = -Infinity;
        for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) max = Math.max(max, height(x0 + (a * TILE) / 4, z0 + (b * TILE) / 4));
        if (max < -3.2) continue;
        this.tiles.push({ i, j, x0, z0, mesh: null });
      }
    const s = region.start;
    this.queue = [...this.tiles].sort((a, b) => d2(a, s) - d2(b, s));
  }

  get pending(): number {
    return this.queue.length;
  }

  hasWork(): boolean {
    return this.queue.length > 0;
  }

  /** Builds the next tile. With extra=true (load test) the mesh is built and thrown away. */
  buildNext(extra = false): void {
    const t = extra ? this.queue[0] : this.queue.shift();
    if (!t) return;
    const geo = buildTileGeometry(t.x0, t.z0);
    if (extra) {
      geo.dispose();
      return;
    }
    const mesh = new Mesh(geo, this.material);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.name = `tile ${t.i},${t.j}`;
    t.mesh = mesh;
    this.group.add(mesh);
    this.onBuilt?.(t);
  }
}

function d2(t: Tile, p: { x: number; z: number }): number {
  return (t.x0 + TILE / 2 - p.x) ** 2 + (t.z0 + TILE / 2 - p.z) ** 2;
}

// Bruno's ground colours (folio-2025 Terrain.js and the main app's chunks.ts),
// a little varied so big lawns do not look flat.
const C = (hex: number) => new Color(hex);
const GRASS = C(0xb8b62e);
const GRASS_COOL = C(0x93a83a);
const GRASS_WARM = C(0xd2c24a);
const MOSS = C(0x7f9a34);
const MOSS_DEEP = C(0x5f7d33);
const DIRT = C(0xe8b071);
const DIRT_DARK = C(0xcf9460);
const SAND = C(0xf3d9a2);
const SAND_WET = C(0xe0c189);
const ROCK = C(0xa1978c);
const ROCK_DARK = C(0x7c736a);
const SHALLOW = C(0x5bc2b9);
const DEEP = C(0x13375f);

function paint(x: number, z: number, h: number, g: Ground, out: Color): number {
  const n1 = noise(x * 0.09, z * 0.09);
  const n2 = noise(x * 0.031 + 9, z * 0.031 - 3);
  const fine = (noise(x * 0.9, z * 0.9) - 0.5) * 0.05;
  let grass = 0;
  switch (g) {
    case 'grass':
      if (inForest(x)) {
        out.copy(MOSS).lerp(MOSS_DEEP, clamp01(n1 * 1.3 - 0.2)).lerp(GRASS, clamp01((n2 - 0.55) * 2.5));
      } else {
        out.copy(GRASS).lerp(GRASS_COOL, clamp01(n1 * 1.5 - 0.45)).lerp(GRASS_WARM, clamp01((n2 - 0.55) * 3));
      }
      grass = 1;
      break;
    case 'path': {
      const edge = clamp01((anyPathDist(x, z) - 0.6) / 0.8);
      out.copy(DIRT).lerp(DIRT_DARK, n1 * 0.5).lerp(inForest(x) ? MOSS : GRASS, edge * 0.45);
      break;
    }
    case 'sand':
      out.copy(SAND).lerp(SAND_WET, clamp01(1 - h * 1.6));
      break;
    case 'rock':
      out.copy(ROCK).lerp(ROCK_DARK, clamp01(fbm(x * 0.2, z * 0.2) * 1.6 - 0.4));
      if (inForest(x)) out.lerp(MOSS_DEEP, 0.25 * n1);
      break;
    case 'seabed': {
      // His lake floor: dirt at the shore, turquoise, then deep blue by depth.
      const b = clamp01(-h / 3.6);
      if (b < 0.3) out.copy(SAND_WET).lerp(SHALLOW, b / 0.3);
      else out.copy(SHALLOW).lerp(DEEP, (b - 0.3) / 0.7);
      break;
    }
  }
  out.r += fine;
  out.g += fine;
  out.b += fine;
  return grass;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

export function buildTileGeometry(x0: number, z0: number): BufferGeometry {
  const step = TILE / SEG;
  // Heights with one extra ring, for normals and slopes at the tile edge.
  const W = SEG + 3;
  const hs = new Float32Array(W * W);
  for (let b = 0; b < W; b++) for (let a = 0; a < W; a++) hs[b * W + a] = height(x0 + (a - 1) * step, z0 + (b - 1) * step);
  const H = (a: number, b: number) => hs[(b + 1) * W + (a + 1)]!;
  const V = SEG + 1;
  const pos = new Float32Array(V * V * 3);
  const nor = new Float32Array(V * V * 3);
  const col = new Float32Array(V * V * 3);
  const grs = new Float32Array(V * V);
  const c = new Color();
  for (let b = 0; b <= SEG; b++)
    for (let a = 0; a <= SEG; a++) {
      const k = b * V + a;
      const x = x0 + a * step;
      const z = z0 + b * step;
      const h = H(a, b);
      const gx = (H(a + 1, b) - H(a - 1, b)) / (2 * step);
      const gz = (H(a, b + 1) - H(a, b - 1)) / (2 * step);
      const len = Math.hypot(gx, 1, gz);
      pos.set([x, h, z], k * 3);
      nor.set([-gx / len, 1 / len, -gz / len], k * 3);
      const g = groundFrom(x, z, h, Math.hypot(gx, gz));
      grs[k] = paint(x, z, h, g, c);
      col.set([c.r, c.g, c.b], k * 3);
    }
  const idx = new Uint16Array(SEG * SEG * 6);
  let p = 0;
  for (let b = 0; b < SEG; b++)
    for (let a = 0; a < SEG; a++) {
      const i0 = b * V + a;
      const i1 = i0 + 1;
      const i2 = i0 + V;
      const i3 = i2 + 1;
      idx.set([i0, i2, i1, i1, i2, i3], p);
      p += 6;
    }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  g.setAttribute('grass', new Float32BufferAttribute(grs, 1));
  g.setIndex(new BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  return g;
}
