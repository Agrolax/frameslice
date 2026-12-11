/*
 * Foliage adapted from Bruno Simon's folio-2025 (sources/Game/World/Foliage.js):
 * many small leaf cards scattered in a ball with a cubic bias towards the
 * surface, shading normals blended 85% towards the ball normal so the cards
 * light like one soft volume, two-color mix by sun facing, and the leaf
 * shape rotated by the wind strength.
 * Changed: procedural leaf-cluster shape instead of his foliage texture,
 * cards billboarded in the vertex shader (the camera orbits), cards sway
 * with the wind, a card-count knob, and our own palette.
 *
 * Copyright (c) 2025 Bruno Simon. MIT License, see THIRD_PARTY_NOTICES.md.
 */
import {
  DoubleSide,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  Scene,
  Color,
} from 'three/webgpu';
import {
  cos,
  dot,
  float,
  instancedBufferAttribute,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  rotateUV,
  sin,
  smoothstep,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { createOccluders, type IslandGeometry } from './base';
import { PALETTE, col, knobFactor, rng, sunDir } from './shared';
import { windOffset } from './wind';
import { ISLAND_TOP, TREES, camRight, camUp, canopyY } from './world';

/** Leaf cards over all trees at pressure 1. */
export const TREES_BASE_CARDS = 2400;

export function createTrees(geo: IslandGeometry, baseCards = TREES_BASE_CARDS, maxFactor = 4) {
  const scene = new Scene();
  const rand = rng(33);
  const max_ = Math.round(baseCards * maxFactor);

  // Per card: centre (xyz) + size; canopy centre (xyz) + random angle; shadow color + canopy radius; lit color.
  const cardA = new Float32Array(max_ * 4);
  const cardB = new Float32Array(max_ * 4);
  const colA = new Float32Array(max_ * 4);
  const colB = new Float32Array(max_ * 3);
  const ca = new Color();
  const cb = new Color();
  for (let i = 0; i < max_; i++) {
    // Interleave trees so any prefix of cards covers every tree evenly.
    const t = TREES[i % TREES.length]!;
    const cy = canopyY(t);
    // Spherical position biased to the surface, as in Bruno's Foliage.js.
    const radius = 1 - Math.pow(rand(), 3);
    const theta = Math.PI * 2 * rand();
    const phi = Math.PI * rand();
    const x = Math.sin(phi) * Math.sin(theta) * radius * t.r;
    const y = Math.cos(phi) * radius * t.r * 0.8;
    const z = Math.sin(phi) * Math.cos(theta) * radius * t.r;
    cardA.set([t.x + x, cy + y, t.z + z, t.r * (0.42 + rand() * 0.2)], i * 4);
    cardB.set([t.x, cy, t.z, rand() * Math.PI * 2], i * 4);
    ca.set(t.colorA);
    cb.set(t.colorB);
    colA.set([ca.r, ca.g, ca.b, t.r], i * 4);
    colB.set([cb.r, cb.g, cb.b], i * 3);
  }
  const iA = instancedBufferAttribute<'vec4'>(new InstancedBufferAttribute(cardA, 4), 'vec4');
  const iB = instancedBufferAttribute<'vec4'>(new InstancedBufferAttribute(cardB, 4), 'vec4');
  const iColA = instancedBufferAttribute<'vec4'>(new InstancedBufferAttribute(colA, 4), 'vec4');
  const iColB = instancedBufferAttribute<'vec3'>(new InstancedBufferAttribute(colB, 3), 'vec3');

  const cardScale = uniform(1);
  const center = iA.xyz;
  const canopy = iB.xyz;
  const angle = iB.w;

  // Wind: the whole cluster sways a little, more at the top; the leaf shape spins with gust strength.
  const w = windOffset(vec2(canopy.x, canopy.z));
  const height = max(center.y.sub(ISLAND_TOP + 0.4), 0);
  const sway = vec3(w.x, 0, w.y).mul(height.mul(0.35));
  const windAngle = varying(length(w).mul(2.2));

  // Billboard corner, rotated by the card's random angle.
  const corner = vec2(positionGeometry.x, positionGeometry.y);
  const ca2 = cos(angle);
  const sa2 = sin(angle);
  const rc = vec2(corner.x.mul(ca2).sub(corner.y.mul(sa2)), corner.x.mul(sa2).add(corner.y.mul(ca2)));
  const size = iA.w.mul(cardScale);
  const offset = camRight.mul(rc.x).add(camUp.mul(rc.y));

  const material = new MeshBasicNodeMaterial({ side: DoubleSide, alphaTest: 0.5, alphaToCoverage: true });
  material.positionNode = center.add(sway).add(offset.mul(size));

  // Shading normal: 85% ball normal, 15% card corner (Bruno's mixedNormal).
  const ballNormal = normalize(center.sub(canopy));
  const n = varying(normalize(mix(normalize(offset), ballNormal, 0.85)));
  // 0 at the canopy core, 1 at its surface: inner cards are darker.
  const inner = varying(smoothstep(0.15, 1.0, length(center.sub(canopy)).div(iColA.w)));

  // Leaf-cluster shape: three overlapping round leaves.
  const u = rotateUV(uv(), windAngle, vec2(0.5));
  const leaf = (cx: number, cy: number, r: number) =>
    float(1).sub(smoothstep(r - 0.04, r + 0.02, length(u.sub(vec2(cx, cy)))));
  const shape = max(max(leaf(0.5, 0.64, 0.25), leaf(0.33, 0.4, 0.23)), leaf(0.67, 0.4, 0.23));

  const sunMix = smoothstep(0.0, 1.0, dot(n, sunDir));
  let c = mix(varying(iColA.xyz), varying(iColB), sunMix);
  c = c.mul(mix(float(0.78), float(1.0), inner));
  // A warm rim on the sunny side.
  c = c.add(col(PALETTE.sunGlow).mul(smoothstep(0.6, 0.95, dot(n, sunDir)).mul(0.12)));
  material.colorNode = vec4(c, shape);

  const geometry = new PlaneGeometry(1, 1);
  const mesh = new InstancedMesh(geometry, material, max_);
  mesh.frustumCulled = false;
  scene.add(createOccluders(geo, ['trunks', 'ball']), mesh);

  const setCount = (n: number) => {
    mesh.count = Math.max(TREES.length, Math.min(max_, Math.round(n)));
    // More cards, smaller cards: keeps the canopies about the same size.
    cardScale.value = Math.min(1.4, Math.max(0.7, Math.sqrt(baseCards / mesh.count)));
  };
  setCount(baseCards);

  return {
    scene,
    get count() {
      return mesh.count;
    },
    knob(pressure: number) {
      setCount(baseCards * knobFactor(pressure));
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      mesh.dispose();
    },
  };
}
