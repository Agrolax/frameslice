import {
  BufferGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  Quaternion,
  Scene,
  Vector3,
} from 'three/webgpu';
import { float, mix, positionLocal, positionWorld, smoothstep, vec2, vertexColor } from 'three/tsl';
import { PALETTE, col, flatNormal, jitter, mergeColored, rng, toon, type Part } from './shared';
import {
  BALL_R,
  ISLAND_TOP,
  LAGOON,
  SAND_R,
  SHADOW_TINT,
  TREES,
  ballPos,
  canopyY,
  groundHeight,
  groundShadow,
  rimRadius,
} from './world';

const SEGMENTS = 48;
const TOP_RINGS = 22;

/** Non-indexed triangle soup from a ring list: ring i has SEGMENTS points. */
function stitch(rings: readonly Vector3[][], pos: number[]): void {
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i]!;
    const b = rings[i + 1]!;
    for (let j = 0; j < SEGMENTS; j++) {
      const j1 = (j + 1) % SEGMENTS;
      const p00 = a[j]!;
      const p01 = a[j1]!;
      const p10 = b[j]!;
      const p11 = b[j1]!;
      // Winding: outward/upward facing for rings that go from centre to rim or top to bottom.
      pos.push(p00.x, p00.y, p00.z, p01.x, p01.y, p01.z, p10.x, p10.y, p10.z);
      pos.push(p10.x, p10.y, p10.z, p01.x, p01.y, p01.z, p11.x, p11.y, p11.z);
    }
  }
}

function soup(pos: number[]): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  return g;
}

/**
 * The floating island: a grassy top with the lagoon bowl, a cliff band and
 * a rocky cone underneath. Faces get flat colors from their height.
 */
export function buildIslandBody(): BufferGeometry {
  const rand = rng(7);
  const angles = Array.from({ length: SEGMENTS }, (_, j) => (j / SEGMENTS) * Math.PI * 2);

  // Top: rings from the centre out to the rim.
  const top: Vector3[][] = [];
  for (let i = 0; i <= TOP_RINGS; i++) {
    const f = i / TOP_RINGS;
    top.push(
      angles.map(a => {
        const r = rimRadius(a) * f;
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        return new Vector3(x, groundHeight(x, z), z);
      }),
    );
  }
  const topPos: number[] = [];
  stitch(top, topPos);

  // Sides: rim, cliff band, then a lumpy cone down to a point.
  const bands: [number, number][] = [
    [1.0, ISLAND_TOP],
    [1.03, ISLAND_TOP - 0.28],
    [0.97, ISLAND_TOP - 0.62],
    [0.84, -0.35],
    [0.64, -1.25],
    [0.42, -2.1],
    [0.2, -2.85],
    [0.0, -3.4],
  ];
  const sides: Vector3[][] = bands.map(([s, y], bi) =>
    angles.map(a => {
      const wobble = bi < 1 ? 0 : (rand() - 0.5) * 0.32 * (bi < 3 ? 0.4 : 1);
      const r = Math.max(0, rimRadius(a) * s + wobble);
      const dy = bi < 1 ? 0 : (rand() - 0.5) * (bi < 3 ? 0.06 : 0.35);
      return new Vector3(Math.cos(a) * r, y + dy, Math.sin(a) * r);
    }),
  );
  const sidePos: number[] = [];
  stitch(sides, sidePos);

  const topColor = (_n: Vector3, c: Vector3) =>
    Math.hypot(c.x - LAGOON.x, c.z - LAGOON.z) < SAND_R ? PALETTE.sand : PALETTE.ground;
  const sideColor = (_n: Vector3, c: Vector3) =>
    c.y > ISLAND_TOP - 0.7 ? PALETTE.cliff : c.y > -0.9 ? 0xd29478 : c.y > -2.0 ? 0xbf8a7c : PALETTE.cliffDeep;

  const parts: Part[] = [
    { geometry: soup(topPos), color: topColor },
    { geometry: soup(sidePos), color: sideColor },
  ];

  // Lavender rocks on the rim and two small floating chunks nearby.
  const rocks: [number, number, number, number][] = [
    [4.1, ISLAND_TOP + 0.08, -0.9, 0.32],
    [-0.4, ISLAND_TOP + 0.06, 4.25, 0.26],
    [-4.3, ISLAND_TOP + 0.05, 0.6, 0.22],
  ];
  for (const [x, y, z, s] of rocks) {
    const g = jitter(new IcosahedronGeometry(s, 0), rand, s * 0.35);
    g.scale(1, 0.7, 1);
    g.translate(x, y, z);
    parts.push({ geometry: g, color: PALETTE.rock });
  }
  const chunks: [number, number, number, number][] = [
    [6.2, -0.6, 2.4, 0.55],
    [-5.6, -1.4, -3.1, 0.45],
  ];
  for (const [x, y, z, s] of chunks) {
    const g = jitter(new IcosahedronGeometry(s, 0), rand, s * 0.3);
    g.scale(1, 1.25, 1);
    g.translate(x, y, z);
    parts.push({ geometry: g, color: (n: Vector3) => (n.y > 0.6 ? PALETTE.ground : PALETTE.cliff) });
  }
  return mergeColored(parts);
}

/** Tapered tree trunks with a little root flare. */
export function buildTrunks(): BufferGeometry {
  const parts: Part[] = [];
  for (const t of TREES) {
    const g = new CylinderGeometry(0.08, 0.15, t.trunkH + 0.25, 6, 2);
    g.translate(t.x, ISLAND_TOP + (t.trunkH + 0.25) / 2 - 0.05, t.z);
    parts.push({ geometry: g, color: PALETTE.trunk });
  }
  return mergeColored(parts);
}

/** Spheres a bit smaller than each canopy, drawn depth-only so particles hide behind foliage. */
export function buildCanopyProxies(): BufferGeometry {
  const parts: Part[] = [];
  for (const t of TREES) {
    const g = new IcosahedronGeometry(t.r * 0.92, 1);
    g.translate(t.x, canopyY(t), t.z);
    parts.push({ geometry: g, color: 0xffffff });
  }
  return mergeColored(parts);
}

/** A faceted beach ball: six colored gores and cream caps. */
function buildBall(): BufferGeometry {
  const gores = [PALETTE.ballRed, PALETTE.ballCream, PALETTE.ballTeal, PALETTE.ballCream, PALETTE.ballYellow, PALETTE.ballCream];
  return mergeColored([
    {
      geometry: new IcosahedronGeometry(BALL_R, 2),
      color: (_n, c) => {
        if (Math.abs(c.y) > BALL_R * 0.8) return PALETTE.ballCream;
        const a = Math.atan2(c.z, c.x) + Math.PI;
        return gores[Math.floor((a / (Math.PI * 2)) * gores.length) % gores.length]!;
      },
    },
  ]);
}

export type OccluderPart = 'body' | 'trunks' | 'canopies' | 'ball';

/** Static geometry shared by the base layer and every layer's occluders. */
export interface IslandGeometry {
  body: BufferGeometry;
  trunks: BufferGeometry;
  canopies: BufferGeometry;
  ball: BufferGeometry;
  dispose(): void;
}

export function buildIslandGeometry(): IslandGeometry {
  const g = { body: buildIslandBody(), trunks: buildTrunks(), canopies: buildCanopyProxies(), ball: buildBall() };
  return {
    ...g,
    dispose() {
      for (const x of Object.values(g)) x.dispose();
    },
  };
}

const occluderMaterial = new MeshBasicNodeMaterial({ colorWrite: false });
const ballOccluderMaterial = new MeshBasicNodeMaterial({ colorWrite: false });
// The ball occluder follows the shared ball uniform, so no per-layer CPU update.
ballOccluderMaterial.positionNode = positionLocal.add(ballPos);

/**
 * Depth-only copies of island parts. Layers do not share a depth buffer, so
 * each layer draws the parts that should hide it before its own content.
 */
export function createOccluders(geo: IslandGeometry, parts: readonly OccluderPart[]): Group {
  const group = new Group();
  for (const p of parts) {
    const m = new Mesh(geo[p], p === 'ball' ? ballOccluderMaterial : occluderMaterial);
    m.renderOrder = -1;
    m.frustumCulled = false;
    group.add(m);
  }
  return group;
}

const _prev = new Vector3();
const _axis = new Vector3();
const _q = new Quaternion();
const UP = new Vector3(0, 1, 0);

/**
 * The cheap, always-fresh part of the picture, drawn by the composite job:
 * the island body, trunks and the rolling ball.
 */
export function createBase(geo: IslandGeometry) {
  const scene = new Scene();

  const vc = vertexColor().rgb;
  const n = flatNormal();
  const lit = toon(vc, vc.mul(col(0xb7a2b5)), n);
  // Blob shadows only on the top surface.
  const onTop = smoothstep(ISLAND_TOP - 0.5, ISLAND_TOP - 0.45, positionWorld.y).mul(smoothstep(0.6, 0.9, n.y));
  const shade = groundShadow(vec2(positionWorld.x, positionWorld.z)).mul(onTop);
  const bodyMaterial = new MeshBasicNodeMaterial();
  bodyMaterial.colorNode = mix(lit, lit.mul(col(SHADOW_TINT)).mul(1.15), shade);

  const plainMaterial = new MeshBasicNodeMaterial();
  plainMaterial.colorNode = toon(vc, vc.mul(col(0xa792a8)), n);

  const ballMaterial = new MeshBasicNodeMaterial();
  ballMaterial.colorNode = toon(vc, mix(vc, col(0xc9a0a8), float(0.55)), n);

  const body = new Mesh(geo.body, bodyMaterial);
  const trunks = new Mesh(geo.trunks, plainMaterial);
  const ball = new Mesh(geo.ball, ballMaterial);
  ball.position.copy(ballPos.value);
  scene.add(body, trunks, ball);

  _prev.copy(ballPos.value);
  return {
    scene,
    /** Rolls the ball to the shared ball position (set by updateWorld). */
    update() {
      const p = ballPos.value;
      const dx = p.x - _prev.x;
      const dz = p.z - _prev.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1e-5 && dist < 2) {
        _axis.set(dx, 0, dz).cross(UP).negate().normalize();
        _q.setFromAxisAngle(_axis, dist / BALL_R);
        ball.quaternion.premultiply(_q);
      }
      ball.position.copy(p);
      _prev.copy(p);
    },
    dispose() {
      bodyMaterial.dispose();
      plainMaterial.dispose();
      ballMaterial.dispose();
    },
  };
}
