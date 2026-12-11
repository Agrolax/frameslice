import { Color, type Camera, type Object3D, type RenderTarget, type WebGPURenderer } from 'three/webgpu';
import type { ThreeLayer } from './three-adapter';

const _prevColor = new Color();
const _clear = new Color();

/**
 * Draws one scene into one target (null = canvas) and puts the renderer's
 * target, clear color and autoClear back afterwards. `clear` false draws on
 * top of what the target already holds. For extra passes inside a layer
 * (a trail map, blur passes), so every pass is timed as part of that job.
 */
export function renderPass(
  renderer: WebGPURenderer,
  scene: Object3D,
  camera: Camera,
  target: RenderTarget | null,
  clear = true,
  clearColor = 0x000000,
  clearAlpha = 0,
): void {
  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  const prevAlpha = renderer.getClearAlpha();
  renderer.getClearColor(_prevColor);
  renderer.setRenderTarget(target);
  renderer.setClearColor(_clear.set(clearColor), clearAlpha);
  try {
    renderer.autoClear = clear;
    renderer.render(scene, camera);
  } finally {
    renderer.autoClear = prevAutoClear;
    renderer.setClearColor(_prevColor, prevAlpha);
    renderer.setRenderTarget(prevTarget);
  }
}

export interface SceneLayerOptions {
  /** What to draw: a Scene, or any Object3D such as a QuadMesh. */
  scene: Object3D;
  camera: Camera;
  /** Where to draw; null = canvas. */
  target: RenderTarget | null;
  /** Pressure weight, see ThreeLayer.weight. Default 1. */
  weight?: number;
  /** Clear color for the first repeat. Default black at alpha 0, i.e. transparent
   * premultiplied, which is what the demo's composite expects. */
  clearColor?: number;
  clearAlpha?: number;
  /** See ThreeLayer.last. Default false. */
  last?: boolean;
  /** See ThreeLayer.order. Default 0. */
  order?: number;
  /** Sets the layer's cost knob from the adapter pressure, run once per render
   * before `update`. Pressure 1 is the normal look. */
  knob?: (pressure: number) => void;
  /** Per-frame CPU update (uniforms, object transforms), run once per render. */
  update?: (timeSec: number) => void;
  /** Extra GPU passes drawn before the main scene in every render (e.g. a
   * trail map the main scene samples). Use renderPass() inside. */
  before?: (renderer: WebGPURenderer, timeSec: number) => void;
  /** Extra GPU passes drawn after the main scene (e.g. blur chains reading it). */
  after?: (renderer: WebGPURenderer, timeSec: number) => void;
  /** Precompile for the extra passes in before/after. */
  compileExtra?: (renderer: WebGPURenderer) => Promise<void>;
}

/**
 * A ThreeLayer that renders one scene with one camera into one target.
 * Repeats draw the same scene on top without clearing, so opaque content
 * looks identical at any pressure while the GPU does more work. A `knob`
 * lets the layer scale its own work (instance count, loop length) instead.
 */
export class SceneLayer implements ThreeLayer {
  readonly scene: Object3D;
  readonly camera: Camera;
  readonly target: RenderTarget | null;
  readonly weight: number;
  readonly last: boolean;
  readonly order: number;
  private readonly clearColor: Color;
  private readonly clearAlpha: number;
  private readonly knob: ((pressure: number) => void) | undefined;
  private readonly update: ((timeSec: number) => void) | undefined;
  private readonly before: ((renderer: WebGPURenderer, timeSec: number) => void) | undefined;
  private readonly after: ((renderer: WebGPURenderer, timeSec: number) => void) | undefined;
  private readonly compileExtra: ((renderer: WebGPURenderer) => Promise<void>) | undefined;

  constructor(opts: SceneLayerOptions) {
    this.scene = opts.scene;
    this.camera = opts.camera;
    this.target = opts.target;
    this.weight = opts.weight ?? 1;
    this.last = opts.last ?? false;
    this.order = opts.order ?? 0;
    this.clearColor = new Color(opts.clearColor ?? 0x000000);
    this.clearAlpha = opts.clearAlpha ?? 0;
    this.knob = opts.knob;
    this.update = opts.update;
    this.before = opts.before;
    this.after = opts.after;
    this.compileExtra = opts.compileExtra;
  }

  async compile(renderer: WebGPURenderer): Promise<void> {
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    try {
      await renderer.compileAsync(this.scene, this.camera);
    } finally {
      renderer.setRenderTarget(prevTarget);
    }
    await this.compileExtra?.(renderer);
  }

  render(renderer: WebGPURenderer, target: RenderTarget | null, timeSec: number, repeats: number, pressure = 1): void {
    this.knob?.(pressure);
    this.update?.(timeSec);
    this.before?.(renderer, timeSec);
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevAlpha = renderer.getClearAlpha();
    renderer.setRenderTarget(target);
    renderer.getClearColor(_prevColor);
    renderer.setClearColor(this.clearColor, this.clearAlpha);
    try {
      for (let i = 0; i < repeats; i++) {
        renderer.autoClear = i === 0;
        renderer.render(this.scene, this.camera);
      }
    } finally {
      renderer.autoClear = prevAutoClear;
      renderer.setClearColor(_prevColor, prevAlpha);
      renderer.setRenderTarget(prevTarget);
    }
    this.after?.(renderer, timeSec);
  }
}
