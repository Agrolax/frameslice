/**
 * The island's light, fog and sky, using the main app's ports of Bruno
 * Simon's folio-2025 shading (MIT, see THIRD_PARTY_NOTICES.md): his
 * MeshDefaultMaterial lighting through `ShadingContext`, the day cycle's
 * warm late-morning colours held still, his purple-tinted shadows, and the
 * painted sky dome. The sky panorama is repainted on the GPU by the "sky" job.
 */
import { DirectionalLight, HemisphereLight, Vector3, type Scene, type WebGPURenderer } from 'three/webgpu';
import { distance, fog, positionWorld, renderGroup, smoothstep, uniform } from 'three/tsl';
import { DayCycle } from '../scene/daycycle';
import { MAIN_VIEW_LAYER, type ShadingContext } from '../scene/foliage';
import { linear, PALETTE } from '../scene/palette';
import { createSky } from '../scene/sky';

export interface Look {
  cycle: DayCycle;
  shading: ShadingContext;
  sun: DirectionalLight;
  sky: ReturnType<typeof createSky>;
  /** Every frame: fog distance from the camera, sun and sky dome follow Pip. */
  follow(camera: Vector3, target: Vector3): void;
  /** The "sky" job: drifts the clouds and repaints the sky panorama. */
  paintSky(renderer: WebGPURenderer, time: number): void;
  /** Fog distances (near, far) in metres. */
  setFog(near: number, far: number): void;
}

export function createLook(scene: Scene, phone: boolean): Look {
  const cycle = new DayCycle();
  // A little past the main app's "day": warmer, longer shadows. Held still.
  cycle.setTime(0.2);
  cycle.running = false;
  // Ours: the sun from behind the camera's right shoulder, so the fixed
  // camera sees the lit side of things and shadows fall away from it.
  (cycle.lightDir.value as Vector3).set(0.48, 0.66, 0.58).normalize();
  // Ours: a lighter, bluer shade than his deep purple, for a softer storybook feel.
  (cycle.shadow.value as Vector3).set(0.42, 0.37, 0.78);

  const camPos = uniform(new Vector3()).setGroup(renderGroup);
  const fogNear = uniform(60).setGroup(renderGroup);
  const fogFar = uniform(230).setGroup(renderGroup);
  const fogFactor = smoothstep(fogNear, fogFar, distance(positionWorld, camPos)).pow(1.6);
  scene.fogNode = fog(cycle.fog, fogFactor);

  // Three's own lights only light materials we did not convert, and cast the shadow map.
  const hemi = new HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 1.4);
  const sun = new DirectionalLight(PALETTE.sun, 3.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(phone ? 1024 : 2048, phone ? 1024 : 2048);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -30;
  sc.right = sc.top = 30;
  sc.near = 1;
  sc.far = 260;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.05;
  sc.layers.set(0);
  sc.layers.enable(MAIN_VIEW_LAYER);
  scene.add(hemi, sun, sun.target);

  const shading: ShadingContext = {
    lightDir: cycle.lightDir,
    fogFactor,
    fogColor: cycle.fog,
    bounceColor: uniform(new Vector3(...linear(PALETTE.grassDark))),
    lightColor: cycle.light,
    shadowColor: cycle.shadow,
  };

  const sky = createSky(cycle);
  scene.add(sky.dome);
  const dir = new Vector3();

  return {
    cycle,
    shading,
    sun,
    sky,
    follow(camera, target) {
      camPos.value.copy(camera);
      sky.dome.position.copy(camera);
      dir.copy(cycle.lightDir.value as Vector3);
      sun.position.copy(target).addScaledVector(dir, 150);
      sun.target.position.copy(target);
    },
    paintSky(renderer, time) {
      sky.clock.value = time;
      renderer.setRenderTarget(sky.target);
      sky.quad.render(renderer);
      renderer.setRenderTarget(null);
    },
    setFog(near, far) {
      fogNear.value = near;
      fogFar.value = far;
    },
  };
}
