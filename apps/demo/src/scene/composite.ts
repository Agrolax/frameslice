import { MeshBasicNodeMaterial, QuadMesh, type Texture } from 'three/webgpu';
import { float, length, mix, screenUV, smoothstep, texture, vec4 } from 'three/tsl';
import { PALETTE, col, type V3 } from './shared';

/**
 * Final pass: one full-screen triangle that samples the five layer targets
 * and stacks them back to front with premultiplied "over" blending. Layer
 * targets are cleared to transparent black, so their (resolved MSAA) color is
 * already premultiplied by coverage.
 */
export function createComposite(layers: readonly Texture[]) {
  let acc: V3 = col(PALETTE.background);
  for (const t of layers) {
    const s = texture(t, screenUV);
    acc = s.rgb.add(acc.mul(float(1.0).sub(s.a)));
  }
  // Soft warm vignette, very light.
  const d = length(screenUV.sub(0.5));
  const graded = mix(acc, acc.mul(col(0xffe3cf)), smoothstep(0.45, 0.85, d).mul(0.35));

  const material = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  material.colorNode = vec4(graded, 1.0);
  const quad = new QuadMesh(material);

  return {
    quad,
    dispose() {
      material.dispose();
    },
  };
}
