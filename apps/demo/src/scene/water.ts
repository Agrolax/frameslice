/**
 * The lake surface. After Bruno Simon's folio-2025 (MIT), World/WaterSurface.js
 * and Floor.js: the colour of the water comes from the lake floor (dirt at the
 * shore, turquoise, then deep blue, by depth; see chunks.ts), and the surface
 * on top is mostly clear, with white lines of ripples that roll towards the
 * shore and a white rim where water meets land. His ripple formula is
 * (depth + time * 0.5) * 10 mod 1, pushed down near the shore and broken up
 * with perlin noise; ours follows it. His blurred see-through and ice are left
 * out, and the light sheen that picks up the sky's colour is ours.
 */
import { DoubleSide, MeshBasicNodeMaterial, type Node, type Texture } from 'three/webgpu';
import { attribute, float, fract, mix, positionWorld, smoothstep, step, texture, vec3, vec4, Fn } from 'three/tsl';
import type { DayCycle } from './daycycle';

export interface WaterOptions {
  cycle: DayCycle;
  perlin: Texture;
  /** Wind time from the foliage, so ripples move with the leaves. */
  time: Node<'float'>;
  fogFactor: Node<'float'>;
}

export function waterMaterial(o: WaterOptions): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide });
  m.fog = false;
  m.outputNode = Fn(() => {
    const depth = attribute<'float'>('depth', 'float');
    depth.lessThan(0).discard();
    const b = depth.div(3.6).clamp(0, 1);
    const xz = positionWorld.xz;
    const n = texture(o.perlin, xz.mul(0.035).add(o.time.mul(0.01))).r;
    // His ripples: bands by depth moving towards the shore, lowered near the shore.
    const bands = fract(b.add(o.time.mul(0.06)).mul(10));
    const ripple = bands.add(n.sub(0.5).mul(0.9)).sub(float(1).sub(b.mul(1.3).sub(0.3)).mul(0.35));
    const lines = step(0.8, ripple).mul(smoothstep(1, 0.55, b));
    // His shore line: a white rim in the shallowest water.
    const rim = smoothstep(0.06, 0.025, b);
    const foam = lines.max(rim);
    const light = o.cycle.light.div(1.2).clamp(0, 1.4);
    const sheen = mix(o.cycle.horizon, o.cycle.skyTop, b.mul(0.6));
    const col = mix(sheen, vec3(1, 1, 1), foam).mul(mix(vec3(1, 1, 1), light, 0.5));
    const alpha = mix(float(0.18).add(b.mul(0.12)), float(0.92), foam);
    return vec4(mix(col, o.cycle.fog, o.fogFactor), alpha.mul(o.fogFactor.oneMinus().mul(0.7).add(0.3)));
  })() as unknown as Node<'vec4'>;
  return m;
}
