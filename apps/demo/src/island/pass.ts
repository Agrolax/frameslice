/**
 * Ember Pass, the driving trial. Pip takes Tock's jeep down a canyon road to
 * the old depot: across a whole bridge, along a ledge with a drop on one
 * side, and over a broken bridge that has to be jumped off a ramp. Cannon
 * Clinkers on the canyon walls lob shells at where the jeep is going.
 *
 * The jeep is the main app's (scene/vehicle.ts and scene/jeep.ts, used as
 * they are, not changed): its driving model, sprung wheels, real jumps and
 * self-righting. This file only adds the road's walls, the falls, the hits
 * and the checkpoints around it.
 *
 * Jobs: "jeep" (driving, walls, falls, checkpoints; mandatory), "cannons"
 * (aiming and firing), "shells" (flight, splash, hits) and "dust" (dust
 * from the wheels and sparks from the shells; decoration).
 */
import {
  AdditiveBlending,
  BoxGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  DodecahedronGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  RingGeometry,
  Vector3,
} from 'three/webgpu';
import type { JeepModel } from '../scene/jeep';
import type { World } from '../scene/terrain';
import { Vehicle, type DriveInput } from '../scene/vehicle';
import { makeBot } from './bots';
import { Clinker } from './woods';
import { height, inGap, PASS, PASS_X, ROAD, ROAD_HALF, ROAD_LENGTH, ROAD_S, roadLevel, roadNear, type RoadPoint } from './world';

const GRAVITY = 14;
const MAX_SHELLS = 10;
const MAX_PUFFS = 220;

const std = (color: number, rough = 0.8) => new MeshStandardMaterial({ color, roughness: rough });
const WOOD = std(0x8a5a36);
const WOOD_DARK = std(0x6b4329);
const ROPE = std(0xc9b48a);
const POST = std(0x5a4632);
const FLAG_A = std(0xf2ede4, 0.6);
const FLAG_B = std(0x2b2724, 0.6);
const TIN = std(0x9aa3a8, 0.5);
const ROOF = std(0xb8492f, 0.7);

const box = (w: number, h: number, d: number, m: MeshStandardMaterial) => {
  const x = new Mesh(new BoxGeometry(w, h, d), m);
  x.castShadow = true;
  x.receiveShadow = true;
  return x;
};

interface Shell {
  core: Mesh;
  halo: Mesh;
  ring: Mesh;
  pos: Vector3;
  vel: Vector3;
  t: number;
  T: number;
  live: boolean;
  boom: number;
}

export interface PassHooks {
  /** The jeep took a hit; hearts left. */
  onHit(hearts: number): void;
  /** Out of hearts, or off the road and falling: back to the last checkpoint. */
  onReset(why: 'hits' | 'fell'): void;
  /** Passed a checkpoint (1, 2, 3). */
  onCheckpoint(n: number): void;
  /** Reached the depot, after this many seconds. */
  onFinish(seconds: number): void;
  onSound?(kind: 'servo' | 'launch' | 'impact' | 'hurt' | 'land' | 'scrape', at: Vector3): void;
}

/** Where along the road the checkpoints are: after the first bridge, after the ledge, after the jump. */
const CHECKPOINTS = [
  roadNear(PASS.start.x, PASS.start.z).s,
  roadNear(PASS_X - 34, -18).s,
  roadNear(PASS_X + 32, -26).s,
  roadNear(PASS_X + 36, 9).s,
];

/**
 * The ground the jeep drives on, shaped like the main app's World: the
 * island's own height everywhere, and a "road" that is wherever the jeep is
 * being placed (placeOnRoad reads it once, when the jeep is put down).
 */
export class DriveWorld {
  spawnX = 0;
  height(x: number, z: number): number {
    return height(x, z);
  }
  roadX(): number {
    return this.spawnX;
  }
  roadSlope(): number {
    return 0;
  }
}

/** A jeep for the island: the main app's driving model on the island's ground. */
export function makeIslandVehicle(): { vehicle: Vehicle; ground: DriveWorld } {
  const ground = new DriveWorld();
  return { vehicle: new Vehicle(ground as unknown as World), ground };
}

export class Pass {
  readonly group = new Group();
  readonly cannons: Clinker[] = [];
  /** Pip at the wheel. */
  readonly driver = makeBot('pip');
  hearts = 3;
  readonly maxHearts = 3;
  /** Furthest distance along the road, and the checkpoint reached. */
  progress = 0;
  checkpoint = 0;
  finished = false;
  /** Seconds since the start line; the best clear time. */
  clock = 0;
  best = Infinity;
  hits = 0;
  falls = 0;
  shots = 0;
  /** Set while the jeep is out here and driving. */
  active = false;
  private invuln = 0;
  private falling = -1;
  private wasAir = false;
  private scrapeT = 0;
  private readonly shells: Shell[] = [];
  private readonly puffs: InstancedMesh;
  private readonly puffLife = new Float32Array(MAX_PUFFS);
  private readonly puffMax = new Float32Array(MAX_PUFFS);
  private readonly puffPos: Vector3[] = [];
  private readonly puffVel: Vector3[] = [];
  private puffNext = 0;
  private readonly d = new Object3D();
  private readonly r: RoadPoint = { d: 0, s: 0, x: 0, z: 0, tx: 0, tz: 1 };
  private readonly tmp = new Vector3();
  private readonly dustColor = new Color(0xc9a27a);
  private readonly sparkColor = new Color(0xffa040);

  constructor(
    readonly vehicle: Vehicle,
    private readonly ground: DriveWorld,
    readonly jeep: JeepModel,
    private readonly hooks: PassHooks,
  ) {
    this.group.name = 'Ember Pass';
    // The ramp's extra height, as the jeep's springs feel it.
    const R = PASS.ramp;
    vehicle.lift = (x, z) => {
      if (Math.abs(x - PASS.gap.x) > ROAD_HALF || z < R.z0 || z > R.z1) return 0;
      return (R.rise * (z - R.z0)) / (R.z1 - R.z0);
    };
    // Pip in the driver's seat (left), scaled to fit.
    this.driver.root.scale.setScalar(0.62);
    this.driver.root.position.set(-0.32, 0.12, -0.2);
    this.driver.mood = 'excited';

    this.buildBridges();
    this.buildFinish();

    // Cannon Clinkers up on the walls.
    const tints = [0x5d5a66, 0x6a5e58, 0x566168];
    PASS.bombards.forEach((b, i) => {
      const c = new Clinker(b, tints[i % 3]!);
      c.root.scale.setScalar(1.25);
      c.cooldown = 1 + i * 0.4;
      this.cannons.push(c);
      this.group.add(c.root);
    });

    // Shells.
    const coreMat = new MeshBasicMaterial({ color: 0xffe3a0 });
    const haloMat = new MeshBasicMaterial({ color: 0xff7a2a, transparent: true, opacity: 0.55, blending: AdditiveBlending, depthWrite: false });
    const ringMat = new MeshBasicMaterial({ color: 0xff4a30, transparent: true, opacity: 0.7, depthWrite: false, side: DoubleSide });
    const coreGeo = new IcosahedronGeometry(0.3, 1);
    const haloGeo = new IcosahedronGeometry(0.55, 1);
    const ringGeo = new RingGeometry(1.75, 2.05, 32);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_SHELLS; i++) {
      const core = new Mesh(coreGeo, coreMat);
      const halo = new Mesh(haloGeo, haloMat.clone());
      const ring = new Mesh(ringGeo, ringMat.clone());
      core.visible = halo.visible = ring.visible = false;
      ring.renderOrder = 2;
      this.group.add(core, halo, ring);
      this.shells.push({ core, halo, ring, pos: new Vector3(), vel: new Vector3(), t: 0, T: 1, live: false, boom: -1 });
    }
    // Dust and sparks: one instanced mesh, coloured per puff.
    this.puffs = new InstancedMesh(new DodecahedronGeometry(0.16, 0), new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false }), MAX_PUFFS);
    this.puffs.frustumCulled = false;
    this.puffs.count = 0;
    for (let i = 0; i < MAX_PUFFS; i++) {
      this.puffPos.push(new Vector3());
      this.puffVel.push(new Vector3());
      this.puffs.setColorAt(i, this.dustColor);
    }
    this.group.add(this.puffs);
  }

  get flying(): number {
    return this.shells.filter(s => s.live).length;
  }

  /** Speed in km/h, for the panel. */
  get kmh(): number {
    return Math.round(Math.abs(this.vehicle.speed) * 3.6);
  }

  /** A fresh run from the start line. */
  begin(): void {
    this.checkpoint = 0;
    this.progress = 0;
    this.finished = false;
    this.clock = 0;
    this.respawn();
  }

  /** Back to the last checkpoint with full hearts and nothing in the air. */
  respawn(): void {
    this.hearts = this.maxHearts;
    this.invuln = 1.2;
    this.falling = -1;
    for (const s of this.shells) this.kill(s);
    for (const c of this.cannons) c.cooldown = Math.max(c.cooldown, 2);
    this.placeAt(CHECKPOINTS[this.checkpoint]!);
  }

  /** Puts the jeep on the road at distance s, facing along it, at rest. */
  placeAt(s: number): void {
    let i = ROAD_S.findIndex(v => v >= s);
    if (i < 0) i = ROAD.length - 2;
    i = Math.min(i, ROAD.length - 2);
    const a = ROAD[i]!;
    const b = ROAD[i + 1]!;
    this.placeAtPoint(a.x, a.z, Math.atan2(b.x - a.x, b.z - a.z));
  }

  /** Puts the jeep at (x, z) facing `heading`, at rest on its springs. */
  placeAtPoint(x: number, z: number, heading: number): void {
    const v = this.vehicle;
    this.ground.spawnX = x;
    v.placeOnRoad(z);
    const half = heading / 2;
    v.quaternion = [0, Math.sin(half), 0, Math.cos(half)];
    v.heading = heading;
    v.speed = 0;
    v.update(0.05, { throttle: 0, steer: 0, brake: true });
    this.jeep.sync(v);
  }

  /** The "jeep" job: drive, keep to the road, fall, checkpoints, the finish. */
  drive(dt: number, input: DriveInput): void {
    const v = this.vehicle;
    this.invuln = Math.max(0, this.invuln - dt);
    if (!this.finished) this.clock += dt;
    v.update(dt, this.falling >= 0 || this.finished ? { throttle: 0, steer: 0, brake: true } : input);
    const r = roadNear(v.x, v.z, this.r);
    const level = roadLevel(v.x, v.z);
    // Canyon walls: push back onto the road and scrape off speed. Drops (the
    // ravine, the ledge) let the jeep go over.
    this.scrapeT -= dt;
    if (this.falling < 0 && r.d < 50 && r.d > ROAD_HALF + 0.15) {
      const below = level - height(v.x, v.z);
      if (below < 1.5 && !inGap(v.x, v.z)) {
        const k = (ROAD_HALF + 0.15) / r.d;
        v.x = r.x + (v.x - r.x) * k;
        v.z = r.z + (v.z - r.z) * k;
        v.speed *= 1 - Math.min(0.6, dt * 2.5);
        if (this.scrapeT <= 0 && Math.abs(v.speed) > 3) {
          this.scrapeT = 0.35;
          this.hooks.onSound?.('scrape', this.tmp.set(v.x, v.y, v.z));
          for (let i = 0; i < 4; i++) this.puff(this.tmp, 3, this.sparkColor, 0.35);
        }
      }
    }
    // Off the edge.
    if (this.falling < 0 && v.y < level - 3.2) {
      this.falling = 0;
      this.falls++;
    }
    if (this.falling >= 0) {
      this.falling += dt;
      if (this.falling > 1.3) {
        this.hooks.onReset('fell');
        this.respawn();
      }
    }
    // Progress and checkpoints, only while on the road.
    if (r.d < ROAD_HALF + 1 && this.falling < 0) {
      this.progress = Math.max(this.progress, Math.min(r.s, this.progress + 8));
      while (this.checkpoint + 1 < CHECKPOINTS.length && this.progress >= CHECKPOINTS[this.checkpoint + 1]!) {
        this.checkpoint++;
        this.hooks.onCheckpoint(this.checkpoint);
      }
      if (!this.finished && this.progress > ROAD_LENGTH - 5) {
        this.finished = true;
        this.best = Math.min(this.best, this.clock);
        this.hooks.onFinish(this.clock);
      }
    }
    // A thump on landing.
    if (this.wasAir && !v.airborne && v.airTime === 0) this.hooks.onSound?.('land', this.tmp.set(v.x, v.y, v.z));
    this.wasAir = v.airborne;
    this.jeep.sync(v);
    // Flicker after a hit.
    this.jeep.root.visible = this.invuln <= 0 || this.falling >= 0 || Math.floor(this.invuln * 12) % 2 === 0;
    // Dust behind the rear wheels.
    if (!v.airborne && Math.abs(v.speed) > 5 && Math.random() < dt * (8 + Math.abs(v.speed))) {
      const [wx, wz] = v.toWorld((Math.random() - 0.5) * 1.5, -1.1);
      this.puff(this.tmp.set(wx, height(wx, wz) + 0.15, wz), 0.8, this.dustColor, 0.9);
    }
  }

  /** The "cannons" job: turn to the jeep and lob shells where it is heading. */
  aim(dt: number, t: number): void {
    const v = this.vehicle;
    const live = this.active && !this.finished && this.falling < 0;
    for (const c of this.cannons) {
      const dist = Math.hypot(v.x - c.pos.x, v.z - c.pos.z);
      const act = c.turret(dt, v, t, live && dist < 30);
      if (act === 'wind') this.hooks.onSound?.('servo', c.pos);
      else if (act === 'fire') this.fire(c);
    }
  }

  private fire(c: Clinker): void {
    const s = this.shells.find(x => !x.live);
    if (!s) return;
    const v = this.vehicle;
    c.muzzle.updateWorldMatrix(true, false);
    c.muzzle.getWorldPosition(s.pos);
    const dist = Math.hypot(v.x - s.pos.x, v.z - s.pos.z);
    const T = Math.min(1.6, Math.max(0.9, dist / 14));
    // Aim where the jeep is going, a little short of perfect: change speed or line to dodge.
    const lead = 0.85 * T;
    const tx = v.x + v.forwardX * v.speed * lead;
    const tz = v.z + v.forwardZ * v.speed * lead;
    const ty = Math.max(height(tx, tz), roadLevel(tx, tz) - 1);
    s.vel.set((tx - s.pos.x) / T, (ty - s.pos.y) / T + 0.5 * GRAVITY * T, (tz - s.pos.z) / T);
    s.t = 0;
    s.T = T;
    s.live = true;
    s.boom = -1;
    s.core.visible = s.halo.visible = s.ring.visible = true;
    s.core.scale.setScalar(1);
    s.halo.scale.setScalar(1);
    s.ring.position.set(tx, ty + 0.08, tz);
    this.shots++;
    this.hooks.onSound?.('launch', s.pos);
    for (let i = 0; i < 6; i++) this.puff(s.pos, 2.5, this.sparkColor, 0.5);
  }

  /** The "shells" job: flight, splash and hits on the jeep. */
  updateShells(dt: number, t: number): void {
    const v = this.vehicle;
    for (const s of this.shells) {
      if (!s.live) continue;
      const ringMat = s.ring.material as MeshBasicMaterial;
      if (s.boom >= 0) {
        s.boom += dt;
        const k = s.boom / 0.5;
        s.halo.scale.setScalar(1 + k * 5);
        (s.halo.material as MeshBasicMaterial).opacity = 0.6 * (1 - k);
        s.core.scale.setScalar(Math.max(0.01, 1.4 - k * 1.4));
        ringMat.opacity = 0.5 * (1 - k);
        if (k >= 1) this.kill(s);
        continue;
      }
      s.t += dt;
      s.vel.y -= GRAVITY * dt;
      s.pos.addScaledVector(s.vel, dt);
      s.core.position.copy(s.pos);
      s.halo.position.copy(s.pos);
      s.halo.scale.setScalar(1 + Math.sin(t * 40 + s.T * 9) * 0.12);
      (s.halo.material as MeshBasicMaterial).opacity = 0.55;
      const k = Math.min(1, s.t / s.T);
      s.ring.scale.setScalar(1.2 - k * 0.3);
      ringMat.opacity = 0.35 + k * 0.5 + Math.sin(t * 18) * 0.1;
      if (Math.random() < dt * 30) this.puff(s.pos, 0.8, this.sparkColor, 0.45);
      this.tmp.set(v.x, v.y + 0.3, v.z);
      if (this.tmp.distanceTo(s.pos) < 1.5) {
        this.splash(s);
        continue;
      }
      if (s.pos.y <= height(s.pos.x, s.pos.z) + 0.05 || s.t > s.T + 0.8) this.splash(s);
    }
  }

  private splash(s: Shell): void {
    s.boom = 0;
    for (let i = 0; i < 16; i++) this.puff(s.pos, 5, this.sparkColor, 0.6);
    this.hooks.onSound?.('impact', s.pos);
    const v = this.vehicle;
    if (this.invuln > 0 || this.falling >= 0 || this.finished || !this.active) return;
    const dx = v.x - s.pos.x;
    const dz = v.z - s.pos.z;
    if (Math.hypot(dx, dz) > 2.1 || v.y - s.pos.y > 2.2) return;
    this.hits++;
    this.hearts--;
    this.invuln = 1.5;
    v.speed *= 0.35;
    // Knocked up and over a little; the jeep rights itself.
    const side = dx * Math.cos(v.heading) - dz * Math.sin(v.heading) >= 0 ? 1 : -1;
    v.tip(0.35 * side, 0.45);
    this.hooks.onSound?.('hurt', this.tmp.set(v.x, v.y, v.z));
    if (this.hearts <= 0) {
      this.hooks.onReset('hits');
      this.respawn();
    } else this.hooks.onHit(this.hearts);
  }

  private kill(s: Shell): void {
    s.live = false;
    s.core.visible = s.halo.visible = s.ring.visible = false;
  }

  /** The "dust" job: moves the puffs. Decoration, first to go when the frame is full. */
  updatePuffs(dt: number): void {
    let n = 0;
    for (let i = 0; i < MAX_PUFFS; i++) {
      if (this.puffLife[i]! <= 0) continue;
      this.puffLife[i]! -= dt;
      const v = this.puffVel[i]!;
      v.y += 1.2 * dt;
      v.multiplyScalar(1 - dt * 2.4);
      this.puffPos[i]!.addScaledVector(v, dt);
      const k = Math.max(0, this.puffLife[i]! / this.puffMax[i]!);
      this.d.position.copy(this.puffPos[i]!);
      this.d.scale.setScalar(0.4 + (1 - k) * 1.6 * k + k * 0.6);
      this.d.rotation.set(i, i * 2, 0);
      this.d.updateMatrix();
      this.puffs.setMatrixAt(n, this.d.matrix);
      if (this.puffs.instanceColor) this.puffs.setColorAt(n, this.puffColors[i]!);
      n++;
    }
    this.puffs.count = n;
    this.puffs.instanceMatrix.needsUpdate = true;
    if (this.puffs.instanceColor) this.puffs.instanceColor.needsUpdate = true;
  }

  private readonly puffColors: Color[] = Array.from({ length: MAX_PUFFS }, () => new Color());

  private puff(at: Vector3, speed: number, color: Color, life: number): void {
    const i = this.puffNext;
    this.puffNext = (i + 1) % MAX_PUFFS;
    this.puffLife[i] = this.puffMax[i] = life * (0.7 + Math.random() * 0.6);
    this.puffPos[i]!.copy(at);
    this.puffVel[i]!.set((Math.random() - 0.5) * speed, Math.random() * speed * 0.7, (Math.random() - 0.5) * speed);
    this.puffColors[i]!.copy(color);
  }

  // ---- the course's own buildings --------------------------------------------

  /** Plank decks over the ravine: whole at the first crossing, broken at the second, with the ramp. */
  private buildBridges(): void {
    const deck = (x: number, z0: number, z1: number, broken: boolean) => {
      const g = new Group();
      const dir = Math.sign(z1 - z0);
      for (let z = z0; dir * (z1 - z) >= 0; z += dir * 0.62) {
        if (broken && inGap(x, z)) continue;
        const y = roadLevel(x, z);
        const p = box(ROAD_HALF * 2 + 0.5, 0.16, 0.52, (Math.round(z * 3) & 1) === 0 ? WOOD : WOOD_DARK);
        p.position.set(x + Math.sin(z * 7.1) * 0.06, y - 0.06, z);
        p.rotation.y = Math.sin(z * 3.3) * 0.03;
        g.add(p);
      }
      // Rails: posts and a rope either side, broken off over the gap.
      for (const side of [-1, 1]) {
        let run: number[] = [];
        const flush = () => {
          if (run.length > 1) {
            const a = run[0]!;
            const b = run[run.length - 1]!;
            const y = (roadLevel(x, a) + roadLevel(x, b)) / 2 + 0.85;
            const rope = box(0.06, 0.06, Math.abs(b - a), ROPE);
            rope.position.set(x + side * (ROAD_HALF + 0.15), y, (a + b) / 2);
            g.add(rope);
          }
          run = [];
        };
        for (let z = z0; dir * (z1 - z) >= 0; z += dir * 2.2) {
          if (broken && inGap(x, z)) {
            flush();
            continue;
          }
          const post = box(0.16, 1.1, 0.16, POST);
          post.position.set(x + side * (ROAD_HALF + 0.15), roadLevel(x, z) + 0.4, z);
          g.add(post);
          run.push(z);
        }
        flush();
      }
      this.group.add(g);
    };
    deck(PASS.start.x - 34, -2, -15, false);
    deck(PASS.gap.x, -6.4, 6.4, true);
    // Splintered plank ends hanging into the gap.
    for (const [z, tilt] of [
      [-PASS.gap.half + 0.1, 0.5],
      [PASS.gap.half - 0.1, -0.6],
    ] as const) {
      const p = box(1.4, 0.14, 1.0, WOOD_DARK);
      p.position.set(PASS.gap.x + 1.2, roadLevel(PASS.gap.x, z) - 0.5, z);
      p.rotation.x = tilt;
      this.group.add(p);
    }
    // The ramp: a wedge of planks up to the gap's near edge.
    const R = PASS.ramp;
    const len = Math.abs(R.z1 - R.z0);
    const ang = Math.atan2(R.rise, len);
    const ramp = new Group();
    const slope = box(ROAD_HALF * 2 - 0.4, 0.14, Math.hypot(len, R.rise), WOOD);
    slope.rotation.x = -ang;
    slope.position.set(0, R.rise / 2, 0);
    ramp.add(slope);
    for (const f of [-0.45, 0, 0.45]) {
      const h = R.rise * (0.5 + f);
      const leg = box(ROAD_HALF * 2 - 0.6, h, 0.14, WOOD_DARK);
      leg.position.set(0, h / 2, f * len);
      ramp.add(leg);
    }
    const midZ = (R.z0 + R.z1) / 2;
    ramp.position.set(PASS.gap.x, roadLevel(PASS.gap.x, midZ) - 0.02, midZ);
    this.group.add(ramp);
  }

  /** The finish: a chequered banner over the road and the old depot shed. */
  private buildFinish(): void {
    const e = ROAD[ROAD.length - 6]!;
    const f = ROAD[ROAD.length - 5]!;
    const head = Math.atan2(f.x - e.x, f.z - e.z);
    const g = new Group();
    const y = roadLevel(e.x, e.z);
    for (const side of [-1, 1]) {
      const post = box(0.3, 4.2, 0.3, POST);
      post.position.set(side * (ROAD_HALF + 0.6), 2.1, 0);
      g.add(post);
    }
    for (let i = 0; i < 10; i++)
      for (let j = 0; j < 2; j++) {
        const sq = box(0.74, 0.42, 0.06, (i + j) % 2 ? FLAG_A : FLAG_B);
        sq.position.set(-3.33 + i * 0.74, 3.55 + j * 0.42, 0);
        g.add(sq);
      }
    g.position.set(e.x, y, e.z);
    g.rotation.y = head;
    this.group.add(g);
    // The depot: a little tin shed past the line.
    const d = ROAD[ROAD.length - 1]!;
    const shed = new Group();
    const walls = box(4.4, 2.6, 3.4, TIN);
    walls.position.y = 1.3;
    const roof = box(5, 0.2, 4, ROOF);
    roof.position.y = 2.75;
    roof.rotation.z = 0.08;
    const door = box(1.6, 2, 0.08, WOOD_DARK);
    door.position.set(0, 1, 1.72);
    shed.add(walls, roof, door);
    const sx = d.x + 6;
    const sz = d.z + 4;
    shed.position.set(sx, height(sx, sz) - 0.1, sz);
    shed.rotation.y = head + Math.PI;
    this.group.add(shed);
    // Barrels by the line.
    for (let i = 0; i < 3; i++) {
      const b = new Mesh(new CylinderGeometry(0.4, 0.4, 0.95, 10), i === 1 ? ROOF : TIN);
      b.castShadow = true;
      const bx = d.x - 4 + i * 0.85;
      const bz = d.z + 3.5;
      b.position.set(bx, height(bx, bz) + 0.47, bz);
      this.group.add(b);
    }
  }
}
