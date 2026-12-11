import { Mesh, MeshBasicNodeMaterial, PlaneGeometry, Scene } from 'three/webgpu';
import { float, length, max, mix, positionLocal, positionWorld, sin, smoothstep, step, uniform, vec3 } from 'three/tsl';
import { PALETTE, col, flatNormal, haze, toon } from './shared';

/** Radius where the waves start to calm down next to the beach. */
export const SHORE_RADIUS = 6.4;

/**
 * Low-poly ocean: a dense grid displaced by a few rolling sine waves in the
 * vertex stage, faceted by derivative normals, with foam rings around the
 * island. The heaviest layer, by design (costHint 6 ms in the bench scene).
 */
export function createSea(segments = 150) {
  const scene = new Scene();
  const time = uniform(0);

  const geometry = new PlaneGeometry(110, 110, segments, segments);
  geometry.rotateX(-Math.PI / 2);

  const p = positionLocal;
  const r = length(p.xz);
  const calm = smoothstep(SHORE_RADIUS - 0.6, SHORE_RADIUS + 3.0, r);
  const swell = sin(p.x.mul(0.32).add(time.mul(1.1)))
    .mul(0.22)
    .add(sin(p.z.mul(0.41).sub(time.mul(0.85)).add(p.x.mul(0.17))).mul(0.16))
    .add(sin(p.x.add(p.z).mul(0.95).add(time.mul(1.9))).mul(0.05));
  // Rings rolling in towards the island.
  const rings = sin(r.mul(0.9).sub(time.mul(1.4))).mul(0.12);
  const height = swell.add(rings).mul(calm);

  const material = new MeshBasicNodeMaterial();
  material.positionNode = vec3(p.x, height, p.z);

  // Fragment: color by distance and wave height, foam near the shore.
  const rw = length(positionWorld.xz);
  const shallow = mix(col(PALETTE.seaShallow), col(PALETTE.seaDeep), smoothstep(SHORE_RADIUS + 0.5, 16.0, rw));
  const lit = toon(shallow, col(PALETTE.seaShadow), flatNormal());
  const shoreFoam = step(0.55, sin(rw.mul(4.2).sub(time.mul(2.2))).mul(0.5).add(0.5)).mul(
    float(1.0).sub(smoothstep(SHORE_RADIUS, SHORE_RADIUS + 1.6, rw)),
  );
  const edgeFoam = float(1.0).sub(smoothstep(SHORE_RADIUS - 0.15, SHORE_RADIUS + 0.25, rw));
  const crest = smoothstep(0.3, 0.38, positionWorld.y);
  const foam = max(max(shoreFoam, edgeFoam), crest.mul(0.8));
  material.colorNode = haze(mix(lit, col(PALETTE.foam), foam), 22, 52);

  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh);

  return {
    scene,
    update(t: number) {
      time.value = t;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
