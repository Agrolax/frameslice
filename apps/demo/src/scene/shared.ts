import { BufferGeometry, Color, Float32BufferAttribute, Vector3, type Node } from 'three/webgpu';
import { Fn, cameraPosition, cross, dot, mix, normalize, positionWorld, select, smoothstep, uniform, vec3 } from 'three/tsl';

/** Golden-hour toy palette (sRGB hex; linear values are derived by Color). */
export const PALETTE = {
  skyTop: 0xf6dcc2,
  skyMid: 0xfff3e0,
  skyLow: 0xfde6cc,
  sunGlow: 0xffd59a,
  ground: 0x8fae74,
  groundShade: 0x6f8a68,
  cliff: 0xe2ad84,
  cliffShade: 0xb98274,
  cliffDeep: 0x9f7a80,
  sand: 0xf6dfb4,
  sandShade: 0xdcb593,
  rock: 0xd4c4d6,
  rockShade: 0xa596b4,
  trunk: 0xb5835f,
  trunkShade: 0x8a6461,
  bladeBase: 0x6c8d5c,
  bladeMid: 0x9fbb85,
  bladeTip: 0xdcd89c,
  bladePressed: 0xe8dfaa,
  shadowTint: 0x8f86a6,
  lagoonDeep: 0x1fa6b0,
  lagoonMid: 0x3fd0c6,
  lagoonShallow: 0x9ff1df,
  foam: 0xfffaf0,
  ballRed: 0xff7b6b,
  ballCream: 0xfff6e6,
  ballTeal: 0x4cc3bb,
  ballYellow: 0xffcf5c,
  cloudLit: 0xfffaf3,
  cloudShade: 0xf1c8b4,
  pollen: 0xfff1b8,
} as const;

/** Direction towards the low golden-hour sun, world space. */
export const SUN_DIR = new Vector3(0.72, 0.42, 0.55).normalize();

export const sunDir = uniform(SUN_DIR);

/** Cost knobs are linear in pressure within this range; above it the adapter repeats draws. */
export const KNOB_MAX_PRESSURE = 4;

/** Knob multiplier for a pressure value: pressure 1 = the normal look. */
export function knobFactor(pressure: number): number {
  return Math.min(KNOB_MAX_PRESSURE, Math.max(0.25, Number.isFinite(pressure) ? pressure : 1));
}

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
