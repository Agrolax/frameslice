/**
 * The sky. The "sky" job paints a panorama (equirectangular, 512 x 256 at
 * pressure 1) with the blue-to-cream gradient, the sun and drifting clouds
 * from fractal noise; a dome around the camera shows it. When the job is
 * starved the clouds simply stop drifting.
 */
import {
  BackSide,
  HalfFloatType,
  LinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  QuadMesh,
  RenderTarget,
  SphereGeometry,
} from 'three/webgpu';
import {
  dot,
  equirectDirection,
  floor,
  fract,
  sin,
  equirectUV,
  max,
  mix,
  mx_fractal_noise_float,
  normalize,
  positionWorldDirection,
  pow,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  renderGroup,
} from 'three/tsl';
import { PALETTE, linear } from './palette';
import type { DayCycle } from './daycycle';

const c3 = (hex: number) => vec3(...linear(hex));

export function createSky(cycle: DayCycle) {
  const target = new RenderTarget(512, 256, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
  // renderGroup: refreshed on every render() call (see index.ts).
  const clock = uniform(0).setGroup(renderGroup);
  const sun = cycle.lightDir;

  // Panorama painter: one full-screen pass, uv = equirect coordinates.
  const paint = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  {
    const u = uv();
    const dir = equirectDirection(vec2(u.x, u.y));
    const up = dir.y;
    // Top and horizon colours come from the day cycle.
    let col = mix(cycle.horizon, cycle.skyTop, pow(smoothstep(-0.03, 0.45, up), 0.6));
    // Warm haze towards the sun, and the sun itself; at night a pale moon in its place.
    const s = max(dot(normalize(dir), sun), 0);
    col = col.add(c3(PALETTE.sun).mul(pow(s, 6).mul(0.28).add(pow(s, 64).mul(0.5))).mul(cycle.sunDisc));
    col = col.add(vec3(2.2, 1.9, 1.5).mul(smoothstep(0.9993, 0.99965, s)).mul(cycle.sunDisc));
    col = col.add(vec3(1.3, 1.35, 1.5).mul(smoothstep(0.9996, 0.99975, s)).mul(cycle.night.mul(cycle.sunDisc.oneMinus())));
    // Stars: a hashed grid of tiny points, only at night and above the horizon.
    const g = vec2(u.x.mul(900), u.y.mul(450));
    const cell = floor(g);
    const rnd = fract(sin(dot(cell, vec2(12.9898, 78.233))).mul(43758.5453));
    const spot = smoothstep(0.3, 0.0, fract(g).sub(0.5).length());
    const star = smoothstep(0.985, 1.0, rnd).mul(spot).mul(smoothstep(0.08, 0.3, up));
    col = col.add(vec3(1, 1, 1).mul(star).mul(cycle.night.pow(2)).mul(1.6));
    // Clouds: fractal noise on a plane above, drifting with the clock.
    const h = max(up, 0.035);
    const p = vec2(dir.x, dir.z).div(h).mul(0.9).add(vec2(clock.mul(0.012), clock.mul(0.004)));
    const n = mx_fractal_noise_float(vec3(p.x, p.y, clock.mul(0.01)), 5, 2.0, 0.5);
    const cover = smoothstep(0.32, 0.62, n.mul(0.5).add(0.12)).mul(smoothstep(0.0, 0.12, up));
    // Clouds take the light's colour, so they turn pink at dusk and blue at night.
    const tint = mix(vec3(1, 1, 1), cycle.light.div(1.2).clamp(0, 1.2), 0.55);
    const shade = mix(vec3(1.0, 0.98, 0.95), vec3(0.82, 0.84, 0.9), smoothstep(0.3, 0.8, n)).mul(tint);
    col = mix(col, shade.add(c3(PALETTE.sun).mul(pow(s, 4).mul(0.25)).mul(cycle.sunDisc)), cover.mul(mix(0.85, 0.45, cycle.night)));
    // Below the horizon: fog colour, so distant ground melts into it.
    col = mix(col, cycle.fog, smoothstep(0.02, -0.06, up));
    paint.colorNode = vec4(col, 1);
  }
  const quad = new QuadMesh(paint);

  const domeMat = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false });
  domeMat.fog = false;
  domeMat.colorNode = texture(target.texture, equirectUV(positionWorldDirection));
  const dome = new Mesh(new SphereGeometry(900, 32, 16), domeMat);
  dome.frustumCulled = false;
  dome.renderOrder = -1;
  dome.layers.set(1);

  return {
    quad,
    target,
    dome,
    clock,
    dispose() {
      target.dispose();
      paint.dispose();
      domeMat.dispose();
      dome.geometry.dispose();
    },
  };
}
