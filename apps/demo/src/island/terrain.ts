/**
 * The island ground, built one 20 m tile at a time by the "tiles" job, the
 * nearest tiles first. Low-poly: every triangle has one flat colour.
 */
import { BufferGeometry, Color, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial } from 'three/webgpu';
import { groundAt, height, noise, SPOTS, type Ground } from './world';

export const TILE = 20;
const SEG = 16;
const SPAN = 80; // tiles cover -SPAN..SPAN on both axes

const BASE: Record<Ground, Color> = {
  sand: new Color(0xead7a4),
  grass: new Color(0x8cc45a),
  path: new Color(0xc9a06a),
  rock: new Color(0xa49b91),
  seabed: new Color(0xd9c999),
};
const GRASS_DARK = new Color(0x6ea845);
const GRASS_WARM = new Color(0xb5d06a);

export interface Tile {
  i: number;
  j: number;
  x0: number;
  z0: number;
  mesh: Mesh | null;
}

export class Terrain {
  readonly group = new Group();
  readonly material = new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95, metalness: 0 });
  readonly tiles: Tile[] = [];
  private readonly queue: Tile[] = [];
  /** Called with each finished tile (props wait for their tile). */
  onBuilt: ((t: Tile) => void) | null = null;

  constructor() {
    this.group.name = 'terrain';
    for (let i = 0; i < (2 * SPAN) / TILE; i++)
      for (let j = 0; j < (2 * SPAN) / TILE; j++) {
        const x0 = -SPAN + i * TILE;
        const z0 = -SPAN + j * TILE;
        // Skip tiles that are deep sea everywhere.
        let max = -Infinity;
        for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) max = Math.max(max, height(x0 + (a * TILE) / 4, z0 + (b * TILE) / 4));
        if (max < -2.8) continue;
        this.tiles.push({ i, j, x0, z0, mesh: null });
      }
    const s = SPOTS.spawn;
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
    mesh.name = `tile ${t.i},${t.j}`;
    t.mesh = mesh;
    this.group.add(mesh);
    this.onBuilt?.(t);
  }
}

function d2(t: Tile, p: { x: number; z: number }): number {
  return (t.x0 + TILE / 2 - p.x) ** 2 + (t.z0 + TILE / 2 - p.z) ** 2;
}

const tmp = new Color();

function faceColor(x: number, z: number, h: number, out: Color): Color {
  const g = groundAt(x, z, h);
  out.copy(BASE[g]);
  if (g === 'grass') {
    const n = noise(x * 0.08, z * 0.08);
    out.lerp(GRASS_DARK, smoothClamp(n * 1.4 - 0.3)).lerp(GRASS_WARM, smoothClamp((noise(x * 0.03 + 9, z * 0.03) - 0.55) * 3));
  } else if (g === 'seabed') {
    out.lerp(tmp.set(0x6fb2b0), Math.min(1, -h / 3));
  }
  // Small per-face jitter keeps big flat areas from looking plastic.
  const j = (noise(x * 1.7, z * 1.7) - 0.5) * 0.06;
  out.r += j;
  out.g += j;
  out.b += j;
  return out;
}

function smoothClamp(v: number): number {
  return Math.min(1, Math.max(0, v));
}

export function buildTileGeometry(x0: number, z0: number): BufferGeometry {
  const step = TILE / SEG;
  const hs = new Float32Array((SEG + 1) * (SEG + 1));
  for (let b = 0; b <= SEG; b++) for (let a = 0; a <= SEG; a++) hs[b * (SEG + 1) + a] = height(x0 + a * step, z0 + b * step);
  const pos = new Float32Array(SEG * SEG * 6 * 3);
  const col = new Float32Array(SEG * SEG * 6 * 3);
  const c = new Color();
  let p = 0;
  const put = (a: number, b: number) => {
    pos[p] = x0 + a * step;
    pos[p + 1] = hs[b * (SEG + 1) + a]!;
    pos[p + 2] = z0 + b * step;
    p += 3;
  };
  for (let b = 0; b < SEG; b++)
    for (let a = 0; a < SEG; a++) {
      // Alternate the diagonal so the facets do not line up in stripes.
      const flip = (a + b) % 2 === 0;
      const tris = flip
        ? [[a, b, a, b + 1, a + 1, b], [a + 1, b, a, b + 1, a + 1, b + 1]]
        : [[a, b, a, b + 1, a + 1, b + 1], [a, b, a + 1, b + 1, a + 1, b]];
      for (const t of tris) {
        const start = p;
        put(t[0]!, t[1]!);
        put(t[2]!, t[3]!);
        put(t[4]!, t[5]!);
        const cx = (pos[start]! + pos[start + 3]! + pos[start + 6]!) / 3;
        const cy = (pos[start + 1]! + pos[start + 4]! + pos[start + 7]!) / 3;
        const cz = (pos[start + 2]! + pos[start + 5]! + pos[start + 8]!) / 3;
        faceColor(cx, cz, cy, c);
        for (let k = 0; k < 3; k++) col.set([c.r, c.g, c.b], start + k * 3);
      }
    }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}
