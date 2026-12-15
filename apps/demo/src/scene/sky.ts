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
  Vector3,
} from 'three/webgpu';
import {
  dot,
  equirectDirection,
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
import { PALETTE, SUN_DIR, linear } from './palette';

const c3 = (hex: number) => vec3(...linear(hex));

export function createSky() {
  const target = new RenderTarget(512, 256, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
  // renderGroup: refreshed on every render() call (see index.ts).
  const clock = uniform(0).setGroup(renderGroup);
  const sun = uniform(new Vector3(...SUN_DIR)).setGroup(renderGroup);

  // Panorama painter: one full-screen pass, uv = equirect coordinates.
  const paint = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  {
    const u = uv();
    const dir = equirectDirection(vec2(u.x, u.y));
    const up = dir.y;
    let col = mix(c3(PALETTE.skyHorizon), c3(PALETTE.skyTop), pow(smoothstep(-0.03, 0.45, up), 0.6));
    // Warm haze towards the sun, and the sun itself.
    const s = max(dot(normalize(dir), sun), 0);
    col = col.add(c3(PALETTE.sun).mul(pow(s, 6).mul(0.28).add(pow(s, 64).mul(0.5))));
    col = col.add(vec3(2.2, 1.9, 1.5).mul(smoothstep(0.9993, 0.99965, s)));
    // Clouds: fractal noise on a plane above, drifting with the clock.
    const h = max(up, 0.035);
    const p = vec2(dir.x, dir.z).div(h).mul(0.9).add(vec2(clock.mul(0.012), clock.mul(0.004)));
    const n = mx_fractal_noise_float(vec3(p.x, p.y, clock.mul(0.01)), 5, 2.0, 0.5);
    const cover = smoothstep(0.32, 0.62, n.mul(0.5).add(0.12)).mul(smoothstep(0.0, 0.12, up));
    const shade = mix(vec3(1.0, 0.98, 0.95), vec3(0.82, 0.84, 0.9), smoothstep(0.3, 0.8, n));
    col = mix(col, shade.add(c3(PALETTE.sun).mul(pow(s, 4).mul(0.25))), cover.mul(0.85));
    // Below the horizon: fog colour, so distant ground melts into it.
    col = mix(col, c3(PALETTE.fog), smoothstep(0.02, -0.06, up));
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
