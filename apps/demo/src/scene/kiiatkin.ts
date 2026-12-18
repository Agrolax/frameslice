/**
 * The tree from Misha Kiiatkin's infinite-terrain (MIT, Copyright (c) 2025
 * Misha Kiiatkin; see THIRD_PARTY_NOTICES.md), as a fourth tree kind next to
 * Bruno Simon's oak, birch and cherry.
 *
 * tools/tree2bin.mjs turns his tree.glb and alpha_leaves.png into
 * assets/kiiatkin-tree.bin. His shader is followed for what each part is
 * (TEXCOORD_1.y >= 0.5 is a leaf card; the bark is white below uv.y 0.5 and
 * black above), the leaf cut-out (alpha test 0.9), the rim light on leaves and
 * the wiggle of leaves along their normal. The colouring itself goes through
 * Bruno's defaultMaterial, so the tree is lit, shadowed and fogged like every
 * other prop. His bones only swayed the tree; here the whole tree bends with
 * our wind instead.
 *
 * Per tree (from a hash of its position): leaf colours (green, orange or olive,
 * from his two themes), height and width (scaled
 * apart, so the outlines differ), turn and size.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DoubleSide,
  LinearFilter,
  RedFormat,
  UnsignedByteType,
} from "three";
import type { Node } from "three/webgpu";
import {
  Fn,
  attribute,
  color,
  float,
  mix,
  normalLocal,
  normalView,
  normalWorld,
  positionLocal,
  positionViewDirection,
  select,
  texture,
  time,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import {
  defaultMaterial,
  seasonal,
  yaw,
  type InstancePool,
  type ShadingContext,
  type Wind,
} from "./foliage";

/** His scene draws the tree at 1.5 times its model size (about 7.3 m tall). */
export const TERRAIN_TREE_SCALE = 1.5;

export interface TerrainTreeModel {
  geometry: BufferGeometry;
  /** Leaf cut-out, 128 x 128, red channel. */
  alpha: DataTexture;
  /** Model height in metres, before TERRAIN_TREE_SCALE. */
  height: number;
}

/**
 * Leaf colours per variant: [shade, lit, rim]. The first is his light-theme
 * green (#204a11, rim #84cd27) lifted a little to sit with Bruno's warm
 * palette; the second is his dark-theme orange (#cb3e0b, rim #ffcc00); the
 * third is an olive between them.
 */
export const TERRAIN_TREE_COLORS = [
  ["#2f5d14", "#6aa82a", "#a6d83a"],
  ["#cb3e0b", "#f07a1c", "#ffcc00"],
  ["#4a5a12", "#8f9a26", "#d8cf3b"],
] as const;

/** Reads the file tools/tree2bin.mjs writes. Returns null if it isn't one. */
export function parseTerrainTree(buf: ArrayBuffer): TerrainTreeModel | null {
  if (buf.byteLength < 16) return null;
  const head = new Uint8Array(buf, 0, 4);
  if (String.fromCharCode(...head) !== "KTRE") return null;
  const dv = new DataView(buf);
  const n = dv.getUint32(4, true);
  const m = dv.getUint32(8, true);
  const size = dv.getUint32(12, true);
  let p = 16;
  const take = (bytes: number) => {
    const out = buf.slice(p, p + bytes);
    p += bytes;
    return out;
  };
  const need = 16 + n * 12 + n * 4 + n * 4 + m * 2 + size * size;
  if (buf.byteLength < need) return null;

  const position = new Float32Array(take(n * 12));
  const packed = new Int8Array(take(n * 4));
  const uvRaw = new Uint16Array(take(n * 4));
  const index = new Uint16Array(take(m * 2));
  const alphaBytes = new Uint8Array(take(size * size));

  const normal = new Float32Array(n * 3);
  const part = new Float32Array(n);
  const uvs = new Float32Array(n * 2);
  let height = 0;
  for (let i = 0; i < n; i++) {
    normal[i * 3] = packed[i * 4]! / 127;
    normal[i * 3 + 1] = packed[i * 4 + 1]! / 127;
    normal[i * 3 + 2] = packed[i * 4 + 2]! / 127;
    part[i] = packed[i * 4 + 3]! & 0xff;
    uvs[i * 2] = uvRaw[i * 2]! / 65535;
    uvs[i * 2 + 1] = uvRaw[i * 2 + 1]! / 65535;
    height = Math.max(height, position[i * 3 + 1]!);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(position, 3));
  geometry.setAttribute("normal", new BufferAttribute(normal, 3));
  geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
  geometry.setAttribute("part", new BufferAttribute(part, 1));
  geometry.setIndex(new BufferAttribute(index, 1));

  const alpha = new DataTexture(
    alphaBytes,
    size,
    size,
    RedFormat,
    UnsignedByteType,
  );
  alpha.magFilter = LinearFilter;
  alpha.minFilter = LinearFilter;
  alpha.needsUpdate = true;
  return { geometry, alpha, height };
}

/** The tree's material, drawn from `pool` (x, y, z, scale) + (yaw, ground y). */
export function terrainTreeMaterial(
  ctx: ShadingContext,
  pool: InstancePool,
  model: TerrainTreeModel,
  wind: Wind,
  perlin: DataTexture,
) {
  const inst = pool.instNode();
  const extra = pool.extraNode();
  const centre = inst.xyz;
  const scale = inst.w;
  const part = attribute<"float">("part", "float");
  const leaf = part.greaterThan(1.5);
  // His alpha map is loaded with flipY on, so he samples the picture upside down.
  const cut = texture(model.alpha, vec2(uv().x, uv().y.oneMinus())).r;

  // One random number per tree, and a second one from it.
  const r1 = centre.x
    .mul(12.9898)
    .add(centre.z.mul(78.233))
    .sin()
    .mul(43758.5453)
    .fract();
  const r2 = r1.mul(91.7).fract();
  // Height stretched apart from width, so the outlines differ.
  const stretch = r2.mul(0.3).add(0.88);

  const pick = (k: 0 | 1 | 2) => {
    const c = TERRAIN_TREE_COLORS;
    const a = color(c[0][k]);
    const b = color(c[1][k]);
    const d = color(c[2][k]);
    return select(r1.lessThan(0.5), a, select(r1.lessThan(0.75), b, d));
  };

  // His rim light: brighter where the leaf faces away from the eye.
  const ndv = normalView.dot(positionViewDirection).abs().clamp(0, 1);
  const rim = ndv.oneMinus().pow(1.83).mul(0.25).clamp(0, 1);
  const lit = normalWorld.dot(ctx.lightDir).smoothstep(0, 1);
  const leafColor = seasonal(
    mix(mix(pick(0), pick(1), lit), pick(2), rim) as unknown as Node<"vec3">,
    r2,
  );
  const bark = select(
    part.lessThan(0.5),
    color("#ebe5d8"),
    color("#2e2a26"),
  );

  const m = defaultMaterial(ctx, {
    colorNode: select(leaf, leafColor, bark) as unknown as Node<"vec3">,
    // His alpha test is 0.9; ours discards below 0.1.
    alphaNode: select(leaf, cut.sub(0.8), float(1)) as unknown as Node<"float">,
    groundY: extra.y,
    side: DoubleSide,
  });
  m.positionNode = Fn(() => {
    const p = positionLocal.toVar();
    const n = normalLocal.toVar();
    // His leaf wiggle: world noise and uv noise, mixed 0.35, pushed along the normal.
    const t = time.mul(0.53);
    const world = centre.xz.add(p.xz.mul(scale));
    const nWorld = texture(
      perlin,
      world.mul(0.17).add(vec2(t, t.mul(0.73))),
    ).r;
    const nUv = texture(
      perlin,
      uv().mul(0.56).add(vec2(t.mul(-0.41), t.mul(0.29))),
    ).r;
    const wiggle = mix(nWorld, nUv, 0.35).mul(2).sub(1).mul(0.09);
    p.addAssign(n.mul(wiggle).mul(select(leaf, float(1), float(0))));
    normalLocal.assign(yaw(n, extra.x));
    const shaped = vec3(p.x, p.y.mul(stretch), p.z).mul(
      scale.mul(TERRAIN_TREE_SCALE),
    );
    const placed = centre.add(yaw(shaped, extra.x)).toVar();
    // The whole tree bends with the wind, more towards the top.
    const h = p.y.div(model.height).clamp(0, 1);
    const w = wind.offset(centre.xz).mul(h.mul(h)).mul(1.2);
    return placed.add(vec3(w.x, 0, w.y));
  })();
  m.maskShadowNode = select(leaf, cut.greaterThan(0.9), float(1).greaterThan(0));
  return m;
}
