/**
 * The jeep's body, built in code from a few dozen low-poly pieces.
 *
 * The layout follows Bruno Simon's folio-2025 car (MIT, see
 * THIRD_PARTY_NOTICES.md): a painted body on a dark chassis, with the wheels
 * standing outside it, each under its own guard on a short strut, and the
 * lamps as faces that glow. The shape and colours are our own: a tall, boxy
 * trail truck in the dark red and grey of Md's jeep, with a roof rack, a
 * light bar, a snorkel and his wheel as the spare on the tailgate.
 *
 * Model frame: nose along +x, up +y, the car's left side towards +z.
 * Every piece is flat shaded and carries a colour (rgb, linear) and a glow
 * value (alpha: 1 for lamps).
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Curve,
  CylinderGeometry,
  ExtrudeGeometry,
  Matrix4,
  Shape,
  TubeGeometry,
  Vector3,
} from "three/webgpu";

/** Where the wheels sit (their centres at rest) and their radius. */
export const WHEEL = { x: 0.836, y: -0.639, z: 0.84, r: 0.4 };
/**
 * The body is drawn at its old width and then widened across by this much,
 * so the back (what the chase camera sees) is broad and square, out towards
 * the wheels. Round parts (lamps, the spare) are pre-squeezed so they stay round.
 */
export const BODY_WIDEN = 1.22;

/** Pre-squeezes a round piece across (about its own centre) so the body's widening leaves it round. */
function keepRound(g: BufferGeometry): BufferGeometry {
  g.computeBoundingBox();
  const cz = (g.boundingBox!.min.z + g.boundingBox!.max.z) / 2;
  g.translate(0, 0, -cz);
  g.scale(1, 1, 1 / BODY_WIDEN);
  g.translate(0, 0, cz);
  return g;
}
/** Md's wheel as stored in jeep.bin: its radius and width. */
export const MD_WHEEL = { r: 0.31, width: 0.22 };
/** Md's wheel is scaled up to WHEEL.r, and a little wider. */
export const WHEEL_SCALE = { radial: WHEEL.r / MD_WHEEL.r, width: 1.15 };

/** The paint runs from the bottom colour to the top one, as his cars do. */
const PAINT_LOW = "#6b1d1a";
const PAINT_HIGH = "#c8452f";
const TRIM = "#3b3b47";
const METAL = "#9a949a";
const GLASS = "#252a33";
const CARGO = "#b98f5a";
const HEADLAMP = "#ffe6b3";
const TAILLAMP = "#ff3a2a";
const BARLAMP = "#ffd27a";
const AMBER = "#ffa31a";
const REVERSE = "#f2f2ea";
const DARK = "#1d1d22";
const PLATE = "#d9d6c8";
const HOOK = "#d8432c";
const SPRING = "#f0a23a";

type Profile = [number, number][];
/** A colour per vertex: a hex, "paint" for the gradient, or "own" to keep the piece's colours. */
type Fill = string | "paint" | "own";

const _c = new Color();
const _c2 = new Color();

function linear(hex: string): [number, number, number] {
  _c.set(hex);
  return [_c.r, _c.g, _c.b];
}

/** Collects pieces into one flat-shaded, non-indexed geometry. */
class Builder {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];

  add(geo: BufferGeometry, fill: Fill, glow = 0, m?: Matrix4): this {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (m) g.applyMatrix4(m);
    g.deleteAttribute("normal");
    g.computeVertexNormals();
    const p = g.getAttribute("position");
    const n = g.getAttribute("normal");
    const own = fill === "own" ? g.getAttribute("color") : null;
    const solid = fill === "paint" || own ? null : linear(fill);
    const lo = linear(PAINT_LOW);
    const hi = linear(PAINT_HIGH);
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      this.pos.push(p.getX(i), y, p.getZ(i));
      this.nor.push(n.getX(i), n.getY(i), n.getZ(i));
      if (own) this.col.push(own.getX(i), own.getY(i), own.getZ(i), own.itemSize > 3 ? own.getW(i) : glow);
      else if (solid) this.col.push(...solid, glow);
      else {
        const t = Math.min(1, Math.max(0, (y + 0.45) / 1.0));
        const s = t * t * (3 - 2 * t);
        _c.setRGB(...lo);
        _c2.setRGB(...hi);
        _c.lerp(_c2, s);
        this.col.push(_c.r, _c.g, _c.b, glow);
      }
    }
    if (g !== geo) g.dispose();
    geo.dispose();
    return this;
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute("normal", new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute("color", new BufferAttribute(new Float32Array(this.col), 4));
    g.computeBoundingSphere();
    return g;
  }
}

/**
 * A side profile (x, y) pushed across z from z0 to z1, its edges cut at 45°
 * by `bevel` (the faces end up `bevel` outside the profile).
 */
function prism(
  profile: Profile,
  z0: number,
  z1: number,
  bevel = 0.025,
  segments = 1,
): BufferGeometry {
  const s = new Shape();
  profile.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  s.closePath();
  const depth = Math.max(0.001, z1 - z0 - 2 * bevel);
  const g = new ExtrudeGeometry(s, {
    depth,
    steps: 1,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: segments,
    curveSegments: 6,
  });
  g.translate(0, 0, z0 + bevel);
  return g;
}

/** A box from its two corners, with cut edges. */
function box(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  bevel = 0.02,
): BufferGeometry {
  const b = Math.min(bevel, (x1 - x0) / 3, (y1 - y0) / 3, (z1 - z0) / 3);
  return prism(
    [
      [x0 + b, y0 + b],
      [x1 - b, y0 + b],
      [x1 - b, y1 - b],
      [x0 + b, y1 - b],
    ],
    z0,
    z1,
    b,
  );
}

/** box() with the z range given after x0, y0 (to take a zs() pair). */
function boxZ(
  x0: number,
  y0: number,
  z0: number,
  z1: number,
  x1: number,
  y1: number,
  bevel = 0.02,
): BufferGeometry {
  return box(x0, y0, z0, x1, y1, z1, bevel);
}

/** The same piece on both sides of the car (z and -z). */
function both(b: Builder, make: (side: 1 | -1) => BufferGeometry, fill: Fill, glow = 0) {
  b.add(make(1), fill, glow);
  b.add(make(-1), fill, glow);
}

/** z0..z1 on one side: `side` 1 gives a..b, -1 gives -b..-a. */
const zs = (side: 1 | -1, a: number, b: number): [number, number] =>
  side > 0 ? [a, b] : [-b, -a];

/** A round lamp facing along +x (dir 1) or -x (dir -1). */
function lamp(x: number, y: number, z: number, r: number, dir: 1 | -1): BufferGeometry {
  const g = new CylinderGeometry(r, r, 0.03, 8);
  g.rotateZ((-dir * Math.PI) / 2);
  g.translate(x, y, z);
  return keepRound(g);
}

/**
 * The guard over one wheel: an arc around its top, centred on the wheel
 * (local frame: wheel centre at 0, axle along z, the body towards -z). It
 * rides on the wheel, so it follows the suspension (and the steering, in
 * front), as the guards on Bruno's car do.
 */
export function wheelGuard(): BufferGeometry {
  const b = new Builder();
  const r0 = WHEEL.r + 0.05;
  const r1 = WHEEL.r + 0.11;
  const a0 = (14 * Math.PI) / 180;
  const a1 = (166 * Math.PI) / 180;
  const s = new Shape();
  s.absarc(0, 0, r1, a0, a1, false);
  s.absarc(0, 0, r0, a1, a0, true);
  s.closePath();
  const width = 0.31;
  const g = new ExtrudeGeometry(s, {
    depth: width - 0.03,
    steps: 1,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.015,
    bevelSegments: 1,
    curveSegments: 4,
  });
  g.translate(0, 0, -width / 2 + 0.015);
  b.add(g, TRIM);
  // A rubber lip along its outer edge, and the strut from the guard in to the body.
  const lip = new Shape();
  lip.absarc(0, 0, r1 + 0.012, a0, a1, false);
  lip.absarc(0, 0, r1 - 0.01, a1, a0, true);
  lip.closePath();
  const l = new ExtrudeGeometry(lip, { depth: 0.04, bevelEnabled: false, curveSegments: 4 });
  l.translate(0, 0, width / 2 - 0.035);
  b.add(l, DARK);
  b.add(box(-0.05, r0 - 0.02, -0.26, 0.05, r0 + 0.07, -0.12, 0.012), TRIM);
  return b.build();
}

/** A helix, `turns` times round, from y 0 to 1. */
class Helix extends Curve<Vector3> {
  constructor(
    private readonly radius: number,
    private readonly turns: number,
  ) {
    super();
  }

  override getPoint(t: number, target = new Vector3()): Vector3 {
    const a = t * this.turns * Math.PI * 2;
    return target.set(Math.cos(a) * this.radius, 0.06 + t * 0.88, Math.sin(a) * this.radius);
  }
}

/**
 * One coilover, the visible suspension: a coil spring round a damper, one
 * unit tall (y 0 at the hub, 1 at the body). The model scales it to the
 * spring's length each frame, so it squashes and stretches with the wheel.
 */
export function coilover(): BufferGeometry {
  const b = new Builder();
  b.add(new TubeGeometry(new Helix(0.04, 6), 42, 0.01, 4, false), SPRING);
  const damper = new CylinderGeometry(0.02, 0.024, 1, 6, 1);
  damper.translate(0, 0.5, 0);
  b.add(damper, DARK);
  // Spring seats at both ends.
  for (const y of [0.04, 0.96]) {
    const seat = new CylinderGeometry(0.052, 0.052, 0.03, 8, 1);
    seat.translate(0, y, 0);
    b.add(seat, METAL);
  }
  return b.build();
}

/**
 * A lower suspension arm: a flat wishbone from its two pivots on the chassis
 * (z 0) out to the hub (z 1). The model turns and stretches it to reach the
 * wheel each frame.
 */
export function suspensionArm(): BufferGeometry {
  const b = new Builder();
  const s = new Shape();
  s.moveTo(-0.15, 0);
  s.lineTo(0.15, 0);
  s.lineTo(0.035, 1);
  s.lineTo(-0.035, 1);
  s.closePath();
  const hole = new Shape();
  hole.moveTo(-0.08, 0.12);
  hole.lineTo(0.08, 0.12);
  hole.lineTo(0.02, 0.7);
  hole.lineTo(-0.02, 0.7);
  hole.closePath();
  s.holes.push(hole);
  const g = new ExtrudeGeometry(s, { depth: 0.035, bevelEnabled: false, curveSegments: 1 });
  // The shape's y becomes the arm's length (z); its depth becomes the thickness (y).
  g.rotateX(Math.PI / 2);
  g.translate(0, 0.0175, 0);
  b.add(g, DARK);
  return b.build();
}

/** The body: everything that does not turn with the wheels. */
export function jeepBody(spare: BufferGeometry | null): BufferGeometry {
  const b = new Builder();
  const W = 0.5; // half width of the lower body (its faces sit one bevel further out)

  // Lower body: long flat bonnet, a nose that leans back, a square tail.
  b.add(
    prism(
      [
        [1.3, -0.4],
        [1.33, -0.1],
        [1.24, 0.03],
        [0.42, 0.08],
        [-1.16, 0.08],
        [-1.24, -0.02],
        [-1.24, -0.4],
      ],
      -W,
      W,
      0.05,
      2,
    ),
    "paint",
  );

  // The cab: a glass house, a roof and the pillars around it.
  const GW = 0.44;
  b.add(
    prism(
      [
        [0.4, 0.07],
        [0.06, 0.49],
        [-0.9, 0.49],
        [-1.08, 0.07],
      ],
      -GW,
      GW,
      0.025,
    ),
    GLASS,
  );
  b.add(
    prism(
      [
        [0.1, 0.49],
        [0.03, 0.57],
        [-0.95, 0.57],
        [-0.98, 0.49],
      ],
      -0.48,
      0.48,
      0.03,
      2,
    ),
    "paint",
  );
  const pillar = (profile: Profile) =>
    both(b, (side) => prism(profile, ...zs(side, 0.4, 0.49), 0.015), "paint");
  pillar([
    [0.38, 0.07],
    [0.46, 0.07],
    [0.1, 0.5],
    [0.03, 0.5],
  ]);
  pillar([
    [-0.82, 0.5],
    [-0.96, 0.5],
    [-1.12, 0.07],
    [-0.96, 0.07],
  ]);
  b.add(box(-0.42, 0.06, -0.49, -0.34, 0.5, 0.49, 0.015), "paint");

  // Chassis, skid plate, sliders and the stubs the wheel struts bolt to.
  b.add(box(-1.12, -0.56, -0.42, 1.2, -0.4, 0.42, 0.03), TRIM);
  both(b, (side) => boxZ(-0.6, -0.5, ...zs(side, 0.48, 0.58), 0.45, -0.4, 0.015), TRIM);
  for (const x of [WHEEL.x, -WHEEL.x])
    both(b, (side) => boxZ(x - 0.06, -0.66, ...zs(side, 0.3, 0.52), x + 0.06, -0.56, 0.015), TRIM);

  // Front: grille, lamps, bumper and a low bull bar.
  b.add(box(1.28, -0.32, -0.34, 1.37, -0.03, 0.34, 0.015), TRIM);
  for (const y of [-0.12, -0.2, -0.26])
    b.add(box(1.36, y, -0.22, 1.39, y + 0.03, 0.22, 0.005), METAL);
  both(b, (side) => lamp(1.37, -0.13, 0.4 * side, 0.075, 1), HEADLAMP, 1);
  b.add(box(1.24, -0.48, -0.6, 1.5, -0.3, 0.6, 0.03), METAL);
  both(b, (side) => boxZ(1.42, -0.32, ...zs(side, 0.24, 0.3), 1.48, 0.02, 0.012), TRIM);
  b.add(box(1.42, -0.02, -0.3, 1.48, 0.04, 0.3, 0.012), TRIM);

  // Back: bumper, tail lamps, the spare wheel on the tailgate.
  b.add(box(-1.44, -0.48, -0.58, -1.2, -0.3, 0.58, 0.03), METAL);
  both(b, (side) => boxZ(-1.3, -0.14, ...zs(side, 0.34, 0.47), -1.26, -0.02, 0.008), TAILLAMP, 1);
  if (spare) {
    spare.scale(WHEEL_SCALE.radial, WHEEL_SCALE.radial, WHEEL_SCALE.width);
    spare.rotateY(Math.PI / 2);
    spare.translate(-1.42, 0.1, 0);
    b.add(keepRound(spare), "own");
  }

  // Door seams.
  for (const x of [0.36, -0.4])
    both(b, (side) => boxZ(x, -0.36, ...zs(side, 0.5, 0.548), x + 0.025, 0.06, 0.006), TRIM);

  // Mirrors and the snorkel up the right-hand pillar.
  both(b, (side) => boxZ(0.3, 0.13, ...zs(side, 0.5, 0.6), 0.38, 0.24, 0.01), TRIM);
  b.add(box(0.48, -0.25, 0.52, 0.56, 0.44, 0.6, 0.015), TRIM);
  b.add(box(0.44, 0.44, 0.5, 0.62, 0.54, 0.62, 0.015), TRIM);

  // Roof rack: two rails, three bars, a light bar and some cargo.
  both(b, (side) => boxZ(-0.9, 0.6, ...zs(side, 0.36, 0.42), 0.02, 0.65, 0.01), METAL);
  for (const x of [-0.8, -0.4, -0.04])
    b.add(box(x, 0.58, -0.42, x + 0.05, 0.63, 0.42, 0.01), METAL);
  b.add(box(0.03, 0.6, -0.38, 0.11, 0.7, 0.38, 0.012), TRIM);
  for (const z of [-0.27, -0.09, 0.09, 0.27])
    b.add(box(0.11, 0.62, z - 0.07, 0.125, 0.68, z + 0.07, 0.004), BARLAMP, 1);
  b.add(box(-0.78, 0.63, -0.3, -0.36, 0.86, 0.12, 0.03), CARGO);
  b.add(box(-0.32, 0.63, -0.08, -0.1, 0.78, 0.3, 0.02), TRIM);

  // --- More detail (v2), in the manner of Bruno's car: layered panels,
  // seams, lamps in housings, and the parts underneath. ---

  // Bonnet: a raised centre panel with louvres, and the seams down its sides.
  b.add(box(0.5, 0.07, -0.27, 1.18, 0.13, 0.27, 0.025), "paint");
  for (const x of [0.66, 0.74, 0.82, 0.9])
    b.add(box(x, 0.124, -0.17, x + 0.04, 0.137, 0.17, 0.004), DARK);
  both(b, (side) => boxZ(0.46, 0.08, ...zs(side, 0.39, 0.405), 1.2, 0.092, 0.003), DARK);
  b.add(box(0.405, 0.08, -0.47, 0.42, 0.092, 0.47, 0.003), DARK);
  // A wiper at the foot of the windscreen.
  b.add(box(0.33, 0.1, -0.32, 0.37, 0.115, 0.06, 0.004), DARK);

  // Headlamps sit in dark bezels; amber indicators and side markers.
  both(b, (side) => lamp(1.352, -0.13, 0.4 * side, 0.1, 1), DARK);
  both(b, (side) => boxZ(1.355, -0.28, ...zs(side, 0.35, 0.46), 1.385, -0.235, 0.006), AMBER, 1);
  both(b, (side) => boxZ(1.1, -0.2, ...zs(side, 0.54, 0.558), 1.2, -0.15, 0.004), AMBER, 1);

  // Front bumper: end caps, a winch with its fairlead, red tow hooks, fog lamps and a plate.
  both(b, (side) => boxZ(1.22, -0.5, ...zs(side, 0.56, 0.66), 1.47, -0.28, 0.025), TRIM);
  const drum = new CylinderGeometry(0.06, 0.06, 0.34, 8);
  drum.rotateX(Math.PI / 2);
  drum.translate(1.4, -0.245, 0);
  b.add(drum, DARK);
  b.add(box(1.49, -0.3, -0.08, 1.515, -0.22, 0.08, 0.006), METAL);
  both(b, (side) => boxZ(1.48, -0.46, ...zs(side, 0.36, 0.44), 1.57, -0.37, 0.012), HOOK);
  both(b, (side) => lamp(1.505, -0.39, 0.25 * side, 0.045, 1), HEADLAMP, 1);
  b.add(box(1.5, -0.47, -0.13, 1.515, -0.37, 0.13, 0.005), PLATE);

  // Back: lamp housings with stop, indicator and reversing lamps, end caps, plate, hitch, mud flaps.
  both(b, (side) => boxZ(-1.285, -0.3, ...zs(side, 0.32, 0.49), -1.245, 0.0, 0.008), DARK);
  both(b, (side) => boxZ(-1.3, -0.205, ...zs(side, 0.34, 0.47), -1.262, -0.16, 0.006), AMBER, 1);
  both(b, (side) => boxZ(-1.3, -0.275, ...zs(side, 0.34, 0.47), -1.262, -0.22, 0.006), REVERSE);
  both(b, (side) => boxZ(-1.47, -0.5, ...zs(side, 0.56, 0.66), -1.22, -0.28, 0.025), TRIM);
  b.add(box(-1.46, -0.46, -0.13, -1.445, -0.36, 0.13, 0.005), PLATE);
  b.add(box(-1.58, -0.45, -0.05, -1.43, -0.37, 0.05, 0.01), DARK);
  both(b, (side) => boxZ(-1.3, -0.86, ...zs(side, 0.6, 0.78), -1.275, -0.44, 0.006), DARK);

  // Sides: door handles, a fuel cap, an aerial.
  for (const x of [-0.31, -1.02])
    both(b, (side) => boxZ(x, -0.02, ...zs(side, 0.545, 0.566), x + 0.1, 0.012, 0.004), METAL);
  const cap = new CylinderGeometry(0.05, 0.05, 0.02, 8);
  cap.rotateX(Math.PI / 2);
  cap.translate(-0.82, -0.12, 0.552);
  b.add(cap, DARK);
  b.add(box(-0.95, 0.57, -0.455, -0.938, 0.97, -0.443, 0.003), DARK);

  // Underneath: diffs, a prop shaft, a fuel tank and the exhaust.
  for (const x of [WHEEL.x, -WHEEL.x]) {
    const diff = new CylinderGeometry(0.12, 0.12, 0.16, 8);
    diff.rotateZ(Math.PI / 2);
    diff.translate(x, -0.62, 0.05);
    b.add(keepRound(diff), DARK);
  }
  b.add(box(-0.75, -0.64, -0.035, 0.75, -0.57, 0.035, 0.01), METAL);
  b.add(box(-1.08, -0.62, -0.34, -0.56, -0.5, 0.12, 0.02), DARK);
  const pipe = new CylinderGeometry(0.035, 0.035, 0.6, 6);
  pipe.rotateZ(Math.PI / 2);
  pipe.translate(-1.2, -0.53, -0.32);
  b.add(pipe, METAL);

  // Suspension towers: where each coilover's top bolts to the body.
  for (const x of [WHEEL.x, -WHEEL.x])
    both(b, (side) => boxZ(x - 0.08, -0.3, ...zs(side, 0.5, 0.6), x + 0.08, -0.2, 0.012), TRIM);
  const g = b.build();
  g.scale(1, 1, BODY_WIDEN);
  g.computeBoundingSphere();
  return g;
}

/** Mirrors a guard for the left side of the car (z to -z). */
export function mirroredGuard(): BufferGeometry {
  const g = wheelGuard();
  g.scale(1, 1, -1);
  flipWinding(g);
  g.computeVertexNormals();
  return g;
}

/** Swaps the second and third vertex of every triangle (non-indexed). */
function flipWinding(g: BufferGeometry): void {
  for (const name of Object.keys(g.attributes)) {
    const a = g.getAttribute(name);
    const n = a.itemSize;
    const arr = a.array as Float32Array;
    for (let t = 0; t < a.count; t += 3) {
      for (let k = 0; k < n; k++) {
        const i1 = (t + 1) * n + k;
        const i2 = (t + 2) * n + k;
        const tmp = arr[i1]!;
        arr[i1] = arr[i2]!;
        arr[i2] = tmp;
      }
    }
    a.needsUpdate = true;
  }
}
