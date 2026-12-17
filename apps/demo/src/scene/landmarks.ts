/**
 * The "landmarks" job's world: wind turbines, lighthouses, jump ramps, speed
 * camera gantries and tunnels (ours, nothing alive). The job does three things,
 * all real CPU work with visible results:
 *
 *   1. Builds landmarks on new ground chunks (planLandmarks in kit.ts), into the
 *      kit's instance pools. A ramp only lifts the jeep once its chunk is built.
 *   2. Turns the lighthouse beams at night. Starved, the beams stop where they are.
 *   3. Reads the jeep's speed as it passes under a gantry, and flashes when it is
 *      over the limit. Starved while the jeep is under the gantry, it misses it.
 */
import {
  AdditiveBlending,
  ConeGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  SphereGeometry,
  Vector3,
  type Node,
} from "three/webgpu";
import { float, positionLocal, uniform, vec3 } from "three/tsl";
import type { Chunk } from "./chunks";
import { CHUNK_SIZE } from "./chunks";
import { LANTERN_Y, SPEEDCAM_LENS, planLandmarks, type Kit } from "./kit";
import { SPEED_LIMIT_KMH, kmh, rampIndex } from "./road";
import type { World } from "./terrain";

/** How many lighthouses can have beams at once (the nearest ones). */
const BEAMS = 3;
const BEAM_LENGTH = 70;
/** Turns per second of a lighthouse light. */
const BEAM_SPEED = 0.16;

export interface SpeedReading {
  kmh: number;
  over: boolean;
  /** Seconds on the scene clock when it was read. */
  at: number;
}

interface Owned {
  slots: [{ release(slot: number): void }, number][];
  lighthouses: Vector3[];
  ramps: number[];
  cameras: { z: number; lens: Vector3 }[];
}

export class Landmarks {
  /** Ramp slot indices whose ramp stands in the world. */
  readonly liveRamps = new Set<number>();
  /** Built landmarks, for the inspector. */
  built = 0;
  /** The last speed camera reading, if any. */
  reading: SpeedReading | null = null;
  /** Cameras the jeep passed under while the job did not run. */
  missed = 0;
  /** 0..1, the flash of the camera that just fired; fades every frame. */
  flash = 0;
  private readonly owned = new Map<string, Owned>();
  private readonly beams: Group[] = [];
  private readonly beamMaterial: MeshBasicNodeMaterial;
  private readonly beamGeometry: ConeGeometry;
  private readonly flashMesh: Mesh;
  private readonly flashMaterial: MeshBasicNodeMaterial;
  private readonly flashLevel = uniform(0);
  private angle = 0;
  /** Cameras already read on this pass (by z), so one pass gives one reading. */
  private readonly read = new Set<number>();
  private lastZ = Number.NaN;

  constructor(
    private readonly world: World,
    private readonly kit: Kit,
    group: Group,
    night: Node<"float">,
  ) {
    // A beam: an open cone from the lantern outwards along +x, fading with distance.
    const g = new ConeGeometry(5, BEAM_LENGTH, 18, 1, true);
    g.translate(0, -BEAM_LENGTH / 2, 0);
    g.rotateZ(Math.PI / 2);
    this.beamGeometry = g;
    const m = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      side: DoubleSide,
    });
    const fade = float(1).sub(positionLocal.x.div(BEAM_LENGTH)).clamp(0, 1);
    m.colorNode = vec3(1, 0.88, 0.6) as unknown as Node<"vec3">;
    m.opacityNode = fade
      .mul(fade)
      .mul(night.sub(0.25).mul(1.33).clamp(0, 1))
      .mul(0.22) as unknown as Node<"float">;
    m.fog = true;
    this.beamMaterial = m;
    for (let i = 0; i < BEAMS; i++) {
      const b = new Group();
      for (const turn of [0, Math.PI]) {
        const cone = new Mesh(g, m);
        cone.rotation.y = turn;
        cone.rotation.z = -0.03;
        cone.frustumCulled = false;
        cone.renderOrder = 2;
        b.add(cone);
      }
      b.visible = false;
      group.add(b);
      this.beams.push(b);
    }
    const fm = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    fm.colorNode = vec3(0.9, 0.95, 1) as unknown as Node<"vec3">;
    fm.opacityNode = this.flashLevel as unknown as Node<"float">;
    this.flashMaterial = fm;
    this.flashMesh = new Mesh(new SphereGeometry(0.9, 12, 8), fm);
    this.flashMesh.visible = false;
    this.flashMesh.frustumCulled = false;
    group.add(this.flashMesh);
  }

  /** Builds one chunk's landmarks into the kit's pools. */
  place(c: Chunk): void {
    if (c.landmarksPlaced) return;
    const w = this.world;
    const own: Owned = { slots: [], lighthouses: [], ramps: [], cameras: [] };
    for (const p of planLandmarks(w, c.cx, c.cz, CHUNK_SIZE)) {
      const pool = this.kit.pools[p.kind];
      const s = pool.alloc();
      if (s < 0) continue;
      const y = w.height(p.x, p.z);
      pool.set(s, p.x, y - p.sink * p.scale, p.z, p.scale, p.yaw, y);
      own.slots.push([pool, s]);
      this.built++;
      if (p.kind === "lighthouse")
        own.lighthouses.push(
          new Vector3(p.x, y - p.sink + LANTERN_Y * p.scale, p.z),
        );
      if (p.kind === "ramp") {
        own.ramps.push(rampIndex(p.z));
        this.liveRamps.add(rampIndex(p.z));
      }
      if (p.kind === "gantry") {
        // The lens, turned with the gantry (local +z along the road).
        const [lx, ly, lz] = SPEEDCAM_LENS;
        const cs = Math.cos(p.yaw);
        const sn = Math.sin(p.yaw);
        own.cameras.push({
          z: p.z,
          lens: new Vector3(
            p.x + lx * cs + lz * sn,
            y + ly,
            p.z + lz * cs - lx * sn,
          ),
        });
      }
    }
    this.owned.set(c.key, own);
    c.landmarksPlaced = true;
  }

  release(c: Chunk): void {
    const own = this.owned.get(c.key);
    if (!own) return;
    for (const [pool, slot] of own.slots) pool.release(slot);
    for (const r of own.ramps) this.liveRamps.delete(r);
    this.owned.delete(c.key);
  }

  /** Whether any built lighthouse is near enough to show a beam. */
  beamsWanted(x: number, z: number, night: number): boolean {
    if (night < 0.25) return false;
    for (const o of this.owned.values())
      for (const l of o.lighthouses)
        if (Math.hypot(l.x - x, l.z - z) < 260) return true;
    return false;
  }

  /** Whether a built gantry is close ahead of or behind the jeep. */
  cameraNear(z: number): boolean {
    for (const o of this.owned.values())
      for (const c of o.cameras) if (Math.abs(c.z - z) < 40) return true;
    return false;
  }

  /** The job's per-run work after placing: turn the beams, read the cameras. */
  update(
    dt: number,
    t: number,
    x: number,
    z: number,
    speed: number,
    night: number,
  ): void {
    // Beams: the nearest lighthouses, turning.
    this.angle = (this.angle + dt * BEAM_SPEED * Math.PI * 2) % (Math.PI * 2);
    const near: Vector3[] = [];
    if (night > 0.25)
      for (const o of this.owned.values()) near.push(...o.lighthouses);
    near.sort(
      (a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z),
    );
    for (let i = 0; i < BEAMS; i++) {
      const b = this.beams[i]!;
      const l = near[i];
      b.visible = !!l && Math.hypot(l.x - x, l.z - z) < 260;
      if (l) {
        b.position.copy(l);
        b.rotation.y = this.angle + i * 1.3;
      }
    }
    // Speed cameras: a reading when the jeep is under one (within a few metres).
    for (const o of this.owned.values()) {
      for (const c of o.cameras) {
        const d = z - c.z;
        if (Math.abs(d) < 4 && !this.read.has(c.z)) {
          this.read.add(c.z);
          const v = Math.abs(kmh(speed));
          const over = v > SPEED_LIMIT_KMH;
          this.reading = { kmh: v, over, at: t };
          if (over) {
            this.flash = 1;
            this.flashMesh.position.copy(c.lens);
          }
        } else if (
          !this.read.has(c.z) &&
          this.lastZ < c.z - 4 &&
          z > c.z + 4 &&
          z - this.lastZ < 80
        ) {
          // The jeep went right under it between two runs (the job was skipped): missed.
          this.read.add(c.z);
          this.missed++;
        }
        if (Math.abs(d) > 30) this.read.delete(c.z);
      }
    }
    this.lastZ = z;
  }

  /** Every frame (cheap): the flash fades. */
  fade(dt: number): void {
    this.flash = Math.max(0, this.flash - dt * 5);
    this.flashLevel.value = this.flash;
    this.flashMesh.visible = this.flash > 0.01;
    this.flashMesh.scale.setScalar(1 + (1 - this.flash) * 1.5);
  }

  dispose(): void {
    for (const b of this.beams) b.removeFromParent();
    this.beamGeometry.dispose();
    this.beamMaterial.dispose();
    this.flashMesh.removeFromParent();
    this.flashMesh.geometry.dispose();
    this.flashMaterial.dispose();
    this.owned.clear();
    this.liveRamps.clear();
  }
}
