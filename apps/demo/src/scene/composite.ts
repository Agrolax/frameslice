/**
 * The last pass of every frame, drawn by the mandatory "draw" job: the scene
 * target, plus the bloom job's glow, a light warm grade and vignette, and the
 * minimap job's picture in a round inset with an arrow for the jeep.
 */
import {
  MeshBasicNodeMaterial,
  QuadMesh,
  Vector4,
  type Texture,
} from "three/webgpu";
import {
  abs,
  float,
  length,
  luminance,
  min,
  mix,
  renderGroup,
  screenUV,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";

export interface CompositeInputs {
  scene: Texture;
  bloom: Texture;
  minimap: Texture;
}

export function createComposite(inputs: CompositeInputs) {
  // renderGroup: refreshed on every render() call (see index.ts).
  /** Minimap circle in uv: centre x, centre y, radius in x, radius in y. */
  const mapRect = uniform(new Vector4(0.88, 0.85, 0.1, 0.1)).setGroup(
    renderGroup,
  );
  /** 0 = fresh, 1 = the minimap job has been starved a long time. */
  const mapStale = uniform(0).setGroup(renderGroup);
  const u = screenUV;

  let c = texture(inputs.scene, u).rgb;
  c = c.add(texture(inputs.bloom, u).rgb.mul(0.22));
  // Warm grade: a touch of gold in the mid-tones.
  const l = luminance(c);
  c = mix(c, c.mul(vec3(1.05, 1.0, 0.92)), smoothstep(0.05, 0.6, l).mul(0.6));
  const d = length(u.sub(0.5));
  c = mix(c, c.mul(vec3(0.93, 0.86, 0.8)), smoothstep(0.45, 0.85, d).mul(0.5));

  // Minimap: local coordinates in -1..1 inside the circle.
  const p = u.sub(vec2(mapRect.x, mapRect.y)).div(vec2(mapRect.z, mapRect.w));
  const r = length(p);
  const inside = float(1).sub(smoothstep(0.97, 1.0, r));
  let m = texture(inputs.minimap, p.mul(0.5).add(0.5)).rgb;
  const grey = vec3(luminance(m));
  m = mix(m, grey.mul(vec3(1.0, 0.97, 0.92)), mapStale.mul(0.85));
  // Jeep arrow at the centre, pointing up (the map turns with the jeep).
  // Screen y grows downwards, so the tip is at negative p.y.
  const ax = abs(p.x);
  const arrow = smoothstep(0.012, 0.0, ax.sub(p.y.add(0.1).mul(0.36)))
    .mul(smoothstep(0.075, 0.06, p.y))
    .mul(smoothstep(-0.105, -0.095, p.y));
  m = mix(m, vec3(0.95, 0.3, 0.18), arrow);
  const ring = smoothstep(0.9, 0.95, r).mul(
    float(1).sub(smoothstep(0.995, 1.02, r)),
  );
  m = mix(m, vec3(1.0, 0.96, 0.88), ring);
  c = mix(c, m, inside.mul(min(1, mapRect.z.mul(1000))));

  const material = new MeshBasicNodeMaterial({
    depthTest: false,
    depthWrite: false,
  });
  material.colorNode = vec4(c, 1);
  const quad = new QuadMesh(material);

  return {
    quad,
    mapStale,
    mapRect,
    /** Places the minimap in the top-right corner for a canvas of w × h CSS px. */
    resize(w: number, h: number) {
      const px = Math.max(64, Math.min(170, Math.min(w, h) * 0.26));
      const margin = 16;
      mapRect.value.set(
        1 - (px / 2 + margin) / w,
        (px / 2 + margin + (w < 700 ? 56 : 0)) / h,
        px / 2 / w,
        px / 2 / h,
      );
    },
    dispose() {
      material.dispose();
    },
  };
}
