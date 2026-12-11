import type { JobSpec } from '@frameslice/core';
import { SceneLayer, ThreeAdapter, renderPass, type ThreeLayer } from '@frameslice/adapter-three';
import {
  MathUtils,
  PerspectiveCamera,
  RenderTarget,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2,
  WebGPURenderer,
} from 'three/webgpu';
import { uniform } from 'three/tsl';
import { buildIslandGeometry, createBase } from './base';
import { createClouds } from './clouds';
import { createComposite, stackLayers, updateSky, type StackLayer } from './composite';
import { createGrass } from './grass';
import { createLagoon } from './lagoon';
import { createParticles } from './particles';
import { createPost } from './post';
import { KNOB_MAX_PRESSURE } from './shared';
import { createTrees } from './trees';
import { QUALITY, type Quality } from './quality';
import { updateWorld } from './world';
import { JOB_COLORS, JOB_COST_HINTS, JOB_PRIORITIES, type JobName } from './plan';

export { JOB_COLORS, JOB_COST_HINTS, JOB_PRIORITIES, JOB_NAMES, type JobName } from './plan';
export { QUALITY, QUALITY_ORDER, isQualityName, type Quality, type QualityName } from './quality';

/** Layers the composite stacks. 'base' (island body, trunks, ball) is drawn by the composite job itself. */
export type LayerName = 'base' | 'clouds' | 'lagoon' | 'grass' | 'trees' | 'particles';

/**
 * Back-to-front stacking order of the composite. Layers share no depth
 * buffer: each one draws the island parts that should hide it depth-only
 * first, and the order covers the rest (clouds only ever sit below or behind
 * the island top, grass never reaches up into a canopy).
 */
export const LAYER_ORDER: readonly LayerName[] = ['base', 'clouds', 'lagoon', 'grass', 'trees', 'particles'];

/** Staleness (frames since a job last ran) at which a layer starts to grey out, and is fully grey. */
export const STALE_FROM_FRAMES = 2;
export const STALE_FULL_FRAMES = 90;

export interface DemoOptions {
  /** Use three's WebGL 2 backend even if WebGPU is there. The same TSL
   * shaders compile to GLSL, so the scene looks the same. Default false: three
   * tries WebGPU first and falls back to WebGL 2 by itself. */
  forceWebGL?: boolean;
  /** Starting quality tier. Its scale and pixel ratio can change later with
   * setQuality(); its MSAA cannot. Default "medium". Explicit maxPixelRatio,
   * msaa and grassCount below override it. */
  quality?: Quality;
  /** The screen's devicePixelRatio. Pass it in a worker, which has none. Default: the global one, or 1. */
  devicePixelRatio?: number;
  /** Cap on devicePixelRatio for the canvas and every layer target. Default 1
   * (six MSAA targets add up fast on integrated GPUs). */
  maxPixelRatio?: number;
  /** MSAA samples for layer targets (0 or 4). Default 4. */
  msaa?: number;
  /** Grass blade count at pressure 1. Default 40000. */
  grassCount?: number;
  /** Multipliers on each job's cost knob at pressure 1 (blade count, ripple
   * layers, puffs, particles, leaf cards, blur taps), to fit a given GPU. Default 1. */
  knobScale?: Partial<Record<JobName, number>>;
  /** Starting pressure. Default 1. */
  pressure?: number;
  /** Frames since the job last ran. The composite greys out stale layers with it. */
  staleness?: (jobName: string) => number;
}

export interface Demo {
  renderer: WebGPURenderer;
  adapter: ThreeAdapter;
  /** Register these, in this order, with the Scheduler. */
  jobs: JobSpec<ThreeLayer>[];
  camera: PerspectiveCamera;
  /** Each layer's own render target, plus the post job's half-res target, e.g. for thumbnails. */
  targets: Record<LayerName | 'post', RenderTarget>;
  /** CSS pixel size of the canvas. Re-renders every layer so none is left blank. */
  resize(width: number, height: number): void;
  setPressure(x: number): void;
  /** Current quality tier. */
  readonly quality: Quality;
  /** Changes the work scale and pixel ratio at once (MSAA stays as built). */
  setQuality(q: Quality): void;
  /** Renders every layer once, with no scheduler and no timing: the baseline to compare against. */
  renderAll(): void;
  dispose(): void;
}

const BASE_FOV = 40;

const floatUniform = () => uniform(0);
type FloatUniform = ReturnType<typeof floatUniform>;

function layerTarget(samples: number): RenderTarget {
  const rt = new RenderTarget(1, 1, { samples, depthBuffer: true, type: UnsignedByteType });
  // rgba8unorm-srgb: stored gamma-encoded (less banding), decoded to linear on sample.
  rt.texture.colorSpace = SRGBColorSpace;
  return rt;
}

/** 0 at STALE_FROM_FRAMES or less, 1 at STALE_FULL_FRAMES, easing out so a fresh freeze already shows. */
function staleAmount(frames: number): number {
  if (Number.isNaN(frames)) return 0;
  const t = Math.min(1, Math.max(0, (frames - STALE_FROM_FRAMES) / (STALE_FULL_FRAMES - STALE_FROM_FRAMES)));
  return t * (2 - t);
}

/**
 * Builds the "Sunny island" demo: six schedulable jobs that each render into
 * their own target (the post job into blur/bloom textures), plus a mandatory
 * composite job that draws the cheap island base and stacks everything on
 * the canvas. A job the scheduler skips keeps last frame's pixels, so starved
 * layers visibly freeze (and drift out of step with the orbiting camera);
 * with `staleness` they also fade towards grey the longer they wait.
 */
export async function createDemo(canvas: HTMLCanvasElement | OffscreenCanvas, opts: DemoOptions = {}): Promise<Demo> {
  const renderer = new WebGPURenderer({
    canvas,
    antialias: false,
    alpha: false,
    trackTimestamp: true,
    forceWebGL: opts.forceWebGL ?? false,
    powerPreference: 'high-performance',
  });
  await renderer.init();
  let quality = opts.quality ?? QUALITY.medium;
  const dpr = opts.devicePixelRatio ?? (globalThis.devicePixelRatio || 1);
  const pixelRatioFor = (q: Quality) => Math.min(dpr, opts.maxPixelRatio ?? q.pixelRatio);
  renderer.setPixelRatio(pixelRatioFor(quality));

  const camera = new PerspectiveCamera(BASE_FOV, 1, 0.1, 400);
  const orbit = (t: number) => {
    const a = 0.9 + t * 0.045;
    const r = 15.5;
    camera.position.set(Math.cos(a) * r, 4.6 + Math.sin(t * 0.13) * 0.35, Math.sin(a) * r);
    camera.lookAt(0, 0.15, 0);
  };

  // Staleness uniforms: 0 = fresh, 1 = fully grey.
  const jobNames: JobName[] = ['grass', 'lagoon', 'trees', 'clouds', 'particles', 'post'];
  const staleU = Object.fromEntries(jobNames.map(n => [n, uniform(0)])) as Record<JobName, FloatUniform>;
  const updateStaleness = () => {
    const f = opts.staleness;
    for (const n of jobNames) {
      staleU[n].value = f ? staleAmount(f(n)) : 0;
    }
  };

  const adapter = new ThreeAdapter(renderer, {
    pressure: opts.pressure ?? 1,
    beforeBatch: t => {
      orbit(t);
      updateWorld(t, camera);
      updateSky(camera);
      updateStaleness();
    },
  });

  const samples = opts.msaa ?? quality.msaa;
  const layerTargets = Object.fromEntries(LAYER_ORDER.map(n => [n, layerTarget(samples)])) as Record<
    LayerName,
    RenderTarget
  >;

  const k = (n: JobName) => Math.max(0.05, opts.knobScale?.[n] ?? 1);
  const geo = buildIslandGeometry();
  const base = createBase(geo);
  const grass = createGrass(geo, Math.round((opts.grassCount ?? 40000) * k('grass')), KNOB_MAX_PRESSURE);
  const lagoon = createLagoon(geo, Math.max(2, Math.round(12 * k('lagoon'))));
  const trees = createTrees(geo, Math.round(2400 * k('trees')), KNOB_MAX_PRESSURE);
  const clouds = createClouds(geo, Math.max(3, Math.round(18 * k('clouds'))));
  const particles = createParticles(geo, Math.round(5000 * k('particles')), KNOB_MAX_PRESSURE);

  const stackInputs: StackLayer[] = LAYER_ORDER.map(n => ({
    texture: layerTargets[n].texture,
    stale: n === 'base' ? uniform(0) : staleU[n],
    tint: n === 'base' ? JOB_COLORS.composite : JOB_COLORS[n],
  }));
  const post = createPost(u => stackLayers(stackInputs, u), Math.max(3, 2 * Math.round(4 * k('post')) + 1));
  const composite = createComposite({
    layers: stackInputs,
    tilt: post.tilt,
    bloom: post.bloom,
    postStale: staleU.post,
    postTint: JOB_COLORS.post,
  });

  // Knob layers do not repeat until pressure passes KNOB_MAX_PRESSURE.
  const weight = 1 / KNOB_MAX_PRESSURE;
  const layers: Record<JobName, SceneLayer> = {
    grass: new SceneLayer({
      scene: grass.scene,
      camera,
      target: layerTargets.grass,
      weight,
      knob: p => grass.knob(p * quality.scale),
      before: r => grass.before(r),
      compileExtra: grass.compileExtra,
    }),
    lagoon: new SceneLayer({ scene: lagoon.scene, camera, target: layerTargets.lagoon, weight, knob: p => lagoon.knob(p * quality.scale) }),
    trees: new SceneLayer({ scene: trees.scene, camera, target: layerTargets.trees, weight, knob: p => trees.knob(p * quality.scale) }),
    clouds: new SceneLayer({ scene: clouds.scene, camera, target: layerTargets.clouds, weight, knob: p => clouds.knob(p * quality.scale) }),
    particles: new SceneLayer({
      scene: particles.scene,
      camera,
      target: layerTargets.particles,
      weight,
      knob: p => particles.knob(p * quality.scale),
    }),
    post: new SceneLayer({
      scene: post.quad,
      camera: post.quad.camera,
      target: post.target,
      weight,
      // After the other layers of the same batch, so the blur sees this frame's pixels.
      order: 1,
      clearAlpha: 1,
      knob: p => post.knob(p * quality.scale),
      after: r => post.after(r),
      compileExtra: r => post.compileExtra(r),
    }),
  };
  const compositeLayer = new SceneLayer({
    scene: composite.quad,
    camera: composite.quad.camera,
    target: null,
    weight: 0,
    last: true,
    clearAlpha: 1,
    update: () => base.update(),
    // The island base is cheap and always fresh: drawn here, every frame.
    before: r => renderPass(r, base.scene, camera, layerTargets.base),
    compileExtra: async r => {
      const prev = r.getRenderTarget();
      r.setRenderTarget(layerTargets.base);
      try {
        await r.compileAsync(base.scene, camera);
      } finally {
        r.setRenderTarget(prev);
      }
    },
  });

  const job = (name: JobName, priority: number): JobSpec<ThreeLayer> => ({
    name,
    priority,
    costHintMs: JOB_COST_HINTS[name],
    color: JOB_COLORS[name],
    handle: layers[name],
  });
  const jobs: JobSpec<ThreeLayer>[] = [
    job('grass', JOB_PRIORITIES.grass),
    job('lagoon', JOB_PRIORITIES.lagoon),
    job('trees', JOB_PRIORITIES.trees),
    job('clouds', JOB_PRIORITIES.clouds),
    job('particles', JOB_PRIORITIES.particles),
    job('post', JOB_PRIORITIES.post),
    {
      name: 'composite',
      mandatory: true,
      costHintMs: JOB_COST_HINTS.composite,
      color: JOB_COLORS.composite,
      handle: compositeLayer,
    },
  ];
  const all: ThreeLayer[] = [...jobNames.map(n => layers[n]), compositeLayer];

  const size = new Vector2();
  const applySize = (width: number, height: number) => {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    renderer.setSize(w, h, false);
    renderer.getDrawingBufferSize(size);
    for (const rt of Object.values(layerTargets)) rt.setSize(size.x, size.y);
    post.resize(size.x, size.y);
    const aspect = w / h;
    camera.aspect = aspect;
    // Keep the island in frame on tall screens by widening the vertical fov.
    const halfTan = Math.tan(MathUtils.degToRad(BASE_FOV / 2));
    camera.fov = aspect < 1.2 ? Math.min(80, MathUtils.radToDeg(2 * Math.atan((halfTan * 1.2) / aspect))) : BASE_FOV;
    camera.updateProjectionMatrix();
  };
  let cssW = 1;
  let cssH = 1;
  const resize = (width: number, height: number) => {
    cssW = width;
    cssH = height;
    applySize(width, height);
    // Resizing wipes the targets; refill them so a starved layer is frozen, not empty.
    adapter.renderLayers(all);
  };

  const cw = 'clientWidth' in canvas ? canvas.clientWidth : 0;
  const ch = 'clientHeight' in canvas ? canvas.clientHeight : 0;
  cssW = cw || canvas.width || 1;
  cssH = ch || canvas.height || 1;
  applySize(cssW, cssH);
  orbit(0);
  updateWorld(0, camera);
  // Build pipelines up front so the first scheduled frames are not compile stalls.
  await adapter.compileLayers(all);
  adapter.renderLayers(all);
  await adapter.gpuIdle();

  return {
    renderer,
    adapter,
    jobs,
    camera,
    targets: { ...layerTargets, post: post.target },
    resize,
    setPressure: x => adapter.setPressure(x),
    get quality() {
      return quality;
    },
    setQuality(q) {
      quality = q;
      renderer.setPixelRatio(pixelRatioFor(q));
      resize(cssW, cssH);
    },
    renderAll: () => adapter.renderUnscheduled(all),
    dispose() {
      base.dispose();
      grass.dispose();
      lagoon.dispose();
      trees.dispose();
      clouds.dispose();
      particles.dispose();
      post.dispose();
      composite.dispose();
      geo.dispose();
      for (const rt of Object.values(layerTargets)) rt.dispose();
      renderer.dispose();
    },
  };
}

export { isWebGPUAvailable } from '@frameslice/adapter-three';
