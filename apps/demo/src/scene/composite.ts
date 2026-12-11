import {
  Color,
  MeshBasicNodeMaterial,
  QuadMesh,
  Vector2,
  Vector3,
  type Node,
  type PerspectiveCamera,
  type Texture,
} from 'three/webgpu';
import {
  abs,
  exp,
  float,
  length,
  luminance,
  mix,
  screenSize,
  screenUV,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { PALETTE, SUN_DIR, col, type F1, type V3 } from './shared';
import { ISLAND_TOP } from './world';

// Sky state, set once per batch by updateSky().
const sunUv = uniform(new Vector2(0.5, -0.5));
const sunFacing = uniform(0);
/** Screen-space height of the island centre, where the tilt-shift is sharp. */
export const focusY = uniform(0.5);

const _v = new Vector3();
const _fwd = new Vector3();

/** Projects the sun and the island centre for the sky glow and the tilt-shift band. */
export function updateSky(camera: PerspectiveCamera): void {
  camera.updateMatrixWorld();
  _v.copy(camera.position).addScaledVector(SUN_DIR, 500).project(camera);
  sunUv.value.set((_v.x + 1) / 2, (1 - _v.y) / 2);
  camera.getWorldDirection(_fwd);
  const f = _fwd.dot(SUN_DIR);
  sunFacing.value = Math.min(1, Math.max(0, (f + 0.1) / 0.5));
  _v.set(0, ISLAND_TOP + 0.2, 0).project(camera);
  focusY.value = Math.min(0.8, Math.max(0.2, (1 - _v.y) / 2));
}

/** Cream golden-hour sky with a warm glow towards the sun. Screen space, y = 0 at the top. */
export function skyColor(u: Node<'vec2'>): V3 {
  const y = u.y;
  let c = mix(col(PALETTE.skyTop), col(PALETTE.skyMid), smoothstep(0.0, 0.55, y));
  c = mix(c, col(PALETTE.skyLow), smoothstep(0.6, 1.0, y));
  const aspect = screenSize.x.div(screenSize.y);
  const d = length(u.sub(sunUv).mul(vec2(aspect, 1)));
  const glow = exp(d.mul(-2.6)).mul(0.42).add(exp(d.mul(-11)).mul(0.5)).mul(sunFacing);
  const disc = float(1).sub(smoothstep(0.027, 0.034, d)).mul(sunFacing).mul(0.55);
  return c.add(col(PALETTE.sunGlow).mul(glow)).add(vec3(disc));
}

/** One stacked layer: its target, how stale it is (0 fresh, 1 fully grey) and its job color. */
export interface StackLayer {
  texture: Texture;
  stale: Node<'float'>;
  tint: string;
}

/** Job color scaled to luminance 1, so a tinted grey keeps its brightness. */
function tintNode(css: string): V3 {
  const c = new Color(css);
  const l = Math.max(0.05, 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b);
  return vec3(c.r / l, c.g / l, c.b / l);
}

/**
 * Desaturates a (premultiplied) color towards grey by k, with a faint tint
 * of the job's color, so a starved layer looks like an old photo of itself.
 */
export function stale(rgb: V3, k: F1, tint: V3): V3 {
  const l = luminance(rgb);
  const grey = mix(vec3(l), tint.mul(l), 0.15);
  return mix(rgb, grey, k);
}

/** Stacks layer targets back to front over the sky with premultiplied "over". */
export function stackLayers(layers: readonly StackLayer[], u: Node<'vec2'>): V3 {
  let acc: V3 = skyColor(u);
  for (const layer of layers) {
    const s = texture(layer.texture, u);
    const rgb = stale(s.rgb, layer.stale, tintNode(layer.tint));
    acc = rgb.add(acc.mul(float(1.0).sub(s.a)));
  }
  return acc;
}

export interface CompositeInputs {
  layers: readonly StackLayer[];
  /** Blurred scene from the post job (tilt-shift source) and its bloom. */
  tilt: Texture;
  bloom: Texture;
  postStale: Node<'float'>;
  postTint: string;
}

/**
 * Final pass: one full-screen triangle that stacks the layer targets over
 * the sky, then mixes in the post job's textures: the blurred copy outside
 * the focus band (tilt-shift) and the bloom. When the post job is starved
 * its textures are simply older (and greyer), never missing.
 */
export function createComposite(inputs: CompositeInputs) {
  const u = screenUV;
  const sharp = stackLayers(inputs.layers, u);
  const pt = tintNode(inputs.postTint);
  const tilt = stale(texture(inputs.tilt, u).rgb, inputs.postStale, pt);
  const bloom = stale(texture(inputs.bloom, u).rgb, inputs.postStale, pt);

  const band = smoothstep(0.1, 0.42, abs(u.y.sub(focusY))).mul(0.92);
  let c = mix(sharp, tilt, band);
  c = c.add(bloom.mul(0.32));
  // Very light warm vignette.
  const d = length(u.sub(0.5));
  c = mix(c, c.mul(col(0xf3d6c2)), smoothstep(0.5, 0.9, d).mul(0.3));

  const material = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  material.colorNode = vec4(c, 1.0);
  const quad = new QuadMesh(material);

  return {
    quad,
    dispose() {
      material.dispose();
    },
  };
}
