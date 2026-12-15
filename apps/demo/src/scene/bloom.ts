/**
 * The "bloom" job: a soft glow around the brightest parts of the frame (the
 * sun disc, sunlit clouds, the jeep's lights). It reads the scene target the
 * "draw" job filled last frame, keeps what is brighter than white at quarter
 * size, and blurs it twice. When the job is starved the composite keeps
 * adding the old glow, so it lags behind the camera.
 */
import {
  HalfFloatType,
  LinearFilter,
  MeshBasicNodeMaterial,
  QuadMesh,
  RenderTarget,
  Vector2,
  type Node,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import { Fn, Loop, exp, float, luminance, renderGroup, screenUV, smoothstep, texture, uniform, vec3, vec4 } from 'three/tsl';
import { renderPass } from '@frameslice/adapter-three';

const TAPS = 9;
const RADIUS = 10;
const THRESHOLD = 1.0;

function target(): RenderTarget {
  return new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
}

/** Separable Gaussian with TAPS samples along `step` (uv from centre to the last tap). */
function blur(src: Texture, step: Node<'vec2'>): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  m.colorNode = Fn(() => {
    const sum = vec3(0).toVar();
    const wsum = float(0).toVar();
    const mid = (TAPS - 1) / 2;
    Loop({ start: 0, end: TAPS }, ({ i }) => {
      const x = i.toFloat().sub(mid).div(mid);
      const w = exp(x.mul(x).mul(-2.2));
      sum.addAssign(texture(src, screenUV.add(step.mul(x))).rgb.mul(w));
      wsum.addAssign(w);
    });
    return vec4(sum.div(wsum), 1);
  })();
  return m;
}

export function createBloom(scene: Texture) {
  const a = target();
  const b = target();
  // renderGroup: refreshed on every render() call (see index.ts).
  const h = uniform(new Vector2()).setGroup(renderGroup);
  const v = uniform(new Vector2()).setGroup(renderGroup);
  const pre = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  const s = texture(scene, screenUV).rgb;
  pre.colorNode = vec4(s.mul(smoothstep(THRESHOLD, THRESHOLD + 0.6, luminance(s))), 1);
  const passes: [QuadMesh, RenderTarget][] = [
    [new QuadMesh(pre), a],
    [new QuadMesh(blur(a.texture, h)), b],
    [new QuadMesh(blur(b.texture, v)), a],
  ];
  return {
    /** The finished glow, read by the composite. */
    texture: a.texture,
    render(renderer: WebGPURenderer, repeats: number) {
      for (let i = 0; i < repeats; i++) for (const [q, t] of passes) renderPass(renderer, q, q.camera, t);
    },
    async compile(renderer: WebGPURenderer) {
      const prev = renderer.getRenderTarget();
      try {
        for (const [q, t] of passes) {
          renderer.setRenderTarget(t);
          await renderer.compileAsync(q, q.camera);
        }
      } finally {
        renderer.setRenderTarget(prev);
      }
    },
    resize(width: number, height: number) {
      const w = Math.max(1, Math.round(width / 4));
      const hh = Math.max(1, Math.round(height / 4));
      a.setSize(w, hh);
      b.setSize(w, hh);
      h.value.set(RADIUS / w, 0);
      v.value.set(0, RADIUS / hh);
    },
    dispose() {
      a.dispose();
      b.dispose();
      for (const [q] of passes) (q.material as MeshBasicNodeMaterial).dispose();
    },
  };
}
