/**
 * The world's shape as plain functions of (x, z): ground height, the winding
 * dirt road, ground colour and where props may grow. No Three.js here, so the
 * terrain chunks, the props, the grass, the jeep's physics and the unit tests
 * all read the same numbers.
 *
 * Coordinates: metres, y up. The road runs along +z forever, weaving in x.
 */

// ---------------------------------------------------------------- noise

/** Small seeded PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer hash of two ints and a seed, as a float in [0, 1). */
export function hash2(x: number, z: number, seed = 0): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;
const GRAD = [
  [1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1],
] as const;

/** 2D simplex noise (Gustavson's public-domain algorithm), seeded. Range about [-1, 1]. */
export class Simplex2 {
  private readonly perm = new Uint8Array(512);
  constructor(seed: number) {
    const r = rng(seed);
    const p = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [p[i], p[j]] = [p[j]!, p[i]!];
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255]!;
  }

  noise(xin: number, yin: number): number {
    const perm = this.perm;
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const x0 = xin - (i - t);
    const y0 = yin - (j - t);
    const i1 = x0 > y0 ? 1 : 0;
    const j1 = x0 > y0 ? 0 : 1;
    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;
    const ii = i & 255;
    const jj = j & 255;
    let n = 0;
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) {
      const g = GRAD[perm[ii + perm[jj]!]! & 7]!;
      t0 *= t0;
      n += t0 * t0 * (g[0] * x0 + g[1] * y0);
    }
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) {
      const g = GRAD[perm[ii + i1 + perm[jj + j1]!]! & 7]!;
      t1 *= t1;
      n += t1 * t1 * (g[0] * x1 + g[1] * y1);
    }
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 > 0) {
      const g = GRAD[perm[ii + 1 + perm[jj + 1]!]! & 7]!;
      t2 *= t2;
      n += t2 * t2 * (g[0] * x2 + g[1] * y2);
    }
    return 70 * n;
  }

  /** Fractal sum of `octaves` layers, each at double frequency and `gain` amplitude. Roughly [-1, 1]. */
  fbm(x: number, y: number, octaves: number, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let f = 1;
    for (let o = 0; o < octaves; o++) {
      sum += amp * this.noise(x * f, y * f);
      norm += amp;
      amp *= gain;
      f *= 2;
    }
    return sum / norm;
  }
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------- the world

/** Half width of the packed-dirt road, and where the verge blends back into the hills. */
export const ROAD_HALF_WIDTH = 3.2;
export const ROAD_BLEND = 11;

export type Ground = 'grass' | 'dry' | 'dirt' | 'rock' | 'water';

/** A round lake: centre, shore radius, surface height and depth at the centre. */
export interface Lake {
  x: number;
  z: number;
  r: number;
  level: number;
  depth: number;
}

/** One lake may sit in each LAKE_CELL x LAKE_CELL square of the world. */
export const LAKE_CELL = 240;
/** The basin blends back into the hills by this many radii from the centre. */
const LAKE_REACH = 1.8;

/**
 * One seeded world. Everything is a pure function of the seed and (x, z),
 * so chunks built in any order, at any time, line up exactly.
 */
export class World {
  readonly seed: number;
  private readonly n1: Simplex2;
  private readonly n2: Simplex2;
  private readonly n3: Simplex2;

  private readonly lakes = new Map<number, Lake | null>();

  constructor(seed = 1337) {
    this.seed = seed;
    this.n1 = new Simplex2(seed);
    this.n2 = new Simplex2(seed + 101);
    this.n3 = new Simplex2(seed + 202);
  }

  /** x of the road's centre line at depth z. Two slow sines and a little noise: it weaves but never loops. */
  roadX(z: number): number {
    return 46 * Math.sin(z / 230) + 21 * Math.sin(z / 97 + 1.3) + 9 * this.n3.noise(z / 160, 7.7);
  }

  /** Heading of the road at z, as d(roadX)/dz. */
  roadSlope(z: number): number {
    return (this.roadX(z + 1) - this.roadX(z - 1)) / 2;
  }

  /** Rolling hills before the road is cut in. */
  hills(x: number, z: number): number {
    // Domain warp so ridges bend instead of lining up on the noise grid.
    const wx = x + 30 * this.n2.noise(x / 600, z / 600);
    const wz = z + 30 * this.n2.noise(x / 600 + 31.4, z / 600 - 12.1);
    const rolling = this.n1.fbm(wx / 380, wz / 380, 4, 0.45) * 30;
    // Mid-size rounded hills, the ones the road climbs over and the eye reads as "hilly".
    const knolls = this.n3.fbm(wx / 140 + 7.7, wz / 140 - 2.3, 2, 0.4) * 11;
    // Bigger ridges only in some regions, so there are open valleys too.
    const region = smooth(-0.1, 0.45, this.n2.noise(wx / 1500, wz / 1500));
    const r = 1 - Math.abs(this.n1.noise(wx / 900 + 17.2, wz / 900 - 3.9));
    const ridges = r * r * 40 * region;
    const bumps = this.n3.noise(x / 35, z / 35) * 0.5;
    return rolling + knolls + ridges + bumps - 8;
  }

  /** Road bed height at depth z: the hills along the centre line, smoothed so the road rolls gently. */
  roadHeight(z: number): number {
    let sum = 0;
    for (let k = -2; k <= 2; k++) {
      const zz = z + k * 15;
      sum += this.hills(this.roadX(zz), zz);
    }
    return sum / 5;
  }

  /** Signed distance from the road's centre line (approximate: measured along x, corrected for the road's slant). */
  roadDistance(x: number, z: number): number {
    const s = this.roadSlope(z);
    return (x - this.roadX(z)) / Math.sqrt(1 + s * s);
  }

  /** 0 on the road bed, 1 out in the hills. */
  roadBlend(x: number, z: number): number {
    return smooth(ROAD_HALF_WIDTH, ROAD_BLEND, Math.abs(this.roadDistance(x, z)));
  }

  /** Ground height in metres. */
  height(x: number, z: number): number {
    let h = this.hills(x, z);
    // Lakes: a round basin, blended back into the hills around it.
    const cx = Math.floor(x / LAKE_CELL);
    const cz = Math.floor(z / LAKE_CELL);
    for (let j = cz - 1; j <= cz + 1; j++) {
      for (let i = cx - 1; i <= cx + 1; i++) {
        const lake = this.lakeIn(i, j);
        if (!lake) continue;
        const d = this.lakeDistance(lake, x, z);
        if (d >= LAKE_REACH) continue;
        const basin = d < 1 ? lake.level - lake.depth * (1 - d * d) : lake.level + 2.2 * (d - 1);
        const w = smooth(LAKE_REACH, 1, d);
        h = h + (basin - h) * w;
        // On a slope the land below the lake can sit under its level; raise a
        // low bank there so the water never stands outside its basin.
        if (d >= 1) {
          const bank = lake.level + 0.5 * (d - 1);
          if (h < bank) h = h + (bank - h) * w;
        }
      }
    }
    // The road last, so it stays level even where a lake comes close.
    const b = this.roadBlend(x, z);
    if (b < 1) h = this.roadHeight(z) * (1 - b) + h * b - 0.05 * (1 - b);
    return h;
  }

  /** The lake whose cell is (i, j), if that cell has one. Lakes stay well clear of the road. */
  lakeIn(i: number, j: number): Lake | null {
    const key = i * 100003 + j;
    const hit = this.lakes.get(key);
    if (hit !== undefined) return hit;
    let lake: Lake | null = null;
    if (hash2(i, j, this.seed + 71) < 0.55) {
      const r = 16 + 20 * hash2(i, j, this.seed + 72);
      let x = (i + 0.2 + 0.6 * hash2(i, j, this.seed + 73)) * LAKE_CELL;
      const z = (j + 0.2 + 0.6 * hash2(i, j, this.seed + 74)) * LAKE_CELL;
      // In the cells the road runs through, the lake moves next to the road,
      // just clear of it, so the drive passes one every few hundred metres.
      const road = this.roadX(z);
      let beside = false;
      if (road >= i * LAKE_CELL && road < (i + 1) * LAKE_CELL) {
        // On the lower side, so it can be seen from the road and not hidden behind a rise.
        // Where the road bends, that side may be too close: then the other side, then further out.
        const reach = r * 1.14 + ROAD_BLEND + 6;
        const clear = (cx: number) => {
          for (let k = -4; k <= 4; k++) {
            const zz = z + (k / 4) * reach;
            if (Math.hypot(cx - this.roadX(zz), zz - z) < reach + ROAD_HALF_WIDTH) return false;
          }
          return true;
        };
        const off = reach + 2 + 10 * hash2(i, j, this.seed + 77);
        const low = this.hills(road - off, z) < this.hills(road + off, z) ? -1 : 1;
        const spot = [road + low * off, road - low * off, road + low * off * 1.6, road - low * off * 1.6].find(clear);
        if (spot !== undefined) (x = spot), (beside = true);
      }
      if (beside || Math.abs(this.roadDistance(x, z)) > r * LAKE_REACH + 10) {
        // The surface sits just under the lowest point of the rim, so the water never spills over it.
        let rim = Infinity;
        for (let k = 0; k < 16; k++) {
          const a = (k / 16) * Math.PI * 2;
          const rx = x + Math.cos(a) * r * 1.3;
          const rz = z + Math.sin(a) * r * 1.3;
          const b = this.roadBlend(rx, rz);
          rim = Math.min(rim, this.roadHeight(rz) * (1 - b) + this.hills(rx, rz) * b);
        }
        lake = { x, z, r, level: rim - 0.4, depth: 1.8 + 1.6 * hash2(i, j, this.seed + 75) };
      }
    }
    if (this.lakes.size > 4096) this.lakes.clear();
    this.lakes.set(key, lake);
    return lake;
  }

  /** Distance from a lake's centre in shore radii, with a wobbly shore. */
  private lakeDistance(lake: Lake, x: number, z: number): number {
    const dx = x - lake.x;
    const dz = z - lake.z;
    const wobble = 1 + 0.14 * this.n3.noise(x / 22 + 3.1, z / 22 - 8.4);
    return Math.sqrt(dx * dx + dz * dz) / (lake.r * wobble);
  }

  /** The lake around (x, z) and the water depth there (negative on dry ground), or null far from any lake. */
  /** The lake surface height here, or -Infinity on dry land. */
  waterLevel(x: number, z: number): number {
    const w = this.water(x, z);
    return w && w.depth > 0 ? w.lake.level : -Infinity;
  }

  water(x: number, z: number): { lake: Lake; depth: number; d: number } | null {
    const cx = Math.floor(x / LAKE_CELL);
    const cz = Math.floor(z / LAKE_CELL);
    let best: { lake: Lake; depth: number; d: number } | null = null;
    for (let j = cz - 1; j <= cz + 1; j++) {
      for (let i = cx - 1; i <= cx + 1; i++) {
        const lake = this.lakeIn(i, j);
        if (!lake) continue;
        const d = this.lakeDistance(lake, x, z);
        if (d >= LAKE_REACH) continue;
        if (!best || d < best.d) best = { lake, depth: 0, d };
      }
    }
    if (best) best.depth = best.lake.level - this.height(x, z);
    return best;
  }

  /** Ground kind at a point, given the up component of its normal (1 = flat). */
  ground(x: number, z: number, normalY: number): Ground {
    const w = this.water(x, z);
    if (w && w.d < 1) return 'water';
    // A bare shore around the water, in his orange dirt.
    if (w && w.d < 1.12) return 'dirt';
    const d = Math.abs(this.roadDistance(x, z));
    if (d < ROAD_HALF_WIDTH + 0.6 + this.n3.noise(x / 3, z / 3) * 0.5) return 'dirt';
    if (normalY < 0.8 + this.n3.noise(x / 9, z / 9) * 0.04) return 'rock';
    if (this.n2.noise(x / 150, z / 150) + this.n3.noise(x / 31, z / 31) * 0.25 > 0.35) return 'dry';
    return 'grass';
  }

  /** 0..1 mottling for the grass colour. */
  mottle(x: number, z: number): number {
    return 0.5 + 0.5 * this.n1.noise(x / 40, z / 40) * 0.7 + 0.15 * this.n3.noise(x / 7, z / 7);
  }

  /** 0..1: how wooded this spot is. Trees grow where it is above about 0.5. */
  forest(x: number, z: number): number {
    return 0.5 + 0.5 * this.n2.fbm(x / 220 + 50, z / 220 - 50, 2, 0.5);
  }

  /** Whether props may stand here: off the road, its verge, and steep rock. */
  canGrow(x: number, z: number): boolean {
    if (Math.abs(this.roadDistance(x, z)) <= ROAD_HALF_WIDTH + 2.5) return false;
    const w = this.water(x, z);
    return !w || w.d > 1.2;
  }

  /** Up component of the surface normal, by central differences. */
  normalY(x: number, z: number, e = 1): number {
    const dx = (this.height(x + e, z) - this.height(x - e, z)) / (2 * e);
    const dz = (this.height(x, z + e) - this.height(x, z - e)) / (2 * e);
    return 1 / Math.sqrt(1 + dx * dx + dz * dz);
  }
}
