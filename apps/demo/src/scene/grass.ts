/*
 * Grass and trail map adapted from Bruno Simon's folio-2025:
 * - sources/Game/World/Grass.js: one triangle per blade (tip, left, right
 *   picked by vertexIndex % 3), blades turned to face the camera, wind
 *   offset weighted by tipness and height.
 * - sources/Game/Tracks.js: a ribbon drawn additively by a top-down
 *   orthographic camera into a small render target, which the grass samples
 *   to press blades down where something has passed.
 * - sources/Game/Terrain.js: the world-to-uv lookup into that trail map.
 * Changed: the ribbon follows the ball's analytic path back in time instead
 * of a CPU history texture (so the trail recovers with time and survives
 * starvation), it also stores the travel direction so pressed blades lean
 * along it, blades bend away from the ball itself, island-only placement,
 * a blade-count knob, and our own toon coloring.
 *
 * Copyright (c) 2025 Bruno Simon. MIT License, see THIRD_PARTY_NOTICES.md.
 */
import {
  AdditiveBlending,
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  HalfFloatType,
  LinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  OrthographicCamera,
  PlaneGeometry,
  RenderTarget,
  Scene,
  Sphere,
  Vector3,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  abs,
  atan,
  attribute,
  cameraPosition,
  clamp,
  dot,
  float,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  pow,
  rotateUV,
  sign,
  smoothstep,
  step,
  texture,
  uniform,
  uniformArray,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
  vertexIndex,
} from 'three/tsl';
import { renderPass } from '@frameslice/adapter-three';
import { createOccluders, type IslandGeometry } from './base';
import { PALETTE, col, knobFactor, rng, sunDir } from './shared';
import { windOffset } from './wind';
import {
  BALL_R,
  ISLAND_TOP,
  LAGOON,
  SAND_R,
  SHADOW_TINT,
  TREES,
  ballPos,
  ballXZNode,
  groundShadow,
  rimRadius,
  sceneTime,
} from './world';

/** Side of the square the trail map covers, centred on the island. */
const TRACK_SIZE = 10.4;
const TRACK_HALF = TRACK_SIZE / 2;
const TRACK_RES = 256;
/** How far back in time the trail reaches; blades recover over this span. */
const TRAIL_SECONDS = 7;
const TRAIL_SEGMENTS = 96;
const TRAIL_HALF_WIDTH = BALL_R * 1.25;

/** Normal blade count at pressure 1. The knob scales it up to KNOB_MAX_PRESSURE times. */
export const GRASS_BASE_COUNT = 40000;

/**
 * The trail map. Each texel holds (travel.x * a, travel.z * a, a) summed
 * additively, where a is how pressed the grass is there.
 */
function createTracks() {
  const target = new RenderTarget(TRACK_RES, TRACK_RES, {
    type: HalfFloatType,
    depthBuffer: false,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
  });
  const camera = new OrthographicCamera(-TRACK_HALF, TRACK_HALF, TRACK_HALF, -TRACK_HALF, 0.1, 10);
  camera.position.y = 5;
  camera.rotation.x = -Math.PI * 0.5;
  const scene = new Scene();
  scene.add(camera);

  const geometry = new PlaneGeometry(1, 1, TRAIL_SEGMENTS, 1);
  geometry.translate(0.5, 0, 0);
  const material = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true });
  material.blending = AdditiveBlending;

  // Ratio 0 = the ball now, 1 = where it was TRAIL_SECONDS ago.
  const ratio = uv().x;
  const age = ratio.mul(TRAIL_SECONDS);
  const here = ballXZNode(sceneTime.sub(age));
  const before = ballXZNode(sceneTime.sub(age).sub(0.08));
  const travel = normalize(here.sub(before));

  material.positionNode = Fn(() => {
    const side = sign(positionGeometry.y).mul(-1);
    const across = vec2(travel.y.negate(), travel.x).mul(side).mul(TRAIL_HALF_WIDTH);
    return vec3(here.x.add(across.x), 0, here.y.add(across.y));
  })();

  material.outputNode = Fn(() => {
    const endAlpha = float(1).sub(smoothstep(0.05, 1, ratio));
    const startAlpha = smoothstep(0, 0.012, ratio);
    const edgeAlpha = pow(max(float(1).sub(abs(uv().y.sub(0.5)).mul(2)), 0), 0.6);
    const alpha = endAlpha.mul(startAlpha).mul(edgeAlpha);
    return vec4(travel.x, travel.y, 1, alpha);
  })();

  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh);

  return {
    texture: target.texture,
    render(renderer: WebGPURenderer) {
      renderPass(renderer, scene, camera, target, true, 0x000000, 0);
    },
    async compile(renderer: WebGPURenderer) {
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      try {
        await renderer.compileAsync(scene, camera);
      } finally {
        renderer.setRenderTarget(prev);
      }
    },
    dispose() {
      target.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}

/** Blade roots scattered over the island top, in random order so any prefix is an even subset. */
function bladeGeometry(maxCount: number): BufferGeometry {
  const rand = rng(21);
  const position = new Float32Array(maxCount * 9);
  const blade = new Float32Array(maxCount * 6);
  let placed = 0;
  for (let tries = 0; placed < maxCount && tries < maxCount * 4; tries++) {
    const a = rand() * Math.PI * 2;
    const rim = rimRadius(a) - 0.08;
    const r = Math.sqrt(rand()) * rim;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const toLagoon = Math.hypot(x - LAGOON.x, z - LAGOON.z);
    if (toLagoon < SAND_R - 0.05) continue;
    if (TREES.some(t => Math.hypot(x - t.x, z - t.z) < 0.17)) continue;
    // Shorter towards the rim and the sand, so edges read as a soft lawn.
    const edge = Math.min(1, (rim - r) / 0.45) * Math.min(1, (toLagoon - SAND_R + 0.05) / 0.35);
    const height = (0.55 + rand() * 0.45) * (0.35 + 0.65 * edge);
    const hue = rand();
    for (let v = 0; v < 3; v++) {
      position.set([x, ISLAND_TOP, z], placed * 9 + v * 3);
      blade.set([height, hue], placed * 6 + v * 2);
    }
    placed++;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(position.subarray(0, placed * 9), 3));
  g.setAttribute('blade', new Float32BufferAttribute(blade.subarray(0, placed * 6), 2));
  g.boundingSphere = new Sphere(new Vector3(0, ISLAND_TOP, 0), 6);
  return g;
}

export function createGrass(geo: IslandGeometry, baseCount = GRASS_BASE_COUNT, maxFactor = 4) {
  const scene = new Scene();
  const tracks = createTracks();
  const geometry = bladeGeometry(Math.round(baseCount * maxFactor));
  const maxBlades = geometry.getAttribute('position').count / 3;

  const bladeWidth = uniform(0.022);
  const bladeHeight = uniform(0.3);

  // Blade shape: tip, left, right (from Bruno's Grass.js).
  const bladeShape = uniformArray([0, 1, 1, 0, -1, 0], 'float' as const);
  const vertexLoopIndex = varying(vertexIndex.toFloat().mod(3));
  const tipness = varying(step(vertexLoopIndex, 0.5));

  const root = positionGeometry;
  const rootXZ = vec2(root.x, root.z);
  const data = attribute<'vec2'>('blade', 'vec2');

  // Trail map lookup: same world-to-uv mapping as Bruno's Terrain.js.
  const track = texture(tracks.texture, rootXZ.add(TRACK_HALF).div(TRACK_SIZE));
  const press = clamp(track.b, 0, 1);
  const travel = track.rg.div(max(track.b, 0.001));

  // Bend away from the ball itself.
  const toBall = rootXZ.sub(vec2(ballPos.x, ballPos.z));
  const push = float(1).sub(smoothstep(BALL_R * 0.6, BALL_R * 2.8, length(toBall)));
  const away = toBall.div(max(length(toBall), 0.001));

  const pressV = varying(max(press, push.mul(0.6)));
  const shadeV = varying(groundShadow(rootXZ));
  const hueV = varying(data.y);

  const material = new MeshBasicNodeMaterial({ side: DoubleSide });
  material.positionNode = Fn(() => {
    const height = bladeHeight
      .mul(data.x)
      .mul(float(1).sub(press.mul(0.72)))
      .mul(float(1).sub(push.mul(0.5)));
    const i = vertexLoopIndex.mul(2).toInt();
    const shape = vec3(bladeShape.element(i).mul(bladeWidth), bladeShape.element(i.add(1)).mul(height), 0);
    const p = vec3(root.x, root.y, root.z).add(shape).toVar();

    // Face the camera: rotate the blade around its root in the ground plane.
    const angleToCamera = atan(root.z.sub(cameraPosition.z), root.x.sub(cameraPosition.x)).add(-Math.PI * 0.5);
    p.xz.assign(rotateUV(p.xz, angleToCamera, rootXZ));

    // Wind, then the trail lean and the push away from the ball.
    const w = windOffset(rootXZ).mul(tipness).mul(height).mul(2);
    const lean = travel.mul(press).mul(bladeHeight.mul(data.x).mul(0.85)).add(away.mul(push).mul(0.22)).mul(tipness);
    p.addAssign(vec3(w.x.add(lean.x), 0, w.y.add(lean.y)));
    return p;
  })();

  // Fragment: dark sage root to golden tips, lighter where pressed, lavender shade under trees.
  const tipCol = mix(col(PALETTE.bladeMid), col(PALETTE.bladeTip), hueV);
  let c = mix(col(PALETTE.bladeBase), tipCol, pow(tipness, 0.9));
  c = mix(c, col(PALETTE.bladePressed), pressV.mul(0.55).mul(tipness.mul(0.6).add(0.4)));
  c = mix(c, c.mul(col(SHADOW_TINT)).mul(1.2), shadeV);
  // Golden-hour backlight through the tips when looking towards the sun.
  const viewDir = normalize(cameraPosition.sub(vec3(root.x, root.y, root.z)));
  const backlight = pow(max(dot(viewDir.negate(), sunDir), 0), 3).mul(tipness).mul(0.35);
  material.colorNode = vec4(c.add(col(PALETTE.sunGlow).mul(backlight)), 1);

  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(createOccluders(geo, ['trunks', 'ball']), mesh);

  let blades = Math.min(maxBlades, baseCount);
  const setCount = (n: number) => {
    blades = Math.max(1, Math.min(maxBlades, Math.round(n)));
    geometry.setDrawRange(0, blades * 3);
    // Denser grass gets thinner blades, so coverage stays about the same.
    bladeWidth.value = 0.022 * Math.min(1.6, Math.max(0.7, Math.sqrt(baseCount / blades)));
  };
  setCount(blades);

  return {
    scene,
    get count() {
      return blades;
    },
    knob(pressure: number) {
      setCount(baseCount * knobFactor(pressure));
    },
    /** Draws the trail map; runs before the blades in the same job. */
    before(renderer: WebGPURenderer) {
      tracks.render(renderer);
    },
    compileExtra: (renderer: WebGPURenderer) => tracks.compile(renderer),
    dispose() {
      tracks.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
