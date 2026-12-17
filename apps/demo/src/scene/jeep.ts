/**
 * The jeep's model. The mesh comes from Md's own "Infinite Jeep World" game
 * (game_port/public/jeep.glb), converted by tools/jeep2bin.mjs into a small
 * texture-free file: every triangle got the colour its texture had at its
 * centre, so no image decoding is needed (which keeps it working in a Web
 * Worker and in Node). If the file cannot be loaded, a few boxes stand in.
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshLambertNodeMaterial,
  Vector3,
} from "three/webgpu";
import {
  attribute,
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
import type { Vehicle } from "./vehicle";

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
  const box = (
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    rgb: [number, number, number],
  ) => {
    const g = new BoxGeometry(w, h, d).translate(x, y, z).toNonIndexed();
    const n = g.getAttribute("position").count;
    const c = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) c.set([...rgb, 0], i * 4);
    g.setAttribute("color", new BufferAttribute(c, 4));
    return g;
  };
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
  const body = box(2.6, 0.7, 1.5, -0.1, -0.15, 0, [0.35, 0.42, 0.2]);
  return [
    { name: "car_body#0", t: [0, 0, 0], geo: body },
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
  private readonly wheels: { mesh: Mesh; front: boolean }[] = [];
  private readonly material: MeshLambertNodeMaterial;
  private readonly geos: BufferGeometry[] = [];
  readonly fromFile: boolean;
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

  constructor(data: ArrayBuffer | null) {
    let parts: Part[];
    let fromFile = false;
    try {
      parts = data ? parseJeep(data) : fallbackParts();
      fromFile = !!data;
    } catch (err) {
      console.warn("[frameslice] jeep model failed to load, using boxes", err);
      parts = fallbackParts();
    }
    this.fromFile = fromFile;
    const m = new MeshLambertNodeMaterial();
    const c = attribute<"vec4">("color", "vec4");
    // Mud: thickest at the wheels and sills, splashed up the sides in streaks.
    const streaks = sin(positionLocal.x.mul(9.1))
      .mul(sin(positionLocal.z.mul(6.3).add(positionLocal.y.mul(4.7))))
      .mul(0.35)
      .add(0.75);
    const low = smoothstep(1.15, 0.2, positionWorld.y.sub(this.base));
    const mud = low.mul(streaks).mul(this.dirt).clamp(0, 0.9);
    m.colorNode = vec4(
      mix(c.rgb, vec3(0.11, 0.07, 0.035), mud).mul(this.tint),
      1,
    );
    // Faces that glowed in the original (lamps) glow here too.
    m.emissiveNode = c.rgb.mul(c.a).mul(1.5);
    this.material = m;
    this.body.rotation.y = -Math.PI / 2;
    this.root.add(this.body);
    for (const p of parts) {
      const mesh = new Mesh(p.geo, m);
      mesh.castShadow = true;
      mesh.position.set(...p.t);
      this.geos.push(p.geo);
      this.body.add(mesh);
      if (p.name.startsWith("Wheel_"))
        this.wheels.push({ mesh, front: p.name.startsWith("Wheel_F") });
    }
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
    this.root.rotation.set(0, 0, 0);
    this.root.rotation.order = "YXZ";
    this.root.rotation.y = v.heading;
    this.root.rotation.x = -v.pitch;
    this.root.rotation.z = -v.roll;
    for (const w of this.wheels) {
      w.mesh.rotation.order = "YXZ";
      w.mesh.rotation.y = w.front ? v.steerAngle : 0;
      w.mesh.rotation.z = -v.wheelSpin;
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const g of this.geos) g.dispose();
    this.material.dispose();
  }
}
