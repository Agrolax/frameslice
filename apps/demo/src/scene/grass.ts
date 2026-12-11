import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedMesh,
  Mesh,
  MeshBasicNodeMaterial,
  Scene,
} from 'three/webgpu';
import { cos, float, instancedBufferAttribute, mix, positionLocal, sin, uniform, uv, vec3, vec4 } from 'three/tsl';
import { ISLAND_RADIUS, ISLAND_TOP, OBSTACLES } from './land';
import { PALETTE, col, rng } from './shared';

/** One blade: a tapered strip of 5 vertices, 0.07 wide and 1 unit tall (scaled per instance). */
function bladeGeometry(): BufferGeometry {
  const w = 0.035;
  const g = new BufferGeometry();
  // x across the blade, y up; uv.y = normalized height (bend weight and color ramp).
  g.setAttribute(
    'position',
    new Float32BufferAttribute([-w, 0, 0, w, 0, 0, -w * 0.7, 0.5, 0, w * 0.7, 0.5, 0, 0, 1, 0], 3),
  );
  g.setAttribute('uv', new Float32BufferAttribute([0, 0, 1, 0, 0, 0.5, 1, 0.5, 0.5, 1], 2));
  g.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4]);
  return g;
}

/**
 * Instanced grass on the island top. Each instance is (x, z, yaw, height);
 * the vertex stage rotates, scales and bends each blade in a rolling wind.
 * The island itself is drawn depth-only first so blades behind trees and
 * the lighthouse are hidden, since layers do not share a depth buffer.
 */
export function createGrass(occluders: readonly BufferGeometry[], count = 2600) {
  const scene = new Scene();
  const time = uniform(0);
  const rand = rng(21);

  const data = new Float32Array(count * 4);
  let placed = 0;
  for (let tries = 0; placed < count && tries < count * 20; tries++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * (ISLAND_RADIUS - 0.35);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (OBSTACLES.some(([ox, oz, or]) => Math.hypot(x - ox, z - oz) < or)) continue;
    data.set([x, z, rand() * Math.PI, 0.22 + rand() * 0.22 + (1 - r / ISLAND_RADIUS) * 0.12], placed * 4);
    placed++;
  }

  const attr = new InstancedBufferAttribute(data, 4);
  const inst = instancedBufferAttribute<'vec4'>(attr, 'vec4');

  const p = positionLocal;
  const h = uv().y;
  const yaw = inst.z;
  const local = p.mul(inst.w);
  const across = local.x;
  // Rolling gusts travel across the island along the wind direction.
  const phase = time.mul(2.1).add(inst.x.mul(0.55)).add(inst.y.mul(0.35));
  const gust = sin(phase).mul(0.6).add(sin(time.mul(0.7).add(inst.x.mul(0.2))).mul(0.4));
  const bend = h.mul(h).mul(gust.mul(0.09).add(0.07)).mul(inst.w.mul(2.2));
  const world = vec3(
    inst.x.add(across.mul(cos(yaw))).add(bend.mul(0.85)),
    float(ISLAND_TOP - 0.02).add(local.y).sub(bend.mul(bend).mul(1.5)),
    inst.y.add(across.mul(sin(yaw))).add(bend.mul(0.5)),
  );

  const material = new MeshBasicNodeMaterial({ side: DoubleSide });
  material.positionNode = world;
  // Per-blade tint variation from its yaw; darker at the root, sunny at the tip.
  const tip = mix(col(PALETTE.bladeTip), col(PALETTE.grassTop), sin(yaw.mul(7.0)).mul(0.5).add(0.5));
  material.colorNode = vec4(mix(col(PALETTE.bladeBase), tip, h.pow(0.8)), 1.0);

  const geometry = bladeGeometry();
  const blades = new InstancedMesh(geometry, material, placed);
  blades.frustumCulled = false;

  const occluderMaterial = new MeshBasicNodeMaterial({ colorWrite: false });
  const occluderMeshes = occluders.map(g => {
    const m = new Mesh(g, occluderMaterial);
    m.renderOrder = -1;
    return m;
  });
  scene.add(...occluderMeshes, blades);

  return {
    scene,
    count: placed,
    update(t: number) {
      time.value = t;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      occluderMaterial.dispose();
      blades.dispose();
    },
  };
}
