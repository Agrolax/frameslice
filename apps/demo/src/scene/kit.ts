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
  OctahedronGeometry,
  Matrix4,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type Group,
  type Node,
} from "three/webgpu";
import {
  Fn,
  abs,
  attribute,
  cos,
  float,
  fract,
  mix,
  normalLocal,
  positionLocal,
  pow,
  sin,
  step,
  vec3,
} from "three/tsl";
import {
  defaultMaterial,
  InstancePool,
  type ShadingContext,
  type Wind,
} from "./foliage";
import { linear } from "./palette";
import { hash2, type World } from "./terrain";
import {
  CAMERA_STEP,
  RAMP_HALF_WIDTH,
  RAMP_HEIGHT,
  RAMP_LENGTH,
  RAMP_STEP,
  TUNNEL_LENGTH,
  TUNNEL_PIECE,
  TUNNEL_STEP,
  cameraZ,
  featuresIn,
  rampZ,
  tunnelAround,
  tunnelStart,
} from "./road";

type RGB = readonly [number, number, number];
const C = (hex: number): RGB => linear(hex);

// ------------------------------------------------------------------ builder

interface PartOpts {
  /** Colour of faces pointing up (|normal.y| > 0.7), e.g. a lighter cut end or a mossy top. */
  top?: RGB;
  glow?: number;
  spin?: number;
  /** A number per part (e.g. which flower head), for a colour picked in the shader. 0 = keep its colour. */
  tag?: number;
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
  private tag: number[] = [];
  private readonly a = new Vector3();
  private readonly b = new Vector3();
  private readonly c = new Vector3();
  private readonly n = new Vector3();

  add(g: BufferGeometry, m: Matrix4, colour: RGB, o: PartOpts = {}): this {
    const geo = g.index ? g.toNonIndexed() : g;
    geo.applyMatrix4(m);
    const p = geo.getAttribute("position");
    for (let i = 0; i < p.count; i += 3) {
      this.a.fromBufferAttribute(p, i);
      this.b.fromBufferAttribute(p, i + 1);
      this.c.fromBufferAttribute(p, i + 2);
      this.n
        .subVectors(this.c, this.b)
        .cross(this.b.clone().sub(this.a).negate())
        .normalize();
      const rgb = o.top && Math.abs(this.n.y) > 0.7 ? o.top : colour;
      for (const v of [this.a, this.b, this.c]) {
        this.pos.push(v.x, v.y, v.z);
        this.col.push(rgb[0], rgb[1], rgb[2]);
        this.glow.push(o.glow ?? 0);
        this.spin.push(o.spin ?? 0);
        this.tag.push(o.tag ?? 0);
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
    g.setAttribute(
      "position",
      new BufferAttribute(new Float32Array(this.pos), 3),
    );
    g.setAttribute("color", new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute("glow", new BufferAttribute(new Float32Array(this.glow), 1));
    g.setAttribute("spin", new BufferAttribute(new Float32Array(this.spin), 1));
    g.setAttribute("tag", new BufferAttribute(new Float32Array(this.tag), 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

const _q = new Quaternion();
const _e = new Euler();
/** A placement matrix: position, rotation (x, y, z in radians), scale. */
export function at(
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = sx,
  sz = sx,
): Matrix4 {
  return new Matrix4().compose(
    new Vector3(x, y, z),
    _q.setFromEuler(_e.set(rx, ry, rz)),
    new Vector3(sx, sy, sz),
  );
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
const PETAL = C(0xffffff);
const EYE = C(0xffc93c);
const STEM_DARK = C(0x4f7a2a);
const BENCH = C(0xb5703f);
const BENCH_TOP = C(0xc9864f);
const BRICKS = [C(0xb5523b), C(0xc4634a), C(0xa3462f)];
const CRATE = C(0xd8352a);
const BAND = C(0xffc32e);
const PIN = C(0xf7f3ea);
const PIN_BAND = C(0xd8352a);
const BALL = C(0x3b4cc0);
const LANE = C(0xe8d5a8);
const CONE = C(0xff7a1a);
const WHITE = C(0xfbf7ef);
const MOON = C(0xffe28a);
const LANTERNS = [
  C(0xff6b6b),
  C(0xffb347),
  C(0xffe066),
  C(0x7bd389),
  C(0x6ec6ff),
  C(0xc792ea),
];
const AWNING = C(0xe2483d);
const COOKIE = C(0xc98c4a);
const CHIP = C(0x4a2c1d);
const TURBINE = C(0xf4f2ee);
const TURBINE_SHADE = C(0xd9d6d0);
const STRIPE = C(0xd8352a);
const CONCRETE = C(0xc9c2b6);
const CONCRETE_DARK = C(0x9d978c);
const TURF = C(0x9fb54a);
const EARTH = C(0x8a6a45);
const STEEL = C(0x6d7178);
const SIGN = C(0xfbf7ef);
const INK = C(0x222222);
const TUNNEL_LIGHT = C(0xffe6a8);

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
        b.add(
          new CylinderGeometry(rr, rr, cut + below, 6),
          at(x, (cut - below) / 2, z, 0, Math.PI / 6 + r() * 0.1),
          side,
          { top: BASALT_TOP },
        );
        b.add(
          new CylinderGeometry(rr * 0.97, rr * 0.97, h - cut - 0.05, 6),
          at(
            x,
            cut + 0.05 + (h - cut - 0.05) / 2,
            z,
            (r() - 0.5) * 0.06,
            Math.PI / 6 + r() * 0.2,
            (r() - 0.5) * 0.06,
          ),
          side,
          { top },
        );
      } else {
        b.add(
          new CylinderGeometry(rr, rr, h + below, 6),
          at(x, (h - below) / 2, z, 0, Math.PI / 6 + (r() - 0.5) * 0.12),
          side,
          { top },
        );
      }
    }
  }
  return b.build();
}

/** One 2.5 m length of rail fence along local z: two posts, two rails. */
export function fenceGeometry(): BufferGeometry {
  const b = new Builder();
  for (const z of [-1.25, 1.25])
    b.add(
      new BoxGeometry(0.16, 1.7, 0.16),
      at(0, 0.3, z, 0.04, 0, 0.03),
      WOOD_DARK,
      { top: WOOD_CUT },
    );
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
  b.add(
    new CylinderGeometry(0.27, 0.27, 0.02, 7),
    at(1.3, 0.22, 0, 0, 0, Math.PI / 2),
    WOOD_CUT,
  );
  b.add(
    new CylinderGeometry(0.31, 0.31, 0.02, 7),
    at(-1.3, 0.22, 0, 0, 0, Math.PI / 2),
    WOOD_CUT,
  );
  b.add(
    new CylinderGeometry(0.05, 0.08, 0.5, 5),
    at(0.3, 0.55, 0.1, 0.5, 0, -0.3),
    WOOD_DARK,
  );
  return b.build();
}

/** A tree stump with a few roots and a pale top. */
export function stumpGeometry(): BufferGeometry {
  const b = new Builder();
  b.add(new CylinderGeometry(0.38, 0.48, 1.0, 8), at(0, 0.05, 0), WOOD_DARK, {
    top: WOOD_CUT,
  });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    b.add(
      new BoxGeometry(0.16, 0.2, 0.6),
      at(
        Math.cos(a) * 0.45,
        -0.02,
        Math.sin(a) * 0.45,
        0,
        -a + Math.PI / 2,
        0.25,
      ),
      WOOD_DARK,
    );
  }
  return b.build();
}

/** Round hay bales, one lying and one standing. */
export function hayGeometry(): BufferGeometry {
  const b = new Builder();
  b.add(
    new CylinderGeometry(0.75, 0.75, 1.4, 12),
    at(0, 0.68, 0, Math.PI / 2, 0.3, 0),
    HAY,
    { top: HAY_END },
  );
  b.add(new CylinderGeometry(0.72, 0.72, 1.35, 12), at(1.9, 0.6, 0.6), HAY, {
    top: HAY_END,
  });
  return b.build();
}

/** An empty campsite: a tent, a ring of stones round glowing embers, firewood, a crate. */
export function campGeometry(): BufferGeometry {
  const b = new Builder();
  // Tent: a triangular prism along z, a flat side down.
  b.add(
    new CylinderGeometry(1.3, 1.3, 2.6, 3),
    at(0, 0.62, 0, Math.PI / 2, 0, Math.PI / 2),
    TENT,
    { top: TENT },
  );
  b.add(
    new CylinderGeometry(0.5, 0.5, 0.02, 3),
    at(0, 0.3, 1.31, Math.PI / 2, 0, Math.PI / 2),
    TENT_DOOR,
  );
  b.add(new BoxGeometry(0.06, 0.06, 3.2), at(0, 1.27, 0), WOOD_DARK);
  // Fire ring.
  const fx = 0.4;
  const fz = 3.2;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    b.add(
      new DodecahedronGeometry(0.2, 0),
      at(
        fx + Math.cos(a) * 0.7,
        0.08,
        fz + Math.sin(a) * 0.7,
        a,
        a * 2,
        0,
        1,
        0.75,
        1,
      ),
      i % 2 ? STONE : STONE_DARK,
    );
  }
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    b.add(
      new CylinderGeometry(0.06, 0.07, 0.9, 5),
      at(fx + Math.cos(a) * 0.15, 0.2, fz + Math.sin(a) * 0.15, 0, -a, 1.1),
      WOOD_DARK,
    );
  }
  b.add(
    new IcosahedronGeometry(0.28, 0),
    at(fx, 0.12, fz, 0, 0, 0, 1, 0.6, 1),
    EMBER,
    { glow: 1 },
  );
  // Firewood stack and a crate.
  for (let i = 0; i < 5; i++)
    b.add(
      new CylinderGeometry(0.11, 0.11, 1.1, 6),
      at(
        -1.9,
        0.12 + (i > 2 ? 0.2 : 0),
        1.4 + (i % 3) * 0.23 + (i > 2 ? 0.11 : 0),
        Math.PI / 2,
        0,
        0,
      ),
      WOOD,
      { top: WOOD_CUT },
    );
  b.add(new BoxGeometry(0.7, 0.6, 0.7), at(2.0, 0.3, 1.6, 0, 0.4, 0), WOOD, {
    top: WOOD_CUT,
  });
  return b.build();
}

/** A lamp post: dark iron, a crossbar, a lantern that glows at night. */
export function lampGeometry(): BufferGeometry {
  const b = new Builder();
  b.add(new CylinderGeometry(0.07, 0.1, 3.8, 6), at(0, 1.4, 0), IRON);
  b.add(new BoxGeometry(0.07, 0.07, 0.8), at(0, 3.2, 0.35), IRON);
  b.add(new BoxGeometry(0.34, 0.42, 0.34), at(0, 2.88, 0.7), LAMP, { glow: 1 });
  b.add(
    new ConeGeometry(0.3, 0.22, 4),
    at(0, 3.2, 0.7, 0, Math.PI / 4, 0),
    IRON,
  );
  return b.build();
}

/** Standing stones: two uprights with a lintel, and three more in a broken ring. */
export function stonesGeometry(): BufferGeometry {
  const b = new Builder();
  const r = seeded(77);
  b.add(new BoxGeometry(0.8, 3.4, 0.6), at(-0.9, 1.2, 0, 0, 0, 0.03), STONE, {
    top: MOSS,
  });
  b.add(new BoxGeometry(0.8, 3.2, 0.6), at(0.9, 1.1, 0, 0, 0, -0.02), STONE, {
    top: MOSS,
  });
  b.add(
    new BoxGeometry(2.9, 0.6, 0.7),
    at(0, 3.0, 0, 0, 0.03, 0.02),
    STONE_DARK,
    { top: MOSS },
  );
  for (let i = 0; i < 3; i++) {
    const a = 1.2 + i * 1.3;
    const h = 1.6 + r() * 1.4;
    b.add(
      new BoxGeometry(0.7, h, 0.5),
      at(
        Math.cos(a) * 4,
        h / 2 - 0.6,
        Math.sin(a) * 4,
        (r() - 0.5) * 0.2,
        -a,
        (r() - 0.5) * 0.25,
      ),
      i % 2 ? STONE_DARK : STONE,
      { top: MOSS },
    );
  }
  // One fallen.
  b.add(
    new BoxGeometry(2.2, 0.55, 0.6),
    at(-3.4, 0.15, -2.2, 0, 0.7, 0.05),
    STONE_DARK,
    { top: MOSS },
  );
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
  b.add(
    new BoxGeometry(0.4, 0.5, 0.1),
    at(0.6, 3.6, 1.06, -0.08, 0.35),
    WOOD_DARK,
  );
  const [hx, hy, hz] = WINDMILL_HUB;
  b.add(
    new CylinderGeometry(0.22, 0.22, 0.5, 8),
    at(hx, hy, hz, Math.PI / 2),
    WOOD_DARK,
    { spin: 1 },
  );
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    b.add(
      new BoxGeometry(0.1, 3.4, 0.08),
      at(hx + ux * 1.7, hy + uy * 1.7, hz + 0.18, 0, 0, a - Math.PI / 2),
      WOOD,
      { spin: 1 },
    );
    // The sail sits to one side of its spar.
    const px = -uy * 0.38;
    const py = ux * 0.38;
    b.add(
      new BoxGeometry(0.62, 2.6, 0.04),
      at(
        hx + ux * 2.0 + px,
        hy + uy * 2.0 + py,
        hz + 0.22,
        0,
        0,
        a - Math.PI / 2,
      ),
      SAIL,
      { spin: 1 },
    );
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
    b.add(
      new SphereGeometry(cap, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2),
      at(x, h - 0.01, z, (r() - 0.5) * 0.3, 0, (r() - 0.5) * 0.3, 1, 0.75, 1),
      seed % 2 ? CAP_RED : CAP_TAN,
    );
  }
  return b.build();
}

/** A patch of small flowers in two colours, on stems (Bruno's are white; these add colour). */
export function flowerPatchGeometry(
  seed: number,
  colours: readonly RGB[],
): BufferGeometry {
  const b = new Builder();
  const r = seeded(seed);
  for (let i = 0; i < 14; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 1.3;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    const h = 0.3 + r() * 0.32;
    b.add(new BoxGeometry(0.025, h, 0.025), at(x, h / 2, z), STEM);
    b.add(
      new IcosahedronGeometry(0.1, 0),
      at(x, h + 0.02, z, r(), r(), r(), 1, 0.55, 1),
      colours[i % colours.length]!,
      { top: colours[i % colours.length] },
    );
    if (r() < 0.5)
      b.add(
        new BoxGeometry(0.12, 0.015, 0.05),
        at(x, h * 0.45, z, 0, r() * 6, 0.3),
        STEM,
      );
  }
  return b.build();
}

/**
 * A meadow patch of flowers in every colour: each head gets its own `tag`, and
 * the shader picks a colour for it from the patch's place in the world, so no
 * two patches match. Daisy heads (a ring of petals round a yellow eye) and
 * little cups, on stems with a leaf or two.
 */
export function flowerMixGeometry(seed: number): BufferGeometry {
  const b = new Builder();
  const r = seeded(seed);
  for (let i = 0; i < 15; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 1.5;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    const h = 0.34 + r() * 0.46;
    const tag = i + 1;
    const tilt = (r() - 0.5) * 0.5;
    b.add(
      new BoxGeometry(0.022, h, 0.022),
      at(x, h / 2, z, tilt * 0.3, 0, tilt * 0.3),
      STEM,
    );
    if (r() < 0.55) {
      // Daisy: a five-sided flat head round an eye.
      b.add(
        new CylinderGeometry(0.13, 0.1, 0.025, 5),
        at(x, h + 0.01, z, (r() - 0.5) * 0.4, r() * 6, (r() - 0.5) * 0.4),
        PETAL,
        { tag },
      );
      b.add(
        new OctahedronGeometry(0.045, 0),
        at(x, h + 0.035, z, 0, 0, 0, 1, 0.6, 1),
        EYE,
      );
    } else {
      // A cup, open to the sky.
      b.add(
        new ConeGeometry(0.1, 0.17, 6, 1, true),
        at(x, h + 0.08, z, Math.PI),
        PETAL,
        { tag },
      );
      b.add(new OctahedronGeometry(0.03, 0), at(x, h + 0.03, z), EYE);
    }
    if (r() < 0.6)
      b.add(
        new BoxGeometry(0.11, 0.012, 0.045),
        at(x + 0.04, h * 0.4, z, 0, r() * 6, 0.35),
        STEM,
      );
  }
  return b.build();
}

/**
 * Glowing flowers: tall, thin stems bowing under round bulbs that glow (a
 * little by day, brightly at night), in colours picked per bulb like the
 * meadow flowers. In the spirit of the luminous plants of Over the Hill (Funselektor).
 */
export function glowFlowerGeometry(seed: number): BufferGeometry {
  const b = new Builder();
  const r = seeded(seed);
  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * 1.1;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    const h = 0.65 + r() * 0.6;
    const lean = 0.12 + r() * 0.15;
    const tag = i + 1;
    // A stem in two pieces, the top one bent over.
    b.add(new BoxGeometry(0.03, h * 0.6, 0.03), at(x, h * 0.3, z), STEM_DARK);
    const tx = x + Math.cos(a) * lean;
    const tz = z + Math.sin(a) * lean;
    b.add(
      new BoxGeometry(0.026, h * 0.45, 0.026),
      at(
        (x + tx) / 2,
        h * 0.8,
        (z + tz) / 2,
        Math.sin(a) * 0.5,
        0,
        -Math.cos(a) * 0.5,
      ),
      STEM_DARK,
    );
    b.add(
      new IcosahedronGeometry(0.13 + r() * 0.06, 0),
      at(tx, h + 0.02, tz, r(), r(), r(), 1, 1.15, 1),
      PETAL,
      { tag, glow: 1 },
    );
    b.add(
      new BoxGeometry(0.18, 0.014, 0.07),
      at(x, h * 0.25, z, 0, r() * 6, 0.4),
      STEM_DARK,
    );
  }
  return b.build();
}

/** A park bench (his Benches): slatted seat and back on dark iron legs. */
export function benchGeometry(): BufferGeometry {
  const b = new Builder();
  for (const x of [-0.85, 0.85]) {
    b.add(new BoxGeometry(0.08, 0.48, 0.5), at(x, 0.24, 0), IRON);
    b.add(new BoxGeometry(0.08, 0.6, 0.08), at(x, 0.72, -0.24, -0.2), IRON);
  }
  for (let i = 0; i < 3; i++)
    b.add(
      new BoxGeometry(2.0, 0.05, 0.13),
      at(0, 0.5, -0.17 + i * 0.16),
      BENCH,
      { top: BENCH_TOP },
    );
  for (let i = 0; i < 2; i++)
    b.add(
      new BoxGeometry(2.0, 0.13, 0.05),
      at(0, 0.72 + i * 0.2, -0.27 - i * 0.04, -0.2),
      BENCH,
    );
  return b.build();
}

/** A pile of bricks (his Bricks): a half-built wall and a few spilled on the grass. */
export function bricksGeometry(): BufferGeometry {
  const b = new Builder();
  const r = seeded(41);
  const bw = 0.44;
  for (let row = 0; row < 5; row++) {
    const n = 6 - Math.floor(row * 1.1);
    for (let i = 0; i < n; i++) {
      const x = (i - n / 2 + 0.5) * (bw + 0.02) + (row % 2 ? bw / 2 : 0) - 0.4;
      b.add(
        new BoxGeometry(bw, 0.2, 0.22),
        at(x, 0.1 + row * 0.21, 0, 0, (r() - 0.5) * 0.05),
        BRICKS[Math.floor(r() * BRICKS.length)]!,
      );
    }
  }
  for (let i = 0; i < 6; i++) {
    b.add(
      new BoxGeometry(bw, 0.2, 0.22),
      at(
        0.6 + r() * 1.6,
        0.1,
        0.5 + r() * 1.2,
        (r() - 0.5) * 0.3,
        r() * 6,
        r() < 0.3 ? Math.PI / 2 : 0,
      ),
      BRICKS[i % BRICKS.length]!,
    );
  }
  return b.build();
}

/** His explosive crates: a red stack with yellow bands, one fallen off. */
export function cratesGeometry(): BufferGeometry {
  const b = new Builder();
  const crate = (x: number, y: number, z: number, ry: number, rz = 0) => {
    b.add(new BoxGeometry(0.8, 0.8, 0.8), at(x, y, z, 0, ry, rz), CRATE, {
      top: CRATE,
    });
    b.add(
      new BoxGeometry(0.84, 0.14, 0.84),
      at(x, y + 0.2, z, 0, ry, rz),
      BAND,
    );
    b.add(
      new BoxGeometry(0.84, 0.14, 0.84),
      at(x, y - 0.2, z, 0, ry, rz),
      BAND,
    );
  };
  crate(0, 0.4, 0, 0.1);
  crate(0.86, 0.4, 0.1, -0.15);
  crate(0.4, 1.2, 0.05, 0.4);
  crate(-1.1, 0.35, 0.9, 0.9, 0.4);
  return b.build();
}

/** A bowling set (his Bowling area): ten pins in their triangle and a ball rolling up. */
export function bowlingGeometry(): BufferGeometry {
  const b = new Builder();
  const pin = (x: number, z: number) => {
    b.add(new CylinderGeometry(0.07, 0.11, 0.42, 8), at(x, 0.21, z), PIN);
    b.add(new SphereGeometry(0.1, 8, 6), at(x, 0.5, z), PIN);
    b.add(
      new CylinderGeometry(0.075, 0.075, 0.06, 8),
      at(x, 0.36, z),
      PIN_BAND,
    );
  };
  for (let row = 0; row < 4; row++)
    for (let i = 0; i <= row; i++) pin((i - row / 2) * 0.32, row * 0.3);
  b.add(new SphereGeometry(0.28, 12, 8), at(0.2, 0.28, -2.4), BALL);
  // A pale lane under them.
  b.add(new BoxGeometry(1.6, 0.04, 4.4), at(0, 0.0, -0.9), LANE);
  return b.build();
}

/** Traffic cones (his Circuit area) around a slalom. */
export function conesGeometry(): BufferGeometry {
  const b = new Builder();
  for (let i = 0; i < 6; i++) {
    const x = (i % 2 ? 1 : -1) * 0.9;
    const z = i * 1.5 - 3.7;
    const fallen = i === 3;
    b.add(new BoxGeometry(0.46, 0.05, 0.46), at(x, 0.025, z), CONE);
    b.add(
      new ConeGeometry(0.17, 0.6, 8),
      at(
        x,
        fallen ? 0.17 : 0.33,
        z,
        fallen ? Math.PI / 2 : 0,
        0,
        fallen ? 0.3 : 0,
      ),
      CONE,
    );
    b.add(
      new CylinderGeometry(0.105, 0.125, 0.09, 8),
      at(
        x,
        fallen ? 0.17 : 0.32,
        z,
        fallen ? Math.PI / 2 : 0,
        0,
        fallen ? 0.3 : 0,
      ),
      WHITE,
    );
  }
  return b.build();
}

/** His Toilet area's joke: a lone wooden outhouse with a moon cut in the door. */
export function outhouseGeometry(): BufferGeometry {
  const b = new Builder();
  b.add(new BoxGeometry(1.2, 2.1, 1.2), at(0, 1.05, 0), WOOD, {
    top: WOOD_CUT,
  });
  b.add(new BoxGeometry(1.5, 0.1, 1.5), at(0, 2.22, 0, 0.12), ROOF);
  b.add(new BoxGeometry(0.8, 1.7, 0.05), at(0, 0.9, 0.62), WOOD_DARK);
  b.add(
    new TorusGeometry(0.11, 0.035, 4, 10, Math.PI * 1.3),
    at(0, 1.5, 0.65, 0, 0, 0.6),
    MOON,
    { glow: 1 },
  );
  b.add(new BoxGeometry(0.06, 0.06, 0.08), at(0.3, 0.95, 0.66), IRON);
  return b.build();
}

/** His Lanterns: a string of paper lanterns between two posts, glowing at night. */
export function lanternsGeometry(): BufferGeometry {
  const b = new Builder();
  const span = 6;
  for (const x of [-span / 2, span / 2])
    b.add(new CylinderGeometry(0.07, 0.09, 3.4, 6), at(x, 1.6, 0), WOOD_DARK);
  const n = 7;
  for (let i = 0; i < n; i++) {
    const t = (i + 1) / (n + 1);
    const x = -span / 2 + t * span;
    const y = 3.1 - Math.sin(t * Math.PI) * 0.55;
    const next = -span / 2 + ((i + 2) / (n + 1)) * span;
    if (i < n - 1)
      b.add(
        new BoxGeometry(span / (n + 1), 0.02, 0.02),
        at((x + next) / 2, y + 0.18, 0),
        IRON,
      );
    b.add(new BoxGeometry(0.02, 0.18, 0.02), at(x, y + 0.08, 0), IRON);
    b.add(
      new SphereGeometry(0.16, 8, 6),
      at(x, y - 0.1, 0, 0, 0, 0, 1, 1.3, 1),
      LANTERNS[i % LANTERNS.length]!,
      { glow: 1 },
    );
  }
  b.add(
    new BoxGeometry(span * 0.14, 0.02, 0.02),
    at(-span / 2 + span * 0.07, 2.98, 0),
    IRON,
  );
  b.add(
    new BoxGeometry(span * 0.14, 0.02, 0.02),
    at(span / 2 - span * 0.07, 2.98, 0),
    IRON,
  );
  return b.build();
}

/** His Cookie area: a little stand with a striped awning and a giant cookie on top. */
export function standGeometry(): BufferGeometry {
  const b = new Builder();
  b.add(new BoxGeometry(2.2, 1.0, 1.0), at(0, 0.5, 0), WOOD, { top: WOOD_CUT });
  b.add(new BoxGeometry(2.3, 0.08, 1.1), at(0, 1.02, 0), WOOD_DARK);
  for (const x of [-1.05, 1.05])
    b.add(new BoxGeometry(0.1, 2.4, 0.1), at(x, 1.2, -0.45), WOOD_DARK);
  for (let i = 0; i < 6; i++)
    b.add(
      new BoxGeometry(2.4 / 6, 0.06, 1.4),
      at(-1.2 + (i + 0.5) * (2.4 / 6), 2.35, 0.15, 0.28),
      i % 2 ? WHITE : AWNING,
    );
  // The sign: a giant cookie with chips.
  b.add(
    new CylinderGeometry(0.55, 0.55, 0.12, 12),
    at(0, 3.0, -0.45, Math.PI / 2),
    COOKIE,
    { top: COOKIE },
  );
  const r = seeded(5);
  for (let i = 0; i < 7; i++) {
    const a = r() * Math.PI * 2;
    const d = r() * 0.4;
    b.add(
      new BoxGeometry(0.08, 0.08, 0.05),
      at(Math.cos(a) * d, 3.0 + Math.sin(a) * d, -0.38, 0, 0, a),
      CHIP,
    );
  }
  // A plate of cookies on the counter.
  for (let i = 0; i < 4; i++)
    b.add(
      new CylinderGeometry(0.11, 0.11, 0.04, 8),
      at(-0.5 + i * 0.3, 1.1 + (i === 1 ? 0.04 : 0), 0.1),
      COOKIE,
    );
  return b.build();
}

// ------------------------------------------------------------------ landmarks (ours)

/** Where a turbine's rotor turns, in its own space. */
export const TURBINE_HUB = [0, 24, 1.9] as const;

/** A wind turbine: tapered white tower, nacelle, three long blades that turn with the wind. */
export function turbineGeometry(): BufferGeometry {
  const b = new Builder();
  b.add(new CylinderGeometry(0.5, 0.95, 24, 12), at(0, 12, 0), TURBINE);
  b.add(new CylinderGeometry(1.4, 1.6, 0.5, 12), at(0, 0.1, 0), CONCRETE_DARK);
  b.add(new BoxGeometry(1.2, 1.2, 3.2), at(0, 24, 0.1), TURBINE_SHADE);
  const [hx, hy, hz] = TURBINE_HUB;
  b.add(
    new ConeGeometry(0.55, 1.0, 10),
    at(hx, hy, hz + 0.25, Math.PI / 2),
    TURBINE,
    { spin: 1 },
  );
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI / 2;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    // A blade: a flat four-sided cone, root at the hub, tip outwards, with a red tip.
    b.add(
      new ConeGeometry(0.42, 10, 4),
      at(hx + ux * 5.4, hy + uy * 5.4, hz, 0, 0, a - Math.PI / 2, 1, 1, 0.3),
      TURBINE,
      { spin: 1 },
    );
    b.add(
      new ConeGeometry(0.1, 0.9, 4),
      at(
        hx + ux * 10.05,
        hy + uy * 10.05,
        hz,
        0,
        0,
        a - Math.PI / 2,
        1,
        1,
        0.3,
      ),
      STRIPE,
      { spin: 1 },
    );
  }
  return b.build();
}

/** Height of a lighthouse's lantern above its base, for the beam. */
export const LANTERN_Y = 13.2;

/** A lighthouse: red and white bands on a rocky base, a lantern that lights up at night. */
export function lighthouseGeometry(): BufferGeometry {
  const b = new Builder();
  const r = seeded(41);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + r();
    b.add(
      new DodecahedronGeometry(0.9 + r() * 0.6, 0),
      at(Math.cos(a) * 2.3, 0.3, Math.sin(a) * 2.3, r(), r(), r()),
      STONE,
      { top: STONE_DARK },
    );
  }
  const bands = 4;
  for (let i = 0; i < bands; i++) {
    const r0 = 1.75 - (i / bands) * 0.6;
    const r1 = 1.75 - ((i + 1) / bands) * 0.6;
    b.add(
      new CylinderGeometry(r1, r0, 3, 14),
      at(0, 1.5 + i * 3, 0),
      i % 2 ? WHITE : STRIPE,
    );
  }
  b.add(new BoxGeometry(0.8, 1.5, 0.2), at(0, 0.75, 1.72), WOOD_DARK);
  b.add(new CylinderGeometry(1.6, 1.6, 0.25, 14), at(0, 12.2, 0), IRON);
  b.add(new CylinderGeometry(0.85, 0.85, 1.5, 10), at(0, LANTERN_Y, 0), LAMP, {
    glow: 1,
  });
  b.add(new ConeGeometry(1.15, 1.2, 14), at(0, 14.5, 0), STRIPE);
  b.add(new SphereGeometry(0.18, 8, 6), at(0, 15.2, 0), IRON);
  return b.build();
}

/** A wooden jump ramp across the middle of the road, rising along local +z (see road.ts for its size). */
export function rampGeometry(
  length: number,
  height: number,
  halfWidth: number,
): BufferGeometry {
  const b = new Builder();
  const slope = Math.atan2(height, length);
  const deck = Math.hypot(length, height);
  const planks = 6;
  const t = 0.14;
  for (let i = 0; i < planks; i++) {
    const s = (i + 0.5) / planks;
    b.add(
      new BoxGeometry(halfWidth * 2, t, deck / planks - 0.03),
      at(0, height * s - t / 2 / Math.cos(slope), length * s, -slope),
      i % 2 ? WOOD : BENCH_TOP,
    );
  }
  // Yellow rails down both sides, the back wall and two legs.
  for (const x of [-halfWidth - 0.06, halfWidth + 0.06]) {
    b.add(
      new BoxGeometry(0.14, 0.22, deck),
      at(x, height / 2 + 0.02, length / 2, -slope),
      BAND,
    );
    b.add(
      new BoxGeometry(0.16, height * 0.5, 0.16),
      at(x * 0.7, height * 0.25, length * 0.5),
      WOOD_DARK,
    );
  }
  b.add(
    new BoxGeometry(halfWidth * 2, height, 0.14),
    at(0, height / 2, length - 0.07),
    WOOD_DARK,
  );
  // Black and yellow stripes along the top edge, so the end shows from the road.
  for (let i = 0; i < 8; i++) {
    b.add(
      new BoxGeometry((halfWidth * 2) / 8, 0.08, 0.3),
      at(
        -halfWidth + (i + 0.5) * ((halfWidth * 2) / 8),
        height + 0.01,
        length - 0.2,
        -slope,
      ),
      i % 2 ? INK : BAND,
    );
  }
  return b.build();
}

/** Seven-segment digit made of boxes, facing local -z (towards a driver coming along +z). */
function digit(
  b: Builder,
  d: number,
  cx: number,
  cy: number,
  z: number,
  h: number,
  colour: RGB,
): void {
  const segs: Record<number, string> = { 0: "abcdef", 6: "acdefg" };
  const w = h * 0.55;
  const t = h * 0.14;
  // Seen from -z, the driver's right is -x.
  const right = -1;
  const parts: Record<string, [number, number, number, number]> = {
    a: [0, h / 2, w, t],
    d: [0, -h / 2, w, t],
    g: [0, 0, w, t],
    b: [(right * w) / 2, h / 4, t, h / 2],
    c: [(right * w) / 2, -h / 4, t, h / 2],
    f: [(-right * w) / 2, h / 4, t, h / 2],
    e: [(-right * w) / 2, -h / 4, t, h / 2],
  };
  for (const ch of segs[d] ?? "") {
    const [x, y, sw, sh] = parts[ch]!;
    b.add(new BoxGeometry(sw, sh, 0.03), at(cx + x, cy + y, z), colour);
  }
}

/** Where the camera housing hangs on a gantry, in its own space (for the flash). */
export const SPEEDCAM_LENS = [-1.4, 5.45, -0.55] as const;

/** A speed camera gantry over the road: two posts, a beam, a camera box and a 60 sign. */
export function gantryGeometry(): BufferGeometry {
  const b = new Builder();
  for (const x of [-5.8, 5.8]) {
    b.add(new CylinderGeometry(0.16, 0.22, 6.4, 8), at(x, 3.2, 0), STEEL);
    b.add(
      new CylinderGeometry(0.45, 0.5, 0.3, 8),
      at(x, 0.1, 0),
      CONCRETE_DARK,
    );
  }
  b.add(new BoxGeometry(12, 0.4, 0.4), at(0, 6.1, 0), STEEL);
  // The camera: a box hanging under the beam, lens towards oncoming cars.
  b.add(new BoxGeometry(0.1, 0.35, 0.1), at(SPEEDCAM_LENS[0], 5.75, 0), STEEL);
  b.add(
    new BoxGeometry(0.55, 0.45, 0.95),
    at(SPEEDCAM_LENS[0], SPEEDCAM_LENS[1], -0.1),
    BAND,
  );
  b.add(
    new CylinderGeometry(0.14, 0.14, 0.12, 10),
    at(
      SPEEDCAM_LENS[0],
      SPEEDCAM_LENS[1],
      SPEEDCAM_LENS[2] - 0.04,
      Math.PI / 2,
    ),
    INK,
  );
  // The 60 sign on the beam, facing the driver.
  const sx = 2.2;
  const sy = 6.1;
  b.add(
    new CylinderGeometry(0.62, 0.62, 0.06, 20),
    at(sx, sy, -0.24, Math.PI / 2),
    SIGN,
  );
  b.add(new TorusGeometry(0.54, 0.07, 4, 24), at(sx, sy, -0.29), STRIPE);
  digit(b, 6, sx + 0.17, sy, -0.29, 0.42, INK);
  digit(b, 0, sx - 0.17, sy, -0.29, 0.42, INK);
  return b.build();
}

/** Half the inside width of a tunnel, wall to wall. */
export const TUNNEL_HALF = 5.6;

/**
 * One piece of a cut-and-cover tunnel, `depth` long along the road (local z):
 * concrete walls, an arched roof with a light in it, and a grass bank over it.
 */
export function tunnelGeometry(depth: number): BufferGeometry {
  const b = new Builder();
  const W = TUNNEL_HALF;
  const wallH = 4.2;
  for (const s of [-1, 1]) {
    b.add(
      new BoxGeometry(0.7, wallH, depth),
      at(s * (W + 0.35), wallH / 2, 0),
      CONCRETE,
    );
    // The bank outside the wall: earth sides, grass on top.
    b.add(
      new BoxGeometry(7, 1.4, depth),
      at(s * (W + 3.4), wallH + 0.2, 0, 0, 0, -s * 0.62),
      EARTH,
      { top: TURF },
    );
  }
  // The roof: an elliptic arch from wall to wall, in segments.
  const n = 9;
  const rise = 2.6;
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI;
    const a1 = ((i + 1) / n) * Math.PI;
    const x0 = Math.cos(a0) * (W + 0.35);
    const y0 = wallH + Math.sin(a0) * rise;
    const x1 = Math.cos(a1) * (W + 0.35);
    const y1 = wallH + Math.sin(a1) * rise;
    const len = Math.hypot(x1 - x0, y1 - y0) + 0.08;
    b.add(
      new BoxGeometry(len, 0.7, depth),
      at((x0 + x1) / 2, (y0 + y1) / 2, 0, 0, 0, Math.atan2(y1 - y0, x1 - x0)),
      CONCRETE,
    );
  }
  // Grass over the top.
  b.add(
    new BoxGeometry(2 * W + 3, 1.0, depth),
    at(0, wallH + rise + 0.6, 0),
    EARTH,
    { top: TURF },
  );
  b.add(
    new BoxGeometry(2 * W - 1.5, 1.0, depth),
    at(0, wallH + rise - 0.1, 0),
    EARTH,
    { top: TURF },
  );
  // A strip light in the crown.
  b.add(
    new BoxGeometry(0.5, 0.08, depth * 0.55),
    at(0, wallH + rise - 0.4, 0),
    TUNNEL_LIGHT,
    { glow: 1 },
  );
  return b.build();
}

/** The stone face at each end of a tunnel. */
export function portalGeometry(): BufferGeometry {
  const b = new Builder();
  const W = TUNNEL_HALF;
  for (const s of [-1, 1])
    b.add(
      new BoxGeometry(1.4, 7.6, 1.2),
      at(s * (W + 0.7), 3.8, 0),
      CONCRETE_DARK,
      { top: TURF },
    );
  b.add(new BoxGeometry(2 * W + 2.8, 1.6, 1.2), at(0, 7.8, 0), CONCRETE_DARK, {
    top: TURF,
  });
  // Black and yellow stripes on the lintel's lower edge.
  for (let i = 0; i < 12; i++) {
    b.add(
      new BoxGeometry((2 * W) / 12, 0.3, 0.05),
      at(-W + (i + 0.5) * ((2 * W) / 12), 7.0, -0.62),
      i % 2 ? INK : BAND,
    );
    b.add(
      new BoxGeometry((2 * W) / 12, 0.3, 0.05),
      at(-W + (i + 0.5) * ((2 * W) / 12), 7.0, 0.62),
      i % 2 ? INK : BAND,
    );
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
  "basalt",
  "basaltWide",
  "fence",
  "log",
  "stump",
  "hay",
  "camp",
  "lamp",
  "stones",
  "windmill",
  "mushrooms",
  "flowersPink",
  "flowersGold",
  "flowersLilac",
  "flowersMix",
  "flowersMixTall",
  "flowersGlow",
  "bench",
  "bricks",
  "crates",
  "bowling",
  "cones",
  "outhouse",
  "lanterns",
  "stand",
  "turbine",
  "lighthouse",
  "ramp",
  "gantry",
  "tunnel",
  "portal",
] as const;
/** The fun spots near the road, in the spirit of the objects in Bruno's folio. */
export const FUN_KINDS = [
  "bench",
  "bricks",
  "crates",
  "bowling",
  "cones",
  "outhouse",
  "lanterns",
  "stand",
] as const satisfies readonly KitKind[];
export type KitKind = (typeof KIT_KINDS)[number];
/** The kinds the "landmarks" job places (see planLandmarks); the "props" job places the rest. */
export const LANDMARK_KINDS = [
  "turbine",
  "lighthouse",
  "ramp",
  "gantry",
  "tunnel",
  "portal",
] as const satisfies readonly KitKind[];
export type LandmarkKind = (typeof LANDMARK_KINDS)[number];

interface KindSpec {
  geometry: () => BufferGeometry;
  /** Instances per chunk the pool is sized for. */
  perChunk: number;
  /** How much the wind bends it at 1 m up (flowers). */
  sway?: number;
  /** Its `spin` vertices turn about this point (in its own space) around local z, at `rate` x the wind's clock. */
  spins?: { hub: readonly [number, number, number]; rate: number };
  /** Whether its `glow` only shows at night (lamps, embers) or always. */
  glowAtNight?: boolean;
  /** Its glowing parts shine a little by day too, brighter at night (the glowing flowers). */
  glowAlways?: boolean;
  /** How much brighter than lit a glowing face gets (default 1.8). */
  glowGain?: number;
  /** Tagged parts (flower heads) get a colour picked from their place in the world. */
  randomColour?: boolean;
  shadows?: boolean;
}

const KINDS: Record<KitKind, KindSpec> = {
  basalt: { geometry: () => basaltGeometry(11), perChunk: 0.6, shadows: true },
  basaltWide: {
    geometry: () => basaltGeometry(29),
    perChunk: 0.6,
    shadows: true,
  },
  fence: { geometry: fenceGeometry, perChunk: 26, shadows: true },
  log: { geometry: logGeometry, perChunk: 4, shadows: true },
  stump: { geometry: stumpGeometry, perChunk: 4, shadows: true },
  hay: { geometry: hayGeometry, perChunk: 2, shadows: true },
  camp: {
    geometry: campGeometry,
    perChunk: 0.4,
    glowAtNight: true,
    shadows: true,
  },
  lamp: {
    geometry: lampGeometry,
    perChunk: 2,
    glowAtNight: true,
    shadows: true,
  },
  stones: { geometry: stonesGeometry, perChunk: 0.4, shadows: true },
  windmill: {
    geometry: windmillGeometry,
    perChunk: 0.3,
    spins: { hub: WINDMILL_HUB, rate: -0.6 },
    shadows: true,
  },
  mushrooms: { geometry: () => mushroomGeometry(3), perChunk: 8 },
  flowersPink: {
    geometry: () => flowerPatchGeometry(5, FLOWER_PALETTES.pink),
    perChunk: 6,
    sway: 1,
  },
  flowersGold: {
    geometry: () => flowerPatchGeometry(9, FLOWER_PALETTES.gold),
    perChunk: 6,
    sway: 1,
  },
  flowersLilac: {
    geometry: () => flowerPatchGeometry(13, FLOWER_PALETTES.lilac),
    perChunk: 6,
    sway: 1,
  },
  flowersMix: {
    geometry: () => flowerMixGeometry(17),
    perChunk: 9,
    sway: 1,
    randomColour: true,
  },
  flowersMixTall: {
    geometry: () => flowerMixGeometry(23),
    perChunk: 9,
    sway: 1.2,
    randomColour: true,
  },
  flowersGlow: {
    geometry: () => glowFlowerGeometry(31),
    perChunk: 8,
    sway: 1.3,
    randomColour: true,
    glowAlways: true,
    glowGain: 4,
  },
  bench: { geometry: benchGeometry, perChunk: 0.4, shadows: true },
  bricks: { geometry: bricksGeometry, perChunk: 0.4, shadows: true },
  crates: { geometry: cratesGeometry, perChunk: 0.4, shadows: true },
  bowling: { geometry: bowlingGeometry, perChunk: 0.4, shadows: true },
  cones: { geometry: conesGeometry, perChunk: 0.4, shadows: true },
  outhouse: {
    geometry: outhouseGeometry,
    perChunk: 0.4,
    glowAtNight: true,
    shadows: true,
  },
  lanterns: {
    geometry: lanternsGeometry,
    perChunk: 0.4,
    glowAtNight: true,
    glowGain: 2.6,
    shadows: true,
  },
  stand: { geometry: standGeometry, perChunk: 0.4, shadows: true },
  turbine: {
    geometry: turbineGeometry,
    perChunk: 1.2,
    spins: { hub: TURBINE_HUB, rate: -1.4 },
    shadows: true,
  },
  lighthouse: {
    geometry: lighthouseGeometry,
    perChunk: 0.3,
    glowAtNight: true,
    glowGain: 4,
    shadows: true,
  },
  ramp: {
    geometry: () => rampGeometry(RAMP_LENGTH, RAMP_HEIGHT, RAMP_HALF_WIDTH),
    perChunk: 0.3,
    shadows: true,
  },
  gantry: { geometry: gantryGeometry, perChunk: 0.3, shadows: true },
  tunnel: {
    geometry: () => tunnelGeometry(TUNNEL_PIECE + 0.12),
    perChunk: 3.2,
    glowAlways: true,
    glowGain: 2.2,
    shadows: true,
  },
  portal: { geometry: portalGeometry, perChunk: 0.3, shadows: true },
};

export interface KitOptions {
  ctx: ShadingContext;
  wind: Wind;
  /** 0 by day, 1 at night. */
  night: Node<"float">;
  maxChunks: number;
  density: number;
  shadows: boolean;
}

function yaw(p: Node<"vec3">, a: Node<"float">): Node<"vec3"> {
  const c = cos(a);
  const s = sin(a);
  return vec3(
    p.x.mul(c).add(p.z.mul(s)),
    p.y,
    p.z.mul(c).sub(p.x.mul(s)),
  ) as unknown as Node<"vec3">;
}

export class Kit {
  readonly pools = {} as Record<KitKind, InstancePool>;
  private readonly materials: { dispose(): void }[] = [];

  constructor(group: Group, opts: KitOptions) {
    for (const kind of KIT_KINDS) {
      const spec = KINDS[kind];
      const cap =
        Math.ceil(spec.perChunk * opts.maxChunks * Math.max(1, opts.density)) +
        4;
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
    const glow = attribute<"float">("glow", "float");
    let colour: Node<"vec3"> = attribute<"vec3">("color", "vec3");
    if (spec.randomColour) {
      // A colour per head from where the patch stands and which head it is: a random hue,
      // mostly strong, sometimes pastel, turned from sRGB to the linear colour the material wants.
      const tag = attribute<"float">("tag", "float");
      const seed = inst.x
        .mul(12.9898)
        .add(inst.z.mul(78.233))
        .add(tag.mul(37.719));
      const hue = fract(sin(seed).mul(43758.5453));
      const sat = fract(hue.mul(7.13)).mul(0.45).add(0.5);
      const rgb = abs(
        fract(vec3(hue).add(vec3(1, 2 / 3, 1 / 3)))
          .mul(6)
          .sub(3),
      )
        .sub(1)
        .clamp(0, 1);
      const picked = pow(mix(vec3(1, 1, 1), rgb, sat), vec3(2.2, 2.2, 2.2));
      colour = mix(colour, picked, step(0.5, tag)) as unknown as Node<"vec3">;
    }
    const glowNode = spec.glowAtNight
      ? glow.mul(o.night.mul(0.9).add(0.12))
      : spec.glowAlways
        ? glow.mul(o.night.mul(0.75).add(0.3))
        : null;
    const m = defaultMaterial(o.ctx, {
      colorNode: colour,
      groundY: extra.y,
      ...(spec.sway ? { side: DoubleSide } : {}),
      ...(glowNode ? { glowNode: glowNode as unknown as Node<"float"> } : {}),
      ...(spec.glowGain ? { glowGain: spec.glowGain } : {}),
    });
    m.positionNode = Fn(() => {
      const p = vec3(positionLocal).toVar();
      const n = vec3(normalLocal).toVar();
      if (spec.spins) {
        // Sails and blades turn about the hub with the wind's own clock.
        const [hx, hy] = spec.spins.hub;
        const s = attribute<"float">("spin", "float");
        const a = o.wind.localTime.mul(spec.spins.rate).mul(s);
        const c = cos(a);
        const sn = sin(a);
        const dx = p.x.sub(hx);
        const dy = p.y.sub(hy);
        p.assign(
          vec3(
            dx.mul(c).sub(dy.mul(sn)).add(hx),
            dx.mul(sn).add(dy.mul(c)).add(hy),
            p.z,
          ),
        );
        n.assign(
          vec3(n.x.mul(c).sub(n.y.mul(sn)), n.x.mul(sn).add(n.y.mul(c)), n.z),
        );
      }
      normalLocal.assign(yaw(n, extra.x));
      const world = inst.xyz.add(yaw(p, extra.x).mul(inst.w)).toVar();
      if (spec.sway) {
        const wind = o.wind.offset(world.xz);
        world.addAssign(
          vec3(wind.x, 0, wind.y).mul(p.y.clamp(0, 1).mul(spec.sway)),
        );
      }
      return world;
    })();
    if (spec.sway)
      m.receivedShadowPositionNode = positionLocal.add(
        o.ctx.lightDir.mul(0.25),
      );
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

/** Whether z is in a tunnel or beside a speed camera's posts, where fences and lamps would clash. */
export function onRoadFeature(world: World, z: number): boolean {
  if (tunnelAround(world, z)) return true;
  for (const c of featuresIn(world, z - 3, z + 3, CAMERA_STEP, cameraZ))
    if (Math.abs(c - z) < 3) return true;
  return false;
}

/**
 * Where the "landmarks" job puts things on one chunk: wind turbines in rows
 * on the high ground, now and then a lighthouse on a rise, and the road's own
 * features (jump ramps, speed camera gantries and tunnels, from road.ts).
 * Pure and deterministic, like planKit.
 */
export function planLandmarks(
  world: World,
  cx: number,
  cz: number,
  size: number,
): Placement[] {
  const out: Placement[] = [];
  const x0 = cx * size;
  const z0 = cz * size;
  const h = (k: number) => hash2(cx, cz, world.seed + 6421 + k * 331);
  const inside = (x: number, z: number) =>
    x >= x0 && x < x0 + size && z >= z0 && z < z0 + size;
  const firm = (x: number, z: number, ny = 0.86) =>
    world.canGrow(x, z) &&
    world.normalY(x, z, 3) > ny &&
    world.ground(x, z, world.normalY(x, z, 2)) !== "water" &&
    !world.water(x, z);

  // A row of wind turbines on the high ground, all facing the same way into the wind.
  if (h(1) < 0.4) {
    const side = h(2) < 0.5 ? -1 : 1;
    const zc = z0 + 12 + h(3) * (size - 24);
    const off = 45 + 55 * h(4);
    const n = 1 + Math.floor(h(5) * 3);
    for (let k = 0; k < n; k++) {
      const z = zc + (k - (n - 1) / 2) * 24;
      const x = world.roadX(z) + side * (off + k * 6);
      if (!inside(x, z) || !firm(x, z) || world.forest(x, z) > 0.6) continue;
      out.push({
        kind: "turbine",
        x,
        z,
        sink: 0.3,
        scale: 0.9 + 0.2 * hash2(cx * 7 + k, cz, world.seed + 6431),
        yaw: 0.35 + (h(6) - 0.5) * 0.1,
      });
    }
  }
  // A lighthouse on a rise, in sight of the road.
  if (h(11) < 0.16) {
    const z = z0 + 10 + h(12) * (size - 20);
    const side = h(13) < 0.5 ? -1 : 1;
    const x = world.roadX(z) + side * (24 + 30 * h(14));
    if (
      inside(x, z) &&
      firm(x, z, 0.82) &&
      world.height(x, z) > world.roadHeight(z) + 1 &&
      world.forest(x, z) < 0.6
    ) {
      out.push({
        kind: "lighthouse",
        x,
        z,
        sink: 0.3,
        scale: 1,
        yaw: h(15) * Math.PI * 2,
      });
    }
  }
  // On the road: ramps, speed cameras, tunnels. Local +z of each points along the road.
  const along = (kind: KitKind, z: number) => {
    const x = world.roadX(z);
    if (inside(x, z))
      out.push({
        kind,
        x,
        z,
        sink: kind === "ramp" ? 0.02 : 0,
        scale: 1,
        yaw: Math.atan(world.roadSlope(z)),
      });
  };
  for (const z of featuresIn(world, z0, z0 + size, RAMP_STEP, rampZ))
    along("ramp", z);
  for (const z of featuresIn(world, z0, z0 + size, CAMERA_STEP, cameraZ))
    along("gantry", z);
  for (const s0 of featuresIn(
    world,
    z0 - TUNNEL_LENGTH - 1,
    z0 + size,
    TUNNEL_STEP,
    tunnelStart,
  )) {
    for (
      let z = s0 + TUNNEL_PIECE / 2;
      z < s0 + TUNNEL_LENGTH;
      z += TUNNEL_PIECE
    )
      along("tunnel", z);
    along("portal", s0);
    along("portal", s0 + TUNNEL_LENGTH);
  }
  return out;
}

/**
 * Where the kit's props go on one chunk. Pure and deterministic: the same
 * chunk always gets the same props, so a chunk dropped and built again matches.
 */
export function planKit(
  world: World,
  cx: number,
  cz: number,
  size: number,
  density: number,
): Placement[] {
  const out: Placement[] = [];
  const x0 = cx * size;
  const z0 = cz * size;
  const h = (k: number) => hash2(cx, cz, world.seed + 5011 + k * 613);
  const roadOff = (x: number, z: number) => Math.abs(world.roadDistance(x, z));
  const inside = (x: number, z: number) =>
    x >= x0 && x < x0 + size && z >= z0 && z < z0 + size;
  const dry = (x: number, z: number) => world.canGrow(x, z);
  // Beside the road (fences, lamps stand on the verge, where nothing grows).
  const offWater = (x: number, z: number) => {
    const w = world.water(x, z);
    return !w || w.d > 1.2;
  };

  // Landmarks: at most one of each per chunk, rare.
  const spot = (k: number, margin = 8) =>
    [
      x0 + margin + h(k) * (size - 2 * margin),
      z0 + margin + h(k + 1) * (size - 2 * margin),
    ] as const;
  {
    const [x, z] = spot(1);
    const kind: KitKind = h(3) < 0.5 ? "basalt" : "basaltWide";
    if (
      h(2) < 0.32 &&
      dry(x, z) &&
      roadOff(x, z) > 13 &&
      world.ground(x, z, world.normalY(x, z, 2)) !== "water"
    ) {
      out.push({
        kind,
        x,
        z,
        sink: 0.1,
        scale: 0.85 + 0.5 * h(4),
        yaw: h(5) * Math.PI * 2,
      });
    }
  }
  {
    // A camp in a flat clearing a little way off the road.
    const z = z0 + 8 + h(11) * (size - 16);
    const side = h(14) < 0.5 ? -1 : 1;
    const x = world.roadX(z) + side * (15 + 12 * h(15));
    if (
      h(12) < 0.35 &&
      inside(x, z) &&
      dry(x, z) &&
      world.normalY(x, z, 3) > 0.9 &&
      world.forest(x, z) < 0.65
    ) {
      // Tent door (local +z) towards the road.
      out.push({
        kind: "camp",
        x,
        z,
        sink: 0.05,
        scale: 1,
        yaw: (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (h(13) - 0.5) * 0.6,
      });
    }
  }
  {
    // Standing stones in an open field, in sight of the road.
    const z = z0 + 8 + h(21) * (size - 16);
    const x = world.roadX(z) + (h(25) < 0.5 ? -1 : 1) * (18 + 22 * h(26));
    if (
      h(22) < 0.4 &&
      inside(x, z) &&
      dry(x, z) &&
      world.normalY(x, z, 3) > 0.88 &&
      world.forest(x, z) < 0.55
    ) {
      out.push({
        kind: "stones",
        x,
        z,
        sink: 0.2,
        scale: 0.9 + 0.3 * h(23),
        yaw: h(24) * Math.PI * 2,
      });
    }
  }
  {
    // A windmill up on a rise beside the road, where it shows against the sky.
    const z = z0 + 8 + h(31) * (size - 16);
    const side = h(34) < 0.5 ? -1 : 1;
    const x = world.roadX(z) + side * (26 + 26 * h(35));
    if (
      h(32) < 0.6 &&
      inside(x, z) &&
      dry(x, z) &&
      world.height(x, z) > world.roadHeight(z) + 1.5 &&
      world.normalY(x, z, 3) > 0.9 &&
      world.forest(x, z) < 0.55
    ) {
      // Sails (local +z) face the road.
      out.push({
        kind: "windmill",
        x,
        z,
        sink: 0.4,
        scale: 1,
        yaw: (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (h(33) - 0.5) * 0.8,
      });
    }
  }

  // Along the road: fence runs and lamps, on whichever chunk holds the spot.
  for (
    let z = Math.ceil(z0 / FENCE_STEP) * FENCE_STEP;
    z < z0 + size;
    z += FENCE_STEP
  ) {
    const slope = world.roadSlope(z);
    const k = Math.sqrt(1 + slope * slope);
    const run = Math.floor(z / 40);
    for (const side of [-1, 1]) {
      const x = world.roadX(z) + side * 5.6 * k;
      if (!inside(x, z)) continue;
      const on =
        hash2(run, side, world.seed + 911) < 0.4 &&
        world.forest(x, z) < 0.5 &&
        offWater(x, z) &&
        !onRoadFeature(world, z);
      // A gap now and then, like a fallen rail.
      if (on && hash2(Math.round(z), side, world.seed + 912) > 0.08) {
        out.push({
          kind: "fence",
          x,
          z,
          sink: 0,
          scale: 1,
          yaw: Math.atan(slope),
        });
      }
    }
  }
  for (
    let z = Math.ceil(z0 / LAMP_STEP) * LAMP_STEP;
    z < z0 + size;
    z += LAMP_STEP
  ) {
    const i = Math.round(z / LAMP_STEP);
    if (hash2(Math.floor(i / 5), 0, world.seed + 931) > 0.7) continue;
    const slope = world.roadSlope(z);
    const side = i % 2 ? 1 : -1;
    const x = world.roadX(z) + side * 4.9 * Math.sqrt(1 + slope * slope);
    if (!inside(x, z) || !offWater(x, z) || onRoadFeature(world, z)) continue;
    // Lantern arm (local +z) reaches over the road.
    out.push({
      kind: "lamp",
      x,
      z,
      sink: 0,
      scale: 1,
      yaw: Math.atan(slope) + (side > 0 ? -Math.PI / 2 : Math.PI / 2),
    });
  }

  // Small things on an 8 m grid.
  const cell = 8;
  const cells = size / cell;
  // Flowers of every kind: the meadow mixes, the three two-colour patches and the glowing ones.
  const flowers: KitKind[] = [
    "flowersMix",
    "flowersMixTall",
    "flowersMix",
    "flowersPink",
    "flowersGold",
    "flowersLilac",
    "flowersGlow",
    "flowersGlow",
  ];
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
      if (ground === "grass" && fo < 0.5 && r(3) < 0.15 * density) {
        out.push({
          kind: flowers[Math.floor(r(4) * flowers.length)]!,
          x,
          z,
          sink: 0,
          scale: 0.95 + 0.55 * r(5),
          yaw: r(6) * Math.PI * 2,
        });
      } else if (fo > 0.5 && ny > 0.85 && r(7) < 0.05 * density) {
        out.push({
          kind: "mushrooms",
          x,
          z,
          sink: 0.02,
          scale: 0.9 + 0.6 * r(8),
          yaw: r(9) * Math.PI * 2,
        });
      } else if (
        fo > 0.42 &&
        fo < 0.72 &&
        ny > 0.85 &&
        r(10) < 0.035 * density
      ) {
        out.push({
          kind: r(11) < 0.55 ? "log" : "stump",
          x,
          z,
          sink: 0.08,
          scale: 0.8 + 0.4 * r(12),
          yaw: r(13) * Math.PI * 2,
        });
      } else if (
        (ground === "grass" || ground === "dry") &&
        fo < 0.3 &&
        ny > 0.95 &&
        roadOff(x, z) > 9 &&
        r(14) < 0.012 * density
      ) {
        out.push({
          kind: "hay",
          x,
          z,
          sink: 0.05,
          scale: 0.9 + 0.2 * r(15),
          yaw: r(16) * Math.PI * 2,
        });
      }
    }
  }
  // More flowers along the verges, where they are seen from the road: a 4 m grid in a band
  // 6 to 15 m out on each side.
  for (let z = Math.ceil(z0 / 4) * 4; z < z0 + size; z += 4) {
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const r = (n: number) =>
          hash2(Math.round(z / 4) * 7 + k, side, world.seed + 8111 + n * 409);
        if (r(1) > 0.2 * density) continue;
        const x = world.roadX(z) + side * (6 + k * 3 + r(2) * 3);
        const zz = z + r(3) * 4;
        if (!inside(x, zz) || !dry(x, zz) || world.forest(x, zz) > 0.6)
          continue;
        // Close to the road two patches in five glow, so the drive at night is lit by them.
        const kind =
          r(7) < 0.4
            ? "flowersGlow"
            : flowers[Math.floor(r(4) * flowers.length)]!;
        out.push({
          kind,
          x,
          z: zz,
          sink: 0,
          scale: 0.95 + 0.55 * r(5),
          yaw: r(6) * Math.PI * 2,
        });
      }
    }
  }

  // Now and then a fun spot near the road, facing it: a bench, bricks, crates, bowling pins,
  // cones, an outhouse, lanterns or a cookie stand.
  if (h(42) < 0.8) {
    // A few tries for a flat, dry spot; the first one that fits gets it.
    for (let k = 0; k < 6; k++) {
      const q = (n: number) => h(41 + k * 9 + n);
      const z = z0 + 6 + q(0) * (size - 12);
      const side = q(3) < 0.5 ? -1 : 1;
      const x = world.roadX(z) + side * (8.5 + 7 * q(4));
      if (
        !inside(x, z) ||
        !dry(x, z) ||
        !offWater(x, z) ||
        world.normalY(x, z, 2.5) < 0.86 ||
        world.forest(x, z) > 0.7
      )
        continue;
      const kind = FUN_KINDS[Math.floor(h(43) * FUN_KINDS.length)]!;
      // Their front (local +z) faces the road.
      out.push({
        kind,
        x,
        z,
        sink: 0.04,
        scale: 1,
        yaw: (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (q(5) - 0.5) * 0.5,
      });
      break;
    }
  }
  return out;
}
