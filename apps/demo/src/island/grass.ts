/**
 * Grass tufts and little flowers in a ring around Pip. When Pip has walked
 * far enough, the "grass" job re-plants the ring a slice at a time into a
 * hidden copy, then swaps it in, so one turn never does the whole field.
 */
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Object3D,
  Group,
} from 'three/webgpu';
import { hash } from './merge';
import { groundAt, height } from './world';

const RADIUS = 20;
const CELL = 0.5;
const MAX = 6000;
const MAX_FLOWERS = 500;
const SLICE = 900; // grid cells looked at per turn

function tuftGeometry(): BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const base = new Color(0x6fae48);
  const tip = new Color(0xd2ea8a);
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI + 0.3;
    const lean = 0.08 * (k - 1);
    const w = 0.08;
    const h = 0.26 + k * 0.05;
    const cx = Math.cos(a) * w;
    const cz = Math.sin(a) * w;
    // Both windings, so every blade shows from any side with the same light.
    pos.push(-cx, 0, -cz, cx, 0, cz, lean, h, lean * 0.5);
    pos.push(cx, 0, cz, -cx, 0, -cz, lean, h, lean * 0.5);
    for (let r = 0; r < 2; r++) col.push(base.r, base.g, base.b, base.r, base.g, base.b, tip.r, tip.g, tip.b);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  // Normals point up so blades light like the ground under them, from any side.
  g.setAttribute('normal', new Float32BufferAttribute(new Array(pos.length / 3).fill([0, 1, 0]).flat(), 3));
  return g;
}

const FLOWER = [0xf6c84c, 0xffffff, 0xf08a7a, 0xc59ee6, 0xf6a6c8];

interface Layer {
  grass: InstancedMesh;
  flowers: InstancedMesh;
}

export class Grass {
  readonly group = new Group();
  private readonly layers: [Layer, Layer];
  private shown = 0;
  private centerX = Infinity;
  private centerZ = Infinity;
  /** Bake in progress: where, and how far through the grid. */
  private bake: { cx: number; cz: number; i: number; n: number; nf: number } | null = null;
  private readonly dummy = new Object3D();
  private readonly color = new Color();
  private readonly scratch = new Matrix4();
  bakes = 0;

  constructor() {
    const tuft = tuftGeometry();
    const tuftMat = new MeshStandardMaterial({ vertexColors: true, roughness: 1 });
    const petal = new IcosahedronGeometry(0.09, 0);
    const petalMat = new MeshStandardMaterial({ flatShading: true, roughness: 0.8 });
    const make = (): Layer => {
      const grass = new InstancedMesh(tuft, tuftMat, MAX);
      const flowers = new InstancedMesh(petal, petalMat, MAX_FLOWERS);
      // Create the colour buffers now, before the first draw.
      grass.setColorAt(0, new Color(1, 1, 1));
      flowers.setColorAt(0, new Color(1, 1, 1));
      grass.count = 0;
      flowers.count = 0;
      grass.frustumCulled = false;
      flowers.frustumCulled = false;
      grass.receiveShadow = true;
      this.group.add(grass, flowers);
      return { grass, flowers };
    };
    this.layers = [make(), make()];
    this.layers[1].grass.visible = false;
    this.layers[1].flowers.visible = false;
    this.group.name = 'grass';
  }

  /** Starts a new bake when Pip has moved 3 m from the last one. */
  follow(x: number, z: number): void {
    if (this.bake) return;
    if ((x - this.centerX) ** 2 + (z - this.centerZ) ** 2 < 9) return;
    this.bake = { cx: x, cz: z, i: 0, n: 0, nf: 0 };
  }

  hasWork(): boolean {
    return this.bake !== null;
  }

  /** Plants one slice of the ring; extra=true does the maths and keeps nothing. */
  step(extra = false): void {
    const b = this.bake;
    if (!b) return;
    const target = this.layers[1 - this.shown]!;
    const side = Math.ceil((RADIUS * 2) / CELL);
    const total = side * side;
    const gx0 = Math.floor((b.cx - RADIUS) / CELL);
    const gz0 = Math.floor((b.cz - RADIUS) / CELL);
    let i = b.i;
    let n = b.n;
    let nf = b.nf;
    const end = Math.min(total, i + SLICE);
    for (; i < end; i++) {
      const gx = gx0 + (i % side);
      const gz = gz0 + Math.floor(i / side);
      const r = hash(gx, gz, 9);
      const x = (gx + r) * CELL;
      const z = (gz + hash(gx, gz, 10)) * CELL;
      const d2 = (x - b.cx) ** 2 + (z - b.cz) ** 2;
      if (d2 > RADIUS * RADIUS) continue;
      // Thin out towards the edge so the ring has no hard border.
      if (r < (d2 / (RADIUS * RADIUS)) ** 2 * 0.9) continue;
      const h = height(x, z);
      if (h < 0.7) continue;
      if (groundAt(x, z, h) !== 'grass') continue;
      const s = 0.7 + hash(gx, gz, 11) * 0.8;
      this.dummy.position.set(x, h - 0.02, z);
      this.dummy.rotation.set(0, r * 6.28, 0);
      this.dummy.scale.set(s, s * (0.8 + r * 0.6), s);
      this.dummy.updateMatrix();
      if (hash(gx, gz, 12) < 0.045 && nf < MAX_FLOWERS) {
        this.dummy.position.y += 0.18 * s;
        this.dummy.scale.setScalar(0.8 + r * 0.5);
        this.dummy.updateMatrix();
        if (extra) this.scratch.copy(this.dummy.matrix);
        else {
          target.flowers.setMatrixAt(nf, this.dummy.matrix);
          target.flowers.setColorAt(nf, this.color.set(FLOWER[Math.floor(r * 50) % FLOWER.length]!));
        }
        nf++;
      } else if (n < MAX) {
        if (extra) this.scratch.copy(this.dummy.matrix);
        else {
          target.grass.setMatrixAt(n, this.dummy.matrix);
          const k = 0.85 + hash(gx, gz, 13) * 0.3;
          target.grass.setColorAt(n, this.color.setRGB(k, k, k * 0.9));
        }
        n++;
      }
    }
    if (extra) return;
    b.i = i;
    b.n = n;
    b.nf = nf;
    if (i >= total) {
      target.grass.count = n;
      target.flowers.count = nf;
      target.grass.instanceMatrix.needsUpdate = true;
      target.flowers.instanceMatrix.needsUpdate = true;
      if (target.grass.instanceColor) target.grass.instanceColor.needsUpdate = true;
      if (target.flowers.instanceColor) target.flowers.instanceColor.needsUpdate = true;
      const old = this.layers[this.shown]!;
      old.grass.visible = old.flowers.visible = false;
      target.grass.visible = target.flowers.visible = true;
      this.shown = 1 - this.shown;
      this.centerX = b.cx;
      this.centerZ = b.cz;
      this.bake = null;
      this.bakes++;
    }
  }

  get blades(): number {
    return this.layers[this.shown]!.grass.count;
  }
}
