import {
  Color,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  Scene,
} from 'three/webgpu';
import {
  cos,
  float,
  fract,
  instancedBufferAttribute,
  length,
  max,
  mix,
  positionGeometry,
  sin,
  smoothstep,
  uniformArray,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { createOccluders, type IslandGeometry } from './base';
import { PALETTE, col, knobFactor, rng } from './shared';
import { windOffset, wind } from './wind';
import { ISLAND_TOP, TREES, camRight, camUp, canopyY, sceneTime } from './world';

/** Particles at pressure 1 (about one in four is a leaf). */
export const PARTICLES_BASE_COUNT = 5000;

const LEAF_COLORS = [0xf2a24c, 0xf6cf63, 0xe07a4a, 0xb9cf7e] as const;

/**
 * Pollen motes drifting over the island and leaves falling from the trees.
 * Everything moves analytically from time in the vertex shader, so the
 * particle count is the only knob and a skipped frame just freezes them.
 */
export function createParticles(geo: IslandGeometry, baseCount = PARTICLES_BASE_COUNT, maxFactor = 4) {
  const scene = new Scene();
  const rand = rng(57);
  const max_ = Math.round(baseCount * maxFactor);

  // a: anchor xyz + kind (0 pollen, 1 leaf); b: four randoms.
  const a = new Float32Array(max_ * 4);
  const b = new Float32Array(max_ * 4);
  for (let i = 0; i < max_; i++) {
    const leaf = i % 4 === 3;
    if (leaf) {
      const t = TREES[Math.floor(rand() * TREES.length)]!;
      const ang = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * t.r * 0.9;
      a.set([t.x + Math.cos(ang) * r, canopyY(t) + (rand() - 0.3) * t.r * 0.6, t.z + Math.sin(ang) * r, 1], i * 4);
    } else {
      const ang = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * 6.5;
      a.set([Math.cos(ang) * r, ISLAND_TOP + 0.15 + rand() * 3.2, Math.sin(ang) * r, 0], i * 4);
    }
    b.set([rand(), rand(), rand(), rand()], i * 4);
  }
  const iA = instancedBufferAttribute<'vec4'>(new InstancedBufferAttribute(a, 4), 'vec4');
  const iB = instancedBufferAttribute<'vec4'>(new InstancedBufferAttribute(b, 4), 'vec4');
  const anchor = iA.xyz;
  const isLeaf = iA.w.greaterThan(0.5);
  const r1 = iB.x;
  const r2 = iB.y;
  const r3 = iB.z;
  const r4 = iB.w;
  const t = sceneTime;
  const corner = vec2(positionGeometry.x, positionGeometry.y);

  // Pollen: bobbing in place, nudged by the wind, camera-facing.
  const bob = vec3(
    sin(t.mul(0.6).add(r1.mul(6.28))).mul(0.28),
    sin(t.mul(0.9).add(r2.mul(6.28))).mul(0.18),
    cos(t.mul(0.5).add(r3.mul(6.28))).mul(0.28),
  );
  const gust = windOffset(vec2(anchor.x, anchor.z)).mul(2.2);
  const pollenSize = r4.mul(0.03).add(0.03);
  const pollenPos = anchor
    .add(bob)
    .add(vec3(gust.x, 0, gust.y))
    .add(camRight.mul(corner.x).add(camUp.mul(corner.y)).mul(pollenSize));

  // Leaves: fall from the canopy to the ground, drifting downwind and spiralling, then start over.
  const period = r2.mul(5).add(7);
  const phase = fract(t.div(period).add(r3));
  const fallH = anchor.y.sub(ISLAND_TOP + 0.03);
  const drift = wind.direction.mul(phase.mul(1.4));
  const spiral = vec2(sin(phase.mul(11).add(r4.mul(6.28))), cos(phase.mul(9).add(r1.mul(6.28)))).mul(0.3);
  const leafCentre = vec3(
    anchor.x.add(drift.x).add(spiral.x),
    anchor.y.sub(fallH.mul(smoothstep(0.0, 0.85, phase))),
    anchor.z.add(drift.y).add(spiral.y),
  );
  // Spin: tumble around x, then turn around y.
  const spinA = t.mul(r4.mul(3).add(2)).add(r1.mul(6.28));
  const spinB = t.mul(r2.mul(2).add(1.2));
  const q = corner.mul(vec2(0.11, 0.07));
  const tumbled = vec3(q.x, q.y.mul(cos(spinA)), q.y.mul(sin(spinA)));
  const turned = vec3(
    tumbled.x.mul(cos(spinB)).add(tumbled.z.mul(sin(spinB))),
    tumbled.y,
    tumbled.x.mul(sin(spinB)).negate().add(tumbled.z.mul(cos(spinB))),
  );
  const leafPos = leafCentre.add(turned);

  const material = new MeshBasicNodeMaterial({
    side: DoubleSide,
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
  });
  material.positionNode = isLeaf.select(leafPos, pollenPos);

  // Fragment.
  const kind = varying(iA.w);
  const fade = varying(smoothstep(0.0, 0.05, phase).mul(float(1).sub(smoothstep(0.88, 1.0, phase))));
  const tint = varying(r1);
  const q2 = uv().sub(0.5).mul(2);
  // Pollen: a soft glowing dot.
  const pollenAlpha = float(1).sub(smoothstep(0.15, 1.0, length(q2))).mul(0.85);
  // Leaf: a pointed oval.
  const leafShape = float(1).sub(smoothstep(0.82, 0.92, length(q2.mul(vec2(0.62, 1.0))).add(q2.x.abs().mul(0.18))));
  const leafColors = uniformArray(LEAF_COLORS.map(h => new Color(h)), 'color' as const);
  const leafCol = leafColors.element(tint.mul(LEAF_COLORS.length - 0.01).toInt());
  const leafAlpha = leafShape.mul(fade);
  const alpha = mix(pollenAlpha, leafAlpha, kind);
  const color = mix(col(PALETTE.pollen), leafCol, kind);
  material.colorNode = vec4(color, max(alpha, 0));

  const geometry = new PlaneGeometry(1, 1);
  const mesh = new InstancedMesh(geometry, material, max_);
  mesh.frustumCulled = false;
  scene.add(createOccluders(geo, ['body', 'trunks', 'canopies', 'ball']), mesh);

  const setCount = (n: number) => {
    mesh.count = Math.max(1, Math.min(max_, Math.round(n)));
  };
  setCount(baseCount);

  return {
    scene,
    get count() {
      return mesh.count;
    },
    knob(pressure: number) {
      setCount(baseCount * knobFactor(pressure));
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      mesh.dispose();
    },
  };
}
