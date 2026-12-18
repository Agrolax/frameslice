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
  /** Where Tock's jeep is parked, facing the camera. */
  jeep: { x: -3.5, z: 18.5 },
  /** Treasure chests on the island. */
  chests: [
    { x: -14, z: 22 },
    { x: 30, z: -18 },
  ],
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

/** Island ground height in metres. Paths are a little smoothed so walking feels nice. */
function islandHeight(x: number, z: number): number {
  const h = rawHeight(x, z);
  const d = pathDist(x, z);
  if (d > 3 || h < 0.6) return h;
  // Flatten towards a softened copy of the ground under the path.
  const soft = (rawHeight(x + 1.5, z) + rawHeight(x - 1.5, z) + rawHeight(x, z + 1.5) + rawHeight(x, z - 1.5)) / 4;
  return h + (soft - h) * (1 - smoothstep(1.2, 3, d)) - 0.06 * (1 - smoothstep(0.8, 2, d));
}

// ---- The Tanglewood ------------------------------------------------------
// A forest bowl far east of the island (x = FOREST_X), reached through the
// ruins gate. Same world, so one set of colliders and one camera; the island
// and the forest are never on screen together.

export const FOREST_X = 1000;

/** True for points in the Tanglewood. */
export function inForest(x: number): boolean {
  return x > FOREST_X / 2 && !inPass(x);
}

/** Spots in the forest, in world coordinates. */
export const WOOD = {
  entry: { x: FOREST_X, z: 19 },
  gate: { x: FOREST_X, z: 23.2 },
  shrine: { x: FOREST_X, z: -19 },
  /** Corner of the light-beam puzzle's grid (west of the shrine). */
  beams: { x: FOREST_X - 15, z: -17 },
  /** Corner of the push-block puzzle's grid (east of the shrine). */
  blocks: { x: FOREST_X + 6, z: -18.5 },
  chests: [
    { x: FOREST_X - 16, z: -3 },
    { x: FOREST_X + 15, z: 8 },
  ],
  /** Where the three Clinkers stand guard. */
  goons: [
    { x: FOREST_X - 7, z: 4 },
    { x: FOREST_X + 8, z: -5 },
    { x: FOREST_X - 1, z: -11 },
  ],
} as const;

export const WOOD_PATHS: { x: number; z: number }[][] = [
  [
    { x: FOREST_X, z: 23 },
    { x: FOREST_X - 5, z: 13 },
    { x: FOREST_X + 3, z: 3 },
    { x: FOREST_X - 3, z: -7 },
    { x: FOREST_X, z: -17 },
  ],
  [{ x: FOREST_X - 5, z: 13 }, { x: FOREST_X - 14, z: 2 }, { x: FOREST_X - 16, z: -3 }],
  [{ x: FOREST_X + 3, z: 3 }, { x: FOREST_X + 13, z: 7 }],
];

function woodPathDist(x: number, z: number): number {
  let best = Infinity;
  for (const p of WOOD_PATHS) for (let i = 0; i + 1 < p.length; i++) best = Math.min(best, distToSegment(x, z, p[i]!, p[i + 1]!));
  return best;
}

/** How far a forest point is from the middle of the bowl, with a wobbly rim. */
export function woodRim(x: number, z: number): number {
  const fx = x - FOREST_X;
  const ang = Math.atan2(z, fx);
  return Math.hypot(fx * 0.92, z) * (1 + 0.07 * Math.sin(5 * ang + 0.7) + 0.05 * Math.sin(9 * ang - 1.1));
}

function forestHeight(x: number, z: number): number {
  const fx = x - FOREST_X;
  let h = 0.25 + 1.4 * (fbm(fx * 0.07 + 40, z * 0.07 - 13) - 0.5);
  h += 8 * smoothstep(24.5, 33, woodRim(x, z));
  h += 1.3 * bump(x, z, WOOD.shrine.x, WOOD.shrine.z, 5);
  const d = woodPathDist(x, z);
  if (d < 2.5) h -= 0.12 * (1 - smoothstep(0.6, 2.5, d));
  return h;
}

/** The two puzzle yards by the shrine: bare ground, so their stones show through. */
export function inPlaza(x: number, z: number, pad = 0): boolean {
  const B = WOOD.beams;
  const K = WOOD.blocks;
  const inBox = (x0: number, x1: number, z0: number, z1: number) => x > x0 - pad && x < x1 + pad && z > z0 - pad && z < z1 + pad;
  return inBox(B.x - 2.6, B.x + 11.6, B.z - 3.6, B.z + 5.6) || inBox(K.x - 4.4, K.x + 10.1, K.z - 2.6, K.z + 8.6);
}

// ---- Ember Pass -----------------------------------------------------------
// The driving trial, far east again (x = PASS_X): a canyon road that winds
// from the start line to the old depot, crossing a ravine twice, once on a
// whole bridge and once on a broken one that the jeep has to jump.

export const PASS_X = 2000;

/** True for points in Ember Pass. */
export function inPass(x: number): boolean {
  return x > (FOREST_X + PASS_X) / 2;
}

/** The road's corners (local x, z), smoothed into ROAD below. Starts heading -z, away from the camera. */
const ROAD_CORNERS: [number, number][] = [
  [0, 56], [0, 40], [-12, 28], [-30, 20], [-34, 6], [-34, -22], [-24, -34], [-4, -40],
  [18, -36], [32, -26], [36, -12], [36, 14], [30, 30], [38, 44], [48, 50],
];

function catmull(pts: [number, number][], step: number): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    const n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push({ x: PASS_X + f(p0[0], p1[0], p2[0], p3[0]), z: f(p0[1], p1[1], p2[1], p3[1]) });
    }
  }
  const last = pts[pts.length - 1]!;
  out.push({ x: PASS_X + last[0], z: last[1] });
  return out;
}

/** The road's centre line, a point every metre or so (world coordinates). */
export const ROAD = catmull(ROAD_CORNERS, 1.2);
/** Distance along the road at each ROAD point. */
export const ROAD_S: number[] = ROAD.map((_, i) => 0);
for (let i = 1; i < ROAD.length; i++) ROAD_S[i] = ROAD_S[i - 1]! + Math.hypot(ROAD[i]!.x - ROAD[i - 1]!.x, ROAD[i]!.z - ROAD[i - 1]!.z);
export const ROAD_LENGTH = ROAD_S[ROAD_S.length - 1]!;
export const ROAD_HALF = 3;

/** The ravine's centre line (world coordinates). */
const RAVINE = ([[-80, -9], [-46, -10], [-12, -5], [12, 0], [44, 0], [80, 3]] as [number, number][]).map(([x, z]) => ({ x: PASS_X + x, z }));

/** Places in the pass (world coordinates). */
export const PASS = {
  start: ROAD[0]!,
  depot: ROAD[ROAD.length - 1]!,
  /** Where the broken bridge is missing its middle (the jeep jumps it heading +z). */
  gap: { x: PASS_X + 36, z: 0, half: 2.5 },
  /** The ramp on the near end of the broken bridge: from z0 up to `rise` at z1. */
  ramp: { z0: -7.5, z1: -2.6, rise: 0.9 },
  /** Cannon Clinkers on the canyon walls. */
  bombards: [
    { x: PASS_X - 16, z: 44 },
    { x: PASS_X - 44, z: 12 },
    { x: PASS_X - 14, z: -26 },
    { x: PASS_X + 26, z: -14 },
    { x: PASS_X + 47, z: -10 },
    { x: PASS_X + 22, z: 40 },
  ],
} as const;

/** Segments near each 8 m cell, for quick road lookups. */
const ROAD_CELL = 8;
const roadGrid = new Map<string, number[]>();
for (let i = 0; i + 1 < ROAD.length; i++) {
  const a = ROAD[i]!;
  const b = ROAD[i + 1]!;
  const r = 13;
  const x0 = Math.floor((Math.min(a.x, b.x) - r) / ROAD_CELL);
  const x1 = Math.floor((Math.max(a.x, b.x) + r) / ROAD_CELL);
  const z0 = Math.floor((Math.min(a.z, b.z) - r) / ROAD_CELL);
  const z1 = Math.floor((Math.max(a.z, b.z) + r) / ROAD_CELL);
  for (let gx = x0; gx <= x1; gx++)
    for (let gz = z0; gz <= z1; gz++) {
      const k = `${gx},${gz}`;
      let l = roadGrid.get(k);
      if (!l) roadGrid.set(k, (l = []));
      l.push(i);
    }
}

export interface RoadPoint {
  /** Distance from the centre line (12 or more when far). */
  d: number;
  /** Distance along the road. */
  s: number;
  /** Nearest point on the centre line. */
  x: number;
  z: number;
  /** Direction of travel there (unit). */
  tx: number;
  tz: number;
}

/** The nearest point of the road. Far from it (over about 12 m) only d is meaningful. */
export function roadNear(x: number, z: number, out: RoadPoint = { d: 0, s: 0, x: 0, z: 0, tx: 0, tz: 1 }): RoadPoint {
  const list = roadGrid.get(`${Math.floor(x / ROAD_CELL)},${Math.floor(z / ROAD_CELL)}`);
  out.d = 99;
  if (!list) return out;
  for (const i of list) {
    const a = ROAD[i]!;
    const b = ROAD[i + 1]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l2 = dx * dx + dz * dz;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2));
    const px = a.x + t * dx;
    const pz = a.z + t * dz;
    const d = Math.hypot(x - px, z - pz);
    if (d < out.d) {
      const l = Math.sqrt(l2);
      out.d = d;
      out.x = px;
      out.z = pz;
      out.s = ROAD_S[i]! + t * l;
      out.tx = dx / l;
      out.tz = dz / l;
    }
  }
  return out;
}

const rp: RoadPoint = { d: 0, s: 0, x: 0, z: 0, tx: 0, tz: 1 };

/** The road's surface height near (x, z): gentle rises and dips. */
export function roadLevel(x: number, z: number): number {
  const lx = x - PASS_X;
  return 2 + 1.6 * Math.sin(lx * 0.045 + 0.4) * Math.cos(z * 0.04 - 0.3);
}

function ravineDist(x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i + 1 < RAVINE.length; i++) best = Math.min(best, distToSegment(x, z, RAVINE[i]!, RAVINE[i + 1]!));
  return best;
}

/** True on the missing middle of the broken bridge. */
export function inGap(x: number, z: number): boolean {
  return Math.abs(x - PASS.gap.x) < 5 && Math.abs(z - PASS.gap.z) < PASS.gap.half;
}

function passHeight(x: number, z: number): number {
  const lx = x - PASS_X;
  const r = roadNear(x, z, rp);
  const level = roadLevel(x, z);
  // Canyon walls either side of the road, rough on top.
  let h = level + 6.5 * smoothstep(ROAD_HALF + 0.8, 11, r.d) + 2.2 * (fbm(lx * 0.06 + 3, z * 0.06 - 8) - 0.5) * smoothstep(ROAD_HALF, 8, r.d);
  // The ledge: along the far bend the ground falls away towards the camera.
  if (z < -36 && z - r.z < -0.5 && r.d < 12) h = level - 13 * smoothstep(ROAD_HALF + 0.4, 6.5, r.d);
  // High rocks round the far edges. The near edge (towards the camera) slopes away
  // instead, so the start never puts a wall between the camera and the jeep.
  h += 9 * smoothstep(52, 62, Math.max(Math.abs(lx), -z));
  h -= 5 * smoothstep(60, 76, z);
  // The ravine, with the road crossing it on bridges.
  const rv = ravineDist(x, z);
  const deep = 1 - smoothstep(4.8, 7.6, rv);
  if (deep > 0) {
    const floor = -11 + 1.2 * (fbm(lx * 0.1, z * 0.1) - 0.5);
    h = h + (floor - h) * deep;
    if (r.d < ROAD_HALF - 0.3 && !inGap(x, z)) h = level;
  }
  // The road itself is flat across.
  if (r.d < ROAD_HALF + 0.8) {
    const k = smoothstep(ROAD_HALF, ROAD_HALF + 0.8, r.d);
    if (deep <= 0) h = level + (h - level) * k;
  }
  return h;
}

/** Ground height in metres, on the island, in the forest or in the pass. */
export function height(x: number, z: number): number {
  if (inPass(x)) return passHeight(x, z);
  return inForest(x) ? forestHeight(x, z) : islandHeight(x, z);
}

/** Distance to the nearest dirt path (island, forest or the pass road). */
export function anyPathDist(x: number, z: number): number {
  if (inPass(x)) return Math.max(0, roadNear(x, z, rp).d - ROAD_HALF + 1.4);
  return inForest(x) ? woodPathDist(x, z) : pathDist(x, z);
}

export type Ground = 'sand' | 'grass' | 'path' | 'rock' | 'seabed';

/** What the ground is, from its height and slope (rise per metre). */
export function groundFrom(x: number, z: number, h: number, slope: number): Ground {
  if (inPass(x)) {
    const r = roadNear(x, z, rp);
    if (r.d < ROAD_HALF - 0.2 + 0.3 * noise(x * 0.5, z * 0.5) && h > -2) return 'path';
    if (slope > 0.6 || h < -4) return 'rock';
    return 'grass';
  }
  if (inForest(x)) {
    if (woodPathDist(x, z) < 1.2 + 0.3 * noise(x * 0.5, z * 0.5)) return 'path';
    if (inPlaza(x, z, 0.4 * noise(x * 0.6, z * 0.6))) return 'path';
    if (slope > 0.75 || h > 6) return 'rock';
    return 'grass';
  }
  if (h < -0.2) return 'seabed';
  // Wide beaches by the sea, only a thin sandy bank around the inland pond.
  const n = noise(x * 0.2, z * 0.2);
  const nearPond = bump(x, z, SPOTS.pond.x, SPOTS.pond.z, 9);
  if (h < (0.9 + 0.5 * n) * (1 - nearPond) + (-0.6 + 0.6 * n) * nearPond) return 'sand';
  if (pathDist(x, z) < 1.4 + 0.3 * noise(x * 0.5, z * 0.5)) return 'path';
  if (slope > 0.85 || h > 11.5) return 'rock';
  return 'grass';
}

export function groundAt(x: number, z: number, h = height(x, z)): Ground {
  const slope = Math.hypot(height(x + 0.7, z) - height(x - 0.7, z), height(x, z + 0.7) - height(x, z - 0.7)) / 1.4;
  return groundFrom(x, z, h, slope);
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
  if (inPass(x)) return roadNear(x, z, rp).d < ROAD_HALF;
  if (inForest(x)) return woodRim(x, z) < 26 && forestHeight(x, z) < 2.6;
  return height(x, z) > -0.25;
}
