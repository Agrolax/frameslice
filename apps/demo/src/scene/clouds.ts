import { DoubleSide, InstancedBufferAttribute, InstancedMesh, MeshBasicNodeMaterial, PlaneGeometry, Scene } from 'three/webgpu';
import {
  cos,
  dot,
  float,
  instancedBufferAttribute,
  max,
  mix,
  positionGeometry,
  sin,
  smoothstep,
  sqrt,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { createOccluders, type IslandGeometry } from './base';
import { PALETTE, col, knobFactor, rng, sunDir } from './shared';
import { camBack, camRight, camUp, sceneTime } from './world';

/** Puffs per cloud at pressure 1. */
export const CLOUDS_BASE_PUFFS = 18;
const MAX_PUFFS = 72;

interface CloudSpec {
  radius: number;
  angle: number;
  y: number;
  speed: number;
  scale: number;
}

function cloudSpecs(): CloudSpec[] {
  const rand = rng(99);
  const out: CloudSpec[] = [];
  // A ring of clouds drifting under the floating island...
  for (let i = 0; i < 8; i++) {
    out.push({
      radius: 5.2 + rand() * 3.8,
      angle: (i / 8) * Math.PI * 2 + rand() * 0.4,
      y: -2.7 + rand() * 1.5,
      speed: 0.025 + rand() * 0.02,
      scale: 1.0 + rand() * 0.5,
    });
  }
  // ...and big slow ones far out, beyond the camera orbit.
  for (let i = 0; i < 6; i++) {
    out.push({
      radius: 22 + rand() * 8,
      angle: (i / 6) * Math.PI * 2 + rand() * 0.6,
      y: 0.5 + rand() * 4.5,
      speed: -(0.01 + rand() * 0.008),
      scale: 2.4 + rand() * 1.2,
    });
  }
  return out;
}

/**
 * Soft toy clouds made of layered puffs: camera-facing discs with a fake
 * sphere normal, lit from the sun, blended premultiplied. Puff k of every
 * cloud is drawn before puff k+1, and early puffs are the big body ones, so
 * the knob (puffs per cloud) goes from a few blobs to a fluffy cloud.
 */
export function createClouds(geo: IslandGeometry, basePuffs = CLOUDS_BASE_PUFFS) {
  const scene = new Scene();
  const rand = rng(123);
  const specs = cloudSpecs();
  const n = specs.length;
  const maxInstances = n * MAX_PUFFS;

  // a: orbit radius, start angle, height, angular speed. b: puff offset xyz, puff radius.
  const a = new Float32Array(maxInstances * 4);
  const b = new Float32Array(maxInstances * 4);
  for (let k = 0; k < MAX_PUFFS; k++) {
    for (let c = 0; c < n; c++) {
      const s = specs[c]!;
      const i = k * n + c;
      a.set([s.radius, s.angle, s.y, s.speed], i * 4);
      let ox: number;
      let oy: number;
      let oz: number;
      let r: number;
      if (k < 5) {
        // Body: a row of big puffs along the cloud.
        const f = k / 4 - 0.5;
        ox = f * 2.4;
        oy = (1 - Math.abs(f) * 2) * 0.25;
        oz = (rand() - 0.5) * 0.4;
        r = 0.75 + (1 - Math.abs(f) * 2) * 0.35;
      } else {
        // Detail: smaller puffs, mostly on top, getting smaller as k grows.
        const ang = rand() * Math.PI * 2;
        const along = (rand() - 0.5) * 2.6;
        ox = along;
        oy = Math.abs(Math.sin(ang)) * 0.55 * (1 - Math.abs(along) / 1.6) + (rand() - 0.3) * 0.2;
        oz = Math.cos(ang) * 0.45;
        r = (0.28 + rand() * 0.35) * (1 - (k / MAX_PUFFS) * 0.45);
      }
      b.set([ox * s.scale, oy * s.scale, oz * s.scale, r * s.scale], i * 4);
    }
  }
  const iA = instancedBufferAttribute<'vec4'>(new InstancedBufferAttribute(a, 4), 'vec4');
  const iB = instancedBufferAttribute<'vec4'>(new InstancedBufferAttribute(b, 4), 'vec4');

  const ang = iA.y.add(sceneTime.mul(iA.w));
  const ca = cos(ang);
  const sa = sin(ang);
  // Cloud centre on its orbit; puffs are laid out along the orbit tangent.
  const centre = vec3(ca.mul(iA.x), iA.z.add(sin(sceneTime.mul(0.3).add(iA.y.mul(3))).mul(0.12)), sa.mul(iA.x));
  const tangent = vec3(sa.negate(), 0, ca);
  const outward = vec3(ca, 0, sa);
  const puff = centre.add(tangent.mul(iB.x)).add(vec3(0, iB.y, 0)).add(outward.mul(iB.z));
  const corner = vec2(positionGeometry.x, positionGeometry.y).mul(2);
  const radius = iB.w;

  const material = new MeshBasicNodeMaterial({
    side: DoubleSide,
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
  });
  material.positionNode = puff.add(camRight.mul(corner.x).add(camUp.mul(corner.y)).mul(radius));

  // Fake sphere normal from the disc uv, in world space through the camera basis.
  const q = uv().sub(0.5).mul(2);
  const r2 = dot(q, q);
  const nz = sqrt(max(float(1).sub(r2), 0));
  const nWorld = camRight.mul(q.x).add(camUp.mul(q.y)).add(camBack.mul(nz));
  const ndl = dot(nWorld, sunDir);
  const light = smoothstep(-0.35, 0.1, ndl).mul(0.65).add(smoothstep(0.35, 0.55, ndl).mul(0.35));
  // Lower puffs sit in their own shade.
  const low = varying(float(1).sub(smoothstep(-0.25, 0.35, iB.y.div(max(radius, 0.01)))));
  const c = mix(col(PALETTE.cloudShade), col(PALETTE.cloudLit), light.mul(float(1).sub(low.mul(0.35))));
  const alpha = float(1).sub(smoothstep(0.55, 1.0, r2)).mul(0.96);
  material.colorNode = vec4(c, alpha);

  const geometry = new PlaneGeometry(1, 1);
  const mesh = new InstancedMesh(geometry, material, maxInstances);
  mesh.frustumCulled = false;
  scene.add(createOccluders(geo, ['body', 'trunks', 'ball']), mesh);

  const setPuffs = (p: number) => {
    const puffs = Math.max(3, Math.min(MAX_PUFFS, Math.round(p)));
    mesh.count = puffs * n;
  };
  setPuffs(basePuffs);

  return {
    scene,
    get puffs() {
      return mesh.count / n;
    },
    knob(pressure: number) {
      setPuffs(basePuffs * knobFactor(pressure));
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      mesh.dispose();
    },
  };
}
