import { CircleGeometry, Mesh, MeshBasicNodeMaterial, Scene } from 'three/webgpu';
import {
  Fn,
  Loop,
  atan,
  cos,
  exp,
  float,
  fract,
  hash,
  length,
  max,
  mix,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec4,
} from 'three/tsl';
import { createOccluders, type IslandGeometry } from './base';
import { PALETTE, col, knobFactor } from './shared';
import { LAGOON, SHORE_R, WATER_Y, sceneTime } from './world';

/** Ripple layers at pressure 1. */
export const LAGOON_BASE_LAYERS = 12;
const MAX_LAYERS = 64;

/**
 * The turquoise lagoon: a flat disc at water level, clipped to the bowl by
 * the island body's depth. The fragment shader sums `layers` ripple layers:
 * even layers are expanding rings, odd layers are travelling wavelets. More
 * layers = busier water and a longer per-pixel loop.
 */
export function createLagoon(geo: IslandGeometry, baseLayers = LAGOON_BASE_LAYERS) {
  const scene = new Scene();
  const layers = uniform(baseLayers, 'int');

  const p = vec2(positionWorld.x.sub(LAGOON.x), positionWorld.z.sub(LAGOON.z));
  const d = length(p);
  const t = sceneTime;

  const ripple = Fn(() => {
    const rings = float(0).toVar();
    const waves = float(0).toVar();
    const nWaves = float(0).toVar();
    Loop({ start: 0, end: layers }, ({ i }) => {
      const k = i.toFloat();
      const h1 = hash(k.mul(7).add(1));
      const h2 = hash(k.mul(7).add(2));
      const h3 = hash(k.mul(7).add(3));
      const h4 = hash(k.mul(7).add(4));
      const isRing = k.mod(2).lessThan(0.5);
      // Ring: a drop at a random spot, expanding and fading.
      const center = vec2(h1.sub(0.5), h2.sub(0.5)).mul(SHORE_R * 1.3);
      const period = h3.mul(2.5).add(2.2);
      const age = fract(t.div(period).add(h4));
      const radius = age.mul(SHORE_R * 0.9);
      const dd = length(p.sub(center));
      const x = dd.sub(radius).mul(11);
      const ring = exp(x.mul(x).negate()).mul(float(1).sub(age).pow(1.4));
      // Wavelet: a plane wave in a random direction.
      const ang = h1.mul(6.2832);
      const freq = h2.mul(7).add(6);
      const wave = sin(p.x.mul(cos(ang)).add(p.y.mul(sin(ang))).mul(freq).add(t.mul(h3.mul(1.6).add(0.8))));
      rings.assign(isRing.select(max(rings, ring), rings));
      waves.addAssign(isRing.select(float(0), wave));
      nWaves.addAssign(isRing.select(float(0), float(1)));
    });
    return vec2(rings, waves.div(max(nWaves, 1).sqrt()));
  })().toVar();

  // Depth colors: shallow near the shore, deep teal in the middle.
  const shallow = mix(col(PALETTE.lagoonMid), col(PALETTE.lagoonShallow), smoothstep(SHORE_R * 0.55, SHORE_R, d));
  let c = mix(shallow, col(PALETTE.lagoonDeep), float(1).sub(smoothstep(0.0, SHORE_R * 0.6, d)).mul(0.65));
  // Toon bands from the wavelets, foam crests from the rings.
  const band = smoothstep(0.55, 0.68, ripple.y.mul(0.5).add(0.5));
  c = mix(c, col(PALETTE.lagoonShallow), band.mul(0.45));
  c = mix(c, col(PALETTE.foam), smoothstep(0.42, 0.55, ripple.x).mul(0.75));
  // Wobbly foam line where the water meets the sand.
  const wobble = sin(atan(p.y, p.x).mul(7).add(t.mul(1.3))).mul(0.03);
  const shore = smoothstep(SHORE_R - 0.17, SHORE_R - 0.05, d.add(wobble));
  c = mix(c, col(PALETTE.foam), shore.mul(0.9));
  // Golden glints.
  const glint = smoothstep(0.86, 0.93, ripple.y.mul(0.5).add(0.5)).mul(0.35);
  const material = new MeshBasicNodeMaterial();
  material.colorNode = vec4(c.add(col(PALETTE.sunGlow).mul(glint)), 1);

  const disc = new CircleGeometry(SHORE_R + 0.25, 72);
  disc.rotateX(-Math.PI / 2);
  disc.translate(LAGOON.x, WATER_Y, LAGOON.z);
  const water = new Mesh(disc, material);
  water.frustumCulled = false;
  scene.add(createOccluders(geo, ['body', 'ball']), water);

  return {
    scene,
    get layers() {
      return layers.value;
    },
    knob(pressure: number) {
      layers.value = Math.max(2, Math.min(MAX_LAYERS, Math.round(baseLayers * knobFactor(pressure))));
    },
    dispose() {
      disc.dispose();
      material.dispose();
    },
  };
}
