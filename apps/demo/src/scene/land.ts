import {
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  IcosahedronGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  Scene,
  Vector3,
} from 'three/webgpu';
import { mix, positionLocal, sin, uniform, vec3, vertexColor } from 'three/tsl';
import { PALETTE, col, flatNormal, jitter, mergeColored, rng, toon, type Part } from './shared';

/** Height of the flat grassy top, where grass blades are planted. */
export const ISLAND_TOP = 1.05;
/** Radius of the grassy top. */
export const ISLAND_RADIUS = 4.7;

/** Spots on the island top that grass should avoid (x, z, radius). */
export const OBSTACLES: readonly [number, number, number][] = [
  [-1.6, 1.2, 0.45],
  [1.0, 2.3, 0.4],
  [-0.4, -2.4, 0.4],
  [2.4, -1.2, 0.7],
];

const TREES: readonly { x: number; z: number; h: number; s: number; color: number }[] = [
  { x: -1.6, z: 1.2, h: 1.0, s: 0.85, color: PALETTE.canopyA },
  { x: 1.0, z: 2.3, h: 0.8, s: 0.7, color: PALETTE.canopyB },
  { x: -0.4, z: -2.4, h: 0.9, s: 0.75, color: PALETTE.canopyC },
];

function ringTop(radiusTop: number): (n: Vector3, c: Vector3) => number {
  return (n, c) => (n.y > 0.75 && Math.hypot(c.x, c.z) < radiusTop + 0.4 ? PALETTE.grassTop : PALETTE.cliff);
}

/** Static island parts: body, beach, rocks, trunks, lighthouse. Shared with the grass occluder. */
export function buildIslandGeometry(): { body: BufferGeometry; canopies: BufferGeometry } {
  const rand = rng(7);
  const parts: Part[] = [];

  // Body: a squat, slightly wobbly cylinder with a flat top.
  const body = new CylinderGeometry(ISLAND_RADIUS, ISLAND_RADIUS + 0.9, 1.3, 18, 1);
  jitter(body, rand, 0.45, true);
  body.translate(0, ISLAND_TOP - 0.65, 0);
  parts.push({ geometry: body, color: ringTop(ISLAND_RADIUS) });

  // Beach ring just above the water line.
  const beach = new CylinderGeometry(ISLAND_RADIUS + 1.5, ISLAND_RADIUS + 2.1, 0.5, 22, 1);
  jitter(beach, rand, 0.35, true);
  parts.push({ geometry: beach, color: PALETTE.sand });

  // Rocks on the beach and one out at sea.
  const rocks: [number, number, number, number][] = [
    [5.6, 0.2, 1.8, 0.55],
    [-4.2, 0.15, -4.4, 0.45],
    [-6.1, 0.15, 0.9, 0.35],
    [8.6, 0.05, -5.2, 0.7],
    [-2.8, 0.2, 5.6, 0.4],
  ];
  for (const [x, y, z, s] of rocks) {
    const g = jitter(new IcosahedronGeometry(s, 0), rand, s * 0.35);
    g.scale(1, 0.75, 1);
    g.translate(x, y + s * 0.4, z);
    parts.push({ geometry: g, color: PALETTE.rock });
  }

  // Tree trunks.
  for (const t of TREES) {
    const g = new CylinderGeometry(0.1, 0.16, t.h, 6, 1);
    g.translate(t.x, ISLAND_TOP + t.h / 2, t.z);
    parts.push({ geometry: g, color: PALETTE.trunk });
  }

  // A tiny striped lighthouse.
  const lx = 2.4;
  const lz = -1.2;
  const stack: [number, number, number, number][] = [
    // radiusTop, radiusBottom, height, color
    [0.42, 0.5, 0.45, PALETTE.tower],
    [0.36, 0.42, 0.4, PALETTE.towerStripe],
    [0.3, 0.36, 0.4, PALETTE.tower],
    [0.26, 0.3, 0.3, PALETTE.towerStripe],
  ];
  let y = ISLAND_TOP;
  for (const [rt, rb, h, c] of stack) {
    const g = new CylinderGeometry(rt, rb, h, 10, 1);
    g.translate(lx, y + h / 2, lz);
    parts.push({ geometry: g, color: c });
    y += h;
  }
  const lamp = new CylinderGeometry(0.2, 0.2, 0.28, 8, 1);
  lamp.translate(lx, y + 0.14, lz);
  parts.push({ geometry: lamp, color: PALETTE.lamp });
  const roof = new ConeGeometry(0.34, 0.4, 10, 1);
  roof.translate(lx, y + 0.28 + 0.2, lz);
  parts.push({ geometry: roof, color: PALETTE.towerStripe });

  // Canopies: chunky icosahedra on top of the trunks. Kept separate so they can sway.
  const canopyParts: Part[] = [];
  for (const t of TREES) {
    const g = jitter(new IcosahedronGeometry(t.s, 0), rand, t.s * 0.25);
    g.translate(t.x, ISLAND_TOP + t.h + t.s * 0.55, t.z);
    canopyParts.push({ geometry: g, color: t.color });
    const top = jitter(new IcosahedronGeometry(t.s * 0.6, 0), rand, t.s * 0.2);
    top.translate(t.x + 0.15, ISLAND_TOP + t.h + t.s * 1.25, t.z - 0.1);
    canopyParts.push({ geometry: top, color: t.color });
  }

  return { body: mergeColored(parts), canopies: mergeColored(canopyParts) };
}

/** The island layer. Trees sway gently; everything else is still. */
export function createLand() {
  const scene = new Scene();
  const time = uniform(0);
  const { body, canopies } = buildIslandGeometry();

  const bodyMaterial = new MeshBasicNodeMaterial();
  const vc = vertexColor().rgb;
  bodyMaterial.colorNode = toon(vc, vc.mul(vec3(0.76, 0.69, 0.8)), flatNormal());

  const canopyMaterial = new MeshBasicNodeMaterial();
  const p = positionLocal;
  const lift = p.y.sub(ISLAND_TOP + 0.6).max(0.0);
  const sway = sin(time.mul(1.3).add(p.x.mul(0.8)).add(p.z.mul(0.5))).mul(0.07).mul(lift);
  canopyMaterial.positionNode = vec3(p.x.add(sway), p.y, p.z.add(sway.mul(0.5)));
  const cc = vertexColor().rgb;
  canopyMaterial.colorNode = toon(cc, mix(cc, col(PALETTE.canopyShadow), 0.45), flatNormal());

  const bodyMesh = new Mesh(body, bodyMaterial);
  const canopyMesh = new Mesh(canopies, canopyMaterial);
  scene.add(bodyMesh, canopyMesh);

  return {
    scene,
    /** Geometry the grass layer uses as a depth-only occluder. */
    occluders: [body, canopies] as const,
    update(t: number) {
      time.value = t;
    },
    dispose() {
      body.dispose();
      canopies.dispose();
      bodyMaterial.dispose();
      canopyMaterial.dispose();
    },
  };
}
