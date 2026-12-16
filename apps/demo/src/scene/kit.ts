/**
 * The prop kit: everything in the world that is not a tree, a bush, Bruno's
 * white flowers or a rock. Basalt column clusters, rail fences and lamps along
 * the road, logs and stumps at the forest edge, hay bales, an empty campsite,
 * standing stones, a little windmill, mushrooms and coloured flower patches.
 * Nothing alive: no animals, no people (Md's rule).
 *
 * Each kind is one small mesh built here from boxes, prisms and balls, with
 * its colours baked into the vertices, drawn as one instanced pool through
 * Bruno's MeshDefaultMaterial port (so it gets his light, coloured shadows and
 * our fog). Flowers sway in his wind; windmill sails turn with it; lamps and
 * the camp's embers glow at night.
 *
 * Like the trees, a chunk borrows slots when the "props" job scatters it and
 * gives them back when the chunk is dropped.
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  DoubleSide,
  Euler,
  IcosahedronGeometry,
  Matrix4,
  Quaternion,
  SphereGeometry,
  Vector3,
  type Group,
  type Node,
} from 'three/webgpu';
import { Fn, attribute, cos, float, normalLocal, positionLocal, sin, vec3 } from 'three/tsl';
import { defaultMaterial, InstancePool, type ShadingContext, type Wind } from './foliage';
import { linear } from './palette';
import { hash2, type World } from './terrain';

type RGB = readonly [number, number, number];
const C = (hex: number): RGB => linear(hex);

// ------------------------------------------------------------------ builder

interface PartOpts {
  /** Colour of faces pointing up (|normal.y| > 0.7), e.g. a lighter cut end or a mossy top. */
  top?: RGB;
  glow?: number;
  spin?: number;
}

/**
 * Collects triangles from three's primitives, each placed by a matrix and
 * painted one colour, into one non-indexed geometry with flat normals.
 */
export class Builder {
  private pos: number[] = [];
  private col: number[] = [];
  private glow: number[] = [];
  private spin: number[] = [];
  private readonly a = new Vector3();
  private readonly b = new Vector3();
  private readonly c = new Vector3();
  private readonly n = new Vector3();

  add(g: BufferGeometry, m: Matrix4, colour: RGB, o: PartOpts = {}): this {
    const geo = g.index ? g.toNonIndexed() : g;
    geo.applyMatrix4(m);
    const p = geo.getAttribute('position');
    for (let i = 0; i < p.count; i += 3) {
      this.a.fromBufferAttribute(p, i);
      this.b.fromBufferAttribute(p, i + 1);
      this.c.fromBufferAttribute(p, i + 2);
      this.n.subVectors(this.c, this.b).cross(this.b.clone().sub(this.a).negate()).normalize();
      const rgb = o.top && Math.abs(this.n.y) > 0.7 ? o.top : colour;
      for (const v of [this.a, this.b, this.c]) {
        this.pos.push(v.x, v.y, v.z);
        this.col.push(rgb[0], rgb[1], rgb[2]);
        this.glow.push(o.glow ?? 0);
        this.spin.push(o.spin ?? 0);
      }
    }
    if (geo !== g) geo.dispose();
    g.dispose();
    return this;
  }

  get triangles(): number {
    return this.pos.length / 9;
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('glow', new BufferAttribute(new Float32Array(this.glow), 1));
    g.setAttribute('spin', new BufferAttribute(new Float32Array(this.spin), 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

const _q = new Quaternion();
const _e = new Euler();
/** A placement matrix: position, rotation (x, y, z in radians), scale. */
export function at(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx): Matrix4 {
  return new Matrix4().compose(new Vector3(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), new Vector3(sx, sy, sz));
}

/** A tiny seeded random for building shapes (not for placement, which uses hash2 on world cells). */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ colours

const WOOD = C(0x9a6b45);
const WOOD_DARK = C(0x6e4a2f);
const WOOD_CUT = C(0xe3c48f);
const BASALT = [C(0x555b68), C(0x5f6573), C(0x4c5260)];
const BASALT_TOP = C(0xa6a8b0);
const MOSS = C(0x8f9d45);
const STONE = C(0xb3a898);
const STONE_DARK = C(0x9a9184);
const HAY = C(0xe0b552);
const HAY_END = C(0xf2d585);
const TENT = C(0xe8743f);
const TENT_DOOR = C(0x8c3d22);
const EMBER = C(0xff9a3c);
const LAMP = C(0xffd27a);
const IRON = C(0x3a3a3c);
const WALL = C(0xf1e7d4);
const ROOF = C(0xc8553d);
const SAIL = C(0xf6efdf);
const STEM = C(0x6c8f2e);
const CAP_RED = C(0xd9483b);
const CAP_TAN = C(0xd7a86e);
const CREAM = C(0xf3e6cb);

// ------------------------------------------------------------------ shapes

/** Basalt: hexagonal columns on a hex grid, tallest in the middle, stepping down. */
export function basaltGeometry(seed: number): BufferGeometry {
  const r = seeded(seed);
  const b = new Builder();
  const rad = 0.52;
  const w = rad * Math.sqrt(3); // flat-to-flat spacing
  const R = 3;
  for (let q = -R; q <= R; q++) {
    for (let s = -R; s <= R; s++) {
      const t = -q - s;
      const ring = Math.max(Math.abs(q), Math.abs(s), Math.abs(t));
      if (ring > R) continue;
      if (ring === R && r() < 0.45) continue;
      const x = w * (q + s / 2);
      const z = s * w * (Math.sqrt(3) / 2);
      const k = 1 - ring / (R + 0.6);
      const h = 0.35 + 3.4 * k * k * (0.8 + 0.4 * r());
      const below = 1.2;
      const side = BASALT[Math.floor(r() * BASALT.length)]!;
      const top = r() < 0.18 ? MOSS : BASALT_TOP;
      const rr = rad * (0.93 + 0.05 * r());
      // A few columns broken in two, with a thin gap.
      if (h > 1.6 && r() < 0.25) {
        const cut = h * (0.45 + 0.2 * r());
        b.add(new CylinderGeometry(rr, rr, cut + below, 6), at(x, (cut - below) / 2, z, 0, Math.PI / 6 + r() * 0.1), side, { top: BASALT_TOP });
        b.add(new CylinderGeometry(rr * 0.97, rr * 0.97, h - cut - 0.05, 6), at(x, cut + 0.05 + (h - cut - 0.05) / 2, z, (r() - 0.5) * 0.06, Math.PI / 6 + r() * 0.2, (r() - 0.5) * 0.06), side, { top });
      } else {
        b.add(new CylinderGeometry(rr, rr, h + below, 6), at(x, (h - below) / 2, z, 0, Math.PI / 6 + (r() - 0.5) * 0.12), side, { top });
      }
    }
  }
  return b.build();
}

/** One 2.5 m length of rail fence along local z: two posts, two rails. */
export function fenceGeometry(): BufferGeometry {
  const b = new Builder();
  for (const z of [-1.25, 1.25]) b.add(new BoxGeometry(0.16, 1.7, 0.16), at(0, 0.3, z, 0.04, 0, 0.03), WOOD_DARK, { top: WOOD_CUT });
  b.add(new BoxGeometry(0.08, 0.12, 2.7), at(0.04, 0.95, 0, 0, 0, 0.02), WOOD);
  b.add(new BoxGeometry(0.08, 0.12, 2.7), at(0.04, 0.5, 0, 0.03), WOOD);
  return b.build();
}

/** A fallen log lying along x, with pale cut ends, and a short branch stub. */
export function logGeometry(): BufferGeometry {
  const b = new Builder();
  const g = new CylinderGeometry(0.28, 0.32, 2.6, 7);
  b.add(g, at(0, 0.22, 0, 0, 0, Math.PI / 2), WOOD_DARK, { top: WOOD_CUT });
  // The cut faces point along x after the turn; paint them by hand.
  b.add(new CylinderGeometry(0.27, 0.27, 0.02, 7), at(1.3, 0.22, 0, 0, 0, Math.PI / 2), WOOD_CUT);
  b.add(new CylinderGeometry(0.31, 0.31, 0.02, 7), at(-1.3, 0.22, 0, 0, 0, Math.PI / 2), WOOD_CUT);
  b.add(new CylinderGeometry(0.05, 0.08, 0.5, 5), at(0.3, 0.55, 0.1, 0.5, 0, -0.3), WOOD_DARK);
  return b.build();
}

/** A tree stump with a few roots and a pale top. */
export function stumpGeometry(): BufferGeometry {
  const b = new Builder();
  b.add(new CylinderGeometry(0.38, 0.48, 1.0, 8), at(0, 0.05, 0), WOOD_DARK, { top: WOOD_CUT });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    b.add(new BoxGeometry(0.16, 0.2, 0.6), at(Math.cos(a) * 0.45, -0.02, Math.sin(a) * 0.45, 0, -a + Math.PI / 2, 0.25), WOOD_DARK);
  }
  return b.build();
}

/** Round hay bales, one lying and one standing. */
export function hayGeometry(): BufferGeometry {
  const b = new Builder();
  b.add(new CylinderGeometry(0.75, 0.75, 1.4, 12), at(0, 0.68, 0, Math.PI / 2, 0.3, 0), HAY, { top: HAY_END });
  b.add(new CylinderGeometry(0.72, 0.72, 1.35, 12), at(1.9, 0.6, 0.6), HAY, { top: HAY_END });
  return b.build();
}

/** An empty campsite: a tent, a ring of stones round glowing embers, firewood, a crate. */
export function campGeometry(): BufferGeometry {
  const b = new Builder();
  // Tent: a triangular prism along z, a flat side down.
  b.add(new CylinderGeometry(1.3, 1.3, 2.6, 3), at(0, 0.62, 0, Math.PI / 2, 0, Math.PI / 2), TENT, { top: TENT });
  b.add(new CylinderGeometry(0.5, 0.5, 0.02, 3), at(0, 0.3, 1.31, Math.PI / 2, 0, Math.PI / 2), TENT_DOOR);
  b.add(new BoxGeometry(0.06, 0.06, 3.2), at(0, 1.27, 0), WOOD_DARK);
  // Fire ring.
  const fx = 0.4;
  const fz = 3.2;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    b.add(new DodecahedronGeometry(0.2, 0), at(fx + Math.cos(a) * 0.7, 0.08, fz + Math.sin(a) * 0.7, a, a * 2, 0, 1, 0.75, 1), i % 2 ? STONE : STONE_DARK);
  }
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    b.add(new CylinderGeometry(0.06, 0.07, 0.9, 5), at(fx + Math.cos(a) * 0.15, 0.2, fz + Math.sin(a) * 0.15, 0, -a, 1.1), WOOD_DARK);
  }
  b.add(new IcosahedronGeometry(0.28, 0), at(fx, 0.12, fz, 0, 0, 0, 1, 0.6, 1), EMBER, { glow: 1 });
  // Firewood stack and a crate.
  for (let i = 0; i < 5; i++) b.add(new CylinderGeometry(0.11, 0.11, 1.1, 6), at(-1.9, 0.12 + (i > 2 ? 0.2 : 0), 1.4 + (i % 3) * 0.23 + (i > 2 ? 0.11 : 0), Math.PI / 2, 0, 0), WOOD, { top: WOOD_CUT });
  b.add(new BoxGeometry(0.7, 0.6, 0.7), at(2.0, 0.3, 1.6, 0, 0.4, 0), WOOD, { top: WOOD_CUT });
  return b.build();
}

/** A lamp post: dark iron, a crossbar, a lantern that glows at night. */
export function lampGeometry(): BufferGeometry {
  const b = new Builder();
  b.add(new CylinderGeometry(0.07, 0.1, 3.8, 6), at(0, 1.4, 0), IRON);
  b.add(new BoxGeometry(0.07, 0.07, 0.8), at(0, 3.2, 0.35), IRON);
  b.add(new BoxGeometry(0.34, 0.42, 0.34), at(0, 2.88, 0.7), LAMP, { glow: 1 });
  b.add(new ConeGeometry(0.3, 0.22, 4), at(0, 3.2, 0.7, 0, Math.PI / 4, 0), IRON);
  return b.build();
}

/** Standing stones: two uprights with a lintel, and three more in a broken ring. */
export function stonesGeometry(): BufferGeometry {
  const b = new Builder();
  const r = seeded(77);
  b.add(new BoxGeometry(0.8, 3.4, 0.6), at(-0.9, 1.2, 0, 0, 0, 0.03), STONE, { top: MOSS });
  b.add(new BoxGeometry(0.8, 3.2, 0.6), at(0.9, 1.1, 0, 0, 0, -0.02), STONE, { top: MOSS });
  b.add(new BoxGeometry(2.9, 0.6, 0.7), at(0, 3.0, 0, 0, 0.03, 0.02), STONE_DARK, { top: MOSS });
  for (let i = 0; i < 3; i++) {
    const a = 1.2 + i * 1.3;
    const h = 1.6 + r() * 1.4;
    b.add(new BoxGeometry(0.7, h, 0.5), at(Math.cos(a) * 4, h / 2 - 0.6, Math.sin(a) * 4, (r() - 0.5) * 0.2, -a, (r() - 0.5) * 0.25), i % 2 ? STONE_DARK : STONE, { top: MOSS });
  }
  // One fallen.
  b.add(new BoxGeometry(2.2, 0.55, 0.6), at(-3.4, 0.15, -2.2, 0, 0.7, 0.05), STONE_DARK, { top: MOSS });
  return b.build();
}

/** The hub of the windmill's sails in its own space (sails turn about local z there). */
export const WINDMILL_HUB = [0, 6.1, 1.05] as const;

/** A little windmill: a tapered round tower, a red cap, four sails that turn. */
export function windmillGeometry(): BufferGeometry {
  const b = new Builder();
  b.add(new CylinderGeometry(0.95, 1.35, 6.6, 10), at(0, 2.5, 0), WALL);
  b.add(new ConeGeometry(1.25, 1.6, 10), at(0, 6.6, 0), ROOF);
  b.add(new BoxGeometry(0.6, 1.0, 0.1), at(0, 0.5, 1.25, -0.08), WOOD_DARK);
  b.add(new BoxGeometry(0.4, 0.5, 0.1), at(0.6, 3.6, 1.06, -0.08, 0.35), WOOD_DARK);
  const [hx, hy, hz] = WINDMILL_HUB;
  b.add(new CylinderGeometry(0.22, 0.22, 0.5, 8), at(hx, hy, hz, Math.PI / 2), WOOD_DARK, { spin: 1 });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    b.add(new BoxGeometry(0.1, 3.4, 0.08), at(hx + ux * 1.7, hy + uy * 1.7, hz + 0.18, 0, 0, a - Math.PI / 2), WOOD, { spin: 1 });
    // The sail sits to one side of its spar.
    const px = -uy * 0.38;
    const py = ux * 0.38;
    b.add(new BoxGeometry(0.62, 2.6, 0.04), at(hx + ux * 2.0 + px, hy + uy * 2.0 + py, hz + 0.22, 0, 0, a - Math.PI / 2), SAIL, { spin: 1 });
  }
  return b.build();
}

/** Mushrooms at a tree's foot: pale stems, red or tan caps. */
export function mushroomGeometry(seed: number): BufferGeometry {
  const b = new Builder();
  const r = seeded(seed);
  const n = 3 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const a = r() * Math.PI * 2;
    const d = 0.12 + r() * 0.3;
    const h = 0.12 + r() * 0.2;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    b.add(new CylinderGeometry(0.035, 0.05, h, 6), at(x, h / 2, z), CREAM);
    const cap = 0.1 + r() * 0.08;
    b.add(new SphereGeometry(cap, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), at(x, h - 0.01, z, (r() - 0.5) * 0.3, 0, (r() - 0.5) * 0.3, 1, 0.75, 1), seed % 2 ? CAP_RED : CAP_TAN);
  }
  return b.build();
}

/** A patch of small flowers in two colours, on stems (Bruno's are white; these add colour). */
export function flowerPatchGeometry(seed: number, colours: readonly RGB[]): BufferGeometry {
  const b = new Builder();
  const r = seeded(seed);
  for (let i = 0; i < 14; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 1.3;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    const h = 0.22 + r() * 0.28;
    b.add(new BoxGeometry(0.025, h, 0.025), at(x, h / 2, z), STEM);
    b.add(new IcosahedronGeometry(0.085, 0), at(x, h + 0.02, z, r(), r(), r(), 1, 0.55, 1), colours[i % colours.length]!, { top: colours[i % colours.length] });
    if (r() < 0.5) b.add(new BoxGeometry(0.12, 0.015, 0.05), at(x, h * 0.45, z, 0, r() * 6, 0.3), STEM);
  }
  return b.build();
}

export const FLOWER_PALETTES = {
  pink: [C(0xff8fb3), C(0xffc2d4)],
  gold: [C(0xffd23f), C(0xff9f43)],
  lilac: [C(0xb48cff), C(0xffffff)],
} as const;

// ------------------------------------------------------------------ the kit

export const KIT_KINDS = [
  'basalt',
  'basaltWide',
  'fence',
  'log',
  'stump',
  'hay',
  'camp',
  'lamp',
  'stones',
  'windmill',
  'mushrooms',
  'flowersPink',
  'flowersGold',
  'flowersLilac',
] as const;
export type KitKind = (typeof KIT_KINDS)[number];

interface KindSpec {
  geometry: () => BufferGeometry;
  /** Instances per chunk the pool is sized for. */
  perChunk: number;
  /** How much the wind bends it at 1 m up (flowers). */
  sway?: number;
  /** Whether its `spin` vertices turn about WINDMILL_HUB. */
  spins?: boolean;
  /** Whether its `glow` only shows at night (lamps, embers) or always. */
  glowAtNight?: boolean;
  shadows?: boolean;
}

const KINDS: Record<KitKind, KindSpec> = {
  basalt: { geometry: () => basaltGeometry(11), perChunk: 0.6, shadows: true },
  basaltWide: { geometry: () => basaltGeometry(29), perChunk: 0.6, shadows: true },
  fence: { geometry: fenceGeometry, perChunk: 26, shadows: true },
  log: { geometry: logGeometry, perChunk: 4, shadows: true },
  stump: { geometry: stumpGeometry, perChunk: 4, shadows: true },
  hay: { geometry: hayGeometry, perChunk: 2, shadows: true },
  camp: { geometry: campGeometry, perChunk: 0.4, glowAtNight: true, shadows: true },
  lamp: { geometry: lampGeometry, perChunk: 2, glowAtNight: true, shadows: true },
  stones: { geometry: stonesGeometry, perChunk: 0.4, shadows: true },
  windmill: { geometry: windmillGeometry, perChunk: 0.3, spins: true, shadows: true },
  mushrooms: { geometry: () => mushroomGeometry(3), perChunk: 8 },
  flowersPink: { geometry: () => flowerPatchGeometry(5, FLOWER_PALETTES.pink), perChunk: 6, sway: 1 },
  flowersGold: { geometry: () => flowerPatchGeometry(9, FLOWER_PALETTES.gold), perChunk: 6, sway: 1 },
  flowersLilac: { geometry: () => flowerPatchGeometry(13, FLOWER_PALETTES.lilac), perChunk: 6, sway: 1 },
};

export interface KitOptions {
  ctx: ShadingContext;
  wind: Wind;
  /** 0 by day, 1 at night. */
  night: Node<'float'>;
  maxChunks: number;
  density: number;
  shadows: boolean;
}

function yaw(p: Node<'vec3'>, a: Node<'float'>): Node<'vec3'> {
  const c = cos(a);
  const s = sin(a);
  return vec3(p.x.mul(c).add(p.z.mul(s)), p.y, p.z.mul(c).sub(p.x.mul(s))) as unknown as Node<'vec3'>;
}

export class Kit {
  readonly pools = {} as Record<KitKind, InstancePool>;
  private readonly materials: { dispose(): void }[] = [];

  constructor(group: Group, opts: KitOptions) {
    for (const kind of KIT_KINDS) {
      const spec = KINDS[kind];
      const cap = Math.ceil(spec.perChunk * opts.maxChunks * Math.max(1, opts.density)) + 4;
      const pool = new InstancePool(spec.geometry(), cap);
      pool.mesh.material = this.material(opts, pool, spec);
      pool.mesh.castShadow = opts.shadows && spec.shadows === true;
      pool.mesh.receiveShadow = true;
      group.add(pool.mesh);
      this.pools[kind] = pool;
    }
  }

  private material(o: KitOptions, pool: InstancePool, spec: KindSpec) {
    const inst = pool.instNode();
    const extra = pool.extraNode();
    const glow = attribute<'float'>('glow', 'float');
    const m = defaultMaterial(o.ctx, {
      colorNode: attribute<'vec3'>('color', 'vec3'),
      groundY: extra.y,
      ...(spec.sway ? { side: DoubleSide } : {}),
      ...(spec.glowAtNight ? { glowNode: glow.mul(o.night.mul(0.9).add(0.12)) as unknown as Node<'float'> } : {}),
    });
    m.positionNode = Fn(() => {
      const p = vec3(positionLocal).toVar();
      const n = vec3(normalLocal).toVar();
      if (spec.spins) {
        // Sails turn about the hub with the wind's own clock.
        const [hx, hy] = WINDMILL_HUB;
        const s = attribute<'float'>('spin', 'float');
        const a = o.wind.localTime.mul(-0.6).mul(s);
        const c = cos(a);
        const sn = sin(a);
        const dx = p.x.sub(hx);
        const dy = p.y.sub(hy);
        p.assign(vec3(dx.mul(c).sub(dy.mul(sn)).add(hx), dx.mul(sn).add(dy.mul(c)).add(hy), p.z));
        n.assign(vec3(n.x.mul(c).sub(n.y.mul(sn)), n.x.mul(sn).add(n.y.mul(c)), n.z));
      }
      normalLocal.assign(yaw(n, extra.x));
      const world = inst.xyz.add(yaw(p, extra.x).mul(inst.w)).toVar();
      if (spec.sway) {
        const wind = o.wind.offset(world.xz);
        world.addAssign(vec3(wind.x, 0, wind.y).mul(p.y.clamp(0, 1).mul(spec.sway)));
      }
      return world;
    })();
    if (spec.sway) m.receivedShadowPositionNode = positionLocal.add(o.ctx.lightDir.mul(0.25));
    this.materials.push(m);
    return m;
  }

  flush(): void {
    for (const k of KIT_KINDS) this.pools[k].flush();
  }

  counts(): Record<KitKind, number> {
    const out = {} as Record<KitKind, number>;
    for (const k of KIT_KINDS) out[k] = this.pools[k].used;
    return out;
  }

  dispose(): void {
    for (const k of KIT_KINDS) {
      const p = this.pools[k];
      p.mesh.removeFromParent();
      p.geometry.dispose();
    }
    for (const m of this.materials) m.dispose();
  }
}

// ------------------------------------------------------------------ placement

export interface Placement {
  kind: KitKind;
  x: number;
  z: number;
  /** Sink below the ground (m), so posts and columns never float on a slope. */
  sink: number;
  scale: number;
  yaw: number;
}

/** Spacing of fence posts along the road (one fence instance per step). */
export const FENCE_STEP = 2.5;
/** Spacing of lamps along the road. */
export const LAMP_STEP = 72;

/**
 * Where the kit's props go on one chunk. Pure and deterministic: the same
 * chunk always gets the same props, so a chunk dropped and built again matches.
 */
export function planKit(world: World, cx: number, cz: number, size: number, density: number): Placement[] {
  const out: Placement[] = [];
  const x0 = cx * size;
  const z0 = cz * size;
  const h = (k: number) => hash2(cx, cz, world.seed + 5011 + k * 613);
  const roadOff = (x: number, z: number) => Math.abs(world.roadDistance(x, z));
  const inside = (x: number, z: number) => x >= x0 && x < x0 + size && z >= z0 && z < z0 + size;
  const dry = (x: number, z: number) => world.canGrow(x, z);
  // Beside the road (fences, lamps stand on the verge, where nothing grows).
  const offWater = (x: number, z: number) => {
    const w = world.water(x, z);
    return !w || w.d > 1.2;
  };

  // Landmarks: at most one of each per chunk, rare.
  const spot = (k: number, margin = 8) => [x0 + margin + h(k) * (size - 2 * margin), z0 + margin + h(k + 1) * (size - 2 * margin)] as const;
  {
    const [x, z] = spot(1);
    const kind: KitKind = h(3) < 0.5 ? 'basalt' : 'basaltWide';
    if (h(2) < 0.32 && dry(x, z) && roadOff(x, z) > 13 && world.ground(x, z, world.normalY(x, z, 2)) !== 'water') {
      out.push({ kind, x, z, sink: 0.1, scale: 0.85 + 0.5 * h(4), yaw: h(5) * Math.PI * 2 });
    }
  }
  {
    // A camp in a flat clearing a little way off the road.
    const z = z0 + 8 + h(11) * (size - 16);
    const side = h(14) < 0.5 ? -1 : 1;
    const x = world.roadX(z) + side * (15 + 12 * h(15));
    if (h(12) < 0.35 && inside(x, z) && dry(x, z) && world.normalY(x, z, 3) > 0.9 && world.forest(x, z) < 0.65) {
      // Tent door (local +z) towards the road.
      out.push({ kind: 'camp', x, z, sink: 0.05, scale: 1, yaw: (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (h(13) - 0.5) * 0.6 });
    }
  }
  {
    // Standing stones in an open field, in sight of the road.
    const z = z0 + 8 + h(21) * (size - 16);
    const x = world.roadX(z) + (h(25) < 0.5 ? -1 : 1) * (18 + 22 * h(26));
    if (h(22) < 0.4 && inside(x, z) && dry(x, z) && world.normalY(x, z, 3) > 0.88 && world.forest(x, z) < 0.55) {
      out.push({ kind: 'stones', x, z, sink: 0.2, scale: 0.9 + 0.3 * h(23), yaw: h(24) * Math.PI * 2 });
    }
  }
  {
    // A windmill up on a rise beside the road, where it shows against the sky.
    const z = z0 + 8 + h(31) * (size - 16);
    const side = h(34) < 0.5 ? -1 : 1;
    const x = world.roadX(z) + side * (26 + 26 * h(35));
    if (h(32) < 0.6 && inside(x, z) && dry(x, z) && world.height(x, z) > world.roadHeight(z) + 1.5 && world.normalY(x, z, 3) > 0.9 && world.forest(x, z) < 0.55) {
      // Sails (local +z) face the road.
      out.push({ kind: 'windmill', x, z, sink: 0.4, scale: 1, yaw: (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (h(33) - 0.5) * 0.8 });
    }
  }

  // Along the road: fence runs and lamps, on whichever chunk holds the spot.
  for (let z = Math.ceil(z0 / FENCE_STEP) * FENCE_STEP; z < z0 + size; z += FENCE_STEP) {
    const slope = world.roadSlope(z);
    const k = Math.sqrt(1 + slope * slope);
    const run = Math.floor(z / 40);
    for (const side of [-1, 1]) {
      const x = world.roadX(z) + side * 5.6 * k;
      if (!inside(x, z)) continue;
      const on = hash2(run, side, world.seed + 911) < 0.4 && world.forest(x, z) < 0.5 && offWater(x, z);
      // A gap now and then, like a fallen rail.
      if (on && hash2(Math.round(z), side, world.seed + 912) > 0.08) {
        out.push({ kind: 'fence', x, z, sink: 0, scale: 1, yaw: Math.atan(slope) });
      }
    }
  }
  for (let z = Math.ceil(z0 / LAMP_STEP) * LAMP_STEP; z < z0 + size; z += LAMP_STEP) {
    const i = Math.round(z / LAMP_STEP);
    if (hash2(Math.floor(i / 5), 0, world.seed + 931) > 0.7) continue;
    const slope = world.roadSlope(z);
    const side = i % 2 ? 1 : -1;
    const x = world.roadX(z) + side * 4.9 * Math.sqrt(1 + slope * slope);
    if (!inside(x, z) || !offWater(x, z)) continue;
    // Lantern arm (local +z) reaches over the road.
    out.push({ kind: 'lamp', x, z, sink: 0, scale: 1, yaw: Math.atan(slope) + (side > 0 ? -Math.PI / 2 : Math.PI / 2) });
  }

  // Small things on an 8 m grid.
  const cell = 8;
  const cells = size / cell;
  const flowers: KitKind[] = ['flowersPink', 'flowersGold', 'flowersLilac'];
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const gx = cx * cells + i;
      const gz = cz * cells + j;
      const r = (k: number) => hash2(gx, gz, world.seed + 7331 + k * 977);
      const x = x0 + (i + r(1)) * cell;
      const z = z0 + (j + r(2)) * cell;
      if (!dry(x, z)) continue;
      const fo = world.forest(x, z);
      const ny = world.normalY(x, z, 1.5);
      const ground = world.ground(x, z, ny);
      if (ground === 'grass' && fo < 0.5 && r(3) < 0.07 * density) {
        out.push({ kind: flowers[Math.floor(r(4) * 3)]!, x, z, sink: 0, scale: 0.8 + 0.5 * r(5), yaw: r(6) * Math.PI * 2 });
      } else if (fo > 0.5 && ny > 0.85 && r(7) < 0.05 * density) {
        out.push({ kind: 'mushrooms', x, z, sink: 0.02, scale: 0.9 + 0.6 * r(8), yaw: r(9) * Math.PI * 2 });
      } else if (fo > 0.42 && fo < 0.72 && ny > 0.85 && r(10) < 0.035 * density) {
        out.push({ kind: r(11) < 0.55 ? 'log' : 'stump', x, z, sink: 0.08, scale: 0.8 + 0.4 * r(12), yaw: r(13) * Math.PI * 2 });
      } else if ((ground === 'grass' || ground === 'dry') && fo < 0.3 && ny > 0.95 && roadOff(x, z) > 9 && r(14) < 0.012 * density) {
        out.push({ kind: 'hay', x, z, sink: 0.05, scale: 0.9 + 0.2 * r(15), yaw: r(16) * Math.PI * 2 });
      }
    }
  }
  return out;
}
