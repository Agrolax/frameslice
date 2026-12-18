/**
 * Bruno Simon's grass from folio-2025 (World/Grass.js, MIT, see
 * THIRD_PARTY_NOTICES.md), on our hills.
 *
 * His, as written: one mesh of single-triangle blades on a jittered grid that
 * wraps around a moving centre in the vertex shader, so the field follows the
 * view without touching its vertex buffer; blade size from his formula
 * (bigger when the field is bigger); height = random x his perlin texture x
 * how much grass the ground has; each blade turned to face the camera; his
 * wind bends the tip; his shading with the blade base fully in shadow and the
 * tip lit, which is what gives the field its look.
 *
 * Ours: his ground is flat and its "terrain data" is a painted texture. Our
 * ground is endless hills, so the "grass" job bakes a ground map around the
 * view instead: 320 x 320 cells of 0.5 m holding height, grass amount and a
 * key saying which 160 m square the cell was baked for. The map wraps like the
 * blades do, so moving on only re-bakes the strip of cells that came into
 * range. A blade is hidden until the four cells its height is filtered from
 * are baked (the job was starved, or the jeep outran it).
 * Blades shrink away towards the edge of the field because our camera looks
 * at the horizon, where his looks down.
 *
 * Two fields share the map: the near one (the Dec 18 afternoon look, 44 to
 * 60 m across by quality) and a wide one (96 to 156 m) with more blades of
 * the same size, so the field just reaches further. The live scene draws the
 * wide one; bench runs switch back to the near one so their numbers match
 * runs recorded before it.
 */
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  Mesh,
  type PerspectiveCamera,
  RGBAFormat,
  RepeatWrapping,
  Sphere,
  Vector2,
  Vector3,
  type Group,
  type Node,
  type Texture,
  type UniformNode,
} from "three/webgpu";
import {
  Fn,
  If,
  abs,
  atan,
  attribute,
  cameraPosition,
  color,
  distance,
  float,
  floor,
  mix,
  mod,
  renderGroup,
  rotateUV,
  smoothstep,
  step,
  texture,
  uniform,
  varying,
  vec2,
  vec3,
  vertexIndex,
} from "three/tsl";
import { defaultMaterial, type ShadingContext, type Wind } from "./foliage";
import { hash2, type World } from "./terrain";
import { frost, leafAutumn } from "./snow";

/** His Terrain.js grass colour, and the dirt end of his terrain gradient. */
export const BRUNO_GRASS = "#b8b62e";
export const BRUNO_DIRT = "#ffa94e";

/** A blade further out than where the round fade reaches this is never drawn (his threshold hides it at 0.5). */
export const GRASS_SHOW_MIN = 0.45;
/** Metres of slack in the view test, for camera tilt, hills and leaning blades. */
export const GRASS_VIEW_SLACK = 6;

/** Ground map: MAP x MAP cells of CELL metres, wrapping every SPAN = 160 m (room for the wide field). */
export const GRASS_MAP = 320;
export const GRASS_CELL = 0.5;
const MAP = GRASS_MAP;
const CELL = GRASS_CELL;
const SPAN = MAP * CELL;
/**
 * How far the filtered key may sit from the cell's key and still count as
 * baked. A stale neighbour off by one key with weight w shifts it by w and
 * the height by w times the gap, so 0.01 keeps any lift under a few cm per m.
 */
export const GRASS_KEY_TOLERANCE = 0.01;
/** Cells baked per unit of `layout(count)`. */
const BATCH = 256;

export interface GrassOptions {
  /** Blades per side of the field (his `subdivisions`, 280). */
  subdivisions: number;
  /** Field width in metres (his `size`). At most SPAN - 4. */
  size: number;
  /** Ours: width of the wide field, in metres (at most SPAN - 4). Same blades, much further. */
  reach?: number;
  /** Blades per side of the wide field. */
  reachSubdivisions?: number;
  /** Uniform for the width on show, shared with the floor shading. Made here when not given. */
  fieldSize?: UniformNode<"float", number>;
  shading: ShadingContext;
  wind: Wind;
  perlin: Texture;
  /** Field centre uniform, shared with the floor shading. Made here when not given. */
  center?: UniformNode<"vec2", Vector2>;
  /** Bruno's wheel tracks: 0..1 for how much the ground at (x, z) was driven over. */
  tracks?: (xz: Node<"vec2">) => Node<"float">;
}

/**
 * 1 inside the grass field, fading to 0 over its last few metres (ours). The
 * blades shrink by it and the floor shades by it, so where the blades end the
 * floor under them turns from his shade colour to lit grass.
 */
export function grassFieldFade(
  xz: Node<"vec2">,
  center: Node<"vec2">,
  size: number | Node<"float">,
): Node<"float"> {
  if (typeof size !== "number") {
    const sz = size as unknown as ReturnType<typeof float>;
    return smoothstep(
      sz.mul(0.5).sub(1),
      sz.mul(0.5).sub(9).max(sz.mul(0.3)),
      distance(xz, center),
    ) as unknown as Node<"float">;
  }
  const fadeIn = size / 2 - 1;
  const fadeOut = Math.max(size / 2 - 9, size * 0.3);
  return smoothstep(
    fadeIn,
    fadeOut,
    distance(xz, center),
  ) as unknown as Node<"float">;
}

/** Which 160 m square a cell belongs to, folded to 0..15 (stored with the cell). */
export const grassKey = (cx: number, cz: number) =>
  (Math.floor(cx / MAP) & 3) + 4 * (Math.floor(cz / MAP) & 3);

const wrap = (i: number) => ((i % MAP) + MAP) % MAP;

export class Grass {
  /** The near field (his size, used by bench runs) and the wide one (ours, much further). */
  private readonly near: Mesh;
  private readonly far: Mesh | null;
  private readonly nearSize: number;
  private readonly wideSize: number;
  /** Width of the field on show, for the floor's shading under it. */
  readonly fieldSize: UniformNode<"float", number>;
  /** True while the wide field shows. */
  wide = false;
  /** Field centre (x, z). Uniform in the render group: refreshed every render. */
  readonly center: UniformNode<"vec2", Vector2>;
  /** The camera's forward direction on the ground, and tan of half its horizontal field of view. */
  private readonly viewFwd = uniform(new Vector2(0, 1)).setGroup(renderGroup);
  private readonly viewTan = uniform(1).setGroup(renderGroup);
  /** The field on show. */
  get mesh(): Mesh {
    return this.wide && this.far ? this.far : this.near;
  }
  /** Width of the field on show, in metres. */
  get size(): number {
    return this.wide && this.far ? this.wideSize : this.nearSize;
  }
  /** Blades in the field on show. */
  get blades(): number {
    return (this.mesh.geometry.getAttribute("position").count / 3) | 0;
  }
  private readonly map: DataTexture;
  /** Half floats: R = whole metres of height, G = grass, B = rest of the height, A = key. */
  readonly data: Uint16Array;
  /** World cell each map texel holds, or NaN. */
  private readonly heldX = new Float64Array(MAP * MAP).fill(Number.NaN);
  private readonly heldZ = new Float64Array(MAP * MAP).fill(Number.NaN);
  /** Cells waiting to be baked, as world cell coordinates. */
  private queue: [number, number][] = [];
  /** Heavy-job setting: how many extra times each cell is measured. */
  extraPasses = 0;
  /** Keeps the extra passes from being optimised away. */
  sink = 0;
  private wx0 = Number.NaN;
  private wz0 = Number.NaN;
  private uploadPending = false;
  private half: number;

  constructor(
    private readonly world: World,
    group: Group,
    opts: GrassOptions,
  ) {
    this.center = opts.center ?? uniform(new Vector2()).setGroup(renderGroup);
    const size = Math.min(opts.size, SPAN - 4);
    this.nearSize = size;
    this.half = size / 2 + 1;
    this.fieldSize = opts.fieldSize ?? uniform(size).setGroup(renderGroup);

    this.data = new Uint16Array(MAP * MAP * 4);
    this.map = new DataTexture(this.data, MAP, MAP, RGBAFormat, HalfFloatType);
    this.map.wrapS = RepeatWrapping;
    this.map.wrapT = RepeatWrapping;
    this.map.minFilter = LinearFilter;
    this.map.magFilter = LinearFilter;
    this.map.generateMipmaps = false;
    // Key 255 matches nothing, so nothing shows before the first bake.
    const none = DataUtils.toHalfFloat(255);
    for (let i = 0; i < MAP * MAP; i++) this.data[i * 4 + 3] = none;
    this.map.needsUpdate = true;

    this.near = this.field(size, opts.subdivisions, opts, size);
    group.add(this.near);
    // Ours: the same grass reaching much further. The ground map holds it all.
    const reach = Math.min(opts.reach ?? size, SPAN - 4);
    this.wideSize = reach;
    this.far =
      reach > size
        ? this.field(reach, opts.reachSubdivisions ?? Math.round((opts.subdivisions * reach) / size), opts, size)
        : null;
    if (this.far) {
      this.far.visible = false;
      group.add(this.far);
    }
    this.setWide(true);
  }

  /** One field of blades: `size` metres wide, `n` blades a side. */
  private field(size: number, n: number, opts: GrassOptions, bladeFor: number): Mesh {
    // --- his setGeometry: a jittered grid, three vertices per blade, all at the blade's centre.
    const frag = size / n;
    const position = new Float32Array(n * n * 3 * 2);
    const heightRandomness = new Float32Array(n * n * 3);
    let k = 0;
    for (let iX = 0; iX < n; iX++) {
      const fx = (iX / n - 0.5) * size + frag * 0.5;
      for (let iZ = 0; iZ < n; iZ++) {
        const fz = (iZ / n - 0.5) * size + frag * 0.5;
        // He uses Math.random(); a hash keeps the field the same on every load.
        const px = fx + (hash2(iX, iZ, 11) - 0.5) * frag;
        const pz = fz + (hash2(iX, iZ, 12) - 0.5) * frag;
        position.set([px, pz, px, pz, px, pz], k * 6);
        heightRandomness.set(
          [hash2(iX, iZ, 13), hash2(iX, iZ, 14), hash2(iX, iZ, 15)],
          k * 3,
        );
        k++;
      }
    }
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(position, 2));
    geo.setAttribute(
      "heightRandomness",
      new BufferAttribute(heightRandomness, 1),
    );
    // The position attribute is 2D, so three cannot work out bounds itself. The field moves; it is never culled.
    geo.boundingSphere = new Sphere(new Vector3(), 1e6);
    geo.boundingBox = new Box3(
      new Vector3(-1e6, -1e6, -1e6),
      new Vector3(1e6, 1e6, 1e6),
    );

    // --- his setMaterial
    // Blade size from his formula, always for the near field's size, so the
    // wide field keeps the same blades (his formula would make them huge).
    const surfaceOverflow = Math.max(0, bladeFor * bladeFor - 2000) / 2000;
    const bladeWidth = 0.1 * (1 + surfaceOverflow * 0.5);
    const bladeHeight = 0.6 * (1 + surfaceOverflow * 0.5);
    const bladeHeightRandomness = 0.6;
    const sizeU = float(size);

    const vertexLoopIndex = varying(vertexIndex.toFloat().mod(3));
    const tipness = varying(step(vertexLoopIndex, 0.5));
    const grassAmount = varying(float(0));

    const mat = defaultMaterial(opts.shading, {
      // Ours: straw-coloured in autumn, white under snow (both from the seasons job).
      colorNode: mix(
        mix(color(BRUNO_GRASS), color("#c99a3a"), leafAutumn.mul(0.55)),
        vec3(0.9, 0.93, 0.98),
        frost.mul(0.9),
      ) as unknown as Node<"vec3">,
      normalNode: vec3(0, 1, 0) as unknown as Node<"vec3">,
      lightBounce: false,
      shadowNode: tipness
        .oneMinus()
        .mul(grassAmount) as unknown as Node<"float">,
    });

    const map = this.map;
    const center = this.center;
    const viewFwd = this.viewFwd;
    const viewTan = this.viewTan;
    mat.positionNode = Fn(() => {
      // Wrap around the centre (his).
      const p = attribute("position", "vec2");
      const halfSize = sizeU.mul(0.5);
      const lx = mod(p.x.sub(center.x).add(halfSize), sizeU).sub(halfSize);
      const lz = mod(p.y.sub(center.y).add(halfSize), sizeU).sub(halfSize);
      const xz = vec2(lx, lz).add(center).toVar();

      // Ours: skip the work for blades that cannot show. Nearly half the
      // square is past the round fade (those blades were already hidden by
      // the threshold at the end), and about a third is behind the camera or
      // off the sides. Those collapse to one point before any texture read,
      // so nothing on screen changes. The side test is loose on purpose
      // (camera tilt, hills under the camera, blades leaning in).
      const fade = grassFieldFade(xz, center, size).toVar();
      const rel = xz.sub(vec2(cameraPosition.x, cameraPosition.z));
      const ahead = rel.dot(viewFwd);
      const side = abs(rel.x.mul(viewFwd.y).sub(rel.y.mul(viewFwd.x)));
      const shows = fade
        .greaterThan(GRASS_SHOW_MIN)
        .and(ahead.greaterThan(-GRASS_VIEW_SLACK))
        .and(side.lessThan(ahead.add(GRASS_VIEW_SLACK).mul(viewTan).mul(1.15).add(1)));
      const out = vec3(xz.x, -10000, xz.y).toVar();
      grassAmount.assign(0);
      If(shows, () => {

      // Our ground map: height, grass amount, and whether the cell is baked for this square.
      const ground = texture(map, xz.div(SPAN)).toVar();
      // The height above is filtered from the 2 x 2 cells around the blade, so
      // all four must be baked for this square. A neighbour still holding a
      // cell from another square (160 m away, at another height) would pull the
      // blade up into the sky until the job reached it.
      // Inside one 160 m square all four cells share one key, so the filtered
      // key we already read equals it only when all four are baked (an
      // unbaked cell holds 255, a stale one another key). Only blades on the
      // square's last row or column, where two keys meet, read the four cells
      // one by one. That is 1 texture read a blade instead of 5.
      const base = floor(xz.div(CELL).sub(0.5));
      const keyOf = (c: Node<"vec2">) =>
        mod(floor(c.x.div(MAP)), 4).add(mod(floor(c.y.div(MAP)), 4).mul(4));
      const valid = step(abs(ground.a.sub(keyOf(base))), GRASS_KEY_TOLERANCE).toVar();
      const local = mod(base, MAP);
      If(local.x.greaterThan(MAP - 1.5).or(local.y.greaterThan(MAP - 1.5)), () => {
        const bakedHere = (dx: number, dz: number) => {
          const c = base.add(vec2(dx, dz));
          const stored = texture(map, c.add(0.5).div(MAP)).a;
          return step(abs(stored.sub(keyOf(c))), 0.5);
        };
        valid.assign(
          bakedHere(0, 0)
            .mul(bakedHere(1, 0))
            .mul(bakedHere(0, 1))
            .mul(bakedHere(1, 1)),
        );
      });
      const grass = ground.g
        .mul(valid)
        .mul(fade)
        .toVar();
      // His terrainNode: the grass lies down where the wheels went.
      if (opts.tracks) grass.mulAssign(opts.tracks(xz).oneMinus());
      grassAmount.assign(grass);
      const worldPosition = vec3(
        xz.x,
        ground.r.add(ground.b).sub(0.04),
        xz.y,
      ).toVar();

      // Height (his).
      const heightVariation = texture(opts.perlin, xz.mul(0.0321)).r.add(0.5);
      const height = float(bladeHeight)
        .mul(
          attribute("heightRandomness", "float")
            .mul(bladeHeightRandomness)
            .add(1 - bladeHeightRandomness),
        )
        .mul(heightVariation)
        .mul(grass)
        .toVar();

      // Shape (his): tip (0, 1), left (1, 0), right (-1, 0), picked by vertex index.
      const shapeX = vertexLoopIndex
        .mul(float(5).sub(vertexLoopIndex.mul(3)))
        .mul(0.5);
      const shape = vec3(
        shapeX.mul(bladeWidth).mul(grass),
        tipness.mul(height),
        0,
      );
      const vertexPosition = worldPosition.add(shape).toVar();

      // Face the camera (his).
      const angleToCamera = atan(
        worldPosition.z.sub(cameraPosition.z),
        worldPosition.x.sub(cameraPosition.x),
      ).add(-Math.PI * 0.5);
      vertexPosition.xz.assign(
        rotateUV(vertexPosition.xz, angleToCamera, worldPosition.xz),
      );

      // Wind (his).
      const wind = opts.wind
        .offset(worldPosition.xz)
        .mul(tipness)
        .mul(height)
        .mul(2);
      vertexPosition.x.addAssign(wind.x);
      vertexPosition.z.addAssign(wind.y);

      // Hide blades with too little grass (his threshold), by moving them under the hill.
      vertexPosition.y.addAssign(step(grass.sub(0.4), 0.1).mul(-1000));
      out.assign(vertexPosition);
      });
      return out;
    })();

    const mesh = new Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    // Main view only: the minimap is drawn from 300 m up.
    mesh.layers.set(1);
    return mesh;
  }


  /**
   * Shows the wide field (true) or only the near one (false, as before the
   * wide field: bench runs use it so their numbers match earlier runs).
   */
  setWide(on: boolean): void {
    const wide = on && !!this.far;
    if (wide === this.wide && this.half === this.size / 2 + 1) return;
    this.wide = wide;
    this.near.visible = !wide;
    if (this.far) this.far.visible = wide;
    this.half = this.size / 2 + 1;
    this.fieldSize.value = this.size;
    // Look at the whole window again next frame; cells already baked stay.
    this.wx0 = Number.NaN;
    this.wz0 = Number.NaN;
  }

  /** Every frame, after the camera moved: what the blade culling needs. */
  view(camera: PerspectiveCamera): void {
    const e = camera.matrixWorld.elements;
    // Camera looks down its -z axis.
    const fx = -e[8]!;
    const fz = -e[10]!;
    const len = Math.hypot(fx, fz);
    if (len > 1e-3) this.viewFwd.value.set(fx / len, fz / len);
    else this.viewFwd.value.set(0, 0);
    const tanY = Math.tan(((camera.fov / 2) * Math.PI) / 180);
    // Looking straight down there is no forward on the ground: keep every blade.
    this.viewTan.value = len > 1e-3 ? (tanY * camera.aspect) / len : 1e6;
  }

  /** Every frame: move the field and queue the ground cells that came into range. */
  focusOn(x: number, z: number): void {
    this.center.value.set(x, z);
    const x0 = Math.floor((x - this.half) / CELL);
    const z0 = Math.floor((z - this.half) / CELL);
    if (x0 === this.wx0 && z0 === this.wz0) return;
    const w = Math.ceil((2 * this.half) / CELL) + 2;
    const fresh =
      Number.isNaN(this.wx0) ||
      Math.abs(x0 - this.wx0) >= w ||
      Math.abs(z0 - this.wz0) >= w;
    if (fresh) this.queue = [];
    let added = false;
    for (let j = z0; j < z0 + w; j++) {
      // Only the strips that entered the window need a look.
      const rowNew = fresh || j < this.wz0 || j >= this.wz0 + w;
      for (let i = x0; i < x0 + w; i++) {
        if (!rowNew && i >= this.wx0 && i < this.wx0 + w) continue;
        const t = wrap(j) * MAP + wrap(i);
        if (this.heldX[t] !== i || this.heldZ[t] !== j) {
          this.queue.push([i, j]);
          added = true;
        }
      }
    }
    this.wx0 = x0;
    this.wz0 = z0;
    if (!added) return;
    // Nearest first, and drop cells that left the window.
    const cx = x / CELL;
    const cz = z / CELL;
    this.queue = this.queue.filter(
      ([i, j]) => i >= x0 && i < x0 + w && j >= z0 && j < z0 + w,
    );
    this.queue.sort(
      (a, b) =>
        (a[0] - cx) ** 2 +
        (a[1] - cz) ** 2 -
        ((b[0] - cx) ** 2 + (b[1] - cz) ** 2),
    );
  }

  /** Batches of ground cells waiting to be baked. */
  get pending(): number {
    return Math.ceil(this.queue.length / BATCH);
  }

  /** The "grass" job: bakes up to `count` batches of ground cells, nearest first. */
  layout(count: number): number {
    const take = this.queue.splice(
      0,
      count === Infinity ? this.queue.length : count * BATCH,
    );
    const w = this.world;
    const d = this.data;
    for (const [i, j] of take) {
      const t = wrap(j) * MAP + wrap(i);
      if (this.heldX[t] === i && this.heldZ[t] === j) continue;
      const x = (i + 0.5) * CELL;
      const z = (j + 0.5) * CELL;
      const kind = w.ground(x, z, w.normalY(x, z, 0.8));
      const h = w.height(x, z);
      const whole = Math.floor(h);
      d[t * 4] = DataUtils.toHalfFloat(whole);
      d[t * 4 + 1] = DataUtils.toHalfFloat(
        kind === "grass" || kind === "dry" ? 1 : 0,
      );
      d[t * 4 + 2] = DataUtils.toHalfFloat(h - whole);
      d[t * 4 + 3] = DataUtils.toHalfFloat(grassKey(i, j));
      this.heldX[t] = i;
      this.heldZ[t] = j;
    }
    // Heavy-job setting: measure the same cells again, extraPasses more times.
    // The same real code runs; the copies are thrown away.
    for (let k = 0; k < this.extraPasses; k++) {
      for (const [i, j] of take) {
        const x = (i + 0.5) * CELL;
        const z = (j + 0.5) * CELL;
        this.sink += w.height(x, z) + w.normalY(x, z, 0.8);
      }
    }
    if (take.length > 0) this.uploadPending = true;
    return Math.ceil(take.length / BATCH);
  }

  /** Uploads the ground map if any cell changed. */
  flush(): void {
    if (!this.uploadPending) return;
    this.map.needsUpdate = true;
    this.uploadPending = false;
  }

  dispose(): void {
    for (const m of [this.near, this.far]) {
      if (!m) continue;
      m.removeFromParent();
      m.geometry.dispose();
      (m.material as { dispose(): void }).dispose();
    }
    this.map.dispose();
  }
}
