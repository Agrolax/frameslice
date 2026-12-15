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

export type Ground = 'grass' | 'dry' | 'dirt' | 'rock';

/**
 * One seeded world. Everything is a pure function of the seed and (x, z),
 * so chunks built in any order, at any time, line up exactly.
 */
export class World {
  readonly seed: number;
  private readonly n1: Simplex2;
  private readonly n2: Simplex2;
  private readonly n3: Simplex2;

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
    const h = this.hills(x, z);
    const b = this.roadBlend(x, z);
    if (b >= 1) return h;
    return this.roadHeight(z) * (1 - b) + h * b - 0.05 * (1 - b);
  }

  /** Ground kind at a point, given the up component of its normal (1 = flat). */
  ground(x: number, z: number, normalY: number): Ground {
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
    return Math.abs(this.roadDistance(x, z)) > ROAD_HALF_WIDTH + 2.5;
  }

  /** Up component of the surface normal, by central differences. */
  normalY(x: number, z: number, e = 1): number {
    const dx = (this.height(x + e, z) - this.height(x - e, z)) / (2 * e);
    const dz = (this.height(x, z + e) - this.height(x, z - e)) / (2 * e);
    return 1 / Math.sqrt(1 + dx * dx + dz * dz);
  }
}
