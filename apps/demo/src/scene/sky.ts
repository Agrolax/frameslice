import { BackSide, Mesh, MeshBasicNodeMaterial, Scene, SphereGeometry } from 'three/webgpu';
import { cameraPosition, dot, max, mix, normalize, positionWorld, pow, sin, smoothstep, uniform } from 'three/tsl';
import { PALETTE, col, sunDir } from './shared';

/** Gradient dome with a soft sun glow. Cheap: one sphere, a few ALU ops per pixel. */
export function createSky() {
  const scene = new Scene();
  const time = uniform(0);

  const dir = normalize(positionWorld.sub(cameraPosition));
  const up = max(dir.y, 0.0);
  const base = mix(col(PALETTE.horizon), col(PALETTE.zenith), smoothstep(0.0, 0.6, up));
  const sun = max(dot(dir, sunDir), 0.0);
  const breathe = sin(time.mul(0.35)).mul(0.08).add(1.0);
  const glow = pow(sun, 24.0).mul(0.55).add(pow(sun, 4.0).mul(0.18)).mul(breathe);
  const disc = smoothstep(0.9975, 0.999, sun);

  const material = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false });
  material.colorNode = base.add(col(PALETTE.sunGlow).mul(glow)).add(col(0xffffff).mul(disc.mul(0.6)));
  material.fog = false;

  const dome = new Mesh(new SphereGeometry(120, 32, 16), material);
  dome.frustumCulled = false;
  scene.add(dome);

  return {
    scene,
    update(t: number) {
      time.value = t;
    },
    dispose() {
      dome.geometry.dispose();
      material.dispose();
    },
  };
}
