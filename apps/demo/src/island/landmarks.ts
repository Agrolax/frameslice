/**
 * The hand-placed places: the lighthouse, the dock, the garden, the pond,
 * Tock's hill, the old ruins and the sign at the start. Built once at load.
 */
import {
  AdditiveBlending,
  BoxGeometry,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  DoubleSide,
  Euler,
  Group,
  IcosahedronGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type BufferGeometry,
  type ColorRepresentation,
} from 'three/webgpu';
import { Merger } from './merge';
import { height, SPOTS, type Colliders } from './world';

const BOX = new BoxGeometry(1, 1, 1);
const CYL = new CylinderGeometry(1, 1, 1, 10);
const CYL6 = new CylinderGeometry(1, 1, 1, 6);
const CONE = new ConeGeometry(1, 1, 10);
const ROCK = new DodecahedronGeometry(1, 0);
const BLOB = new IcosahedronGeometry(1, 0);

const WOOD = 0x9b6b45;
const WOOD_DARK = 0x7a5235;
const STONE = 0xc9bfae;
const STONE_DARK = 0xa99f90;
const WHITE = 0xf4efe6;
const RED = 0xd9573b;

const m = new Matrix4();
const q = new Quaternion();
const e = new Euler();
const v = new Vector3();
const sc = new Vector3();

function at(x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0, rx = 0, rz = 0): Matrix4 {
  return m.compose(v.set(x, y, z), q.setFromEuler(e.set(rx, ry, rz)), sc.set(sx, sy, sz));
}

function solid(g: BufferGeometry, mat: MeshStandardMaterial): Mesh {
  const mesh = new Mesh(g, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export interface Landmarks {
  group: Group;
  /** The lighthouse lamp: dim until the finale. */
  lamp: Mesh;
  /** The turning beam, hidden until the finale. */
  beam: Group;
  /** Garden sprouts: wilted until Moss's beds are watered. */
  sprouts: Mesh[];
  /** Garden flowers that open after watering. */
  flowers: Group;
  /** Tock's chime bars, shown once the sea glass is back. */
  chimes: Group;
  /** Where the lighthouse top is, for the camera in the finale. */
  lampPos: Vector3;
  /** The ruins arch: walking through it goes to the Tanglewood. `in` points into the ruins. */
  gate: { x: number; z: number; y: number; inX: number; inZ: number; veil: Mesh<PlaneGeometry, MeshStandardMaterial> };
}

export function buildLandmarks(colliders: Colliders): Landmarks {
  const group = new Group();
  group.name = 'landmarks';
  const mat = new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85 });
  const g = new Merger();
  const put = (geo: BufferGeometry, mx: Matrix4, c: ColorRepresentation, shade = 0.15) => g.add(geo, mx, c, shade);

  // ---- Lighthouse --------------------------------------------------------
  const L = SPOTS.lighthouse;
  const ly = height(L.x, L.z) - 0.2;
  put(CYL, at(L.x, ly + 0.4, L.z, 2.4, 0.8, 2.4), STONE_DARK); // footing
  put(new CylinderGeometry(1.25, 1.75, 7, 12), at(L.x, ly + 4.3, L.z, 1, 1, 1), WHITE, 0.08);
  put(new CylinderGeometry(1.62, 1.68, 0.8, 12), at(L.x, ly + 2.3, L.z, 1, 1, 1), RED, 0.05);
  put(new CylinderGeometry(1.4, 1.46, 0.8, 12), at(L.x, ly + 5.6, L.z, 1, 1, 1), RED, 0.05);
  put(CYL, at(L.x, ly + 7.95, L.z, 1.9, 0.25, 1.9), 0x5b5550); // gallery floor
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    put(BOX, at(L.x + Math.cos(a) * 1.78, ly + 8.35, L.z + Math.sin(a) * 1.78, 0.07, 0.6, 0.07), 0x3f3a36, 0);
  }
  put(new TorusGeometry(1.78, 0.05, 4, 24), at(L.x, ly + 8.62, L.z, 1, 1, 1, 0, Math.PI / 2), 0x3f3a36, 0);
  put(new CylinderGeometry(1.0, 1.0, 0.25, 12), at(L.x, ly + 8.2, L.z, 1, 1, 1), 0x3f3a36);
  put(new CylinderGeometry(1.05, 1.05, 0.2, 12), at(L.x, ly + 9.55, L.z, 1, 1, 1), 0x3f3a36);
  put(CONE, at(L.x, ly + 10.2, L.z, 1.25, 1.1, 1.25), RED, 0.1);
  put(new SphereGeometry(0.16, 8, 6), at(L.x, ly + 10.85, L.z, 1, 1, 1), 0x3f3a36);
  put(BOX, at(L.x - 1.62, ly + 1.55, L.z, 0.3, 1.7, 0.95), 0x6b4a33, 0); // door, facing the island
  for (const [dy, dz] of [[4.2, 0.0], [6.2, 0.45]] as const)
    put(BOX, at(L.x - 1.5, ly + dy, L.z + dz, 0.2, 0.55, 0.42), 0x6f8fa8, 0); // windows
  colliders.add({ x: L.x, z: L.z, r: 2.1 });

  const glass = new Mesh(
    new CylinderGeometry(0.95, 0.95, 1.15, 12, 1, true),
    new MeshStandardMaterial({ color: 0xcfe8f2, transparent: true, opacity: 0.35, roughness: 0.1, side: DoubleSide }),
  );
  glass.position.set(L.x, ly + 8.88, L.z);
  const lamp = new Mesh(new SphereGeometry(0.42, 14, 10), new MeshStandardMaterial({ color: 0x8a8378, emissive: 0x000000, roughness: 0.3 }));
  lamp.material.userData.keepShading = true; // lit up in the finale
  lamp.position.set(L.x, ly + 8.85, L.z);
  const lampPos = lamp.position.clone();
  const beam = new Group();
  beam.position.copy(lampPos);
  const beamMat = new MeshBasicMaterial({ color: 0xfff1b8, transparent: true, opacity: 0.2, blending: AdditiveBlending, depthWrite: false, side: DoubleSide });
  for (const dir of [1, -1]) {
    // The tip sits in the lamp and the wide end points out to sea.
    const cone = new Mesh(new ConeGeometry(3, 26, 16, 1, true), beamMat);
    cone.rotation.z = (dir * Math.PI) / 2;
    cone.position.x = dir * 13;
    beam.add(cone);
  }
  beam.visible = false;
  group.add(glass, lamp, beam);

  // ---- Dock --------------------------------------------------------------
  const D = SPOTS.dock;
  const deckY = 0.95;
  for (let z = D.z - 3; z < D.z + 11; z += 0.62) put(BOX, at(D.x, deckY, z, 2.6, 0.14, 0.56, 0, 0, (Math.sin(z * 7) * 0.02)), z % 1.24 < 0.62 ? WOOD : WOOD_DARK, 0);
  for (let z = D.z - 1; z <= D.z + 11; z += 3)
    for (const sx of [-1.35, 1.35]) put(CYL6, at(D.x + sx, deckY - 1.4, z, 0.16, 3, 0.16), WOOD_DARK, 0.2);
  // a rowboat tied at the end
  const bx = D.x + 2.6;
  const bz = D.z + 9;
  put(new SphereGeometry(1, 10, 6, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), at(bx, 0.35, bz, 0.8, 0.5, 1.8), 0x5f8fb0, 0.1);
  put(BOX, at(bx, 0.3, bz, 1.2, 0.08, 0.35), WOOD, 0);
  // crates and a barrel by Kettle
  const K = SPOTS.kettle;
  const ky = height(K.x + 2.2, K.z - 0.5);
  put(BOX, at(K.x + 2.2, ky + 0.35, K.z - 0.5, 0.7, 0.7, 0.7, 0.3), 0xb98a5a, 0.1);
  put(BOX, at(K.x + 2.3, ky + 0.95, K.z - 0.4, 0.5, 0.5, 0.5, 0.8), 0xc89a68, 0.1);
  put(CYL, at(K.x - 2, height(K.x - 2, K.z + 0.6) + 0.45, K.z + 0.6, 0.38, 0.9, 0.38), 0x8e6040, 0.1);
  colliders.add({ x: K.x + 2.2, z: K.z - 0.5, r: 0.6 });
  colliders.add({ x: K.x - 2, z: K.z + 0.6, r: 0.45 });

  // ---- Garden (Moss) -----------------------------------------------------
  const G = SPOTS.garden;
  const gy = height(G.x, G.z);
  const R = 6.5;
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2;
    if (Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) < 0.35) continue; // gate on the east side
    const x = G.x + Math.cos(a) * R;
    const z = G.z + Math.sin(a) * R;
    const y = height(x, z);
    put(BOX, at(x, y + 0.45, z, 0.16, 0.9, 0.16, -a), 0xd9c3a0, 0.2);
    const a2 = ((i + 1) / 26) * Math.PI * 2;
    if (Math.abs(Math.atan2(Math.sin(a2), Math.cos(a2))) < 0.35) continue;
    const mx = G.x + Math.cos((a + a2) / 2) * R;
    const mz = G.z + Math.sin((a + a2) / 2) * R;
    const len = 2 * R * Math.sin(Math.PI / 26);
    put(BOX, at(mx, height(mx, mz) + 0.55, mz, len, 0.09, 0.06, -(a + a2) / 2 + Math.PI / 2), 0xe6d3b0, 0);
    put(BOX, at(mx, height(mx, mz) + 0.25, mz, len, 0.09, 0.06, -(a + a2) / 2 + Math.PI / 2), 0xe6d3b0, 0);
  }
  const sprouts: Mesh[] = [];
  const flowers = new Group();
  const sproutMat = new MeshStandardMaterial({ color: 0xb59b5a, flatShading: true, roughness: 0.9 });
  const petal = [0xf6c84c, 0xf08a7a, 0xffffff, 0xc59ee6];
  for (let b = 0; b < 3; b++) {
    const bz = G.z - 3 + b * 3;
    put(BOX, at(G.x - 0.5, gy + 0.12, bz, 6.5, 0.3, 1.5), 0x7d5a3c, 0);
    for (let k = 0; k < 7; k++) {
      const sx = G.x - 3.2 + k * 0.9 + (b % 2) * 0.3;
      const s = new Mesh(CONE, sproutMat);
      s.scale.set(0.18, 0.45, 0.18);
      s.position.set(sx, gy + 0.5, bz);
      s.rotation.z = 0.5; // drooping
      s.castShadow = true;
      sprouts.push(s);
      group.add(s);
      const f = new Mesh(BLOB, new MeshStandardMaterial({ color: petal[(k + b) % petal.length]!, flatShading: true }));
      f.scale.setScalar(0.17);
      f.position.set(sx, gy + 0.85, bz);
      flowers.add(f);
    }
  }
  flowers.visible = false;
  group.add(flowers);
  // a little shed
  put(BOX, at(G.x - 4.6, gy + 1, G.z + 4.6, 2, 2, 1.8, 0.6), 0xd9a35f, 0.15);
  put(new ConeGeometry(1.75, 1.1, 4), at(G.x - 4.6, gy + 2.5, G.z + 4.6, 1, 1, 1, 0.6 + Math.PI / 4), RED, 0.1);
  colliders.add({ x: G.x - 4.6, z: G.z + 4.6, r: 1.4 });

  // ---- Pond --------------------------------------------------------------
  const P = SPOTS.pond;
  for (let i = 0; i < 5; i++) {
    const x = P.x + 7 - i * 2.2;
    const z = P.z - 1 + Math.sin(i * 1.4) * 1.2;
    put(new CylinderGeometry(0.55, 0.65, 0.5, 7), at(x, Math.max(height(x, z), -0.15) + 0.1, z, 1, 1, 1, i), STONE, 0.2);
  }
  for (let i = 0; i < 14; i++) {
    const a = i * 0.9 + 0.3;
    const x = P.x + Math.cos(a) * 6.3;
    const z = P.z + Math.sin(a) * 5.6;
    const y = height(x, z);
    if (y < -0.1) continue;
    put(CONE, at(x, y + 0.5, z, 0.07, 1.1, 0.07, 0, Math.sin(i) * 0.15), 0x7fa850, 0);
    put(CYL6, at(x + 0.06, y + 1.0, z, 0.08, 0.32, 0.08), 0x8b5e3c, 0);
  }

  // ---- Tock's hill -------------------------------------------------------
  const T = SPOTS.tock;
  const ty = height(T.x + 2.2, T.z);
  // chime frame: two posts and a beam; the bars hang from it later
  put(BOX, at(T.x + 2.2, ty + 1.1, T.z - 0.9, 0.16, 2.2, 0.16), WOOD, 0.2);
  put(BOX, at(T.x + 2.2, ty + 1.1, T.z + 0.9, 0.16, 2.2, 0.16), WOOD, 0.2);
  put(BOX, at(T.x + 2.2, ty + 2.2, T.z, 0.22, 0.18, 2.1), WOOD_DARK, 0.1);
  colliders.add({ x: T.x + 2.2, z: T.z - 0.9, r: 0.25 });
  colliders.add({ x: T.x + 2.2, z: T.z + 0.9, r: 0.25 });
  const chimes = new Group();
  const glassCol = [0x7fd6c8, 0x8fb8f0, 0xb6e39a];
  for (let i = 0; i < 3; i++) {
    const bar = new Mesh(new CylinderGeometry(0.09, 0.09, 1.1 - i * 0.2, 6), new MeshStandardMaterial({ color: glassCol[i]!, roughness: 0.2, emissive: glassCol[i]!, emissiveIntensity: 0.25 }));
    bar.position.set(T.x + 2.2, ty + 2.1 - (1.1 - i * 0.2) / 2 - 0.05, T.z - 0.55 + i * 0.55);
    bar.castShadow = true;
    chimes.add(bar);
  }
  chimes.visible = false;
  group.add(chimes);
  // a bench to sit and look at the sea
  const bx2 = T.x - 2.2;
  const by2 = height(bx2, T.z + 1);
  put(BOX, at(bx2, by2 + 0.45, T.z + 1, 1.8, 0.1, 0.5, 0.5), WOOD, 0);
  for (const s of [-0.7, 0.7]) put(BOX, at(bx2 + Math.cos(0.5) * s, by2 + 0.22, T.z + 1 - Math.sin(0.5) * s, 0.1, 0.45, 0.45, 0.5), WOOD_DARK, 0);

  // ---- Ruins -------------------------------------------------------------
  const U = SPOTS.ruins;
  // what is left of the old floor: loose flat slabs that follow the ground
  for (let i = 0; i < 16; i++) {
    const a = i * 2.4;
    const r = 1.2 + (i % 5) * 0.8;
    const x = U.x + Math.cos(a) * r;
    const z = U.z - 1.5 + Math.sin(a) * r;
    put(BOX, at(x, height(x, z) + 0.02, z, 1.1, 0.12, 0.9, a), i % 3 ? STONE : STONE_DARK, 0);
  }
  const heights = [2.8, 1.2, 3.4, 0.7, 2.2, 1.7, 3.0, 0.9];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.2;
    const x = U.x + Math.cos(a) * 4.6;
    const z = U.z - 1.5 + Math.sin(a) * 4.6;
    if (i === 1) continue; // the way in
    const hgt = heights[i]!;
    const y = height(x, z);
    put(CYL6, at(x, y + hgt / 2, z, 0.42, hgt, 0.42, i), STONE, 0.25);
    put(BOX, at(x, y + hgt + 0.1, z, 1.0, 0.2, 1.0, i), STONE_DARK, 0);
    colliders.add({ x, z, r: 0.6 });
    if (hgt < 1.5) put(ROCK, at(x + 0.9, y + 0.15, z - 0.4, 0.4, 0.3, 0.35, i), STONE_DARK, 0.2); // fallen bits
  }
  // the arch over the way in
  const a1 = (1 / 8) * Math.PI * 2 + 0.2;
  const axz = { x: U.x + Math.cos(a1) * 5.6, z: U.z - 1.5 + Math.sin(a1) * 5.6 };
  const ay = height(axz.x, axz.z);
  const across = { x: -Math.sin(a1), z: Math.cos(a1) };
  for (const s of [-1.1, 1.1]) {
    const x = axz.x + across.x * s;
    const z = axz.z + across.z * s;
    put(BOX, at(x, ay + 1.4, z, 0.55, 2.8, 0.55, -a1), STONE, 0.2);
    colliders.add({ x, z, r: 0.4 });
  }
  put(BOX, at(axz.x, ay + 3.0, axz.z, 0.6, 0.45, 3.0, -a1), STONE, 0.1);
  // the shimmer in the arch: the way to the Tanglewood
  const veil = new Mesh(
    new PlaneGeometry(1.7, 2.75),
    new MeshStandardMaterial({ color: 0x9fe3b0, emissive: 0x7fdc9a, emissiveIntensity: 1.1, transparent: true, opacity: 0.42, side: DoubleSide, depthWrite: false }),
  );
  veil.position.set(axz.x, ay + 1.38, axz.z);
  veil.lookAt(axz.x + Math.cos(a1), ay + 1.38, axz.z + Math.sin(a1));
  group.add(veil);
  const inLen = Math.hypot(U.x - axz.x, U.z - 1.5 - axz.z);
  const gate = { x: axz.x, z: axz.z, y: ay, inX: (U.x - axz.x) / inLen, inZ: (U.z - 1.5 - axz.z) / inLen, veil };
  // pedestal for the spark core
  const C = SPOTS.core;
  const cy = height(C.x, C.z);
  put(BOX, at(C.x, cy + 0.35, C.z, 1.3, 0.7, 1.3), STONE, 0.2);
  put(BOX, at(C.x, cy + 0.85, C.z, 0.9, 0.3, 0.9, 0.785), STONE_DARK, 0.1);
  colliders.add({ x: C.x, z: C.z, r: 0.8 });

  // ---- Signpost at the start ---------------------------------------------
  const S = SPOTS.spawn;
  const sx = S.x + 2.4;
  const sz = S.z - 1.2;
  const sy = height(sx, sz);
  put(CYL6, at(sx, sy + 1.2, sz, 0.09, 2.4, 0.09), WOOD_DARK, 0.2);
  const boards: [number, number][] = [
    [Math.atan2(-(SPOTS.lighthouse.z - sz), SPOTS.lighthouse.x - sx), 2.0],
    [Math.atan2(-(SPOTS.dock.z - sz), SPOTS.dock.x - sx), 1.65],
    [Math.atan2(-(SPOTS.garden.z - sz), SPOTS.garden.x - sx), 1.3],
  ];
  const colors = [0xf2d16b, 0x8ecae6, 0x9bd17c];
  boards.forEach(([ang, y], i) => {
    put(BOX, at(sx + Math.cos(-ang) * 0.45, sy + y, sz + Math.sin(-ang) * 0.45, 0.95, 0.26, 0.06, ang), colors[i]!, 0);
  });
  colliders.add({ x: sx, z: sz, r: 0.25 });

  const merged = solid(g.build(), mat);
  merged.name = 'landmarks';
  group.add(merged);

  // the spark core's glow cradle stays separate so it can be hidden
  return { group, lamp, beam, sprouts, flowers, chimes, lampPos, gate };
}

/** Small held or found things. */
export function makeItem(kind: 'can' | 'glass' | 'core' | 'lens' | 'gear', variant = 0): Group {
  const g = new Group();
  const std = (color: ColorRepresentation, extra: Partial<{ emissive: ColorRepresentation; emissiveIntensity: number; roughness: number; transparent: boolean; opacity: number }> = {}) =>
    new MeshStandardMaterial({ color, flatShading: true, roughness: 0.5, ...extra });
  switch (kind) {
    case 'can': {
      const tin = std(0x6fa3c9, { roughness: 0.35 });
      const body = new Mesh(new CylinderGeometry(0.32, 0.36, 0.55, 10), tin);
      body.position.y = 0.3;
      const spout = new Mesh(new CylinderGeometry(0.04, 0.07, 0.6, 6), tin);
      spout.position.set(0.42, 0.42, 0);
      spout.rotation.z = -1.0;
      const rose = new Mesh(new CylinderGeometry(0.09, 0.05, 0.08, 8), std(0x4f7fa3));
      rose.position.set(0.66, 0.6, 0);
      rose.rotation.z = -1.0;
      const handle = new Mesh(new TorusGeometry(0.2, 0.035, 5, 12, Math.PI), tin);
      handle.position.set(-0.05, 0.58, 0);
      g.add(body, spout, rose, handle);
      break;
    }
    case 'glass': {
      const c = [0x7fd6c8, 0x8fb8f0, 0xb6e39a][variant % 3]!;
      const m = new Mesh(new OctahedronGeometry(0.22, 0), std(c, { emissive: c, emissiveIntensity: 0.35, roughness: 0.15, transparent: true, opacity: 0.9 }));
      m.scale.set(1, 0.6, 0.8);
      m.position.y = 0.2;
      g.add(m);
      break;
    }
    case 'core': {
      const m = new Mesh(new OctahedronGeometry(0.32, 0), std(0xffa94d, { emissive: 0xff8a2a, emissiveIntensity: 1.2 }));
      m.position.y = 0.4;
      const ring = new Mesh(new TorusGeometry(0.42, 0.03, 4, 20), std(0xf2d16b, { emissive: 0xf2d16b, emissiveIntensity: 0.6 }));
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.4;
      g.add(m, ring);
      break;
    }
    case 'lens': {
      const m = new Mesh(new SphereGeometry(0.28, 14, 8), std(0xdff3ff, { roughness: 0.05, transparent: true, opacity: 0.75, emissive: 0x9fd8ff, emissiveIntensity: 0.3 }));
      m.scale.set(1, 1, 0.45);
      m.position.y = 0.3;
      const rim = new Mesh(new TorusGeometry(0.28, 0.04, 5, 18), std(0xd4a84a, { roughness: 0.3 }));
      rim.position.y = 0.3;
      g.add(m, rim);
      break;
    }
    case 'gear': {
      const brass = std(0xd4a84a, { roughness: 0.3 });
      const hub = new Mesh(new CylinderGeometry(0.25, 0.25, 0.1, 12), brass);
      hub.rotation.x = Math.PI / 2;
      hub.position.y = 0.3;
      g.add(hub);
      for (let i = 0; i < 8; i++) {
        const t = new Mesh(new BoxGeometry(0.1, 0.12, 0.1), brass);
        const a = (i / 8) * Math.PI * 2;
        t.position.set(Math.cos(a) * 0.3, 0.3 + Math.sin(a) * 0.3, 0);
        t.rotation.z = a;
        g.add(t);
      }
      break;
    }
  }
  g.traverse(o => {
    if ((o as Mesh).isMesh) (o as Mesh).castShadow = true;
  });
  return g;
}
