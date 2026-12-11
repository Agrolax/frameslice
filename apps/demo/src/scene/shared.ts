import { BufferGeometry, Color, Float32BufferAttribute, Vector3, type Node } from 'three/webgpu';
import {
  Fn,
  cameraPosition,
  cross,
  dot,
  length,
  mix,
  normalize,
  positionWorld,
  select,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl';

/** Soft, warm pastel palette (linear values are derived by Color). */
export const PALETTE = {
  zenith: 0x9fd4f2,
  horizon: 0xffe6cf,
  sunGlow: 0xfff1c9,
  seaShallow: 0x86e3d3,
  seaDeep: 0x63bfe3,
  seaShadow: 0x4f9fcf,
  foam: 0xfffaf0,
  sand: 0xf7deae,
  sandShadow: 0xe0b98c,
  grassTop: 0xa9da86,
  grassShadow: 0x7cb979,
  cliff: 0xf0c48f,
  cliffShadow: 0xcf9878,
  rock: 0xcfc6e2,
  rockShadow: 0xa79cc4,
  trunk: 0xc0906f,
  canopyA: 0xffa38f,
  canopyB: 0xffc78a,
  canopyC: 0x9fe0b5,
  canopyShadow: 0xd77f86,
  tower: 0xfffbf4,
  towerStripe: 0xff8f8f,
  lamp: 0xffe27a,
  bladeBase: 0x6fb872,
  bladeTip: 0xdcf29a,
  cloud: 0xffffff,
  cloudShadow: 0xd5dbf6,
  background: 0xfff6ec,
} as const;

/** Direction towards the sun, world space. */
export const SUN_DIR = new Vector3(0.5, 0.8, 0.35).normalize();

export const sunDir = uniform(SUN_DIR);

/** Faceted world normal from screen-space derivatives, flipped towards the camera. */
export const flatNormal = Fn(() => {
  const p = positionWorld;
  const n = normalize(cross(p.dFdx(), p.dFdy())).toVar();
  return select(dot(n, cameraPosition.sub(p)).lessThan(0.0), n.negate(), n);
});

export type V3 = Node<'vec3'>;
export type F1 = Node<'float'>;

/**
 * Three-tone toon ramp: shadow, mid, lit. `base` and `shade` are linear colors.
 * The shade color carries the shadow side, so shadows stay warm, never black.
 */
export function toon(base: V3, shade: V3, n: V3): V3 {
  const ndl = dot(n, sunDir);
  const band = smoothstep(-0.05, 0.05, ndl).mul(0.6).add(smoothstep(0.55, 0.62, ndl).mul(0.4));
  return mix(shade, base, band);
}

/** Fades a color into the horizon haze with distance from the island. */
export function haze(c: V3, near: number, far: number): V3 {
  const d = length(positionWorld.xz);
  return mix(c, col(PALETTE.horizon), smoothstep(near, far, d));
}

/** A linear-space color constant from an sRGB hex. */
export function col(hex: number): V3 {
  const c = new Color(hex);
  return vec3(c.r, c.g, c.b);
}

/** Small seeded PRNG so the island looks the same every load. */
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

/**
 * Merges geometries into one non-indexed geometry with a per-face color
 * attribute. `pick` chooses a face color from its world-space normal, which
 * gives crisp low-poly color blocks (grass on top, cliff on the sides).
 */
export interface Part {
  geometry: BufferGeometry;
  color: number | ((normal: Vector3, center: Vector3) => number);
}

export function mergeColored(parts: readonly Part[]): BufferGeometry {
  const pos: number[] = [];
  const colors: number[] = [];
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const n = new Vector3();
  const center = new Vector3();
  const tmp = new Color();
  for (const part of parts) {
    const g = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry;
    const p = g.getAttribute('position');
    for (let i = 0; i + 2 < p.count; i += 3) {
      a.fromBufferAttribute(p, i);
      b.fromBufferAttribute(p, i + 1);
      c.fromBufferAttribute(p, i + 2);
      n.subVectors(c, b).cross(new Vector3().subVectors(a, b)).normalize();
      center.copy(a).add(b).add(c).divideScalar(3);
      tmp.set(typeof part.color === 'number' ? part.color : part.color(n, center));
      for (const v of [a, b, c]) {
        pos.push(v.x, v.y, v.z);
        colors.push(tmp.r, tmp.g, tmp.b);
      }
    }
    if (g !== part.geometry) g.dispose();
    part.geometry.dispose();
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new Float32BufferAttribute(pos, 3));
  out.setAttribute('color', new Float32BufferAttribute(colors, 3));
  out.computeVertexNormals();
  out.computeBoundingSphere();
  return out;
}

/** Moves every vertex of a geometry by a deterministic radial/vertical jitter. */
export function jitter(geometry: BufferGeometry, rand: () => number, amount: number, keepY = false): BufferGeometry {
  const g = geometry;
  const p = g.getAttribute('position');
  // Indexed geometries share vertices, so the jitter keeps the surface closed.
  const seen = new Map<string, [number, number, number]>();
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    let d = seen.get(key);
    if (!d) {
      d = [(rand() - 0.5) * amount, keepY ? 0 : (rand() - 0.5) * amount, (rand() - 0.5) * amount];
      seen.set(key, d);
    }
    p.setXYZ(i, p.getX(i) + d[0], p.getY(i) + d[1], p.getZ(i) + d[2]);
  }
  p.needsUpdate = true;
  return g;
}
