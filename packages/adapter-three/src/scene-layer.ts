import { Color, type Camera, type Object3D, type RenderTarget, type WebGPURenderer } from 'three/webgpu';

const _prevColor = new Color();
import type { ThreeLayer } from './three-adapter';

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
  /** Per-frame CPU update (uniforms, object transforms), run once per render. */
  update?: (timeSec: number) => void;
}

/**
 * A ThreeLayer that renders one scene with one camera into one target.
 * Repeats draw the same scene on top without clearing, so opaque content
 * looks identical at any pressure while the GPU does more work.
 */
export class SceneLayer implements ThreeLayer {
  readonly scene: Object3D;
  readonly camera: Camera;
  readonly target: RenderTarget | null;
  readonly weight: number;
  readonly last: boolean;
  private readonly clearColor: Color;
  private readonly clearAlpha: number;
  private readonly update: ((timeSec: number) => void) | undefined;

  constructor(opts: SceneLayerOptions) {
    this.scene = opts.scene;
    this.camera = opts.camera;
    this.target = opts.target;
    this.weight = opts.weight ?? 1;
    this.last = opts.last ?? false;
    this.clearColor = new Color(opts.clearColor ?? 0x000000);
    this.clearAlpha = opts.clearAlpha ?? 0;
    this.update = opts.update;
  }

  async compile(renderer: WebGPURenderer): Promise<void> {
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    try {
      await renderer.compileAsync(this.scene, this.camera);
    } finally {
      renderer.setRenderTarget(prevTarget);
    }
  }

  render(renderer: WebGPURenderer, target: RenderTarget | null, timeSec: number, repeats: number): void {
    this.update?.(timeSec);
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
  }
}
