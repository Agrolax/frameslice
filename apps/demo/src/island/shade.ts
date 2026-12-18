/**
 * Moves our models onto Bruno Simon's shading (the main app's port of his
 * MeshDefaultMaterial, folio-2025, MIT, see THIRD_PARTY_NOTICES.md): warm
 * light, a soft core shadow tinted purple, and the fog. Each standard
 * material gets one converted twin; the twin reads the original's colour
 * object, so code that later changes `material.color` still works.
 * Glowing (emissive) and see-through materials keep three's own shading.
 */
import { Mesh, MeshStandardMaterial, type Material, type Object3D } from 'three/webgpu';
import { attribute, uniform } from 'three/tsl';
import { defaultMaterial, type ShadingContext } from '../scene/foliage';

const twins = new WeakMap<Material, Material>();

export function twinOf(ctx: ShadingContext, src: Material): Material {
  if (!(src instanceof MeshStandardMaterial)) return src;
  if (src.transparent || src.emissive.getHex() !== 0 || src.map || src.userData.keepShading) return src;
  let t = twins.get(src);
  if (t) return t;
  const colorNode = src.vertexColors ? attribute('color', 'vec3') : uniform(src.color);
  const m = defaultMaterial(ctx, { colorNode: colorNode as never, lightBounce: false, side: src.side === 1 ? 0 : (src.side as 0 | 2) });
  m.name = `${src.name || 'mat'} (Bruno shading)`;
  // Same Color object: `twin.color.set()` and `src.color.set()` both recolour it.
  m.color = src.color;
  twins.set(src, m);
  return m;
}

/** Converts every mesh under `root`. Run again after adding parts. */
export function brunoShade(ctx: ShadingContext, root: Object3D): void {
  root.traverse(o => {
    if (!(o instanceof Mesh)) return;
    if (Array.isArray(o.material)) o.material = o.material.map(m => twinOf(ctx, m));
    else o.material = twinOf(ctx, o.material);
  });
}
