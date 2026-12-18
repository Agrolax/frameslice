/**
 * Beacon Island: the shape of the ground, where things stand, and the
 * colliders Pip bumps into. Pure maths, no Three.js, so it can be tested.
 *
 * Axes: x to the right, z towards the camera (south), y up. North is -z.
 */

// ---- Noise ---------------------------------------------------------------

function hash(x: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Value noise in 0..1. */
export function noise(x: number, z: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const fx = smooth(x - xi);
  const fz = smooth(z - zi);
  const a = hash(xi, zi);
  const b = hash(xi + 1, zi);
  const c = hash(xi, zi + 1);
  const d = hash(xi + 1, zi + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

export function fbm(x: number, z: number, oct = 3): number {
  let v = 0;
  let amp = 0.5;
  let f = 1;
  for (let i = 0; i < oct; i++) {
    v += amp * noise(x * f, z * f);
    f *= 2.03;
    amp *= 0.5;
  }
  return v;
}

/** Stable pseudo-random 0..1 for a seed pair. */
export function rand(a: number, b: number): number {
  return hash(Math.floor(a * 9973) + 17, Math.floor(b * 7919) + 3);
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ---- Layout --------------------------------------------------------------

export const SEA_LEVEL = 0;
export const ISLAND_RADIUS = 64;

export const SPOTS = {
  spawn: { x: 2, z: 14 },
  lighthouse: { x: 50, z: -6 },
  lumen: { x: 44, z: -2 },
  dock: { x: -6, z: 50 },
  kettle: { x: -6, z: 45 },
  garden: { x: -32, z: 2 },
  moss: { x: -28, z: 6 },
  pond: { x: -30, z: 22 },
  hill: { x: 10, z: -32 },
  tock: { x: 10, z: -29 },
  ruins: { x: -26, z: -40 },
  core: { x: -26, z: -42 },
  can: { x: -25, z: 28 },
  shells: [
    { x: 46, z: 21 },
    { x: 26, z: 32 },
    { x: 11, z: 42 },
  ],
} as const;

/** Dirt paths from the spawn to every landmark, as polylines. */
export const PATHS: { x: number; z: number }[][] = [
  [SPOTS.spawn, { x: 18, z: 6 }, { x: 34, z: -1 }, { x: 44, z: -3 }],
  [SPOTS.spawn, { x: -2, z: 30 }, { x: -6, z: 44 }],
  [SPOTS.spawn, { x: -14, z: 10 }, { x: -28, z: 6 }],
  [SPOTS.spawn, { x: 6, z: -8 }, { x: 10, z: -24 }],
  [{ x: 6, z: -12 }, { x: -10, z: -26 }, { x: -24, z: -36 }],
];

function distToSegment(px: number, pz: number, a: { x: number; z: number }, b: { x: number; z: number }): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (a.x + t * dx), pz - (a.z + t * dz));
}

/** Distance to the nearest dirt path. */
export function pathDist(x: number, z: number): number {
  let best = Infinity;
  for (const p of PATHS) for (let i = 0; i + 1 < p.length; i++) best = Math.min(best, distToSegment(x, z, p[i]!, p[i + 1]!));
  return best;
}

function bump(x: number, z: number, cx: number, cz: number, r: number): number {
  const d2 = ((x - cx) ** 2 + (z - cz) ** 2) / (r * r);
  return Math.exp(-d2);
}

/** Ground height before paths are flattened. */
function rawHeight(x: number, z: number): number {
  const ang = Math.atan2(z, x);
  // A wobbly coastline with a cape out east for the lighthouse.
  const wobble = 1 + 0.1 * Math.sin(3 * ang + 1.3) + 0.06 * Math.sin(5 * ang - 0.4) + 0.08 * (fbm(x * 0.03, z * 0.03) - 0.5);
  const cape = 0.22 * Math.exp(-((ang + 0.12) ** 2) / 0.05);
  const r = Math.hypot(x, z) / (ISLAND_RADIUS * (wobble + cape));
  let h = 5.2 * (1 - smoothstep(0.25, 1.0, r)) - 1.0 - 3.2 * smoothstep(0.92, 1.35, r);
  h += 2.2 * (fbm(x * 0.05 + 3, z * 0.05 - 7) - 0.5) * (1 - smoothstep(0.75, 1.0, r));
  h += 7.5 * bump(x, z, SPOTS.hill.x, SPOTS.hill.z - 4, 15); // Tock's hill
  h += 4.5 * bump(x, z, SPOTS.ruins.x, SPOTS.ruins.z, 13); // the north ridge
  h += 2.6 * bump(x, z, SPOTS.lighthouse.x, SPOTS.lighthouse.z, 9); // the cape rock
  h -= 3.4 * bump(x, z, SPOTS.pond.x, SPOTS.pond.z, 6.5); // the pond
  return h;
}

/** Ground height in metres. Paths are a little smoothed so walking feels nice. */
export function height(x: number, z: number): number {
  const h = rawHeight(x, z);
  const d = pathDist(x, z);
  if (d > 3 || h < 0.6) return h;
  // Flatten towards a softened copy of the ground under the path.
  const soft = (rawHeight(x + 1.5, z) + rawHeight(x - 1.5, z) + rawHeight(x, z + 1.5) + rawHeight(x, z - 1.5)) / 4;
  return h + (soft - h) * (1 - smoothstep(1.2, 3, d)) - 0.06 * (1 - smoothstep(0.8, 2, d));
}

export type Ground = 'sand' | 'grass' | 'path' | 'rock' | 'seabed';

export function groundAt(x: number, z: number, h = height(x, z)): Ground {
  if (h < -0.2) return 'seabed';
  // Wide beaches by the sea, only a thin sandy bank around the inland pond.
  const n = noise(x * 0.2, z * 0.2);
  const nearPond = bump(x, z, SPOTS.pond.x, SPOTS.pond.z, 9);
  if (h < (0.9 + 0.5 * n) * (1 - nearPond) + (-0.6 + 0.6 * n) * nearPond) return 'sand';
  if (pathDist(x, z) < 1.4 + 0.3 * noise(x * 0.5, z * 0.5)) return 'path';
  const slope = Math.hypot(height(x + 0.7, z) - height(x - 0.7, z), height(x, z + 0.7) - height(x, z - 0.7)) / 1.4;
  if (slope > 0.85 || h > 11.5) return 'rock';
  return 'grass';
}

// ---- Colliders -----------------------------------------------------------

export interface Circle {
  x: number;
  z: number;
  r: number;
}

/** A grid of circles so a lookup only checks nearby ones. */
export class Colliders {
  private readonly cell = 8;
  private readonly cells = new Map<string, Circle[]>();
  add(c: Circle): void {
    const x0 = Math.floor((c.x - c.r) / this.cell);
    const x1 = Math.floor((c.x + c.r) / this.cell);
    const z0 = Math.floor((c.z - c.r) / this.cell);
    const z1 = Math.floor((c.z + c.r) / this.cell);
    for (let i = x0; i <= x1; i++)
      for (let j = z0; j <= z1; j++) {
        const k = `${i},${j}`;
        let list = this.cells.get(k);
        if (!list) this.cells.set(k, (list = []));
        list.push(c);
      }
  }
  near(x: number, z: number): Circle[] {
    return this.cells.get(`${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`) ?? [];
  }
  /** Pushes a point of radius r out of every circle it overlaps. */
  resolve(p: { x: number; z: number }, r: number): void {
    for (const c of this.near(p.x, p.z)) {
      const dx = p.x - c.x;
      const dz = p.z - c.z;
      const d = Math.hypot(dx, dz);
      const min = c.r + r;
      if (d < min && d > 1e-4) {
        p.x = c.x + (dx / d) * min;
        p.z = c.z + (dz / d) * min;
      }
    }
  }
}

/** True where Pip may stand: dry land (the shallows are allowed a little). */
export function walkable(x: number, z: number): boolean {
  return height(x, z) > -0.25;
}
