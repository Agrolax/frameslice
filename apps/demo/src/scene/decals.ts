/**
 * The "decals" job: skid marks and mud marks left by the rear wheels, and the
 * mud that builds up on the jeep. All of it is CPU work done by the job: it
 * decides when a wheel is skidding (hard braking, sharp bends at speed, a
 * landing off a ramp) or rolling through mud (wet ground, lake edges), writes
 * the new strips into a ring buffer and uploads the changed part. Starved, the
 * wheels leave nothing behind and the jeep stays as clean as it was.
 */
import {
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  type Group,
  type Node,
} from "three/webgpu";
import {
  cos,
  float,
  instancedBufferAttribute,
  mix,
  positionLocal,
  renderGroup,
  sin,
  smoothstep,
  uniform,
  uv,
  vec3,
} from "three/tsl";

/** Strips kept at once; the oldest is overwritten. */
export const DECALS = 640;
/** Seconds a mark lasts before it has faded away. */
export const DECAL_LIFE = 45;
/** A wheel lays a new strip every this many metres. */
const STEP = 0.7;
const WIDTH = 0.34;

export type MarkKind = "skid" | "mud";

/** Why a wheel marks the ground this frame, if it does (pure, for tests). */
export function markKind(s: {
  lateral: number;
  braking: boolean;
  sinceLanding: number;
  speed: number;
  muddy: boolean;
}): MarkKind | null {
  const speed = Math.abs(s.speed);
  if (speed < 2) return null;
  if (s.muddy) return "mud";
  if (s.braking && speed > 7) return "skid";
  if (s.lateral > 5 && speed > 9) return "skid";
  if (s.sinceLanding < 0.3) return "skid";
  return null;
}

export class Decals {
  readonly mesh: Mesh;
  /** Strips laid so far. */
  laid = 0;
  /** Mud on the jeep, 0..1. */
  dirt = 0;
  private next = 0;
  private readonly at: InstancedBufferAttribute;
  private readonly info: InstancedBufferAttribute;
  private readonly material: MeshBasicNodeMaterial;
  readonly time = uniform(0).setGroup(renderGroup);
  private readonly last: ([number, number, number] | null)[] = [null, null];
  private dirtyFrom = Infinity;
  private dirtyTo = -1;

  constructor(group: Group) {
    // A flat strip along local z, 1 x 1, scaled per instance.
    const g = new PlaneGeometry(1, 1);
    g.rotateX(-Math.PI / 2);
    this.at = new InstancedBufferAttribute(new Float32Array(DECALS * 4), 4); // x, y, z, yaw
    // born, length, width, kind. Unused strips: born long ago and zero size (no area to fill).
    this.info = new InstancedBufferAttribute(new Float32Array(DECALS * 4), 4);
    for (let i = 0; i < DECALS; i++) this.info.setX(i, -1e6);
    this.at.setUsage(DynamicDrawUsage);
    this.info.setUsage(DynamicDrawUsage);
    const a = instancedBufferAttribute(
      this.at,
      "vec4",
    ) as unknown as Node<"vec4">;
    const inf = instancedBufferAttribute(
      this.info,
      "vec4",
    ) as unknown as Node<"vec4">;
    const m = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });
    m.polygonOffset = true;
    m.polygonOffsetFactor = -2;
    m.polygonOffsetUnits = -2;
    const lx = positionLocal.x.mul(inf.z);
    const lz = positionLocal.z.mul(inf.y.add(0.08));
    const c = cos(a.w);
    const s = sin(a.w);
    m.positionNode = vec3(
      lx.mul(c).add(lz.mul(s)).add(a.x),
      a.y.add(0.035),
      lz.mul(c).sub(lx.mul(s)).add(a.z),
    );
    const age = this.time.sub(inf.x).div(DECAL_LIFE).clamp(0, 1);
    const mud = inf.w;
    m.colorNode = mix(
      vec3(0.03, 0.028, 0.026),
      vec3(0.13, 0.075, 0.035),
      mud,
    ) as unknown as Node<"vec3">;
    // Soft along the edges, fading with age; mud is a little thicker.
    const edge = smoothstep(0.5, 0.3, uv().x.sub(0.5).abs());
    m.opacityNode = edge
      .mul(float(1).sub(age))
      .mul(mix(float(0.42), float(0.6), mud)) as unknown as Node<"float">;
    this.material = m;
    this.mesh = new Mesh(g, m);
    this.mesh.count = DECALS;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    group.add(this.mesh);
  }

  /**
   * One wheel's step: lays a strip from its last point when it has moved far
   * enough while marking, or forgets the last point when it stops marking.
   */
  wheel(
    i: number,
    x: number,
    y: number,
    z: number,
    kind: MarkKind | null,
    t: number,
  ): void {
    const last = this.last[i];
    if (!kind) {
      this.last[i] = null;
      return;
    }
    if (!last) {
      this.last[i] = [x, y, z];
      return;
    }
    const dx = x - last[0];
    const dz = z - last[2];
    const d = Math.hypot(dx, dz);
    if (d > 4) {
      // A jump in position (a teleport, a long skip): start a fresh line.
      this.last[i] = [x, y, z];
      return;
    }
    if (d < STEP) return;
    const k = this.next;
    this.next = (this.next + 1) % DECALS;
    this.at.setXYZW(
      k,
      (x + last[0]) / 2,
      (y + last[1]) / 2,
      (z + last[2]) / 2,
      Math.atan2(dx, dz),
    );
    this.info.setXYZW(k, t, d, WIDTH, kind === "mud" ? 1 : 0);
    this.dirtyFrom = Math.min(this.dirtyFrom, k);
    this.dirtyTo = Math.max(this.dirtyTo, k);
    this.laid++;
    this.last[i] = [x, y, z];
  }

  /** Mud on the jeep: builds up in mud, wears off slowly otherwise. */
  soil(muddy: boolean, speed: number, dt: number): void {
    if (muddy)
      this.dirt = Math.min(
        1,
        this.dirt + dt * 0.05 * Math.min(1, Math.abs(speed) / 8),
      );
    else this.dirt = Math.max(0, this.dirt - dt * 0.006);
  }

  /** Uploads the strips written since the last upload. */
  flush(): void {
    if (this.dirtyTo < 0) return;
    for (const attr of [this.at, this.info]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(
        this.dirtyFrom * 4,
        (this.dirtyTo - this.dirtyFrom + 1) * 4,
      );
      attr.needsUpdate = true;
    }
    this.dirtyFrom = Infinity;
    this.dirtyTo = -1;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
