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
 * view instead: 128 x 128 cells of 0.5 m holding height, grass amount and a
 * key saying which 64 m square the cell was baked for. The map wraps like the
 * blades do, so moving on only re-bakes the strip of cells that came into
 * range. A blade is hidden until the four cells its height is filtered from
 * are baked (the job was starved, or the jeep outran it).
 * Blades shrink away towards the edge of the field because our camera looks
 * at the horizon, where his looks down.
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

/** Ground map: MAP x MAP cells of CELL metres, wrapping every MAP x CELL metres (64 m near). */
export const GRASS_MAP = 128;
export const GRASS_CELL = 0.5;
const MAP = GRASS_MAP;
/** Cells baked per unit of `layout(count)`. */
const BATCH = 256;

export interface GrassOptions {
  /** Blades per side of the field (his `subdivisions`, 280). */
  subdivisions: number;
  /** Field width in metres (his `size`). At most SPAN - 4. */
  size: number;
  shading: ShadingContext;
  wind: Wind;
  perlin: Texture;
  /** Field centre uniform, shared with the floor shading. Made here when not given. */
  center?: UniformNode<"vec2", Vector2>;
  /** Bruno's wheel tracks: 0..1 for how much the ground at (x, z) was driven over. */
  tracks?: (xz: Node<"vec2">) => Node<"float">;
  /** Ground map cell in metres (ours). 0.5 for the near field, coarser for the far one. */
  cell?: number;
  /**
   * Far field only (ours): blades start this many metres from the centre,
   * fading in over 8 m where the near field fades out, so the two meet
   * without a seam and nothing pops in.
   */
  inner?: number;
  /** Far field only: how much bigger a blade gets at the edge of the field, so sparse far blades still cover the ground. */
  grow?: number;
}

/**
 * 1 inside the grass field, fading to 0 over its last few metres (ours). The
 * blades shrink by it and the floor shades by it, so where the blades end the
 * floor under them turns from his shade colour to lit grass.
 */
export function grassFieldFade(
  xz: Node<"vec2">,
  center: Node<"vec2">,
  size: number,
): Node<"float"> {
  const fadeIn = size / 2 - 1;
  const fadeOut = Math.max(size / 2 - 9, size * 0.3);
  return smoothstep(
    fadeIn,
    fadeOut,
    distance(xz, center),
  ) as unknown as Node<"float">;
}

/** Which 64 m square a cell belongs to, folded to 0..15 (stored with the cell). */
export const grassKey = (cx: number, cz: number) =>
  (Math.floor(cx / MAP) & 3) + 4 * (Math.floor(cz / MAP) & 3);

const wrap = (i: number) => ((i % MAP) + MAP) % MAP;

export class Grass {
  readonly mesh: Mesh;
  readonly cell: number;
  /** Field centre (x, z). Uniform in the render group: refreshed every render. */
  readonly center: UniformNode<"vec2", Vector2>;
  readonly size: number;
  readonly blades: number;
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
  private readonly half: number;

  constructor(
    private readonly world: World,
    group: Group,
    opts: GrassOptions,
  ) {
    this.center = opts.center ?? uniform(new Vector2()).setGroup(renderGroup);
    const CELL = opts.cell ?? GRASS_CELL;
    this.cell = CELL;
    const SPAN = MAP * CELL;
    const size = Math.min(opts.size, SPAN - 4);
    this.size = size;
    this.half = size / 2 + 1;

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

    // --- his setGeometry: a jittered grid, three vertices per blade, all at the blade's centre.
    const n = opts.subdivisions;
    this.blades = n * n;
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
    const surfaceOverflow = opts.inner
      ? 1.5
      : Math.max(0, size * size - 2000) / 2000;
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
    mat.positionNode = Fn(() => {
      // Wrap around the centre (his).
      const p = attribute("position", "vec2");
      const halfSize = sizeU.mul(0.5);
      const lx = mod(p.x.sub(center.x).add(halfSize), sizeU).sub(halfSize);
      const lz = mod(p.y.sub(center.y).add(halfSize), sizeU).sub(halfSize);
      const xz = vec2(lx, lz).add(center).toVar();

      // Our ground map: height, grass amount, and whether the cell is baked for this square.
      const ground = texture(map, xz.div(SPAN)).toVar();
      // The height above is filtered from the 2 x 2 cells around the blade, so
      // all four must be baked for this square. A neighbour still holding a
      // cell from another square (64 m away, at another height) would pull the
      // blade up into the sky until the job reached it.
      const base = floor(xz.div(CELL).sub(0.5));
      const bakedHere = (dx: number, dz: number) => {
        const c = base.add(vec2(dx, dz));
        const stored = texture(map, c.add(0.5).div(MAP)).a;
        const want = mod(floor(c.x.div(MAP)), 4).add(
          mod(floor(c.y.div(MAP)), 4).mul(4),
        );
        return step(abs(stored.sub(want)), 0.5);
      };
      const valid = bakedHere(0, 0)
        .mul(bakedHere(1, 0))
        .mul(bakedHere(0, 1))
        .mul(bakedHere(1, 1));
      const grass = ground.g
        .mul(valid)
        .mul(grassFieldFade(xz, center, size))
        .toVar();
      // Far field (ours): empty where the near field grows, and blades that
      // grow with distance so a thinner field still covers the far hills.
      const grow = float(1).toVar();
      if (opts.inner) {
        grass.mulAssign(
          smoothstep(opts.inner - 8, opts.inner, distance(xz, center)),
        );
        grow.assign(
          mix(
            1,
            opts.grow ?? 1,
            smoothstep(opts.inner, size / 2, distance(xz, cameraPosition.xz)),
          ),
        );
      }
      // His terrainNode: the grass lies down where the wheels went.
      if (opts.tracks) grass.mulAssign(opts.tracks(xz).oneMinus());
      grassAmount.assign(grass);
      const worldPosition = vec3(
        xz.x,
        // Coarse far cells are filtered over metres, so sink those blades a little more into the slope.
        ground.r.add(ground.b).sub(opts.inner ? CELL * 0.1 : 0.04),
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
        .mul(grow)
        .toVar();

      // Shape (his): tip (0, 1), left (1, 0), right (-1, 0), picked by vertex index.
      const shapeX = vertexLoopIndex
        .mul(float(5).sub(vertexLoopIndex.mul(3)))
        .mul(0.5);
      const shape = vec3(
        shapeX.mul(bladeWidth).mul(grass).mul(grow),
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
      return vertexPosition;
    })();

    this.mesh = new Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.matrixAutoUpdate = false;
    // Main view only: the minimap is drawn from 300 m up.
    this.mesh.layers.set(1);
    group.add(this.mesh);
  }

  /** Every frame: move the field and queue the ground cells that came into range. */
  focusOn(x: number, z: number): void {
    this.center.value.set(x, z);
    const x0 = Math.floor((x - this.half) / this.cell);
    const z0 = Math.floor((z - this.half) / this.cell);
    if (x0 === this.wx0 && z0 === this.wz0) return;
    const w = Math.ceil((2 * this.half) / this.cell) + 2;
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
    const cx = x / this.cell;
    const cz = z / this.cell;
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
      const x = (i + 0.5) * this.cell;
      const z = (j + 0.5) * this.cell;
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
        const x = (i + 0.5) * this.cell;
        const z = (j + 0.5) * this.cell;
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
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as { dispose(): void }).dispose();
    this.map.dispose();
  }
}
