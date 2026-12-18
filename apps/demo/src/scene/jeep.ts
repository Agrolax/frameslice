/**
 * The jeep's model. The wheels come from Md's own "Infinite Jeep World" game
 * (game_port/public/jeep.glb), converted by tools/jeep2bin.mjs into a small
 * texture-free file: every triangle got the colour its texture had at its
 * centre, so no image decoding is needed (which keeps it working in a Web
 * Worker and in Node). If the file cannot be loaded, plain cylinders stand in.
 * The body is built in code (jeepbody.ts).
 */
import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertNodeMaterial,
  Quaternion,
  Vector3,
} from "three/webgpu";
import {
  attribute,
  color,
  mix,
  positionLocal,
  positionWorld,
  renderGroup,
  sin,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from "three/tsl";
import type { Node } from "three/webgpu";
import type { Vehicle } from "./vehicle";
import { LIGHT, defaultMaterial, type ShadingContext } from "./foliage";
import {
  BODY_WIDEN,
  WHEEL,
  WHEEL_SCALE,
  coilover,
  jeepBody,
  mirroredGuard,
  suspensionArm,
  wheelGuard,
} from "./jeepbody";
import { SUSPENSION_REST, WHEELS, WHEEL_REST_Y } from "./vehicle";

/** Where each spring's top bolts to the body (model frame, above the hub). */
const COIL_TOP_Y = -0.22;
/** The coil sits just inside the wheel, between it and the body. */
const COIL_Z = 0.565 * BODY_WIDEN;
/** The lower arm's inner pivots on the chassis. */
const ARM_PIVOT = { y: -0.52, z: 0.4 * BODY_WIDEN };
/** Wheel order in the vehicle (FL, FR, RL, RR) and the part each one takes. */
const WHEEL_NAMES = ["Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR"];

const _m = new Matrix4();
const _q = new Quaternion();
const _p = new Vector3();
const _s = new Vector3();
const _d = new Vector3();
const _zAxis = new Vector3(0, 0, 1);

interface Part {
  name: string;
  t: [number, number, number];
  geo: BufferGeometry;
}

export function parseJeep(buf: ArrayBuffer): Part[] {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(
    dv.getUint8(0),
    dv.getUint8(1),
    dv.getUint8(2),
    dv.getUint8(3),
  );
  if (magic !== "JEEP") throw new Error("not a jeep file");
  const parts: Part[] = [];
  const count = dv.getUint32(4, true);
  let o = 8;
  for (let p = 0; p < count; p++) {
    const len = dv.getUint8(o);
    let name = "";
    for (let i = 0; i < len; i++)
      name += String.fromCharCode(dv.getUint8(o + 1 + i));
    o += 1 + len;
    const t: [number, number, number] = [
      dv.getFloat32(o, true),
      dv.getFloat32(o + 4, true),
      dv.getFloat32(o + 8, true),
    ];
    const n = dv.getUint32(o + 12, true);
    o += 16;
    if (o % 4) o += 4 - (o % 4);
    const pos = new Float32Array(buf.slice(o, o + n * 12));
    o += n * 12;
    const nor8 = new Int8Array(buf.slice(o, o + n * 4));
    o += n * 4;
    const col8 = new Uint8Array(buf.slice(o, o + n * 4));
    o += n * 4;
    const nor = new Float32Array(n * 3);
    const col = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) {
        nor[i * 3 + c] = nor8[i * 4 + c]! / 127;
        const s = col8[i * 4 + c]! / 255;
        col[i * 4 + c] =
          s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      }
      col[i * 4 + 3] = col8[i * 4 + 3]! / 255;
    }
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(pos, 3));
    geo.setAttribute("normal", new BufferAttribute(nor, 3));
    geo.setAttribute("color", new BufferAttribute(col, 4));
    geo.computeBoundingSphere();
    parts.push({ name, t, geo });
  }
  return parts;
}

function fallbackParts(): Part[] {
  const wheel = () => {
    const g = new CylinderGeometry(0.31, 0.31, 0.22, 10)
      .rotateX(Math.PI / 2)
      .toNonIndexed();
    const n = g.getAttribute("position").count;
    g.setAttribute(
      "color",
      new BufferAttribute(new Float32Array(n * 4).fill(0.02), 4),
    );
    return g;
  };
  return [
    { name: "Wheel_FL", t: [0.836, -0.639, 0.646], geo: wheel() },
    { name: "Wheel_FR", t: [0.836, -0.639, -0.646], geo: wheel() },
    { name: "Wheel_RL", t: [-0.836, -0.639, 0.646], geo: wheel() },
    { name: "Wheel_RR", t: [-0.836, -0.639, -0.646], geo: wheel() },
  ];
}

export class JeepModel {
  readonly root = new Group();
  /** The model's own frame (nose along +x), turned to face +z. */
  private readonly body = new Group();
  /**
   * Each wheel turns in its holder (steering); the holder rides up and down
   * with the suspension and carries the wheel's guard.
   */
  private readonly wheels: {
    holder: Group;
    mesh: Mesh;
    front: boolean;
    /** The hub's place in the model frame at rest (x along the car, z across). */
    x: number;
    z: number;
  }[] = [];
  /** The four coil springs and the four lower arms, one draw each. */
  private readonly coils: InstancedMesh;
  private readonly arms: InstancedMesh;
  private readonly material: MeshLambertNodeMaterial;
  private readonly geos: BufferGeometry[] = [];
  readonly fromFile: boolean;
  /** Triangles in the whole car, for the cost check. */
  readonly triangles: number;
  /**
   * Undoes the colour of the day-cycle light on the jeep, so its paint keeps
   * its own hue at dusk and at night (the light still dims it). Set by
   * setLightTint(); 1,1,1 leaves the colours alone.
   */
  private readonly tint = uniform(new Vector3(1, 1, 1)).setGroup(renderGroup);
  /** Mud on the body, 0..1 (the "decals" job sets it). Only the paint's colour changes. */
  readonly dirt = uniform(0).setGroup(renderGroup);
  /** The jeep's height in the world, so the mud sits on the lower body. */
  private readonly base = uniform(0).setGroup(renderGroup);

  /**
   * `data` is jeep.bin: only Md's wheels are taken from it, the body is
   * built in code (jeepbody.ts). With `shading`, the car is lit like the
   * rest of the world (Bruno's shading); without it, by the scene's lights.
   */
  constructor(data: ArrayBuffer | null, shading?: ShadingContext) {
    let parts: Part[];
    let fromFile = false;
    try {
      parts = data ? parseJeep(data) : fallbackParts();
      fromFile = !!data;
    } catch (err) {
      console.warn("[frameslice] jeep model failed to load, using plain wheels", err);
      parts = fallbackParts();
    }
    this.fromFile = fromFile;
    const wheelParts = parts.filter((p) => p.name.startsWith("Wheel_"));
    for (const p of parts) if (!p.name.startsWith("Wheel_")) p.geo.dispose();

    const c = attribute<"vec4">("color", "vec4");
    // Mud: thickest at the wheels and sills, splashed up the sides in streaks.
    const streaks = sin(positionLocal.x.mul(9.1))
      .mul(sin(positionLocal.z.mul(6.3).add(positionLocal.y.mul(4.7))))
      .mul(0.35)
      .add(0.75);
    const low = smoothstep(1.15, 0.2, positionWorld.y.sub(this.base));
    const mud = low.mul(streaks).mul(this.dirt).mul(c.a.oneMinus()).clamp(0, 0.9);
    const paint = mix(c.rgb, vec3(0.11, 0.07, 0.035), mud).mul(this.tint);
    let m: MeshLambertNodeMaterial;
    if (shading) {
      // His shadows lean purple; on the car that turned the grey trim blue,
      // so its shadows keep most of their own colour.
      const shadowColor = mix(
        (shading.shadowColor ?? color(LIGHT.shadowColor)) as unknown as Node<"vec3">,
        vec3(0.4, 0.4, 0.45),
        0.6,
      ) as unknown as Node<"vec3">;
      m = defaultMaterial({ ...shading, shadowColor }, {
        colorNode: paint as unknown as Node<"vec3">,
        glowNode: c.a as unknown as Node<"float">,
        glowGain: 1.6,
        groundY: this.base.add(WHEEL.y - WHEEL.r) as unknown as Node<"float">,
      });
    } else {
      m = new MeshLambertNodeMaterial();
      m.colorNode = vec4(paint, 1);
      // Lamps glow.
      m.emissiveNode = c.rgb.mul(c.a).mul(1.5);
    }
    this.material = m;
    this.body.rotation.y = -Math.PI / 2;
    this.root.add(this.body);

    const add = (geo: BufferGeometry, parent: Group) => {
      const mesh = new Mesh(geo, m);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.geos.push(geo);
      parent.add(mesh);
      return mesh;
    };
    const spare = wheelParts[0]?.geo.clone() ?? null;
    add(jeepBody(spare), this.body);
    const guard = wheelGuard();
    const guardLeft = mirroredGuard();
    this.geos.push(guard, guardLeft);
    for (let i = 0; i < 4; i++) {
      const [vx, vz] = WHEELS[i]!;
      // Vehicle frame (x right, z forward) to model frame (x forward, z left).
      const x = vz;
      const z = -vx;
      const part =
        wheelParts.find((p) => p.name === WHEEL_NAMES[i]) ?? wheelParts[i % Math.max(1, wheelParts.length)];
      const holder = new Group();
      holder.position.set(x, WHEEL_REST_Y, z);
      holder.rotation.order = "YXZ";
      this.body.add(holder);
      const front = i < 2;
      if (part) {
        const mesh = add(part.geo, holder);
        // Md's wheel, scaled up to the new radius, a little wider too.
        mesh.scale.set(WHEEL_SCALE.radial, WHEEL_SCALE.radial, WHEEL_SCALE.width);
        mesh.rotation.order = "YXZ";
        const g = new Mesh(z >= 0 ? guard : guardLeft, m);
        g.castShadow = true;
        g.receiveShadow = true;
        holder.add(g);
        this.wheels.push({ holder, mesh, front, x, z });
      }
    }
    const coilGeo = coilover();
    const armGeo = suspensionArm();
    this.geos.push(coilGeo, armGeo);
    this.coils = new InstancedMesh(coilGeo, m, 4);
    this.arms = new InstancedMesh(armGeo, m, 4);
    for (const im of [this.coils, this.arms]) {
      im.castShadow = true;
      im.receiveShadow = true;
      im.frustumCulled = false;
      this.body.add(im);
    }
    this.placeSuspension([SUSPENSION_REST, SUSPENSION_REST, SUSPENSION_REST, SUSPENSION_REST]);
    let tris = 0;
    this.body.traverse((o) => {
      if (o instanceof Mesh) {
        const g = o.geometry;
        const n = g.index ? g.index.count : g.getAttribute("position").count;
        tris += (n / 3) * (o instanceof InstancedMesh ? o.count : 1);
      }
    });
    this.triangles = tris;
  }

  /**
   * Takes the combined colour of the lights that reach the jeep and scales
   * each channel of its paint so that colour cancels out: the jeep gets as
   * bright or dark as the light, but no pinker at dusk or bluer at night.
   */
  setLightTint(r: number, g: number, b: number): void {
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const k = (x: number) =>
      x > 1e-4 ? Math.min(2.5, Math.max(0.4, lum / x)) : 1;
    this.tint.value.set(k(r), k(g), k(b));
  }

  /** Copies the vehicle's pose onto the model. */
  sync(v: Vehicle): void {
    this.root.position.set(v.x, v.y, v.z);
    this.base.value = v.y;
    if (v.quaternion) {
      // The model's root frame is the vehicle's frame, so its turn copies straight over.
      this.root.quaternion.set(...v.quaternion);
    } else {
      this.root.rotation.set(0, 0, 0);
      this.root.rotation.order = "YXZ";
      this.root.rotation.y = v.heading;
      this.root.rotation.x = -v.pitch;
      this.root.rotation.z = -v.roll;
    }
    for (const w of this.wheels) {
      w.holder.rotation.y = w.front ? v.steerAngle : 0;
      w.mesh.rotation.z = -v.wheelSpin;
    }
    if (v.suspension) this.placeSuspension(v.suspension);
  }

  /**
   * Moves each wheel to its spring's length and stretches its coil and arm
   * to reach it, so the suspension visibly works over bumps and landings.
   */
  private placeSuspension(lengths: ArrayLike<number>): void {
    const mountY = WHEEL_REST_Y + SUSPENSION_REST;
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i]!;
      const hubY = mountY - (lengths[i] ?? SUSPENSION_REST);
      w.holder.position.y = hubY;
      const side = Math.sign(w.z) || 1;
      // Coil: straight up from the hub to its tower.
      _p.set(w.x, hubY, COIL_Z * side);
      _s.set(1, Math.max(0.05, COIL_TOP_Y - hubY), 1);
      _m.compose(_p, _q.identity(), _s);
      this.coils.setMatrixAt(i, _m);
      // Arm: from the chassis pivot out to the bottom of the hub.
      _p.set(w.x, ARM_PIVOT.y, ARM_PIVOT.z * side);
      _d.set(0, hubY - 0.06 - ARM_PIVOT.y, (Math.abs(w.z) - 0.06 - ARM_PIVOT.z) * side);
      const len = _d.length();
      _q.setFromUnitVectors(_zAxis, _d.normalize());
      _s.set(1, 1, len);
      _m.compose(_p, _q, _s);
      this.arms.setMatrixAt(i, _m);
    }
    this.coils.instanceMatrix.needsUpdate = true;
    this.arms.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const g of this.geos) g.dispose();
    this.material.dispose();
  }
}
