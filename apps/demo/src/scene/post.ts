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
import { Fn, Loop, exp, float, luminance, screenUV, smoothstep, texture, uniform, vec3, vec4 } from 'three/tsl';
import { renderPass } from '@frameslice/adapter-three';
import { knobFactor, type V3 } from './shared';

/** Blur taps per pass at pressure 1 (odd). */
export const POST_BASE_TAPS = 9;
const MAX_TAPS = 41;
/** Blur radius in texels of the pass's own target. */
const TILT_RADIUS = 9;
const BLOOM_RADIUS = 12;
const BLOOM_THRESHOLD = 0.9;

function postTarget(): RenderTarget {
  return new RenderTarget(1, 1, {
    type: HalfFloatType,
    depthBuffer: false,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
  });
}

/** Separable Gaussian: `taps` samples along `step` (uv units from the centre to the last tap). */
function blurMaterial(src: Texture, step: Node<'vec2'>, taps: Node<'int'>): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  m.colorNode = Fn(() => {
    const sum = vec3(0).toVar();
    const wsum = float(0).toVar();
    const n = taps.toFloat();
    const mid = n.sub(1).mul(0.5);
    Loop({ start: 0, end: taps }, ({ i }) => {
      const x = i.toFloat().sub(mid).div(mid.max(1));
      const w = exp(x.mul(x).mul(-2.2));
      sum.addAssign(texture(src, screenUV.add(step.mul(x))).rgb.mul(w));
      wsum.addAssign(w);
    });
    return vec4(sum.div(wsum), 1);
  })();
  return m;
}

/**
 * The post job: bloom + tilt-shift, built as textures the composite adds.
 * 1. stack the layers over the sky at half resolution,
 * 2. blur it horizontally then vertically (tilt-shift source),
 * 3. threshold the bright parts at quarter resolution and blur them wider (bloom).
 * The knob is the tap count of every blur pass. When this job is starved the
 * composite keeps using the old textures, so the blur and glow lag behind.
 */
export function createPost(stack: (u: Node<'vec2'>) => V3, baseTaps = POST_BASE_TAPS) {
  const src = postTarget();
  const tiltA = postTarget();
  const tiltB = postTarget();
  const bloomA = postTarget();
  const bloomB = postTarget();
  const taps = uniform(baseTaps, 'int');

  const srcMaterial = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  srcMaterial.colorNode = vec4(stack(screenUV), 1);
  const srcQuad = new QuadMesh(srcMaterial);

  const tiltH = uniform(new Vector2());
  const tiltV = uniform(new Vector2());
  const bloomH = uniform(new Vector2());
  const bloomV = uniform(new Vector2());

  const prefilter = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  const s = texture(src.texture, screenUV).rgb;
  prefilter.colorNode = vec4(s.mul(smoothstep(BLOOM_THRESHOLD, BLOOM_THRESHOLD + 0.25, luminance(s))), 1);

  const passes: [QuadMesh, RenderTarget][] = [
    [new QuadMesh(blurMaterial(src.texture, tiltH, taps)), tiltA],
    [new QuadMesh(blurMaterial(tiltA.texture, tiltV, taps)), tiltB],
    [new QuadMesh(prefilter), bloomA],
    [new QuadMesh(blurMaterial(bloomA.texture, bloomH, taps)), bloomB],
    [new QuadMesh(blurMaterial(bloomB.texture, bloomV, taps)), bloomA],
  ];

  return {
    quad: srcQuad,
    /** Half-res stacked scene, the post job's main target. */
    target: src,
    /** Tilt-shift source and bloom, read by the composite. */
    tilt: tiltB.texture,
    bloom: bloomA.texture,
    /** Blur taps per pass right now. */
    get taps() {
      return taps.value;
    },
    knob(pressure: number) {
      const t = 2 * Math.round(((baseTaps - 1) / 2) * knobFactor(pressure)) + 1;
      taps.value = Math.max(3, Math.min(MAX_TAPS, t));
    },
    /** The blur passes, drawn right after the half-res stack in the same job. */
    after(renderer: WebGPURenderer) {
      for (const [quad, target] of passes) renderPass(renderer, quad, quad.camera, target);
    },
    async compileExtra(renderer: WebGPURenderer) {
      const prev = renderer.getRenderTarget();
      try {
        for (const [quad, target] of passes) {
          renderer.setRenderTarget(target);
          await renderer.compileAsync(quad, quad.camera);
        }
      } finally {
        renderer.setRenderTarget(prev);
      }
    },
    /** Drawing-buffer size of the canvas. */
    resize(width: number, height: number) {
      const hw = Math.max(1, Math.round(width / 2));
      const hh = Math.max(1, Math.round(height / 2));
      const qw = Math.max(1, Math.round(width / 4));
      const qh = Math.max(1, Math.round(height / 4));
      for (const t of [src, tiltA, tiltB]) t.setSize(hw, hh);
      for (const t of [bloomA, bloomB]) t.setSize(qw, qh);
      tiltH.value.set(TILT_RADIUS / hw, 0);
      tiltV.value.set(0, TILT_RADIUS / hh);
      bloomH.value.set(BLOOM_RADIUS / qw, 0);
      bloomV.value.set(0, BLOOM_RADIUS / qh);
    },
    dispose() {
      for (const t of [src, tiltA, tiltB, bloomA, bloomB]) t.dispose();
      srcMaterial.dispose();
      for (const [quad] of passes) (quad.material as MeshBasicNodeMaterial).dispose();
    },
  };
}
