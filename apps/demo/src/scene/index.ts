/**
 * "Hill road": an endless hilly world with a jeep on a winding dirt road.
 * Everything that changes as the jeep moves is a scheduler job:
 *
 *   terrain  CPU  builds the 64 m ground chunks coming into range (nearest first)
 *   props    CPU  scatters trees, bushes, rocks, flowers and the kit (basalt, fences, lamps...) on new chunks
 *   grass    CPU  lays out the grass tiles around the jeep
 *   tracks   GPU  draws where the wheels went, so the grass lies down there (Bruno's)
 *   dust     CPU  moves the dust puffs behind the wheels and, at night, the fireflies
 *   sky      GPU  repaints the sky panorama (drifting clouds, day and night colours)
 *   minimap  GPU  draws the top-down map in the corner
 *   bloom    GPU  blurs the brightest parts of last frame into a glow
 *   draw     GPU  (mandatory) draws the frame and the final composite
 *
 * The CPU jobs only have work some of the time, so they use the core's
 * `hasWork`: with nothing to do they wait in BLOCKED like a process waiting
 * on I/O, and do not age. A starved job shows: chunks pop in late, trees
 * appear after the ground, clouds and the minimap freeze, dust hangs.
 */
import type { JobSpec } from "@frameslice/core";
import {
  ThreeAdapter,
  renderPass,
  type ThreeLayer,
} from "@frameslice/adapter-three";
import {
  Color,
  DirectionalLight,
  Group,
  HalfFloatType,
  HemisphereLight,
  MathUtils,
  MeshLambertNodeMaterial,
  NeutralToneMapping,
  OrthographicCamera,
  PCFShadowMap,
  PerspectiveCamera,
  RenderTarget,
  Scene,
  Vector2,
  Vector3,
  WebGPURenderer,
  type Node,
} from "three/webgpu";
import {
  attribute,
  color,
  distance,
  fog,
  mix,
  positionWorld,
  renderGroup,
  smoothstep,
  uniform,
  vec3,
} from "three/tsl";
import { ChunkField, CHUNK_SIZE } from "./chunks";
import { createBloom } from "./bloom";
import { createComposite } from "./composite";
import { createLoad } from "./load";
import { DayCycle, type TimeName } from "./daycycle";
import { Dust } from "./dust";
import { Fireflies } from "./fireflies";
import { Grass, grassFieldFade } from "./grass";
import { JeepModel } from "./jeep";
import { PALETTE, linear } from "./palette";
import {
  JOB_COLORS,
  JOB_COST_HINTS,
  JOB_PRIORITIES,
  type JobName,
} from "./plan";
import { Props } from "./props";
import { Landmarks } from "./landmarks";
import { Decals, markKind } from "./decals";
import { SnowCover } from "./snow";
import { SeasonClock, SEASON_LENGTH, type SeasonName } from "./seasons";
import { RAMP_STEP, rampLift, rampZ, SPEED_LIMIT_KMH } from "./road";
import {
  MAIN_VIEW_LAYER,
  MAP_LAYER,
  defaultMaterial,
  type ShadingContext,
} from "./foliage";
import { QUALITY, type Quality } from "./quality";
import { createSky } from "./sky";
import { Track, Tracks } from "./tracks";
import { Boost } from "./boost";
import { Boards, type NearBoard } from "./boards";
import { decodePng } from "./png";
import { World } from "./terrain";
import { waterMaterial } from "./water";
import { Autopilot, Vehicle, WHEELS, type DriveInput } from "./vehicle";
import { WeatherClock, remapClamp, type WeatherName } from "./weather";
import { Lightnings, RainLines } from "./weatherfx";

export {
  JOB_COLORS,
  JOB_COST_HINTS,
  JOB_PRIORITIES,
  JOB_NAMES,
  JOB_LABELS,
  JOB_KIND,
  JOB_EFFECTS,
  BURSTY,
  type JobName,
} from "./plan";
export {
  QUALITY,
  QUALITY_ORDER,
  isQualityName,
  type Quality,
  type QualityName,
} from "./quality";
export { isWebGPUAvailable } from "@frameslice/adapter-three";
import { gpuInfo, type GpuInfo } from "./gpuinfo";
export type { GpuInfo } from "./gpuinfo";
export type { DriveInput } from "./vehicle";
export { TIMES, DAY_LENGTH, type TimeName } from "./daycycle";

export { HEAVY_JOBS, type HeavyJob } from "./plan";
export { BOARDS, type NearBoard } from "./boards";
export { WEATHER_NAMES, type WeatherName } from "./weather";
export { SEASON_NAMES, type SeasonName } from "./seasons";
import { type HeavyJob } from "./plan";
import type { SoundState } from "../audio/jeep-sound";
import { AirScore, type AirView } from "./airscore";

/** Staleness (frames since a job last ran) at which the minimap starts to grey out, and is fully grey. */
export const STALE_FROM_FRAMES = 2;
export const STALE_FULL_FRAMES = 90;

export interface DemoOptions {
  /** Use three's WebGL 2 backend even if WebGPU is there. Default false. */
  forceWebGL?: boolean;
  /** Quality tier. Default "medium". */
  quality?: Quality;
  /** The screen's devicePixelRatio. Pass it in a worker, which has none. */
  devicePixelRatio?: number;
  /** Starting pressure. Default 1. */
  pressure?: number;
  /** Frames since the job last ran; the minimap greys out with it. */
  staleness?: (jobName: string) => number;
  /** World seed. Default 1337. */
  seed?: number;
  /** Loads the jeep model. Default: fetch(). Return null to use the box jeep. */
  fetchBinary?: (url: URL) => Promise<ArrayBuffer | null>;
  /** Start with the jeep driving itself. Default true. */
  autopilot?: boolean;
  /** Where along the road the jeep starts (m). Default 0. */
  startZ?: number;
  /** Time of day to start at: a name or 0..1. Default "day". */
  time?: TimeName | number;
  /** False: the time of day stays where it starts. Default true. */
  dayCycle?: boolean;
  /** Weather to start with ("auto" follows its own script). Default "auto". */
  weather?: WeatherName;
  /** Seconds into the weather script to start at. Default 0 (clear). */
  weatherStart?: number;
  /** Season to start in and hold ("auto" runs the year). Default auto, from mid summer. */
  season?: SeasonName;
  /** Camera angle around the jeep in degrees (0 behind, 90 on its right). Default: the chase camera. */
  view?: number;
}

export interface WorldInfo {
  chunks: number;
  chunksBuilt: number;
  chunksDropped: number;
  chunksPending: number;
  props: number;
  propsOverflow: number;
  grassPending: number;
  speed: number;
  odometer: number;
  autopilot: boolean;
  /** Bruno's boost is on (Shift held, driving forward). */
  boosting: boolean;
  jeepModel: boolean;
  /** day, dusk, night or dawn. */
  timeOfDay: string;
  /** 0..1 through the day. */
  dayProgress: number;
  /** clear, cloudy, rain, storm or snow, and what picked it ("auto" or a weather). */
  weather: string;
  weatherMode: WeatherName;
  /** Seconds into the weather's own script. */
  weatherTime: number;
  /** How much rain (0..1), his lightning odds per second, strikes so far, drops looked up last run. */
  rain: number;
  lightning: number;
  strikes: number;
  rainLookups: number;
  lakesInView: number;
  /** Md's board the jeep is driving past, if any (its link goes on the page). */
  nearBoard: NearBoard | null;
  /** Season on screen, what picked it, and snow on the ground near the jeep (0..1). */
  season: string;
  seasonMode: SeasonName;
  snow: number;
  /** Landmarks built, and the last speed camera reading (km/h, over the limit). */
  landmarks: number;
  cameraKmh: number | null;
  cameraOver: boolean;
  /** Seconds ago the camera read the jeep, and gantries passed while the job was starved. */
  cameraAgo: number | null;
  camerasMissed: number;
  speedLimit: number;
  /** Mud on the jeep (0..1) and marks laid. */
  dirt: number;
  marks: number;
  /** The photo: idle, waiting (frames so far), or the size of the last one. */
  photo: "idle" | "waiting";
  photoWaited: number;
  photoSize: [number, number] | null;
}

export interface Demo {
  renderer: WebGPURenderer;
  /** The graphics chip the browser drew with, and whether it is a software renderer. */
  readonly gpu: GpuInfo;
  /** Pixels in the canvas's drawing buffer right now. */
  readonly drawPixels: number;
  adapter: ThreeAdapter;
  /** Register these, in this order, with the Scheduler. */
  jobs: JobSpec<ThreeLayer>[];
  camera: PerspectiveCamera;
  targets: { scene: RenderTarget; sky: RenderTarget; minimap: RenderTarget };
  resize(width: number, height: number): void;
  setPressure(x: number): void;
  readonly quality: Quality;
  /** Changes the pixel ratio and the view distance at once. */
  setQuality(q: Quality): void;
  /** Dynamic resolution: a share (0.5 to 1) of the quality's pixel ratio. */
  setRenderScale(s: number): void;
  readonly renderScale: number;
  /** Simulation: extra full-screen GPU passes in the draw job, standing in for a heavier game. */
  setGpuLoad(passes: number): void;
  readonly gpuLoad: number;
  /** Runs every job once, with no scheduler and no timing: the baseline to compare against. */
  renderAll(): void;
  /** Keys or touch: throttle and steer in -1..1. Any input turns the autopilot off. */
  setInput(input: DriveInput): void;
  /** The wide grass field (true, the default) or the near one bench runs measured with (false). */
  setGrassWide(on: boolean): void;
  /** Barrel rolls and the air-time score (on by default; off while a bench runs). */
  setStunts(on: boolean): void;
  /** The air-time score: this jump, the last one and the best. */
  readonly air: AirView;
  setAutopilot(on: boolean): void;
  readonly autopilot: boolean;
  /** Camera angle around the jeep in degrees, or null for the chase camera. */
  setView(deg: number | null): void;
  /** Jumps to a time of day; with running false the clock stops there. */
  setTimeOfDay(t: TimeName | number, running?: boolean): void;
  /** Picks a weather, or "auto" to follow its own script again. Eases over a few seconds. */
  setWeather(w: WeatherName): void;
  /** Picks a season, or "auto" to run the year again. */
  setSeason(s: SeasonName): void;
  /**
   * Asks for a photo: a large still of the view, without the minimap. The
   * "photo" job takes it when the scheduler gets to it (lowest priority, a long job).
   */
  takePhoto(): Promise<Blob>;
  /** Makes one job do its real work N times over (1 = normal). */
  setLoad(job: HeavyJob, times: number): void;
  readonly loads: Readonly<Record<HeavyJob, number>>;
  /** While held, every frame moves the world by exactly 1/60 s (for stepping one frame at a time). */
  setHeld(on: boolean): void;
  /**
   * Hands the scene a sound player: the "audio" job feeds it every turn it
   * gets, while active() says sound is on (off during bench runs).
   */
  setSound(play: ((s: SoundState, dt: number) => void) | null, active?: () => boolean): void;
  /** For tests and screenshots: the car's physics, and where the next live ramp is. */
  readonly debug: {
    vehicle: Vehicle;
    /** Steps the car by n 1/60 s frames (the autopilot drives, boost as given) and snaps the camera to it. */
    advance(n: number, boost?: boolean): void;
    nextRamp(z: number): number | null;
  };
  info(): WorldInfo;
  dispose(): void;
}

const FOV = 55;
const MAP_SIZE = 256;
/** Half the width of the ground the minimap shows (m). */
const MAP_HALF = 90;

function staleAmount(frames: number): number {
  if (Number.isNaN(frames)) return 0;
  const t = Math.min(
    1,
    Math.max(
      0,
      (frames - STALE_FROM_FRAMES) / (STALE_FULL_FRAMES - STALE_FROM_FRAMES),
    ),
  );
  return t * (2 - t);
}

async function defaultFetch(url: URL): Promise<ArrayBuffer | null> {
  try {
    const r = await fetch(url);
    return r.ok ? await r.arrayBuffer() : null;
  } catch {
    return null;
  }
}

/** A job whose work is CPU only (plus the buffer upload it causes at draw time). */
class CpuLayer implements ThreeLayer {
  readonly target = null;
  readonly weight = 0;
  constructor(private readonly work: (timeSec: number) => void) {}
  render(_r: WebGPURenderer, _t: RenderTarget | null, timeSec: number): void {
    this.work(timeSec);
  }
}

/** A job that draws its own passes; `repeats` grows with pressure. */
class GpuLayer implements ThreeLayer {
  readonly target = null;
  constructor(
    private readonly draw: (
      r: WebGPURenderer,
      timeSec: number,
      repeats: number,
    ) => void,
    private readonly compileFn: (r: WebGPURenderer) => Promise<void>,
    readonly weight = 1,
    readonly last = false,
  ) {}
  compile(r: WebGPURenderer): Promise<void> {
    return this.compileFn(r);
  }
  render(
    r: WebGPURenderer,
    _t: RenderTarget | null,
    timeSec: number,
    repeats: number,
  ): void {
    this.draw(r, timeSec, repeats);
  }
}

async function compileInto(
  r: WebGPURenderer,
  scene: Parameters<WebGPURenderer["compileAsync"]>[0],
  cam: Parameters<WebGPURenderer["compileAsync"]>[1],
  target: RenderTarget | null,
) {
  const prev = r.getRenderTarget();
  r.setRenderTarget(target);
  try {
    await r.compileAsync(scene, cam);
  } finally {
    r.setRenderTarget(prev);
  }
}

export async function createDemo(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  opts: DemoOptions = {},
): Promise<Demo> {
  const jeepData = (opts.fetchBinary ?? defaultFetch)(
    new URL("./assets/jeep.bin", import.meta.url),
  ).catch(() => null);
  const boardPixels = (opts.fetchBinary ?? defaultFetch)(
    new URL("./assets/boards.png", import.meta.url),
  )
    .then((b) => (b ? decodePng(b) : null))
    .catch(() => null);

  const renderer = new WebGPURenderer({
    canvas,
    antialias: false,
    alpha: false,
    trackTimestamp: true,
    forceWebGL: opts.forceWebGL ?? false,
    powerPreference: "high-performance",
  });
  await renderer.init();
  const gpu = gpuInfo(renderer.backend);
  let quality = opts.quality ?? QUALITY.medium;
  const dpr = opts.devicePixelRatio ?? (globalThis.devicePixelRatio || 1);
  renderer.setPixelRatio(Math.min(dpr, quality.pixelRatio));
  let renderScale = 1;
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = quality.shadowMap > 0;
  renderer.shadowMap.type = PCFShadowMap;

  const world = new World(opts.seed ?? 1337);
  const vehicle = new Vehicle(world);
  vehicle.placeOnRoad(opts.startZ ?? 0);
  const pilot = new Autopilot(world);
  let autopilot = opts.autopilot ?? true;
  let manual: DriveInput = { throttle: 0, steer: 0, brake: false };
  // Ours: points for air time, kept only while you drive (not the autopilot or a bench).
  const BEST_KEY = "frameslice-air-best";
  const readBest = (): number => {
    try {
      return Number(globalThis.localStorage?.getItem(BEST_KEY)) || 0;
    } catch {
      return 0;
    }
  };
  const airScore = new AirScore(readBest());
  let stunts = true;

  // --- Scene ---------------------------------------------------------------
  const scene = new Scene();
  const cycle = new DayCycle();
  if (opts.time !== undefined) cycle.setTime(opts.time);
  cycle.running = opts.dayCycle ?? true;
  const fogColor = cycle.fogColor;
  // renderGroup: refreshed on every render() call. A plain uniform sits in the
  // object group, which three only refreshes when the object itself changes, so
  // static meshes (the ground chunks) kept the camera position from their first frame.
  const camPos = uniform(new Vector3()).setGroup(renderGroup);
  const fogNear = uniform(quality.fog[0]).setGroup(renderGroup);
  const fogFar = uniform(quality.fog[1]).setGroup(renderGroup);
  const fogFactor = smoothstep(
    fogNear,
    fogFar,
    distance(positionWorld, camPos),
  ).pow(1.6);
  scene.fogNode = fog(cycle.fog, fogFactor);

  const hemi = new HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 1.25);
  scene.add(hemi);
  const sun = new DirectionalLight(PALETTE.sun, 3.6);
  sun.castShadow = quality.shadowMap > 0;
  if (sun.castShadow) {
    sun.shadow.mapSize.set(quality.shadowMap, quality.shadowMap);
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -42;
    sc.right = sc.top = 42;
    sc.near = 1;
    sc.far = 320;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.05;
    // Fixed, so the shadow is the same whichever camera asks for it first.
    sc.layers.set(0);
    sc.layers.enable(MAIN_VIEW_LAYER);
  }
  scene.add(sun, sun.target);

  // Bruno's shading needs our sun direction, our fog and a ground colour for the bounce light.
  const shading: ShadingContext = {
    lightDir: cycle.lightDir,
    fogFactor,
    fogColor: cycle.fog,
    bounceColor: uniform(new Vector3(...linear(PALETTE.grassDark))),
    lightColor: cycle.light,
    shadowColor: cycle.shadow,
  };
  const ground = new Group();
  // Bruno's floor (folio-2025 Floor.js): his shading, with the ground under the grass in shade.
  // Ours: only inside the grass field, so the hills beyond it read as lit grass.
  const grassCenter = uniform(new Vector2()).setGroup(renderGroup);
  // Width of the grass field on show: the wide one, or the near one in bench runs.
  const grassWidth = uniform(quality.grassReach).setGroup(renderGroup);
  // Bruno's wheel tracks (Tracks.js): one ribbon per wheel, drawn by the "tracks" job.
  const tracks = new Tracks();
  const wheelTracks = WHEELS.map(() => tracks.add(new Track(0.5)));
  const worldXZ = positionWorld.xz as unknown as Node<"vec2">;
  // His terrainNode: grass amount x (1 - tracks), so the floor goes from grass to dirt where the wheels went.
  const floorGrass = attribute("grass", "float").mul(
    tracks.node(worldXZ).oneMinus(),
  );
  // Ours: rain darkens the ground, the dirt road more than the grass (wet earth).
  const wet = uniform(0).setGroup(renderGroup);
  const floorMix = floorGrass.add(attribute("grass", "float").oneMinus());
  // Ours: snow laid per vertex by the seasons job (snow.ts), thinner in the wheel tracks.
  const floorSnow = attribute("snow", "float").mul(
    tracks.node(worldXZ).mul(0.6).oneMinus(),
  );
  const terrainMat = defaultMaterial(shading, {
    colorNode: mix(
      mix(color(0xffa94e), attribute("color", "vec3"), floorMix).mul(
        wet.mul(mix(0.42, 0.18, floorMix.clamp(0, 1))).oneMinus(),
      ),
      vec3(0.9, 0.93, 0.98),
      floorSnow,
    ) as unknown as Node<"vec3">,
    lightBounce: false,
    shadowNode: floorGrass.mul(
      grassFieldFade(worldXZ, grassCenter, grassWidth),
    ) as unknown as Node<"float">,
  });
  scene.add(ground);
  const field = new ChunkField(
    world,
    ground,
    terrainMat,
    quality.radius,
    quality.segments,
  );

  const propsGroup = new Group();
  scene.add(propsGroup);
  const maxChunks = Math.ceil(Math.PI * (quality.radius + 1.6) ** 2) + 6;
  const props = new Props(world, propsGroup, {
    maxChunks,
    density: quality.density,
    shadows: quality.shadowMap > 0,
    shading,
    night: cycle.night,
  });
  const landmarks = new Landmarks(world, props.kit, propsGroup, cycle.night);
  field.onDrop = (c) => {
    props.release(c);
    landmarks.release(c);
  };
  vehicle.lift = (x, z) =>
    rampLift(world, x, z, (i) => landmarks.liveRamps.has(i));
  const decals = new Decals(propsGroup);
  const snowCover = new SnowCover(world);
  field.onBuild = (c) => snowCover.born(c, seasons.state.snow);
  const boards = new Boards(
    world,
    propsGroup,
    shading,
    cycle.night,
    await boardPixels,
    quality.shadowMap > 0,
  );
  const water = waterMaterial({
    cycle,
    perlin: props.foliage.perlin,
    time: props.foliage.wind.localTime,
    fogFactor,
  });
  field.waterMaterial = water;

  const grass = new Grass(world, scene as unknown as Group, {
    size: quality.grassSize,
    subdivisions: quality.grassSubdivisions,
    reach: quality.grassReach,
    reachSubdivisions: quality.grassReachSubdivisions,
    fieldSize: grassWidth,
    shading,
    wind: props.foliage.wind,
    perlin: props.foliage.perlin,
    center: grassCenter,
    tracks: (xz) => tracks.node(xz),
  });
  const dust = new Dust(scene as unknown as Group);
  const fireflies = new Fireflies(
    world,
    scene as unknown as Group,
    cycle.night,
    quality.radius >= 3 ? 140 : 90,
  );
  const jeep = new JeepModel(await jeepData, shading);
  scene.add(jeep.root);
  const boost = new Boost(scene as unknown as Group);
  const _boostTarget = new Vector3();

  const sky = createSky(cycle);
  scene.add(sky.dome);

  // The weather, on its own clock (see weather.ts and weatherfx.ts).
  const weather = new WeatherClock(opts.weatherStart ?? 0);
  if (opts.weather && opts.weather !== "auto") weather.set(opts.weather, true);
  const SEASON_START: Record<Exclude<SeasonName, "auto">, number> = {
    spring: 0.125,
    summer: 0.375,
    autumn: 0.625,
    winter: 0.875,
  };
  const seasons = new SeasonClock(
    opts.season && opts.season !== "auto"
      ? SEASON_START[opts.season] * SEASON_LENGTH
      : undefined,
  );
  if (opts.season) seasons.set(opts.season);
  seasons.advance(0, 0);
  const rain = new RainLines(
    world,
    scene as unknown as Group,
    mix(cycle.horizon, vec3(0.85, 0.9, 1), 0.4) as unknown as Node<"vec3">,
    props.foliage.wind.direction as unknown as Node<"vec2">,
  );
  const lightnings = new Lightnings(world, scene as unknown as Group);

  // --- Cameras -------------------------------------------------------------
  const camera = new PerspectiveCamera(FOV, 1, 0.3, 1000);
  camera.layers.enable(1);
  const look = new Vector3();
  const mapCam = new OrthographicCamera(
    -MAP_HALF,
    MAP_HALF,
    MAP_HALF,
    -MAP_HALF,
    1,
    600,
  );
  // The minimap leaves out grass, flowers and trunks and draws each leaf
  // cluster as a flat disc (foliage.ts, MAP_LAYER).
  mapCam.layers.enable(MAP_LAYER);

  let viewAngle = opts.view ?? null;
  /**
   * The chase camera's heading, eased. It follows where the jeep travels (in
   * the air, its flight), never its roll or tilt, so a roll spins the jeep in
   * front of a level camera that stays the same distance away.
   */
  let camHeading = Number.NaN;
  const placeCamera = (dt: number) => {
    const chase = viewAngle === null;
    const want = chase ? vehicle.travelHeading : vehicle.heading;
    if (Number.isNaN(camHeading) || dt <= 0) camHeading = want;
    else {
      let d = want - camHeading;
      d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
      camHeading += d * (1 - Math.exp(-dt * 5));
    }
    const fx = Math.sin(camHeading);
    const fz = Math.cos(camHeading);
    // A fixed angle around the jeep (for looking at the car), else the chase camera.
    const a = chase ? 0 : (viewAngle! * Math.PI) / 180;
    const back = chase ? 8.5 : 5.2;
    const bx = fx * Math.cos(a) - fz * Math.sin(a);
    const bz = fz * Math.cos(a) + fx * Math.sin(a);
    const cx = vehicle.x;
    const cy = vehicle.y;
    const cz = vehicle.z;
    const wantX = cx - bx * back;
    const wantZ = cz - bz * back;
    let wantY = cy + (chase ? 3.4 : 1.5);
    wantY = Math.max(wantY, world.height(wantX, wantZ) + 1.6);
    const p = camera.position;
    if (chase) {
      // Behind the jeep at a set distance; only the height eases, so kicks and landings don't jolt it.
      p.x = wantX;
      p.z = wantZ;
      p.y = dt <= 0 ? wantY : p.y + (wantY - p.y) * (1 - Math.exp(-dt * 6));
      p.y = Math.min(cy + 6, Math.max(cy + 1.4, p.y));
    } else {
      const k = dt <= 0 ? 1 : 1 - Math.exp(-dt * 4.5);
      p.x += (wantX - p.x) * k;
      p.z += (wantZ - p.z) * k;
      p.y += (wantY - p.y) * k;
    }
    p.y = Math.max(p.y, world.height(p.x, p.z) + 1.2);
    if (chase) look.set(cx + fx * 4, cy + 0.8, cz + fz * 4);
    else look.set(cx, cy + 0.35, cz);
    camera.lookAt(look);
    camPos.value.copy(p);
    sky.dome.position.copy(p);
  };

  // --- Frame state, advanced once per batch ---------------------------------
  let lastT = Number.NaN;
  /** Set while the page is paused: each stepped frame then moves the world by one 60 Hz frame. */
  let held = false;
  const _jeepScreen = new Vector3();
  const beforeBatch = (t: number) => {
    const dt = held
      ? 1 / 60
      : Number.isNaN(lastT)
        ? 0
        : Math.min(0.1, Math.max(0, t - lastT));
    lastT = t;
    vehicle.airControl = !autopilot;
    vehicle.update(
      dt,
      autopilot
        ? { ...pilot.input(vehicle, !!manual.boost), roll: manual.roll }
        : manual,
    );
    const bestBefore = airScore.view.best;
    airScore.update(
      dt,
      {
        airborne: vehicle.airborne,
        airTime: vehicle.airTime,
        rolls: vehicle.barrelRolls,
        perfects: vehicle.perfectRolls,
        flips: vehicle.flips,
        upright: vehicle.upright,
        height: vehicle.y - world.height(vehicle.x, vehicle.z),
      },
      stunts && !autopilot,
    );
    if (airScore.view.best > bestBefore) {
      try {
        globalThis.localStorage?.setItem(BEST_KEY, String(airScore.view.best));
      } catch {
        /* private mode: the best lasts this visit */
      }
    }
    // The weather's state moves every frame (cheap); its drops and strikes are the weather job.
    const w = weather.advance(dt);
    // The year moves every frame (cheap); the snow and leaves follow in the seasons job.
    seasons.advance(dt, w.snow, w.rain + Math.max(0, w.temperature) / 30);
    landmarks.fade(dt);
    for (const p of photoWanted) p.frames++;
    // Ours: clouds grey the sky, a charged storm sky a little more.
    cycle.overcast =
      remapClamp(w.clouds, 0.1, 1, 0, 0.8) +
      0.2 * remapClamp(w.lightning, 0, 0.9, 0, 1);
    cycle.flash = lightnings.flash;
    // His Wind.js: the wind's strength follows the weather.
    props.foliage.wind.strength.value = remapClamp(w.wind, 0, 1, 0.25, 1.1);
    // Ours: the ground gets wet in the rain and dries more slowly.
    const wetGoal = Math.min(1, w.rain * 1.4) * (w.snow > 0.3 ? 0.4 : 1);
    wet.value +=
      (wetGoal - wet.value) * Math.min(1, dt / (wetGoal > wet.value ? 12 : 35));
    cycle.advance(dt);
    sun.color.copy(cycle.lightColor);
    sun.intensity =
      3.6 *
      Math.min(1.5, cycle.state.intensity / 1.2) *
      (1 - 0.35 * cycle.state.night);
    hemi.color.copy(cycle.hemiColor);
    // The jeep keeps its own colours all day: only the light's brightness reaches it.
    const lc = sun.color;
    const hc = hemi.color;
    jeep.setLightTint(
      lc.r * sun.intensity + hc.r * hemi.intensity,
      lc.g * sun.intensity + hc.g * hemi.intensity,
      lc.b * sun.intensity + hc.b * hemi.intensity,
    );
    jeep.sync(vehicle);
    // Wheel samples every frame (his VisualVehicle update); the picture is redrawn by the job.
    for (let i = 0; i < WHEELS.length; i++) {
      const [wx, wz] = vehicle.toWorld(WHEELS[i]![0], WHEELS[i]![1]);
      wheelTracks[i]!.update(t, wx, wz, vehicle.contact[i]!);
    }
    tracks.focusPoint.set(vehicle.x, vehicle.z);
    placeCamera(dt);
    // Bruno's boost ribbons from the back corners, and his speed lines (VisualVehicle and View update).
    const ribbonAlpha = vehicle.boosting ? 1 : 0;
    // Each ribbon leaves from a back corner of the body, at tail-light height. The point is
    // taken through the model's own transform, so it stays on the corner when the jeep
    // pitches, rolls into a bend or bounces (only the heading and pitch were followed before,
    // and the ribbons slid off the corners in bends).
    jeep.root.updateMatrixWorld();
    for (const [trail, side] of [
      [boost.left, -0.58],
      [boost.right, 0.58],
    ] as const) {
      trail.position.set(side, -0.22, -1.34);
      jeep.root.localToWorld(trail.position);
      trail.alpha = ribbonAlpha;
      trail.update(held ? 1 / 60 : dt);
    }
    boost.speedLines.strength = vehicle.boosting && vehicle.speed > 20 ? 1 : 0;
    _boostTarget.set(vehicle.x, vehicle.y, vehicle.z);
    boost.speedLines.update(held ? 1 / 60 : dt, t, _boostTarget, camera);
    field.focus(vehicle.x, vehicle.z);
    boards.update(vehicle.x, vehicle.z);
    // The field sits a little ahead of the jeep, where the camera looks.
    // The wide field leans further ahead: little of it is behind the camera.
    const ahead = grass.size * (grass.wide ? 0.3 : 0.18);
    grass.focusOn(
      vehicle.x + vehicle.forwardX * ahead,
      vehicle.z + vehicle.forwardZ * ahead,
    );
    camera.updateMatrixWorld();
    grass.view(camera);
    sun.target.position.set(vehicle.x, vehicle.y, vehicle.z);
    const ld = cycle.lightDir.value;
    sun.position.set(
      vehicle.x + ld.x * 150,
      vehicle.y + ld.y * 150,
      vehicle.z + ld.z * 150,
    );
    sky.clock.value = t;
    // Wind time, and where the jeep sits on screen for the see-through leaves.
    _jeepScreen.set(vehicle.x, vehicle.y + 0.8, vehicle.z);
    const jeepDist = camera.position.distanceTo(_jeepScreen);
    _jeepScreen.project(camera);
    props.foliage.update(
      dt,
      _jeepScreen.x * 0.5 + 0.5,
      0.5 - _jeepScreen.y * 0.5,
      jeepDist,
    );
    composite.mapStale.value = opts.staleness
      ? staleAmount(opts.staleness("minimap"))
      : 0;
  };

  const adapter = new ThreeAdapter(renderer, {
    pressure: opts.pressure ?? 1,
    beforeBatch,
  });

  // --- Targets and passes --------------------------------------------------
  const sceneRT = new RenderTarget(1, 1, {
    type: HalfFloatType,
    samples: quality.msaa,
    depthBuffer: true,
  });
  const mapRT = new RenderTarget(MAP_SIZE, MAP_SIZE, {
    depthBuffer: true,
    samples: 0,
  });
  const bloom = createBloom(sceneRT.texture);
  const composite = createComposite({
    scene: sceneRT.texture,
    bloom: bloom.texture,
    minimap: mapRT.texture,
  });
  const load = createLoad();

  // --- Jobs ------------------------------------------------------------------
  let lastDust = Number.NaN;
  let lastWeather = Number.NaN;
  let lastLandmarks = Number.NaN;
  let lastDecals = Number.NaN;
  let lastSeasons = Number.NaN;
  const since = (t: number, last: number) =>
    held || Number.isNaN(last) ? 1 / 60 : Math.min(0.1, Math.max(0, t - last));
  const muddy = () => {
    const water = world.water(vehicle.x, vehicle.z);
    return (
      !vehicle.airborne && (wet.value > 0.3 || (!!water && water.depth > -0.3))
    );
  };
  const rearWheels: [number, number][] = [
    [-0.65, -1.25],
    [0.65, -1.25],
  ];
  // The photo: wanted (with how many frames it has waited) until the job takes it.
  let photoWanted: {
    resolve: (b: Blob) => void;
    reject: (e: unknown) => void;
    frames: number;
  }[] = [];
  let photoSize: [number, number] | null = null;
  const takeShot = (r: Parameters<ThreeLayer["render"]>[0]) => {
    if (photoWanted.length === 0) return;
    const want = photoWanted;
    photoWanted = [];
    const ratio = Math.min(
      3,
      Math.sqrt(4e6 / Math.max(1, cssW * cssH)),
      3840 / Math.max(1, cssW),
    );
    const keep = renderer.getPixelRatio();
    try {
      renderer.setPixelRatio(Math.max(keep, ratio));
      applySize(cssW, cssH);
      composite.mapRect.value.z = 0;
      renderPass(r, scene, camera, sceneRT, true, fogColor.getHex(), 1);
      bloom.render(r, 1);
      renderPass(r, composite.quad, composite.quad.camera, null, true, 0, 1);
      const src = canvas as unknown as OffscreenCanvas;
      const out = new OffscreenCanvas(src.width, src.height);
      out.getContext("2d")!.drawImage(src, 0, 0);
      photoSize = [src.width, src.height];
      out.convertToBlob({ type: "image/jpeg", quality: 0.92 }).then(
        (b) => want.forEach((p) => p.resolve(b)),
        (e) => want.forEach((p) => p.reject(e)),
      );
    } catch (e) {
      want.forEach((p) => p.reject(e));
    } finally {
      renderer.setPixelRatio(keep);
      applySize(cssW, cssH);
    }
  };
  const loads: Record<HeavyJob, number> = {
    terrain: 1,
    grass: 1,
    dust: 1,
    sky: 1,
    minimap: 1,
    bloom: 1,
    weather: 1,
  };
  const wheelDust: [number, number, number][] = [
    [0, 0, 0],
    [0, 0, 0],
  ];
  let sound: ((s: SoundState, dt: number) => void) | null = null;
  let soundActive: () => boolean = () => false;
  let lastSound = Number.NaN;
  const layers: Record<JobName | "draw", ThreeLayer> = {
    terrain: new CpuLayer(() => field.build(1, 4)),
    props: new CpuLayer(() => {
      let n = 0;
      for (const c of field.chunks.values()) {
        if (c.mesh && !c.propsPlaced) {
          props.place(c);
          if (++n >= 2) break;
        }
      }
      props.flush();
    }),
    grass: new CpuLayer(() => {
      grass.layout(3);
      grass.flush();
    }),
    dust: new CpuLayer((t) => {
      const dt =
        held || Number.isNaN(lastDust)
          ? 1 / 60
          : Math.min(0.1, Math.max(0, t - lastDust));
      lastDust = t;
      for (let i = 0; i < 2; i++) {
        const [x, z] = vehicle.toWorld(i === 0 ? -0.65 : 0.65, -1.25);
        const p = wheelDust[i]!;
        p[0] = x;
        p[1] = world.height(x, z) + 0.25;
        p[2] = z;
      }
      // No dust in the air; a burst as the wheels come down after a jump.
      dust.emit(
        wheelDust,
        vehicle.airborne
          ? 0
          : vehicle.sinceLanding < 0.25
            ? Math.max(Math.abs(vehicle.speed), 60)
            : vehicle.speed,
        dt,
      );
      // Heavy setting: the same simulation in more, smaller steps.
      const n = loads.dust;
      for (let k = 0; k < n; k++) {
        dust.step(dt / n);
        if (cycle.night.value > 0.3)
          fireflies.step(
            dt / n,
            vehicle.x + vehicle.forwardX * 18,
            vehicle.z + vehicle.forwardZ * 18,
          );
      }
    }),
    weather: new CpuLayer((t) => {
      const dt =
        held || Number.isNaN(lastWeather)
          ? 1 / 60
          : Math.min(0.1, Math.max(0, t - lastWeather));
      lastWeather = t;
      const w = weather.state;
      rain.apply(w, dt);
      // The drops loop in a square a little ahead of the jeep, where the camera looks.
      if (rain.active)
        rain.place(
          vehicle.x + vehicle.forwardX * 20,
          vehicle.z + vehicle.forwardZ * 20,
          loads.weather,
        );
      lightnings.step(
        dt,
        w.lightning,
        vehicle.x,
        vehicle.z,
        vehicle.forwardX,
        vehicle.forwardZ,
        vehicle.speed,
      );
    }),
    landmarks: new CpuLayer((t) => {
      const dt = since(t, lastLandmarks);
      lastLandmarks = t;
      let n = 0;
      for (const c of field.chunks.values()) {
        if (c.mesh && !c.landmarksPlaced) {
          landmarks.place(c);
          if (++n >= 2) break;
        }
      }
      props.kit.flush();
      landmarks.update(
        dt,
        t,
        vehicle.x,
        vehicle.z,
        vehicle.speed,
        cycle.night.value,
      );
    }),
    decals: new CpuLayer((t) => {
      const dt = since(t, lastDecals);
      lastDecals = t;
      const mud = muddy();
      const kind = markKind({
        lateral: vehicle.lateral,
        braking: vehicle.braking,
        sinceLanding: vehicle.sinceLanding,
        speed: vehicle.speed,
        muddy: mud,
      });
      decals.time.value = t;
      for (let i = 0; i < 2; i++) {
        const [x, z] = vehicle.toWorld(rearWheels[i]![0], rearWheels[i]![1]);
        decals.wheel(
          i,
          x,
          world.height(x, z) + vehicle.lift(x, z),
          z,
          vehicle.airborne ? null : kind,
          t,
        );
      }
      decals.flush();
      decals.soil(mud && Math.abs(vehicle.speed) > 2, vehicle.speed, dt);
      jeep.dirt.value = decals.dirt;
      dust.mud.value = mud ? 1 : 0;
    }),
    seasons: new CpuLayer((t) => {
      const dt = since(t, lastSeasons);
      lastSeasons = t;
      const s = seasons.state;
      snowCover.run(
        field.chunks.values(),
        s.snow,
        s.autumn,
        vehicle.x,
        vehicle.z,
        dt,
      );
    }),
    audio: new CpuLayer((t) => {
      const dt =
        held || Number.isNaN(lastSound)
          ? 1 / 60
          : Math.min(0.1, Math.max(0, t - lastSound));
      lastSound = t;
      if (!sound) return;
      sound({
        speed: vehicle.speed,
        boosting: vehicle.boosting,
        braking: vehicle.braking,
        airborne: vehicle.airborne,
        lateral: vehicle.lateral,
        contacts: vehicle.contact.reduce((n, c) => n + (c ? 1 : 0), 0),
        vy: vehicle.verticalSpeed,
        flips: vehicle.flips,
        rolls: vehicle.barrelRolls,
        perfects: vehicle.perfectRolls,
        kicks: vehicle.rollKicks,
        tier: airScore.view.phase === "air" ? airScore.view.tier : -1,
        scored: airScore.view.scored,
        wiped: !!airScore.view.result?.wiped,
        muddy: muddy(),
        rain: weather.state.rain,
        strikes: lightnings.strikes,
        weather: weather.label,
        snow: seasons.state.snow,
      }, dt);
    }),
    photo: new GpuLayer(
      (r) => takeShot(r),
      async () => {},
      0,
    ),
    tracks: new GpuLayer(
      (r, _t, repeats) => {
        for (let i = 0; i < repeats; i++) tracks.render(r);
      },
      (r) => tracks.compile(r),
      0.3,
    ),
    sky: new GpuLayer(
      (r, _t, repeats) => {
        for (let i = 0; i < repeats * loads.sky; i++)
          renderPass(r, sky.quad, sky.quad.camera, sky.target);
      },
      (r) => compileInto(r, sky.quad, sky.quad.camera, sky.target),
    ),
    minimap: new GpuLayer(
      (r, _t, repeats) => {
        mapCam.position.set(vehicle.x, vehicle.y + 300, vehicle.z);
        mapCam.up.set(vehicle.forwardX, 0, vehicle.forwardZ);
        mapCam.lookAt(vehicle.x, vehicle.y, vehicle.z);
        props.foliage.seeThrough.value = 0;
        props.foliage.syncMap();
        // three redraws the sun's shadow map once per camera per frame; the
        // minimap reuses the main view's instead of paying for its own.
        const shadowWas = sun.shadow.autoUpdate;
        sun.shadow.autoUpdate = false;
        for (let i = 0; i < repeats * loads.minimap; i++)
          renderPass(r, scene, mapCam, mapRT, true, fogColor.getHex(), 1);
        sun.shadow.autoUpdate = shadowWas;
        props.foliage.seeThrough.value = 1;
      },
      (r) => compileInto(r, scene, mapCam, mapRT),
    ),
    bloom: new GpuLayer(
      (r, _t, repeats) => bloom.render(r, repeats * loads.bloom),
      (r) => bloom.compile(r),
    ),
    draw: new GpuLayer(
      (r, t) => {
        load.render(r, t);
        renderPass(r, scene, camera, sceneRT, true, fogColor.getHex(), 1);
        renderPass(r, composite.quad, composite.quad.camera, null, true, 0, 1);
      },
      async (r) => {
        await compileInto(r, scene, camera, sceneRT);
        await compileInto(r, composite.quad, composite.quad.camera, null);
        await load.compile(r);
      },
      0,
      true,
    ),
  };

  const hasWork: Partial<Record<JobName, () => boolean>> = {
    terrain: () => field.pending > 0,
    props: () => {
      for (const c of field.chunks.values())
        if (c.mesh && !c.propsPlaced) return true;
      return false;
    },
    grass: () => grass.pending > 0,
    dust: () =>
      dust.busy || Math.abs(vehicle.speed) > 2.5 || cycle.night.value > 0.3,
    // Waits like a process on I/O while the jeep stands still: nothing new to draw.
    tracks: () => tracks.draws === 0 || Math.abs(vehicle.speed) > 0.05,
    landmarks: () => {
      for (const c of field.chunks.values())
        if (c.mesh && !c.landmarksPlaced) return true;
      return (
        landmarks.beamsWanted(vehicle.x, vehicle.z, cycle.night.value) ||
        landmarks.cameraNear(vehicle.z)
      );
    },
    decals: () => {
      const mud = muddy();
      return (
        decals.dirt > 0.002 ||
        mud ||
        markKind({
          lateral: vehicle.lateral,
          braking: vehicle.braking,
          sinceLanding: vehicle.sinceLanding,
          speed: vehicle.speed,
          muddy: mud,
        }) !== null
      );
    },
    seasons: () =>
      snowCover.pending(
        field.chunks.values(),
        seasons.state.snow,
        seasons.state.autumn,
      ),
    photo: () => photoWanted.length > 0,
    // Waits like a blocked process while sound is off, muted or not yet unlocked.
    audio: () => sound !== null && soundActive(),
    // Waits while the sky is clear: no drops to move, no strikes to start.
    weather: () =>
      weather.state.rain > 0.001 ||
      rain.active ||
      lightnings.active ||
      weather.state.lightning > 0,
  };
  const optional: JobName[] = [
    "terrain",
    "props",
    "grass",
    "tracks",
    "dust",
    "sky",
    "minimap",
    "bloom",
    "weather",
    "landmarks",
    "decals",
    "seasons",
    "photo",
    "audio",
  ];
  const jobs: JobSpec<ThreeLayer>[] = optional.map((name) => ({
    name,
    priority: JOB_PRIORITIES[name],
    costHintMs: JOB_COST_HINTS[name],
    color: JOB_COLORS[name],
    handle: layers[name],
    ...(hasWork[name] ? { hasWork: hasWork[name] } : {}),
  }));
  jobs.push({
    name: "draw",
    mandatory: true,
    costHintMs: JOB_COST_HINTS.draw,
    color: JOB_COLORS.draw,
    handle: layers.draw,
  });
  const all: ThreeLayer[] = [...optional.map((n) => layers[n]), layers.draw];

  // --- Size ------------------------------------------------------------------
  const size = new Vector2();
  let cssW = 1;
  let cssH = 1;
  const applySize = (width: number, height: number) => {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    cssW = w;
    cssH = h;
    renderer.setSize(w, h, false);
    renderer.getDrawingBufferSize(size);
    sceneRT.setSize(size.x, size.y);
    bloom.resize(size.x, size.y);
    load.resize(size.x, size.y);
    composite.resize(w, h);
    const aspect = w / h;
    camera.aspect = aspect;
    // Tall phone screens: widen the vertical view so the road ahead still shows.
    const halfTan = Math.tan(MathUtils.degToRad(FOV / 2));
    camera.fov =
      aspect < 1.2
        ? Math.min(
            78,
            MathUtils.radToDeg(2 * Math.atan((halfTan * 1.2) / aspect)),
          )
        : FOV;
    camera.updateProjectionMatrix();
  };

  const cw = "clientWidth" in canvas ? canvas.clientWidth : 0;
  const ch = "clientHeight" in canvas ? canvas.clientHeight : 0;
  applySize(cw || canvas.width || 1, ch || canvas.height || 1);

  // --- Warm-up: the whole neighbourhood exists before the first frame -------
  beforeBatch(0);
  field.build(Infinity);
  for (const c of field.chunks.values())
    if (c.mesh && !c.propsPlaced) props.place(c);
  props.flush();
  for (const c of field.chunks.values())
    if (c.mesh && !c.landmarksPlaced) landmarks.place(c);
  props.kit.flush();
  snowCover.settle(
    field.chunks.values(),
    seasons.state.snow,
    seasons.state.autumn,
    vehicle.x,
    vehicle.z,
  );
  grass.layout(Infinity);
  grass.flush();
  // Compile the rain and the lightning now, so the first storm does not stall a frame.
  const weatherMeshes = [rain.mesh, ...lightnings.meshes];
  const shown = weatherMeshes.map((m) => m.visible);
  for (const m of weatherMeshes) m.visible = true;
  await adapter.compileLayers(all);
  weatherMeshes.forEach((m, i) => (m.visible = shown[i]!));
  adapter.renderLayers(all);
  await adapter.gpuIdle();
  lastT = Number.NaN;

  return {
    renderer,
    adapter,
    jobs,
    camera,
    gpu,
    get drawPixels() {
      return canvas.width * canvas.height;
    },
    targets: { scene: sceneRT, sky: sky.target, minimap: mapRT },
    resize(width, height) {
      applySize(width, height);
      adapter.renderLayers([layers.bloom, layers.minimap, layers.draw]);
    },
    setPressure: (x) => adapter.setPressure(x),
    get quality() {
      return quality;
    },
    setQuality(q) {
      quality = q;
      renderer.setPixelRatio(Math.min(dpr, q.pixelRatio) * renderScale);
      // The view distance can shrink live; the prop pools were sized for the starting tier.
      field.setRadius(Math.min(q.radius, field.maxRadius));
      applySize(cssW, cssH);
    },
    setRenderScale(sc) {
      const next = Math.max(0.5, Math.min(1, sc));
      if (next === renderScale) return;
      renderScale = next;
      renderer.setPixelRatio(Math.min(dpr, quality.pixelRatio) * renderScale);
      applySize(cssW, cssH);
    },
    get renderScale() {
      return renderScale;
    },
    setGpuLoad(n) {
      load.passes = n;
    },
    get gpuLoad() {
      return load.passes;
    },
    renderAll: () => adapter.renderUnscheduled(all),
    setInput(input) {
      manual = input;
      if (input.throttle !== 0 || input.steer !== 0 || input.brake)
        autopilot = false;
    },
    setAutopilot(on) {
      autopilot = on;
    },
    setGrassWide(on) {
      grass.setWide(on);
    },
    setStunts(on) {
      stunts = on;
      vehicle.stunts = on;
    },
    get air() {
      return airScore.view;
    },
    setView(deg) {
      viewAngle = deg;
    },
    setSound(play, active) {
      sound = play;
      soundActive = active ?? (() => play !== null);
    },
    debug: {
      vehicle,
      advance(n, boost = false) {
        for (let i = 0; i < n; i++) vehicle.update(1 / 60, pilot.input(vehicle, boost));
        placeCamera(0);
      },
      nextRamp(z) {
        for (let i = Math.floor(z / RAMP_STEP); i < Math.floor(z / RAMP_STEP) + 8; i++) {
          const r = rampZ(world, i);
          if (r !== null && r > z) return r;
        }
        return null;
      },
    },
    get autopilot() {
      return autopilot;
    },
    setTimeOfDay(t, running) {
      cycle.setTime(t);
      if (running !== undefined) cycle.running = running;
    },
    setWeather(w) {
      weather.set(w);
    },
    setSeason(sn) {
      seasons.set(sn);
    },
    takePhoto() {
      return new Promise<Blob>((resolve, reject) =>
        photoWanted.push({ resolve, reject, frames: 0 }),
      );
    },
    setLoad(job, times) {
      const n = Math.max(1, Math.min(64, Math.round(times)));
      loads[job] = n;
      if (job === "terrain") field.extraBuilds = n - 1;
      if (job === "grass") grass.extraPasses = n - 1;
    },
    get loads() {
      return loads;
    },
    setHeld(on) {
      held = on;
      if (!on) lastT = Number.NaN;
    },
    info() {
      const counts = props.counts();
      return {
        chunks: field.chunks.size,
        chunksBuilt: field.built,
        chunksDropped: field.dropped,
        chunksPending: field.pending,
        props: Object.values(counts).reduce((a, b) => a + b, 0),
        propsOverflow: props.overflow,
        grassPending: grass.pending,
        speed: vehicle.speed,
        odometer: vehicle.odometer,
        autopilot,
        boosting: vehicle.boosting,
        jeepModel: jeep.fromFile,
        timeOfDay: cycle.label,
        dayProgress: cycle.progress,
        weather: weather.label,
        weatherMode: weather.mode,
        weatherTime: weather.time,
        rain: weather.state.rain,
        lightning: weather.state.lightning,
        strikes: lightnings.strikes,
        rainLookups: rain.lookups,
        lakesInView: field.lakesInView,
        nearBoard: boards.nearest(),
        season: seasons.state.name,
        seasonMode: seasons.mode,
        snow: seasons.state.snow,
        landmarks: landmarks.built,
        cameraKmh: landmarks.reading ? landmarks.reading.kmh : null,
        cameraOver: landmarks.reading?.over ?? false,
        cameraAgo: landmarks.reading
          ? Math.max(0, lastT - landmarks.reading.at)
          : null,
        camerasMissed: landmarks.missed,
        speedLimit: SPEED_LIMIT_KMH,
        dirt: decals.dirt,
        marks: decals.laid,
        photo: photoWanted.length > 0 ? "waiting" : "idle",
        photoWaited: photoWanted[0]?.frames ?? 0,
        photoSize,
      };
    },
    dispose() {
      field.dispose();
      props.dispose();
      boards.dispose();
      landmarks.dispose();
      decals.dispose();
      grass.dispose();
      tracks.dispose();
      dust.dispose();
      fireflies.dispose();
      rain.dispose();
      lightnings.dispose();
      water.dispose();
      jeep.dispose();
      boost.dispose();
      sky.dispose();
      bloom.dispose();
      composite.dispose();
      load.dispose();
      terrainMat.dispose();
      sceneRT.dispose();
      mapRT.dispose();
      sun.shadow.map?.dispose();
      renderer.dispose();
    },
  };
}

export { CHUNK_SIZE };
