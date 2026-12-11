import { BufferGeometry, IcosahedronGeometry, Mesh, MeshBasicNodeMaterial, Scene, type Texture } from 'three/webgpu';
import { mix, screenUV, texture } from 'three/tsl';
import { PALETTE, col, flatNormal, haze, jitter, mergeColored, rng, toon, type Part } from './shared';

interface Cloud {
  mesh: Mesh;
  x0: number;
  y0: number;
  z: number;
  speed: number;
  phase: number;
}

/** How far clouds drift before wrapping around, in world units on each side. */
const SPAN = 52;

/** A puffy cloud: a few faceted balls with a flattened bottom. */
function cloudGeometry(rand: () => number): BufferGeometry {
  const parts: Part[] = [];
  const puffs = 4 + Math.floor(rand() * 3);
  const length = 1.6 + rand() * 1.4;
  for (let i = 0; i < puffs; i++) {
    const t = puffs === 1 ? 0.5 : i / (puffs - 1);
    const middle = 1 - Math.abs(t - 0.5) * 2;
    const s = 0.55 + middle * 0.55 + rand() * 0.25;
    const g = jitter(new IcosahedronGeometry(s, 1), rand, s * 0.12);
    g.translate((t - 0.5) * length * 2, s * 0.35 + middle * 0.25, (rand() - 0.5) * 0.7);
    const pos = g.getAttribute('position');
    for (let v = 0; v < pos.count; v++) pos.setY(v, Math.max(pos.getY(v), 0));
    parts.push({ geometry: g, color: PALETTE.cloud });
  }
  return mergeColored(parts);
}

/**
 * Drifting toon clouds. They read the sky layer's target (screen-space) to
 * pick up a hint of its color: that is why the job depends on 'sky'.
 */
export function createClouds(skyTexture: Texture, count = 7) {
  const scene = new Scene();
  const rand = rng(99);

  const sky = texture(skyTexture, screenUV).rgb;
  const shaded = toon(col(PALETTE.cloud), col(PALETTE.cloudShadow), flatNormal());
  const material = new MeshBasicNodeMaterial();
  material.colorNode = haze(mix(shaded, sky, 0.2), 30, 62);

  const clouds: Cloud[] = [];
  for (let i = 0; i < count; i++) {
    const geometry = cloudGeometry(rand);
    const mesh = new Mesh(geometry, material);
    const s = 1.1 + rand() * 0.8;
    mesh.scale.set(s, s * 0.9, s);
    mesh.rotation.y = (rand() - 0.5) * 0.6;
    scene.add(mesh);
    // Lanes run along x and stay outside the camera orbit (radius ~17), so a
    // cloud never drifts through the lens. Low enough to sit in view.
    const side = i % 2 === 0 ? 1 : -1;
    clouds.push({
      mesh,
      x0: (i / count) * SPAN * 2 - SPAN + rand() * 6,
      y0: 3.4 + rand() * 3.2,
      z: side * (24 + rand() * 12),
      speed: 0.35 + rand() * 0.35,
      phase: rand() * Math.PI * 2,
    });
  }

  return {
    scene,
    update(t: number) {
      for (const c of clouds) {
        const x = ((((c.x0 + t * c.speed + SPAN) % (2 * SPAN)) + 2 * SPAN) % (2 * SPAN)) - SPAN;
        c.mesh.position.set(x, c.y0 + Math.sin(t * 0.45 + c.phase) * 0.18, c.z);
        const breathe = 1 + Math.sin(t * 0.8 + c.phase) * 0.025;
        c.mesh.scale.y = c.mesh.scale.x * 0.9 * breathe;
      }
    },
    dispose() {
      for (const c of clouds) c.mesh.geometry.dispose();
      material.dispose();
    },
  };
}
