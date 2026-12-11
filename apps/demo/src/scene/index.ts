import type { JobSpec } from '@frameslice/core';
import { SceneLayer, ThreeAdapter, type ThreeLayer } from '@frameslice/adapter-three';
import {
  MathUtils,
  PerspectiveCamera,
  RenderTarget,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2,
  WebGPURenderer,
} from 'three/webgpu';
import { createClouds } from './clouds';
import { createComposite } from './composite';
import { createGrass } from './grass';
import { createLand } from './land';
import { createSea } from './sea';
import { createSky } from './sky';

export type LayerName = 'sky' | 'sea' | 'land' | 'grass' | 'clouds';

/** Back-to-front draw order of the composite. */
export const LAYER_ORDER: readonly LayerName[] = ['sky', 'sea', 'land', 'grass', 'clouds'];

export interface DemoOptions {
  /** Cap on devicePixelRatio for the canvas and every layer target. Default 1
   * (five MSAA targets add up fast on integrated GPUs). */
  maxPixelRatio?: number;
  /** MSAA samples for layer targets (0 or 4). Default 4. */
  msaa?: number;
  /** Grass blade count. Default 2600. */
  grassCount?: number;
  /** Starting pressure. Default 1. */
  pressure?: number;
}

export interface Demo {
  renderer: WebGPURenderer;
  adapter: ThreeAdapter;
  /** Register these, in this order, with the Scheduler. */
  jobs: JobSpec<ThreeLayer>[];
  camera: PerspectiveCamera;
  /** Each layer's own render target, e.g. for thumbnails. */
  targets: Record<LayerName, RenderTarget>;
  /** CSS pixel size of the canvas. Re-renders every layer so none is left blank. */
  resize(width: number, height: number): void;
  setPressure(x: number): void;
  dispose(): void;
}

const BASE_FOV = 42;

function layerTarget(samples: number, depthBuffer: boolean): RenderTarget {
  const rt = new RenderTarget(1, 1, { samples, depthBuffer, type: UnsignedByteType });
  // rgba8unorm-srgb: stored gamma-encoded (less banding), decoded to linear on sample.
  rt.texture.colorSpace = SRGBColorSpace;
  return rt;
}

/**
 * Builds the island demo: five layer jobs that each render into their own
 * transparent target, plus a mandatory composite job that stacks them on the
 * canvas. A layer the scheduler skips keeps last frame's pixels, so starved
 * layers visibly freeze (and drift out of step with the orbiting camera).
 */
export async function createDemo(canvas: HTMLCanvasElement, opts: DemoOptions = {}): Promise<Demo> {
  const renderer = new WebGPURenderer({ canvas, antialias: false, alpha: false, trackTimestamp: true });
  await renderer.init();
  const maxPixelRatio = opts.maxPixelRatio ?? 1;
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, maxPixelRatio));

  const camera = new PerspectiveCamera(BASE_FOV, 1, 0.1, 400);
  const orbit = (t: number) => {
    const a = 0.7 + t * 0.045;
    const r = 17.5;
    camera.position.set(Math.cos(a) * r, 5.6 + Math.sin(t * 0.13) * 0.35, Math.sin(a) * r);
    camera.lookAt(0, 1.3, 0);
  };

  const adapter = new ThreeAdapter(renderer, {
    pressure: opts.pressure ?? 1,
    beforeBatch: t => orbit(t),
  });

  const samples = opts.msaa ?? 4;
  const targets: Record<LayerName, RenderTarget> = {
    sky: layerTarget(samples, false),
    // A heightfield seen from above barely self-overlaps: no depth buffer needed.
    sea: layerTarget(samples, false),
    land: layerTarget(samples, true),
    grass: layerTarget(samples, true),
    clouds: layerTarget(samples, true),
  };

  const sky = createSky();
  const sea = createSea();
  const land = createLand();
  const grass = createGrass(land.occluders, opts.grassCount ?? 2600);
  const clouds = createClouds(targets.sky.texture);
  const composite = createComposite(LAYER_ORDER.map(n => targets[n].texture));

  const layers: Record<LayerName, SceneLayer> = {
    sky: new SceneLayer({ scene: sky.scene, camera, target: targets.sky, update: sky.update }),
    sea: new SceneLayer({ scene: sea.scene, camera, target: targets.sea, update: sea.update }),
    land: new SceneLayer({ scene: land.scene, camera, target: targets.land, update: land.update }),
    grass: new SceneLayer({ scene: grass.scene, camera, target: targets.grass, update: grass.update }),
    clouds: new SceneLayer({ scene: clouds.scene, camera, target: targets.clouds, update: clouds.update }),
  };
  const compositeLayer = new SceneLayer({
    scene: composite.quad,
    camera: composite.quad.camera,
    target: null,
    weight: 0,
    last: true,
    clearAlpha: 1,
  });

  // Same names, priorities and cost hints as bench/scene.ts.
  const jobs: JobSpec<ThreeLayer>[] = [
    { name: 'sky', priority: 5, costHintMs: 1, handle: layers.sky },
    { name: 'sea', priority: 4, costHintMs: 6, handle: layers.sea },
    { name: 'land', priority: 3, costHintMs: 3, handle: layers.land },
    { name: 'clouds', priority: 2, deps: ['sky'], costHintMs: 2, handle: layers.clouds },
    { name: 'grass', priority: 1, costHintMs: 2, handle: layers.grass },
    { name: 'composite', mandatory: true, costHintMs: 0.5, handle: compositeLayer },
  ];
  const ordered = LAYER_ORDER.map(n => layers[n]);

  const size = new Vector2();
  const applySize = (width: number, height: number) => {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    renderer.setSize(w, h, false);
    renderer.getDrawingBufferSize(size);
    for (const rt of Object.values(targets)) rt.setSize(size.x, size.y);
    const aspect = w / h;
    camera.aspect = aspect;
    // Keep the island in frame on tall screens by widening the vertical fov.
    const halfTan = Math.tan(MathUtils.degToRad(BASE_FOV / 2));
    camera.fov = aspect < 1.2 ? Math.min(80, MathUtils.radToDeg(2 * Math.atan((halfTan * 1.2) / aspect))) : BASE_FOV;
    camera.updateProjectionMatrix();
  };
  const resize = (width: number, height: number) => {
    applySize(width, height);
    // Resizing wipes the targets; refill them so a starved layer is frozen, not empty.
    adapter.renderLayers([...ordered, compositeLayer]);
  };

  applySize(canvas.clientWidth || canvas.width || 1, canvas.clientHeight || canvas.height || 1);
  orbit(0);
  // Build pipelines up front so the first scheduled frames are not compile stalls.
  await adapter.compileLayers(ordered);
  adapter.renderLayers([...ordered, compositeLayer]);
  await adapter.gpuIdle();

  return {
    renderer,
    adapter,
    jobs,
    camera,
    targets,
    resize,
    setPressure: x => adapter.setPressure(x),
    dispose() {
      sky.dispose();
      sea.dispose();
      land.dispose();
      grass.dispose();
      clouds.dispose();
      composite.dispose();
      for (const rt of Object.values(targets)) rt.dispose();
      renderer.dispose();
    },
  };
}

export { isWebGPUAvailable } from '@frameslice/adapter-three';
