/**
 * The Tanglewood's own things: the arch back to the island, the shrine with
 * the spark core, and the Clinkers. Clinkers are grumpy old furnace bots
 * (original design: iron barrel bodies, a chimney, thick cross eyebrows, no
 * eyes, a glowing grate for a mouth and a cannon arm). They keep their
 * distance from Pip, back off when Pip comes close and lob fireballs. Pip
 * dodges, hops over the splash, grabs the core and the Clinkers cool down.
 * The core starts sealed: the two shrine puzzles (puzzles.ts) sink the seal.
 *
 * Three jobs drive this: "goons" (walking and aiming), "fireballs" (flight,
 * splash and hits) and "embers" (the trails, pure decoration).
 */
import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  OctahedronGeometry,
  PlaneGeometry,
  RingGeometry,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
  type BufferGeometry,
} from 'three/webgpu';
import { makeItem } from './landmarks';
import type { Player } from './player';
import { height, walkable, WOOD, type Colliders } from './world';

const std = (color: number, rough = 0.6, extra: Partial<{ emissive: number; emissiveIntensity: number; metalness: number }> = {}) => {
  const m = new MeshStandardMaterial({ color, roughness: rough, metalness: extra.metalness ?? 0 });
  if (extra.emissive !== undefined) {
    m.emissive = new Color(extra.emissive);
    m.emissiveIntensity = extra.emissiveIntensity ?? 1;
  }
  return m;
};
const part = (geo: BufferGeometry, m: MeshStandardMaterial | MeshBasicMaterial, shadow = true) => {
  const x = new Mesh(geo, m);
  x.castShadow = shadow;
  return x;
};

const STONE = std(0x9c958a, 0.85);
const STONE_DARK = std(0x7b756c, 0.9);
const MOSS = std(0x6f8f3a, 0.95);
const IRON = std(0x5d5a66, 0.45, { metalness: 0.15 });
const IRON_DARK = std(0x3a3842, 0.55);
const COPPER = std(0xc07a45, 0.4, { metalness: 0.2 });
const BROW = std(0x241f1d, 0.6);

// ---- the anger mark -------------------------------------------------------

let angerTex: CanvasTexture | null = null;
/** Four short curved strokes, the classic cross-popping-vein mark. */
function angerMark(): CanvasTexture {
  if (angerTex) return angerTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.lineCap = 'round';
  for (const [w, col] of [
    [22, '#ffffff'],
    [12, '#e0362b'],
  ] as const) {
    g.lineWidth = w;
    g.strokeStyle = col;
    for (let i = 0; i < 4; i++) {
      const a = i * (Math.PI / 2) + Math.PI / 4;
      const cx = 64 + Math.cos(a) * 34;
      const cy = 64 + Math.sin(a) * 34;
      g.beginPath();
      g.arc(cx, cy, 22, a + Math.PI * 0.62, a + Math.PI * 1.38);
      g.stroke();
    }
  }
  angerTex = new CanvasTexture(c);
  angerTex.colorSpace = SRGBColorSpace;
  return angerTex;
}

// ---- a Clinker ------------------------------------------------------------

type GoonState = 'move' | 'wind' | 'recoil' | 'calm';

export class Clinker {
  readonly root = new Group();
  readonly body = new Group();
  readonly pos: Vector3;
  readonly home: { x: number; z: number };
  face = 0;
  state: GoonState = 'move';
  private stateT = 0;
  cooldown: number;
  private strafe = Math.random() < 0.5 ? 1 : -1;
  private strafeT = 2 + Math.random() * 2;
  private walk = 0;
  readonly radius = 0.7;
  private readonly browL = new Group();
  private readonly browR = new Group();
  private readonly glow: MeshStandardMaterial;
  private readonly grate: MeshStandardMaterial;
  private readonly ember: MeshStandardMaterial;
  private readonly mark: Sprite;
  private readonly barrel = new Group();
  readonly muzzle = new Object3D();
  private readonly phase = Math.random() * 10;

  constructor(home: { x: number; z: number }, tint: number) {
    this.home = home;
    this.pos = new Vector3(home.x, height(home.x, home.z), home.z);
    this.cooldown = 1 + Math.random() * 1.5;
    this.glow = std(0xffb15a, 0.4, { emissive: 0xff7a1f, emissiveIntensity: 0.6 });
    this.grate = std(0xffa040, 0.5, { emissive: 0xff6a1a, emissiveIntensity: 1.2 });
    this.ember = std(0xffc070, 0.5, { emissive: 0xff8a2a, emissiveIntensity: 1.5 });
    const shell = std(tint, 0.45, { metalness: 0.15 });
    const b = this.body;

    // Chunky feet and short legs.
    for (const s of [-1, 1]) {
      const foot = part(new BoxGeometry(0.34, 0.18, 0.46), IRON_DARK);
      foot.position.set(s * 0.3, 0.09, 0.05);
      const leg = part(new CylinderGeometry(0.1, 0.12, 0.3, 8), IRON_DARK);
      leg.position.set(s * 0.3, 0.3, 0);
      b.add(foot, leg);
    }
    // The furnace barrel, banded and riveted.
    const barrel = part(new CylinderGeometry(0.56, 0.62, 0.9, 14), shell);
    barrel.position.y = 0.88;
    b.add(barrel);
    for (const y of [0.56, 1.2]) {
      const band = part(new TorusGeometry(0.6, 0.045, 6, 22), COPPER);
      band.rotation.x = Math.PI / 2;
      band.position.y = y;
      b.add(band);
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        const rv = part(new SphereGeometry(0.035, 6, 4), COPPER, false);
        rv.position.set(Math.sin(a) * 0.64, y, Math.cos(a) * 0.64);
        b.add(rv);
      }
    }
    // The grate mouth: a dark slot with glowing bars.
    const slot = part(new BoxGeometry(0.46, 0.22, 0.12), IRON_DARK, false);
    slot.position.set(0, 0.84, 0.55);
    b.add(slot);
    for (let i = 0; i < 4; i++) {
      const bar = part(new BoxGeometry(0.07, 0.15, 0.04), this.grate, false);
      bar.position.set(-0.15 + i * 0.1, 0.84, 0.615);
      b.add(bar);
    }
    // Dome head and chimney.
    const dome = part(new SphereGeometry(0.56, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), shell);
    dome.position.y = 1.32;
    dome.scale.y = 0.75;
    const cap = part(new CylinderGeometry(0.1, 0.12, 0.5, 8), IRON_DARK);
    cap.position.set(0.16, 1.82, -0.2);
    const tip = part(new CylinderGeometry(0.13, 0.11, 0.08, 8), this.ember, false);
    tip.position.set(0.16, 2.1, -0.2);
    b.add(dome, cap, tip);
    // Thick cross brows, low and tilted in. No eyes.
    const browGeo = new BoxGeometry(0.28, 0.08, 0.07);
    this.browL.add(part(browGeo, BROW, false));
    this.browR.add(part(browGeo, BROW, false));
    this.browL.position.set(-0.17, 1.47, 0.46);
    this.browR.position.set(0.17, 1.47, 0.46);
    this.browL.rotation.x = this.browR.rotation.x = -0.35;
    b.add(this.browL, this.browR);
    // Mitt on the left.
    const shoulderL = part(new SphereGeometry(0.16, 10, 8), COPPER);
    shoulderL.position.set(-0.66, 1.02, 0);
    const mitt = part(new SphereGeometry(0.2, 10, 8), IRON_DARK);
    mitt.position.set(-0.74, 0.7, 0.12);
    mitt.scale.set(1, 1.1, 0.9);
    b.add(shoulderL, mitt);
    // The cannon on the right.
    const shoulderR = part(new SphereGeometry(0.18, 10, 8), COPPER);
    shoulderR.position.set(0.66, 1.02, 0);
    b.add(shoulderR);
    this.barrel.position.set(0.76, 0.95, 0.05);
    const tube = part(new CylinderGeometry(0.15, 0.18, 0.72, 12), IRON);
    tube.rotation.x = Math.PI / 2;
    tube.position.z = 0.22;
    const lip = part(new TorusGeometry(0.16, 0.045, 6, 14), COPPER);
    lip.position.z = 0.58;
    const hot = part(new CylinderGeometry(0.11, 0.11, 0.02, 12), this.glow, false);
    hot.rotation.x = Math.PI / 2;
    hot.position.z = 0.57;
    this.muzzle.position.z = 0.75;
    this.barrel.add(tube, lip, hot, this.muzzle);
    b.add(this.barrel);
    // The anger mark over the head.
    this.mark = new Sprite(new SpriteMaterial({ map: angerMark(), transparent: true }));
    this.mark.scale.set(0.42, 0.42, 1);
    this.mark.position.set(0.42, 1.95, 0.2);
    b.add(this.mark);

    this.root.add(b);
    this.root.position.copy(this.pos);
  }

  /** Called by the "goons" job. Says when it starts winding up and when it fires. */
  think(dt: number, pip: Vector3, t: number, angry: boolean, active: boolean, others: Clinker[]): 'wind' | 'fire' | null {
    let fire: 'wind' | 'fire' | null = null;
    const dx = pip.x - this.pos.x;
    const dz = pip.z - this.pos.z;
    const d = Math.hypot(dx, dz);
    if (!angry && this.state !== 'calm') {
      this.state = 'calm';
      this.mark.visible = false;
    } else if (angry && this.state === 'calm') {
      this.state = 'move';
      this.mark.visible = true;
    }
    let mx = 0;
    let mz = 0;
    let turnTo: number | null = null;
    this.stateT += dt;
    if (this.state === 'calm' || !active) {
      // Calm, or the game is paused for a talk or a scene change: just watch Pip.
      turnTo = Math.atan2(dx, dz);
    } else if (d > 16) {
      // Too far to bother: a slow patrol round home.
      const a = t * 0.25 + this.phase;
      const tx = this.home.x + Math.cos(a) * 2.5 - this.pos.x;
      const tz = this.home.z + Math.sin(a) * 2.5 - this.pos.z;
      const l = Math.hypot(tx, tz) || 1;
      mx = (tx / l) * 0.9;
      mz = (tz / l) * 0.9;
      turnTo = Math.atan2(mx, mz);
      this.cooldown = Math.max(this.cooldown, 0.8);
    } else {
      turnTo = Math.atan2(dx, dz);
      const ux = dx / (d || 1);
      const uz = dz / (d || 1);
      if (this.state === 'move') {
        this.strafeT -= dt;
        if (this.strafeT <= 0) {
          this.strafe = -this.strafe;
          this.strafeT = 1.5 + Math.random() * 2;
        }
        if (d < 6) {
          mx = -ux * 2.3;
          mz = -uz * 2.3;
        } else if (d > 11) {
          mx = ux * 1.7;
          mz = uz * 1.7;
        } else {
          mx = -uz * this.strafe * 1.3;
          mz = ux * this.strafe * 1.3;
        }
        this.cooldown -= dt;
        if (this.cooldown <= 0) {
          this.state = 'wind';
          this.stateT = 0;
          fire = 'wind';
        }
      } else if (this.state === 'wind') {
        if (this.stateT > 0.7) {
          fire = 'fire';
          this.state = 'recoil';
          this.stateT = 0;
        }
      } else if (this.state === 'recoil' && this.stateT > 0.35) {
        this.state = 'move';
        this.stateT = 0;
        this.cooldown = 1.6 + Math.random();
      }
      // Stay near home.
      const hx = this.home.x - this.pos.x;
      const hz = this.home.z - this.pos.z;
      const hd = Math.hypot(hx, hz);
      if (hd > 9) {
        mx += (hx / hd) * 2;
        mz += (hz / hd) * 2;
      }
    }
    // Step, sliding along walls.
    const nx = this.pos.x + mx * dt;
    if (walkable(nx, this.pos.z) && walkable(nx + Math.sign(mx) * 0.6, this.pos.z)) this.pos.x = nx;
    const nz = this.pos.z + mz * dt;
    if (walkable(this.pos.x, nz) && walkable(this.pos.x, nz + Math.sign(mz) * 0.6)) this.pos.z = nz;
    for (const o of others) {
      if (o === this) continue;
      const ox = this.pos.x - o.pos.x;
      const oz = this.pos.z - o.pos.z;
      const od = Math.hypot(ox, oz);
      if (od < 1.8 && od > 1e-3) {
        this.pos.x += (ox / od) * (1.8 - od) * 0.5;
        this.pos.z += (oz / od) * (1.8 - od) * 0.5;
      }
    }
    this.pos.y = height(this.pos.x, this.pos.z);
    if (turnTo !== null) {
      let a = turnTo - this.face;
      a = Math.atan2(Math.sin(a), Math.cos(a));
      this.face += a * (1 - Math.exp(-dt * 5));
    }
    this.walk += Math.hypot(mx, mz) * dt * 3.2;
    this.pose(t, Math.hypot(mx, mz));
    return fire;
  }

  /**
   * A Clinker on a ledge in Ember Pass: stays put, turns to follow the jeep
   * and lobs a shell when its cooldown runs out (only while `inRange`).
   */
  turret(dt: number, target: { x: number; z: number }, t: number, inRange: boolean): 'wind' | 'fire' | null {
    let fire: 'wind' | 'fire' | null = null;
    this.stateT += dt;
    if (this.state === 'calm') this.state = 'move';
    if (this.state === 'move') {
      if (inRange) this.cooldown -= dt;
      if (this.cooldown <= 0) {
        this.state = 'wind';
        this.stateT = 0;
        fire = 'wind';
      }
    } else if (this.state === 'wind' && this.stateT > 0.7) {
      fire = 'fire';
      this.state = 'recoil';
      this.stateT = 0;
    } else if (this.state === 'recoil' && this.stateT > 0.35) {
      this.state = 'move';
      this.stateT = 0;
      this.cooldown = 1.8 + Math.random() * 1.4;
    }
    let a = Math.atan2(target.x - this.pos.x, target.z - this.pos.z) - this.face;
    a = Math.atan2(Math.sin(a), Math.cos(a));
    this.face += a * (1 - Math.exp(-dt * 4));
    this.pose(t, 0);
    return fire;
  }

  private pose(t: number, speed: number): void {
    const b = this.body;
    this.root.position.copy(this.pos);
    this.root.rotation.y = this.face;
    const calm = this.state === 'calm';
    // Stomping waddle.
    const step = Math.sin(this.walk);
    b.position.y = speed > 0.1 ? Math.abs(step) * 0.07 : 0;
    b.rotation.z = speed > 0.1 ? step * 0.06 : 0;
    b.position.z = 0;
    b.rotation.x = 0;
    let glow = 0.6;
    let brow = calm ? 0.05 : -0.42;
    if (this.state === 'wind') {
      const k = Math.min(1, this.stateT / 0.7);
      glow = 0.6 + k * 3.5;
      brow = -0.6;
      b.position.x = Math.sin(t * 60) * 0.025 * k; // shaking with effort
      b.rotation.x = -0.08 * k;
    } else {
      b.position.x = 0;
    }
    if (this.state === 'recoil') {
      const k = 1 - this.stateT / 0.35;
      b.position.z = -0.25 * k;
      b.rotation.x = 0.12 * k;
      glow = 2 * k;
    }
    if (calm) {
      glow = 0.15;
      b.position.y = -0.05;
      b.rotation.x = 0.1;
    }
    this.glow.emissiveIntensity = glow;
    this.grate.emissiveIntensity = calm ? 0.25 : 1.1 + Math.sin(t * 6 + this.phase) * 0.3 + glow * 0.2;
    this.ember.emissiveIntensity = calm ? 0.3 : 1.5;
    // Brows: inner ends down when cross, flat when calm.
    this.browL.rotation.z = brow;
    this.browR.rotation.z = -brow;
    this.browL.position.y = this.browR.position.y = calm ? 1.5 : 1.45;
    // The barrel tips up a little when aiming.
    this.barrel.rotation.x = this.state === 'wind' ? -0.35 : this.state === 'recoil' ? -0.5 : -0.1;
    if (!calm) {
      const s = 0.42 * (1 + Math.max(0, Math.sin(t * 7 + this.phase)) * 0.15);
      this.mark.scale.set(s, s, 1);
    }
  }
}

// ---- fireballs ------------------------------------------------------------

interface Ball {
  core: Mesh;
  halo: Mesh;
  ring: Mesh;
  pos: Vector3;
  vel: Vector3;
  t: number;
  T: number;
  live: boolean;
  /** Seconds since the splash, or -1 in flight. */
  boom: number;
}

const GRAVITY = 14;
const MAX_BALLS = 12;
const MAX_EMBERS = 180;

export interface WoodsHooks {
  /** Pip was hit; hearts left. */
  onHit(hearts: number): void;
  /** Pip ran out of hearts. */
  onDown(): void;
  /** Pip picked up the spark core. */
  onCore(): void;
  /** A sound worth playing, and where. */
  onSound?(kind: 'servo' | 'launch' | 'impact' | 'hurt', at: Vector3): void;
}

export class Woods {
  readonly group = new Group();
  readonly goons: Clinker[] = [];
  readonly core: Group;
  readonly corePos: Vector3;
  readonly veil: Mesh<PlaneGeometry, MeshStandardMaterial>;
  coreTaken = false;
  /** The shrine seal; the core can't be taken until the puzzles open it. */
  sealed = true;
  hearts = 3;
  readonly maxHearts = 3;
  hits = 0;
  shots = 0;
  private invuln = 0;
  private readonly balls: Ball[] = [];
  private readonly embers: InstancedMesh;
  private readonly emberLife = new Float32Array(MAX_EMBERS);
  private readonly emberPos: Vector3[] = [];
  private readonly emberVel: Vector3[] = [];
  private emberNext = 0;
  private readonly d = new Object3D();
  private readonly tmp = new Vector3();

  constructor(
    colliders: Colliders,
    private readonly player: Player,
    private readonly hooks: WoodsHooks,
  ) {
    // The arch back to Beacon Island, at the south edge of the bowl.
    const G = WOOD.gate;
    const gy = height(G.x, G.z);
    for (const s of [-1.1, 1.1]) {
      const pillar = part(new BoxGeometry(0.55, 2.8, 0.55), STONE);
      pillar.position.set(G.x + s, gy + 1.4, G.z);
      const moss = part(new BoxGeometry(0.6, 0.5, 0.6), MOSS);
      moss.position.set(G.x + s, gy + 0.25, G.z);
      this.group.add(pillar, moss);
      colliders.add({ x: G.x + s, z: G.z, r: 0.4 });
    }
    const lintel = part(new BoxGeometry(3.0, 0.45, 0.6), STONE);
    lintel.position.set(G.x, gy + 3.0, G.z);
    const lintelMoss = part(new BoxGeometry(1.4, 0.14, 0.64), MOSS);
    lintelMoss.position.set(G.x - 0.5, gy + 3.25, G.z);
    this.group.add(lintel, lintelMoss);
    this.veil = new Mesh(
      new PlaneGeometry(1.7, 2.75),
      new MeshStandardMaterial({ color: 0x9fe3b0, emissive: 0x7fdc9a, emissiveIntensity: 1.1, transparent: true, opacity: 0.42, side: DoubleSide, depthWrite: false }),
    );
    this.veil.position.set(G.x, gy + 1.38, G.z);
    this.group.add(this.veil);

    // The shrine: a ring of mossy stones round a pedestal, open to the path.
    const S = WOOD.shrine;
    const sy = height(S.x, S.z);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + Math.PI / 2 + Math.PI / 7;
      const x = S.x + Math.cos(a) * 3.3;
      const z = S.z + Math.sin(a) * 3.3;
      const h = 1.2 + ((i * 37) % 5) * 0.25;
      const y = height(x, z);
      const st = part(new BoxGeometry(0.6, h, 0.5), i % 2 ? STONE : STONE_DARK);
      st.position.set(x, y + h / 2 - 0.1, z);
      st.rotation.y = -a;
      st.rotation.z = ((i % 3) - 1) * 0.06;
      const top = part(new BoxGeometry(0.66, 0.16, 0.56), MOSS);
      top.position.set(x, y + h - 0.05, z);
      top.rotation.copy(st.rotation);
      this.group.add(st, top);
      colliders.add({ x, z, r: 0.45 });
    }
    const ped = part(new CylinderGeometry(0.55, 0.7, 0.8, 8), STONE);
    ped.position.set(S.x, sy + 0.4, S.z);
    const pedTop = part(new CylinderGeometry(0.62, 0.62, 0.14, 8), STONE_DARK);
    pedTop.position.set(S.x, sy + 0.86, S.z);
    this.group.add(ped, pedTop);
    colliders.add({ x: S.x, z: S.z, r: 0.6 });
    this.core = makeItem('core');
    this.core.position.set(S.x, sy + 0.9, S.z);
    this.corePos = this.core.position;
    this.group.add(this.core);

    // Three Clinkers.
    const tints = [0x5d5a66, 0x6a5e58, 0x566168];
    WOOD.goons.forEach((g, i) => {
      const c = new Clinker(g, tints[i]!);
      c.face = Math.PI * (i % 2 ? 0.5 : -0.5);
      this.goons.push(c);
      this.group.add(c.root);
    });

    // Fireballs.
    const coreMat = new MeshBasicMaterial({ color: 0xffe3a0 });
    const haloMat = new MeshBasicMaterial({ color: 0xff7a2a, transparent: true, opacity: 0.55, blending: AdditiveBlending, depthWrite: false });
    const ringMat = new MeshBasicMaterial({ color: 0xff4a30, transparent: true, opacity: 0.7, depthWrite: false, side: DoubleSide });
    const coreGeo = new IcosahedronGeometry(0.22, 1);
    const haloGeo = new IcosahedronGeometry(0.4, 1);
    const ringGeo = new RingGeometry(0.85, 1.05, 28);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_BALLS; i++) {
      const core = new Mesh(coreGeo, coreMat);
      const halo = new Mesh(haloGeo, haloMat.clone());
      const ring = new Mesh(ringGeo, ringMat.clone());
      core.visible = halo.visible = ring.visible = false;
      ring.renderOrder = 2;
      this.group.add(core, halo, ring);
      this.balls.push({ core, halo, ring, pos: new Vector3(), vel: new Vector3(), t: 0, T: 1, live: false, boom: -1 });
    }
    this.embers = new InstancedMesh(new OctahedronGeometry(0.07, 0), new MeshBasicMaterial({ color: 0xffa040 }), MAX_EMBERS);
    this.embers.frustumCulled = false;
    this.embers.count = 0;
    for (let i = 0; i < MAX_EMBERS; i++) {
      this.emberPos.push(new Vector3());
      this.emberVel.push(new Vector3());
    }
    this.group.add(this.embers);
  }

  /** True while the Clinkers are still cross. */
  get angry(): boolean {
    return !this.coreTaken;
  }

  get flying(): number {
    return this.balls.filter(b => b.live).length;
  }

  /** Back at the arch with full hearts and no fire in the air. */
  reset(): void {
    this.hearts = this.maxHearts;
    this.invuln = 0;
    this.player.bot.root.visible = true;
    for (const b of this.balls) this.kill(b);
    for (const g of this.goons) {
      g.pos.set(g.home.x, height(g.home.x, g.home.z), g.home.z);
      if (g.state !== 'calm') g.state = 'move';
      g.cooldown = 1.5 + Math.random();
    }
  }

  /** The "goons" job. */
  updateGoons(dt: number, t: number, active: boolean): void {
    const p = this.player.pos;
    for (const g of this.goons) {
      const act = g.think(dt, p, t, this.angry, active, this.goons);
      if (act === 'fire') this.fire(g);
      else if (act === 'wind') this.hooks.onSound?.('servo', g.pos);
      // Pip can't walk through a Clinker.
      const dx = p.x - g.pos.x;
      const dz = p.z - g.pos.z;
      const d = Math.hypot(dx, dz);
      const min = g.radius + 0.4;
      if (d < min && d > 1e-3) {
        p.x = g.pos.x + (dx / d) * min;
        p.z = g.pos.z + (dz / d) * min;
      }
    }
    // The core, sitting on its pedestal.
    if (!this.coreTaken) {
      this.core.rotation.y = t * 1.4;
      this.core.children.forEach(c => (c.position.y = (c.userData.y ??= c.position.y) + Math.sin(t * 2.4) * 0.08));
      if (!this.sealed && Math.hypot(this.corePos.x - p.x, this.corePos.z - p.z) < 1.5 && Math.abs(this.corePos.y - p.y) < 2.2) {
        this.coreTaken = true;
        this.core.visible = false;
        for (const b of this.balls) if (b.live && b.boom < 0) this.splash(b, false);
        this.hooks.onCore();
      }
    }
    this.veil.material.opacity = 0.32 + Math.sin(t * 2.2) * 0.1;
  }

  private fire(g: Clinker): void {
    const b = this.balls.find(x => !x.live);
    if (!b) return;
    g.muzzle.updateWorldMatrix(true, false);
    g.muzzle.getWorldPosition(b.pos);
    const p = this.player.pos;
    const dist = Math.hypot(p.x - b.pos.x, p.z - b.pos.z);
    const T = Math.min(1.4, Math.max(0.7, dist / 9));
    // Aim a little ahead of where Pip is walking, not all the way.
    const lead = 0.55 * T;
    const tx = p.x + this.player.vel.x * lead;
    const tz = p.z + this.player.vel.z * lead;
    const ty = height(tx, tz);
    b.vel.set((tx - b.pos.x) / T, (ty - b.pos.y) / T + 0.5 * GRAVITY * T, (tz - b.pos.z) / T);
    b.t = 0;
    b.T = T;
    b.live = true;
    b.boom = -1;
    b.core.visible = b.halo.visible = b.ring.visible = true;
    b.core.scale.setScalar(1);
    b.halo.scale.setScalar(1);
    b.ring.position.set(tx, ty + 0.06, tz);
    this.shots++;
    this.hooks.onSound?.('launch', b.pos);
    for (let i = 0; i < 8; i++) this.ember(b.pos, 2.5);
  }

  /** The "fireballs" job: flight, splash and hits. */
  updateBalls(dt: number, t: number): void {
    const p = this.player.pos;
    this.invuln = Math.max(0, this.invuln - dt);
    this.player.bot.root.visible = this.invuln <= 0 || Math.floor(this.invuln * 12) % 2 === 0;
    for (const b of this.balls) {
      if (!b.live) continue;
      const ringMat = b.ring.material as MeshBasicMaterial;
      if (b.boom >= 0) {
        b.boom += dt;
        const k = b.boom / 0.45;
        b.halo.scale.setScalar(1 + k * 4.5);
        (b.halo.material as MeshBasicMaterial).opacity = 0.6 * (1 - k);
        b.core.scale.setScalar(Math.max(0.01, 1.4 - k * 1.4));
        ringMat.opacity = 0.5 * (1 - k);
        if (k >= 1) this.kill(b);
        continue;
      }
      b.t += dt;
      b.vel.y -= GRAVITY * dt;
      b.pos.addScaledVector(b.vel, dt);
      b.core.position.copy(b.pos);
      b.halo.position.copy(b.pos);
      const flick = 1 + Math.sin(t * 40 + b.T * 9) * 0.12;
      b.halo.scale.setScalar(flick);
      (b.halo.material as MeshBasicMaterial).opacity = 0.55;
      // The target ring tightens as the ball comes down.
      const k = Math.min(1, b.t / b.T);
      b.ring.scale.setScalar(1.25 - k * 0.35);
      ringMat.opacity = 0.35 + k * 0.5 + Math.sin(t * 18) * 0.1;
      if (Math.random() < dt * 40) this.ember(b.pos, 0.8);
      // A direct hit in the air.
      this.tmp.set(p.x, p.y + 0.55, p.z);
      if (this.tmp.distanceTo(b.pos) < 0.65) {
        this.splash(b, true);
        continue;
      }
      if (b.pos.y <= height(b.pos.x, b.pos.z) + 0.05 || b.t > b.T + 0.6) this.splash(b, true);
    }
  }

  /** The "embers" job: the hot bits that trail and burst. Pure decoration. */
  updateEmbers(dt: number): void {
    let n = 0;
    for (let i = 0; i < MAX_EMBERS; i++) {
      if (this.emberLife[i]! <= 0) continue;
      this.emberLife[i]! -= dt;
      const v = this.emberVel[i]!;
      v.y += 2.2 * dt; // hot bits float up
      v.multiplyScalar(1 - dt * 2.2);
      this.emberPos[i]!.addScaledVector(v, dt);
      this.d.position.copy(this.emberPos[i]!);
      this.d.scale.setScalar(Math.max(0, this.emberLife[i]! / 0.7));
      this.d.rotation.set(i, i * 2, 0);
      this.d.updateMatrix();
      this.embers.setMatrixAt(n++, this.d.matrix);
    }
    this.embers.count = n;
    this.embers.instanceMatrix.needsUpdate = true;
  }

  private splash(b: Ball, hurt: boolean): void {
    b.boom = 0;
    for (let i = 0; i < 14; i++) this.ember(b.pos, 4);
    this.hooks.onSound?.('impact', b.pos);
    if (!hurt || this.invuln > 0 || this.hearts <= 0) return;
    const p = this.player.pos;
    const dx = p.x - b.pos.x;
    const dz = p.z - b.pos.z;
    const d = Math.hypot(dx, dz);
    const lift = p.y - height(p.x, p.z);
    // A hop over the splash clears it.
    if (d > 1.25 || lift > 0.75) return;
    this.hit(dx, dz, d);
  }

  private hit(dx: number, dz: number, d: number): void {
    this.hearts--;
    this.hits++;
    this.invuln = 1.3;
    const ux = d > 0.05 ? dx / d : -Math.sin(this.player.face);
    const uz = d > 0.05 ? dz / d : -Math.cos(this.player.face);
    this.player.push(ux * 7, uz * 7, 4.5);
    this.hooks.onSound?.('hurt', this.player.pos);
    if (this.hearts <= 0) this.hooks.onDown();
    else this.hooks.onHit(this.hearts);
  }

  private kill(b: Ball): void {
    b.live = false;
    b.core.visible = b.halo.visible = b.ring.visible = false;
  }

  private ember(at: Vector3, speed: number): void {
    const i = this.emberNext;
    this.emberNext = (i + 1) % MAX_EMBERS;
    this.emberLife[i] = 0.4 + Math.random() * 0.4;
    this.emberPos[i]!.copy(at);
    this.emberVel[i]!.set((Math.random() - 0.5) * speed, Math.random() * speed * 0.8, (Math.random() - 0.5) * speed);
  }
}
