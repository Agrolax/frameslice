/**
 * Bruno Simon's trees, bushes and flowers from folio-2025, ported to our
 * endless world. MIT licence, copyright Bruno Simon; see THIRD_PARTY_NOTICES.md.
 *
 * What is his, as close to line for line as TSL allows:
 *  - the foliage ball: 80 small planes scattered in a sphere with seeded
 *    random ("alea", seed 'foliage'), normals bent 85% towards the sphere
 *    normal, cut out by his foliage SDF texture that turns with the wind;
 *  - the shading of his MeshDefaultMaterial: warm light colour, a "core
 *    shadow" from the normal, drop shadows caught from the shadow map, both
 *    mixed towards a purple shadow colour, light bounced up from the ground;
 *  - the leaf colours of his oak, birch and cherry trees and of his bushes,
 *    the two-colour mix by how much a leaf faces the sun, and the "see
 *    through" hole that opens in leaves in front of the vehicle;
 *  - his tree trunk models (decoded from his glTF files into folio-data.ts by
 *    tools/folio2ts.mjs) and the leaf ball positions inside each tree;
 *  - his wind (two lookups in a tiling perlin texture he renders at start-up,
 *    which we bake on the CPU with the same formula) and his flowers.
 *
 * What we changed, and why:
 *  - His camera never turns, so he points every ball at the camera once. Ours
 *    chases the jeep, so each ball turns to face the camera in the vertex
 *    shader (same geometry, same random roll per ball).
 *  - His props are placed by hand in Blender. Ours stream in with the chunks:
 *    instances live in fixed pools; a chunk borrows slots and gives them back
 *    when it is dropped, so nothing is created or freed on the GPU while
 *    driving.
 *  - The see-through hole only opens in leaves closer to the camera than the
 *    jeep, because a chase camera also looks at trees far behind it.
 *  - Our fog replaces his (his is a screen-space gradient for a fixed view).
 */
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DataUtils,
  DoubleSide,
  DynamicDrawUsage,
  FrontSide,
  HalfFloatType,
  InstancedBufferAttribute,
  LinearFilter,
  Matrix4,
  CircleGeometry,
  Mesh,
  MeshLambertNodeMaterial,
  NearestFilter,
  PlaneGeometry,
  RedFormat,
  RepeatWrapping,
  Spherical,
  UnsignedByteType,
  Vector2,
  Vector3,
  type Group,
  type Node,
} from "three/webgpu";
import { frost, leafAutumn } from "./snow";
import {
  Fn,
  If,
  attribute,
  cameraPosition,
  color,
  cos,
  cross,
  distance,
  float,
  frontFacing,
  instancedBufferAttribute,
  max,
  mix,
  normalLocal,
  normalWorld,
  positionLocal,
  positionWorld,
  renderGroup,
  rotateUV,
  screenSize,
  screenUV,
  select,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { FOLIAGE_SDF, FOLIO_TREES } from "./folio-data";

// ---------------------------------------------------------------- random

/** Johannes Baagøe's Alea PRNG, as in the seedrandom package Bruno uses. */
export function alea(seed: string): () => number {
  let n = 0xefc8249d;
  const mash = (data: string): number => {
    for (let i = 0; i < data.length; i++) {
      n += data.charCodeAt(i);
      let h = 0.02519603282416938 * n;
      n = h >>> 0;
      h -= n;
      h *= n;
      n = h >>> 0;
      h -= n;
      n += h * 0x100000000;
    }
    return (n >>> 0) * 2.3283064365386963e-10;
  };
  let s0 = mash(" ");
  let s1 = mash(" ");
  let s2 = mash(" ");
  let c = 1;
  s0 -= mash(seed);
  if (s0 < 0) s0 += 1;
  s1 -= mash(seed);
  if (s1 < 0) s1 += 1;
  s2 -= mash(seed);
  if (s2 < 0) s2 += 1;
  return () => {
    const t = 2091639 * s0 + c * 2.3283064365386963e-10;
    s0 = s1;
    s1 = s2;
    return (s2 = t - (c = t | 0));
  };
}

// ---------------------------------------------------------------- textures

/** His foliage SDF (128 x 128, red channel), nearest filtering as he loads it. */
function foliageTexture(): DataTexture {
  const bin = atob(FOLIAGE_SDF.base64);
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  const t = new DataTexture(
    data,
    FOLIAGE_SDF.width,
    FOLIAGE_SDF.height,
    RedFormat,
    UnsignedByteType,
  );
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/**
 * His perlin texture (Noises.js): perlinNode(uv, 6, 6) remapped from
 * [0.1, 0.9] to [0, 1], 128 x 128, repeating. He renders it on the GPU at
 * start-up; we run the same formula on the CPU into a half-float texture.
 */
export function perlinValue(u: number, v: number): number {
  const rnd = (x: number, y: number): [number, number] => {
    const a = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    const b = Math.sin(x * 269.5 + y * 183.3) * 43758.5453123;
    return [-1 + 2 * (a - Math.floor(a)), -1 + 2 * (b - Math.floor(b))];
  };
  const mod = (a: number, p: number) => ((a % p) + p) % p;
  const x = u * 6;
  const y = v * 6;
  const minX = mod(Math.floor(x), 6);
  const minY = mod(Math.floor(y), 6);
  const maxX = mod(Math.ceil(x), 6);
  const maxY = mod(Math.ceil(y), 6);
  const fx = x - Math.floor(x);
  const fy = y - Math.floor(y);
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const dot = (g: [number, number], ox: number, oy: number) =>
    g[0] * (fx - ox) + g[1] * (fy - oy);
  const mixf = (a: number, b: number, t: number) => a + (b - a) * t;
  const p = mixf(
    mixf(dot(rnd(minX, minY), 0, 0), dot(rnd(maxX, minY), 1, 0), sx),
    mixf(dot(rnd(minX, maxY), 0, 1), dot(rnd(maxX, maxY), 1, 1), sx),
    sy,
  );
  const value = p * 0.8 + 0.5;
  return (value - 0.1) / 0.8;
}

export function perlinTexture(size = 128): DataTexture {
  const data = new Uint16Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++)
      data[j * size + i] = DataUtils.toHalfFloat(
        perlinValue((i + 0.5) / size, (j + 0.5) / size),
      );
  }
  const t = new DataTexture(data, size, size, RedFormat, HalfFloatType);
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- wind

/** His Wind.js: angle 0.6 pi, frequency 0.5, strength 0.5, time speed 0.1. */
export class Wind {
  readonly direction = uniform(
    new Vector2(Math.sin(Math.PI * 0.6), Math.cos(Math.PI * 0.6)),
  );
  readonly positionFrequency = uniform(0.5);
  readonly strength = uniform(0.5);
  readonly localTime = uniform(0).setGroup(renderGroup);
  readonly timeFrequency = 0.1;

  constructor(private readonly perlin: DataTexture) {}

  offset(position: Node<"vec2">): Node<"vec2"> {
    const p = position.mul(this.positionFrequency);
    const n1 = texture(
      this.perlin,
      p.mul(0.2).add(this.direction.mul(this.localTime)),
    ).r.sub(0.5);
    const n2 = texture(
      this.perlin,
      p.mul(0.1).add(this.direction.mul(this.localTime.mul(0.2))),
    ).r.sub(0.5);
    return vec2(
      this.direction.mul(n2.add(n1)).mul(this.strength),
    ) as unknown as Node<"vec2">;
  }

  update(dt: number): void {
    this.localTime.value += dt * this.timeFrequency * this.strength.value;
  }
}

// ---------------------------------------------------------------- shading

/** The "day" preset of his DayCycles plus the constants of his Lighting.js. */
export const LIGHT = {
  color: "#ffd2c2",
  intensity: 1.2,
  shadowColor: "#6d3fff",
  bounceEdgeLow: -1,
  bounceEdgeHigh: 1,
  bounceDistance: 1.5,
  bounceMultiplier: 1,
  coreShadowEdgeLow: -0.25,
  coreShadowEdgeHigh: 1,
};

export interface ShadingContext {
  /** Unit vector towards the sun. */
  lightDir: Node<"vec3">;
  /** Our fog: 0 near, 1 far. */
  fogFactor: Node<"float">;
  fogColor: Node<"vec3">;
  /** Colour the ground bounces up onto the underside of things. */
  bounceColor: Node<"vec3">;
  /** Light colour times its strength; his day preset when left out (the day cycle sets it). */
  lightColor?: Node<"vec3">;
  /** Colour shadows are mixed towards; his day preset when left out. */
  shadowColor?: Node<"vec3">;
}

export interface DefaultMaterialParams {
  colorNode: Node<"vec3">;
  /** Extra shadow, 0..1 (his `shadowNode`: grass darkens the floor and blade bases). */
  shadowNode?: Node<"float">;
  /** His hasLightBounce, on by default. */
  lightBounce?: boolean;
  normalNode?: Node<"vec3">;
  alphaNode?: Node<"float">;
  /** World height of the ground under this instance, for the light bounce. */
  groundY?: Node<"float">;
  side?: typeof FrontSide | typeof DoubleSide;
  /** Ours: 0..1, how much of the base colour shines through unlit (lamps, embers, signs at night). */
  glowNode?: Node<"float">;
  /** How much brighter than its base colour a glowing face is (default 1.8). */
  glowGain?: number;
}

/**
 * A port of his MeshDefaultMaterial. The scene's lights only matter for the
 * shadow map: the receivedShadowNode catches the shadow value and the output
 * node does all the colouring.
 */
export function defaultMaterial(
  ctx: ShadingContext,
  p: DefaultMaterialParams,
): MeshLambertNodeMaterial {
  const m = new MeshLambertNodeMaterial();
  m.side = p.side ?? FrontSide;
  m.shadowSide = FrontSide;
  m.alphaTest = 0.1;
  const normal = p.normalNode ?? (normalWorld as unknown as Node<"vec3">);
  const alpha = p.alphaNode ?? float(1);
  const lightColor =
    ctx.lightColor ??
    (color(LIGHT.color).mul(LIGHT.intensity) as unknown as Node<"vec3">);
  const shadowColor =
    ctx.shadowColor ?? (color(LIGHT.shadowColor) as unknown as Node<"vec3">);

  const caught = float(1).toVar();
  m.receivedShadowNode = Fn(([shadow]: [Node<"vec4">]) => {
    caught.mulAssign(shadow.r);
    return float(1);
  }) as unknown as typeof m.receivedShadowNode;

  m.outputNode = Fn(() => {
    const base = vec3(p.colorNode).toVar();
    const out = vec3(p.colorNode).toVar();
    const n = vec3(normal).toVar();
    if (m.side === DoubleSide) {
      If(frontFacing.not(), () => {
        n.mulAssign(-1);
      });
    }
    // Light bounce from the ground.
    if (p.lightBounce !== false) {
      const facingDown = n
        .dot(vec3(0, -1, 0))
        .smoothstep(LIGHT.bounceEdgeLow, LIGHT.bounceEdgeHigh);
      const above = max(0, positionWorld.y.sub(p.groundY ?? float(0)));
      const near = float(LIGHT.bounceDistance)
        .sub(above)
        .div(LIGHT.bounceDistance)
        .max(0)
        .pow(2);
      out.assign(
        mix(
          out,
          ctx.bounceColor,
          facingDown.mul(near).mul(LIGHT.bounceMultiplier),
        ),
      );
    }
    // Light.
    out.mulAssign(lightColor);
    // Core shadow and drop shadow, mixed towards the shadow colour.
    const core = n
      .dot(ctx.lightDir)
      .smoothstep(LIGHT.coreShadowEdgeHigh, LIGHT.coreShadowEdgeLow);
    const drop = caught.oneMinus();
    out.assign(
      mix(
        out,
        base.mul(shadowColor),
        max(core, drop, p.shadowNode ?? float(0)).clamp(0, 1),
      ),
    );
    // Glow (ours): lamps and embers keep their colour, brighter than lit, so the bloom picks them up.
    if (p.glowNode)
      out.assign(mix(out, base.mul(p.glowGain ?? 1.8), p.glowNode.clamp(0, 1)));
    // Fog (ours).
    out.assign(mix(out, ctx.fogColor, ctx.fogFactor));
    alpha.lessThan(0.1).discard();
    return vec4(out, 1);
  })() as unknown as Node<"vec4">;
  return m;
}

// ---------------------------------------------------------------- geometry

/** His Foliage.setGeometry: 80 planes of 0.8 m in a unit sphere. */
export function foliageGeometry(): BufferGeometry {
  const rng = alea("foliage");
  const count = 80;
  const pos = new Float32Array(count * 12);
  const nor = new Float32Array(count * 12);
  const uvs = new Float32Array(count * 8);
  const idx = new Uint16Array(count * 6);
  const v = new Vector3();
  for (let i = 0; i < count; i++) {
    const plane = new PlaneGeometry(0.8, 0.8);
    const sph = new Spherical(
      1 - Math.pow(rng(), 3),
      Math.PI * 2 * rng(),
      Math.PI * rng(),
    );
    const position = new Vector3().setFromSpherical(sph);
    plane.rotateZ(rng() * 9999);
    plane.translate(position.x, position.y, position.z);
    const normal = position.clone().normalize();
    const pa = plane.getAttribute("position");
    for (let k = 0; k < 4; k++) {
      v.fromBufferAttribute(pa, k);
      pos.set([v.x, v.y, v.z], (i * 4 + k) * 3);
      const mixed = v.clone().lerp(normal, 0.85);
      nor.set([mixed.x, mixed.y, mixed.z], (i * 4 + k) * 3);
    }
    uvs.set(plane.getAttribute("uv").array as Float32Array, i * 8);
    const pi = plane.index!.array;
    for (let k = 0; k < 6; k++) idx[i * 6 + k] = pi[k]! + i * 4;
    plane.dispose();
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("normal", new BufferAttribute(nor, 3));
  g.setAttribute("uv", new BufferAttribute(uvs, 2));
  g.setIndex(new BufferAttribute(idx, 1));
  return g;
}

/** His Flowers.setGeometry: 8 tiny planes on a cap of a sphere. */
export function flowerGeometry(): BufferGeometry {
  const rng = alea("flowers");
  const count = 8;
  const pos = new Float32Array(count * 12);
  const nor = new Float32Array(count * 12);
  const idx = new Uint16Array(count * 6);
  const v = new Vector3();
  for (let i = 0; i < count; i++) {
    const plane = new PlaneGeometry(0.08, 0.08);
    const sph = new Spherical(1, Math.PI * 0.2 * rng(), Math.PI * 2 * rng());
    const direction = new Vector3().setFromSpherical(sph);
    const position = direction.clone().setLength(1 + (rng() - 0.5) * 0.5);
    position.y -= 0.75;
    const m = new Matrix4().lookAt(
      direction,
      new Vector3(),
      new Vector3(0, 1, 0),
    );
    m.setPosition(position);
    // He uses Math.random() here; a seeded value keeps our build repeatable.
    m.scale(new Vector3().setScalar(1 + (rng() - 0.5)));
    plane.applyMatrix4(m);
    const pa = plane.getAttribute("position");
    const na = plane.getAttribute("normal");
    for (let k = 0; k < 4; k++) {
      v.fromBufferAttribute(pa, k);
      pos.set([v.x, v.y, v.z], (i * 4 + k) * 3);
      v.fromBufferAttribute(na, k);
      nor.set([v.x, v.y, v.z], (i * 4 + k) * 3);
    }
    const pi = plane.index!.array;
    for (let k = 0; k < 6; k++) idx[i * 6 + k] = pi[k]! + i * 4;
    plane.dispose();
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("normal", new BufferAttribute(nor, 3));
  g.setIndex(new BufferAttribute(idx, 1));
  return g;
}

const srgbToLinear = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};

export type TreeKind = keyof typeof FOLIO_TREES;
export const TREE_KINDS = Object.keys(FOLIO_TREES) as TreeKind[];

function trunkGeometry(kind: TreeKind): BufferGeometry {
  const t = FOLIO_TREES[kind].body;
  const g = new BufferGeometry();
  g.setAttribute(
    "position",
    new BufferAttribute(new Float32Array(t.position), 3),
  );
  g.setAttribute("normal", new BufferAttribute(new Float32Array(t.normal), 3));
  g.setAttribute(
    "color",
    new BufferAttribute(new Float32Array(t.color.map(srgbToLinear)), 3),
  );
  g.setIndex(new BufferAttribute(new Uint16Array(t.index), 1));
  return g;
}

// ---------------------------------------------------------------- seasons

/**
 * Ours: the seasons on the leaves. Autumn turns each tree towards one of three
 * colours (picked by `pick`, 0..1 per tree), and snow settles on the tops.
 * Both amounts come from the "seasons" job (snow.ts).
 */
export function seasonal(
  base: Node<"vec3">,
  pick: Node<"float">,
): Node<"vec3"> {
  const fall = mix(
    mix(color("#e8b530"), color("#e0782a"), pick.mul(2).clamp(0, 1)),
    color("#c4402a"),
    pick.mul(2).sub(1).clamp(0, 1),
  );
  const turned = mix(
    base,
    fall.mul(0.8),
    leafAutumn.mul(pick.mul(0.35).add(0.65)),
  );
  return mix(
    turned,
    vec3(0.92, 0.95, 1),
    frost.mul(normalWorld.y.smoothstep(0.1, 0.75)).mul(0.85),
  ) as unknown as Node<"vec3">;
}

// ---------------------------------------------------------------- pools

/**
 * A fixed block of instances drawn with one Mesh (Mesh.count, like his
 * Flowers). `inst` holds (x, y, z, scale); `extra` holds (angle, ground y).
 * A released slot gets scale 0, which collapses its triangles to a point.
 */
export class InstancePool {
  readonly mesh: Mesh;
  readonly inst: InstancedBufferAttribute;
  readonly extra: InstancedBufferAttribute;
  private free: number[] = [];
  private high = 0;
  private dirty = false;

  constructor(
    readonly geometry: BufferGeometry,
    readonly capacity: number,
  ) {
    this.inst = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.extra = new InstancedBufferAttribute(
      new Float32Array(capacity * 2),
      2,
    );
    this.inst.setUsage(DynamicDrawUsage);
    this.extra.setUsage(DynamicDrawUsage);
    this.mesh = new Mesh(geometry);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
  }

  instNode(): Node<"vec4"> {
    return instancedBufferAttribute(
      this.inst,
      "vec4",
    ) as unknown as Node<"vec4">;
  }

  extraNode(): Node<"vec2"> {
    return instancedBufferAttribute(
      this.extra,
      "vec2",
    ) as unknown as Node<"vec2">;
  }

  alloc(): number {
    if (this.free.length > 0) return this.free.pop()!;
    if (this.high >= this.capacity) return -1;
    return this.high++;
  }

  set(
    slot: number,
    x: number,
    y: number,
    z: number,
    scale: number,
    angle: number,
    groundY: number,
  ): void {
    this.inst.setXYZW(slot, x, y, z, scale);
    this.extra.setXY(slot, angle, groundY);
    this.dirty = true;
  }

  release(slot: number): void {
    this.inst.setW(slot, 0);
    this.free.push(slot);
    this.dirty = true;
  }

  get used(): number {
    return this.high - this.free.length;
  }

  flush(): void {
    if (!this.dirty) return;
    this.mesh.count = this.high;
    this.inst.needsUpdate = true;
    this.extra.needsUpdate = true;
    this.dirty = false;
  }
}

/** Rotates a local (x, y, z) about the y axis by `a`. */
function yaw(p: Node<"vec3">, a: Node<"float">): Node<"vec3"> {
  const c = cos(a);
  const s = sin(a);
  return vec3(
    p.x.mul(c).add(p.z.mul(s)),
    p.y,
    p.z.mul(c).sub(p.x.mul(s)),
  ) as unknown as Node<"vec3">;
}

/** Leaf colours of his trees and bushes (Trees.js callers, Bushes.js). */
/** Object layer seen by the main view and the sun's shadow, not by the minimap. */
export const MAIN_VIEW_LAYER = 1;
/** Object layer seen only by the minimap. */
export const MAP_LAYER = 2;

export const FOLIAGE_COLORS = {
  oak: ["#b4b536", "#d8cf3b"],
  birch: ["#ff4f2b", "#ff903f"],
  cherry: ["#ff6d6d", "#ff9990"],
  bush: ["#b4b536", "#d8cf3b"],
} as const;
export type FoliageKind = keyof typeof FOLIAGE_COLORS;

export interface FoliageOptions {
  ctx: ShadingContext;
  /** Instances per pool: leaf balls (trees and bushes), trunks, flowers. */
  leafCapacity: Record<FoliageKind, number>;
  trunkCapacity: Record<TreeKind, number>;
  flowerCapacity: number;
  shadows: boolean;
}

/** Everything in this file that lives on the GPU, plus the per-frame inputs. */
export class FolioFoliage {
  readonly wind: Wind;
  /** Where the jeep is on screen (0..1, y down) and how far it is from the camera. */
  readonly vehicleScreen = uniform(new Vector2(0.5, 0.6)).setGroup(renderGroup);
  readonly vehicleDistance = uniform(10).setGroup(renderGroup);
  /** 1 in the main view, 0 for the minimap. */
  readonly seeThrough = uniform(1).setGroup(renderGroup);
  readonly seeThroughEdgeMin = uniform(0.1);
  readonly seeThroughEdgeMax = uniform(0.34);
  readonly threshold = uniform(0.3);

  readonly leaves: Record<FoliageKind, InstancePool>;
  readonly trunks: Record<TreeKind, InstancePool>;
  readonly flowers: InstancePool;
  /**
   * Ours: what the minimap draws for the trees and bushes, one flat disc per
   * leaf cluster (8 triangles instead of 160). From 300 m up a cluster is a
   * few pixels wide, and the full clusters made the minimap the most
   * expensive job on a phone.
   */
  private readonly mapDiscs: Mesh[] = [];
  private readonly discGeometry = new CircleGeometry(1.1, 8).rotateX(
    -Math.PI / 2,
  );

  readonly perlin = perlinTexture();
  private readonly sdf = foliageTexture();
  private readonly ballGeometry = foliageGeometry();
  private readonly materials: MeshLambertNodeMaterial[] = [];

  constructor(group: Group, opts: FoliageOptions) {
    this.wind = new Wind(this.perlin);
    const { ctx } = opts;

    this.leaves = {} as Record<FoliageKind, InstancePool>;
    for (const kind of Object.keys(FOLIAGE_COLORS) as FoliageKind[]) {
      const pool = new InstancePool(this.ballGeometry, opts.leafCapacity[kind]);
      pool.mesh.material = this.foliageMaterial(
        ctx,
        pool,
        FOLIAGE_COLORS[kind],
        kind !== "bush",
      );
      pool.mesh.castShadow = opts.shadows;
      pool.mesh.receiveShadow = true;
      pool.mesh.layers.set(MAIN_VIEW_LAYER);
      group.add(pool.mesh);
      this.leaves[kind] = pool;
      const disc = new Mesh(
        this.discGeometry,
        this.discMaterial(pool, FOLIAGE_COLORS[kind]),
      );
      disc.count = 0;
      disc.frustumCulled = false;
      disc.matrixAutoUpdate = false;
      disc.layers.set(MAP_LAYER);
      group.add(disc);
      this.mapDiscs.push(disc);
    }

    this.trunks = {} as Record<TreeKind, InstancePool>;
    for (const kind of TREE_KINDS) {
      const pool = new InstancePool(
        trunkGeometry(kind),
        opts.trunkCapacity[kind],
      );
      pool.mesh.material = this.trunkMaterial(ctx, pool);
      pool.mesh.castShadow = opts.shadows;
      pool.mesh.receiveShadow = true;
      // Under the leaves from above, so the minimap leaves them out.
      pool.mesh.layers.set(MAIN_VIEW_LAYER);
      group.add(pool.mesh);
      this.trunks[kind] = pool;
    }

    this.flowers = new InstancePool(flowerGeometry(), opts.flowerCapacity);
    this.flowers.mesh.material = this.flowerMaterial(ctx, this.flowers);
    this.flowers.mesh.castShadow = opts.shadows;
    this.flowers.mesh.receiveShadow = true;
    // Smaller than a minimap pixel.
    this.flowers.mesh.layers.set(MAIN_VIEW_LAYER);
    group.add(this.flowers.mesh);
  }

  /** Flat, lit disc on top of each leaf cluster, for the minimap only. */
  private discMaterial(
    pool: InstancePool,
    colors: readonly [string, string],
  ): MeshLambertNodeMaterial {
    const inst = pool.instNode();
    const centre = inst.xyz;
    const m = new MeshLambertNodeMaterial();
    m.colorNode = seasonal(
      mix(color(colors[0]), color(colors[1]), 0.6),
      centre.x
        .mul(12.9898)
        .add(centre.z.mul(78.233))
        .sin()
        .mul(43758.5453)
        .fract(),
    );
    m.positionNode = centre.add(
      positionLocal.add(vec3(0, 0.6, 0)).mul(inst.w),
    );
    this.materials.push(m);
    return m;
  }

  /** Before the minimap draws: as many discs as there are leaf clusters. */
  syncMap(): void {
    const leaves = Object.values(this.leaves);
    this.mapDiscs.forEach((d, i) => (d.count = leaves[i]!.mesh.count));
  }

  private foliageMaterial(
    ctx: ShadingContext,
    pool: InstancePool,
    colors: readonly [string, string],
    seeThrough: boolean,
  ) {
    const inst = pool.instNode();
    const extra = pool.extraNode();
    const centre = inst.xyz;
    const scale = inst.w;

    // Face the camera, as his setFromReferences does once for his fixed camera.
    const toCam = cameraPositionNode().sub(centre).normalize();
    const upRef = select(
      toCam.y.abs().greaterThan(0.99),
      vec3(0, 0, 1),
      vec3(0, 1, 0),
    );
    const right0 = cross(upRef, toCam).normalize();
    const up0 = cross(toCam, right0);
    const roll = extra.x;
    const right = right0.mul(cos(roll)).add(up0.mul(sin(roll)));
    const up = up0.mul(cos(roll)).sub(right0.mul(sin(roll)));

    const m = defaultMaterial(ctx, {
      colorNode: seasonal(
        mix(
          color(colors[0]),
          color(colors[1]),
          normalWorld.dot(ctx.lightDir).smoothstep(0, 1),
        ),
        centre.x
          .mul(12.9898)
          .add(centre.z.mul(78.233))
          .sin()
          .mul(43758.5453)
          .fract(),
      ) as unknown as Node<"vec3">,
      alphaNode: this.foliageAlpha(seeThrough),
      groundY: extra.y,
    });
    m.positionNode = Fn(() => {
      const p = positionLocal.toVar();
      const n = normalLocal.toVar();
      normalLocal.assign(right.mul(n.x).add(up.mul(n.y)).add(toCam.mul(n.z)));
      return centre.add(
        right.mul(p.x).add(up.mul(p.y)).add(toCam.mul(p.z)).mul(scale),
      );
    })();
    m.receivedShadowPositionNode = positionLocal.add(ctx.lightDir.mul(1));
    m.maskShadowNode = texture(this.sdf).r.greaterThan(0.5);
    this.materials.push(m);
    return m;
  }

  /** His foliageAlpha + alphaNode, with the see-through limited to leaves in front of the jeep. */
  private foliageAlpha(seeThrough: boolean): Node<"float"> {
    return Fn(() => {
      const rotated = rotateUV(
        uv(),
        this.wind.offset(positionWorld.xz).length().mul(2.2),
        vec2(0.5),
      );
      const sdf = texture(this.sdf, rotated).r;
      const alpha = float(0).toVar();
      if (seeThrough) {
        const toVehicle = screenUV
          .sub(this.vehicleScreen)
          .mul(vec2(screenSize.x.div(screenSize.y), 1));
        const fade = smoothstep(
          this.seeThroughEdgeMin,
          this.seeThroughEdgeMax,
          toVehicle.length(),
        );
        const inFront = step(
          distance(positionWorld, cameraPositionNode()),
          this.vehicleDistance,
        ).mul(this.seeThrough);
        const distanceFade = mix(float(1), fade, inFront);
        alpha.assign(
          sdf.mul(
            distanceFade.mul(this.threshold.oneMinus()).add(this.threshold),
          ),
        );
      } else {
        alpha.assign(sdf);
      }
      alpha.subAssign(this.threshold);
      return alpha;
    })() as unknown as Node<"float">;
  }

  private trunkMaterial(ctx: ShadingContext, pool: InstancePool) {
    const inst = pool.instNode();
    const extra = pool.extraNode();
    const m = defaultMaterial(ctx, {
      colorNode: attribute<"vec3">("color", "vec3"),
      groundY: extra.y,
    });
    m.positionNode = Fn(() => {
      const p = positionLocal.toVar();
      const n = normalLocal.toVar();
      normalLocal.assign(yaw(n, extra.x));
      return inst.xyz.add(yaw(p, extra.x).mul(inst.w));
    })();
    this.materials.push(m);
    return m;
  }

  private flowerMaterial(ctx: ShadingContext, pool: InstancePool) {
    const inst = pool.instNode();
    const extra = pool.extraNode();
    const m = defaultMaterial(ctx, {
      colorNode: color("#ffffff") as unknown as Node<"vec3">,
      groundY: extra.y,
      side: DoubleSide,
    });
    m.positionNode = Fn(() => {
      const p = positionLocal.toVar();
      const n = normalLocal.toVar();
      normalLocal.assign(yaw(n, extra.x));
      const world = inst.xyz.add(yaw(p, extra.x).mul(inst.w)).toVar();
      const wind = this.wind.offset(world.xz);
      const k = p.y.clamp(0, 1);
      return world.add(vec3(wind.x, 0, wind.y).mul(k));
    })();
    m.receivedShadowPositionNode = positionLocal.add(ctx.lightDir.mul(0.25));
    this.materials.push(m);
    return m;
  }

  /** Per frame, before rendering: wind time and where the jeep is on screen. */
  update(
    dt: number,
    vehicleScreenX: number,
    vehicleScreenY: number,
    vehicleDistance: number,
  ): void {
    this.wind.update(dt);
    this.vehicleScreen.value.set(vehicleScreenX, vehicleScreenY);
    this.vehicleDistance.value = vehicleDistance;
  }

  pools(): InstancePool[] {
    return [
      ...Object.values(this.leaves),
      ...Object.values(this.trunks),
      this.flowers,
    ];
  }

  flush(): void {
    for (const p of this.pools()) p.flush();
  }

  dispose(): void {
    const geos = new Set<BufferGeometry>();
    for (const p of this.pools()) {
      p.mesh.removeFromParent();
      geos.add(p.geometry);
    }
    for (const d of this.mapDiscs) d.removeFromParent();
    geos.add(this.discGeometry);
    for (const g of geos) g.dispose();
    for (const m of this.materials) m.dispose();
    this.perlin.dispose();
    this.sdf.dispose();
  }
}

function cameraPositionNode(): Node<"vec3"> {
  return cameraPosition as unknown as Node<"vec3">;
}
