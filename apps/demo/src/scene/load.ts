/**
 * Artificial GPU load for the Simulation section: full-screen passes of
 * fractal noise at the scene's resolution, drawn as part of the mandatory
 * draw job. It is real GPU work (the timer queries measure it like any other
 * pass), standing in for the heavier main pass of a bigger game. The picture
 * it makes is never shown.
 */
import { HalfFloatType, MeshBasicNodeMaterial, QuadMesh, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import { mx_fractal_noise_float, renderGroup, uniform, uv, vec3, vec4 } from 'three/tsl';
import { renderPass } from '@frameslice/adapter-three';

export function createLoad() {
  const target = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const clock = uniform(0).setGroup(renderGroup);
  const mat = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  const p = uv().mul(24);
  const n = mx_fractal_noise_float(vec3(p.x, p.y, clock), 8, 2.0, 0.5);
  mat.colorNode = vec4(n, n.mul(0.5), n.mul(0.25), 1);
  const quad = new QuadMesh(mat);
  let passes = 0;

  return {
    /** Extra full-screen passes per drawn frame (0 = none). */
    get passes() {
      return passes;
    },
    set passes(n: number) {
      passes = Math.max(0, Math.min(64, Math.round(n)));
    },
    resize(w: number, h: number) {
      target.setSize(Math.max(1, w), Math.max(1, h));
    },
    render(r: WebGPURenderer, timeSec: number) {
      for (let i = 0; i < passes; i++) {
        clock.value = timeSec + i * 0.37;
        renderPass(r, quad, quad.camera, target);
      }
    },
    compile(r: WebGPURenderer) {
      const prev = r.getRenderTarget();
      r.setRenderTarget(target);
      return r.compileAsync(quad, quad.camera).finally(() => r.setRenderTarget(prev));
    },
    dispose() {
      target.dispose();
      mat.dispose();
    },
  };
}
