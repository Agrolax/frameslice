/**
 * Trees, bushes, rocks and flowers. Each kind is one InstancedMesh with a
 * fixed pool of slots; a chunk borrows slots when the "props" job scatters
 * its props and gives them back when the chunk is dropped. Shapes are a few
 * dozen flat-shaded triangles each, coloured per vertex; the canopy part
 * (attribute `mask` = 1) takes a per-instance tint and sways in the wind.
 */
import {
  BufferAttribute,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  DynamicDrawUsage,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshLambertNodeMaterial,
  OctahedronGeometry,
  Quaternion,
  Vector3,
  type Group,
  type Node,
} from 'three/webgpu';
import { attribute, float, instanceIndex, instancedBufferAttribute, positionLocal, sin, time, vec3, vec4 } from 'three/tsl';
import { CHUNK_SIZE, type Chunk } from './chunks';
import { PALETTE, linear } from './palette';
import { hash2, type World } from './terrain';

type RGB = readonly [number, number, number];

interface Part {
  geo: BufferGeometry;
  color: RGB;
  /** 1 for parts that take the instance tint and sway. */
  mask: number;
}

/** Merges parts into one non-indexed geometry with position, normal, color and mask. */
function merge(parts: Part[]): BufferGeometry {
  const flat = parts.map(p => ({ ...p, geo: p.geo.index ? p.geo.toNonIndexed() : p.geo }));
  const n = flat.reduce((a, p) => a + p.geo.getAttribute('position').count, 0);
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const mask = new Float32Array(n);
  let o = 0;
  for (const p of flat) {
    const a = p.geo.getAttribute('position');
    for (let i = 0; i < a.count; i++, o++) {
      pos[o * 3] = a.getX(i);
      pos[o * 3 + 1] = a.getY(i);
      pos[o * 3 + 2] = a.getZ(i);
      col.set(p.color, o * 3);
      mask[o] = p.mask;
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('color', new BufferAttribute(col, 3));
  g.setAttribute('mask', new BufferAttribute(mask, 1));
  g.computeVertexNormals();
  for (const p of flat) p.geo.dispose();
  return g;
}

/** A rock: a subdivided icosahedron pushed in and out by a hash, flattened a little. */
function rockGeometry(seed: number): BufferGeometry {
  const g = new IcosahedronGeometry(1, 1);
  const a = g.getAttribute('position');
  const v = new Vector3();
  for (let i = 0; i < a.count; i++) {
    v.fromBufferAttribute(a, i);
    const k = 0.75 + 0.45 * hash2(Math.round(v.x * 100), Math.round(v.z * 100) + Math.round(v.y * 37), seed);
    a.setXYZ(i, v.x * k, v.y * k * 0.62, v.z * k);
  }
  return g;
}

const white: RGB = [1, 1, 1];
const lin = (hex: number) => linear(hex);

export type PropKind = 'conifer' | 'round' | 'birch' | 'bush' | 'rock' | 'flowers';

function shapes(): Record<PropKind, BufferGeometry> {
  const trunk = lin(PALETTE.trunk);
  return {
    conifer: merge([
      { geo: new CylinderGeometry(0.14, 0.22, 1.4, 6).translate(0, 0.7, 0), color: trunk, mask: 0 },
      { geo: new ConeGeometry(1.55, 2.2, 7).translate(0, 2.0, 0), color: white, mask: 1 },
      { geo: new ConeGeometry(1.2, 1.9, 7).translate(0, 3.05, 0), color: white, mask: 1 },
      { geo: new ConeGeometry(0.85, 1.7, 7).translate(0, 3.95, 0), color: white, mask: 1 },
    ]),
    round: merge([
      { geo: new CylinderGeometry(0.16, 0.26, 2.2, 6).translate(0, 1.1, 0), color: trunk, mask: 0 },
      { geo: new IcosahedronGeometry(1.5, 0).translate(0, 3.0, 0), color: white, mask: 1 },
      { geo: new IcosahedronGeometry(1.05, 0).translate(0.95, 2.5, 0.35), color: white, mask: 1 },
      { geo: new IcosahedronGeometry(0.95, 0).translate(-0.8, 2.6, -0.45), color: white, mask: 1 },
    ]),
    birch: merge([
      { geo: new CylinderGeometry(0.1, 0.15, 3.2, 5).translate(0, 1.6, 0), color: lin(PALETTE.birch), mask: 0 },
      { geo: new IcosahedronGeometry(1, 0).scale(0.95, 1.55, 0.95).translate(0, 3.6, 0), color: white, mask: 1 },
    ]),
    bush: merge([
      { geo: new IcosahedronGeometry(0.7, 0).scale(1, 0.75, 1).translate(0, 0.4, 0), color: white, mask: 1 },
      { geo: new IcosahedronGeometry(0.5, 0).scale(1, 0.8, 1).translate(0.55, 0.32, 0.2), color: white, mask: 1 },
    ]),
    rock: merge([{ geo: rockGeometry(3), color: white, mask: 0 }]),
    flowers: merge([
      { geo: new IcosahedronGeometry(0.42, 0).scale(1.4, 0.35, 1.4).translate(0, 0.08, 0), color: lin(PALETTE.bush), mask: 0 },
      ...[0, 1, 2, 3, 4, 5, 6].map(i => {
        const a = i * 2.4;
        const r = 0.2 + (i % 3) * 0.17;
        return {
          geo: new OctahedronGeometry(0.1, 0).translate(Math.cos(a) * r, 0.26 + (i % 2) * 0.06, Math.sin(a) * r),
          color: white,
          mask: 1,
        };
      }),
    ]),
  };
}

/** Tint families per kind, in linear RGB. Rocks use the tint for their whole colour. */
const TINTS: Record<PropKind, RGB[]> = {
  conifer: [lin(PALETTE.conifer), lin(PALETTE.coniferDark), lin(0x5a8a45)],
  round: [lin(PALETTE.leafy), lin(0x8fb04f), lin(PALETTE.autumn), lin(0x6f9a3e)],
  birch: [lin(PALETTE.autumn), lin(0xf0c050), lin(PALETTE.autumnRed), lin(0xb7c75a)],
  bush: [lin(PALETTE.bush), lin(0x739a45), lin(0x86a44c)],
  rock: [lin(PALETTE.rock), lin(PALETTE.rockDark), lin(0xb3a898)],
  flowers: [lin(PALETTE.flowerPink), lin(PALETTE.flowerYellow), lin(PALETTE.flowerWhite)],
};

const CASTS: Record<PropKind, boolean> = { conifer: true, round: true, birch: true, bush: false, rock: true, flowers: false };

class Pool {
  readonly mesh: InstancedMesh;
  readonly tint: InstancedBufferAttribute;
  private free: number[] = [];
  private high = 0;
  dirty = false;

  constructor(
    geo: BufferGeometry,
    material: MeshLambertNodeMaterial,
    readonly capacity: number,
    tint: InstancedBufferAttribute,
  ) {
    this.mesh = new InstancedMesh(geo, material, capacity);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.count = 0;
    // Instances move all the time; a stale bounding sphere would cull live ones.
    this.mesh.frustumCulled = false;
    this.tint = tint;
  }

  alloc(): number {
    if (this.free.length > 0) return this.free.pop()!;
    if (this.high >= this.capacity) return -1;
    return this.high++;
  }

  release(slot: number): void {
    this.mesh.setMatrixAt(slot, ZERO);
    this.free.push(slot);
    this.dirty = true;
  }

  get used(): number {
    return this.high - this.free.length;
  }

  flush(): void {
    if (!this.dirty) return;
    this.mesh.count = this.high;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.tint.needsUpdate = true;
    this.dirty = false;
  }
}

const ZERO = new Matrix4().makeScale(0, 0, 0);
const _m = new Matrix4();
const _q = new Quaternion();
const _p = new Vector3();
const _s = new Vector3();
const _up = new Vector3(0, 1, 0);

export interface PropsOptions {
  /** Chunks that can hold props at once (sizes the pools). */
  maxChunks: number;
  /** Density multiplier (quality). */
  density: number;
  /** Whether trees and rocks cast shadows. */
  shadows: boolean;
}

export class Props {
  private readonly pools: Record<PropKind, Pool>;
  private readonly owned = new Map<string, [PropKind, number][]>();
  private readonly geos: BufferGeometry[] = [];
  /** Instances placed but not shown because a pool was full. */
  overflow = 0;

  constructor(
    private readonly world: World,
    group: Group,
    private readonly opts: PropsOptions,
  ) {
    const mask = attribute<'float'>('mask', 'float');
    const per: Record<PropKind, number> = { conifer: 18, round: 10, birch: 6, bush: 22, rock: 12, flowers: 6 };
    const geos = shapes();
    this.pools = {} as Record<PropKind, Pool>;
    for (const kind of Object.keys(geos) as PropKind[]) {
      const cap = Math.ceil(per[kind] * opts.maxChunks * opts.density) + 16;
      const geo = geos[kind];
      const tint = new InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
      tint.setUsage(DynamicDrawUsage);
      this.geos.push(geo);
      // One material per kind: each samples its own geometry's tint buffer.
      const mat = new MeshLambertNodeMaterial({ flatShading: true });
      const t = instancedBufferAttribute(tint, 'vec3') as unknown as Node<'vec3'>;
      const base = attribute<'vec3'>('color', 'vec3');
      mat.colorNode = vec4(base.mul(t.sub(1).mul(kind === 'rock' ? 1 : mask).add(1)), 1);
      if (kind !== 'rock' && kind !== 'flowers') {
        const sway = sin(time.mul(1.3).add(float(instanceIndex).mul(1.37)))
          .mul(mask)
          .mul(positionLocal.y.mul(0.03));
        mat.positionNode = positionLocal.add(vec3(sway, 0, sway.mul(0.6)));
      }
      const pool = new Pool(geo, mat, cap, tint);
      pool.mesh.castShadow = opts.shadows && CASTS[kind];
      pool.mesh.receiveShadow = true;
      group.add(pool.mesh);
      this.pools[kind] = pool;
    }
  }

  /** Total instances in use, per kind. */
  counts(): Record<PropKind, number> {
    const out = {} as Record<PropKind, number>;
    for (const k of Object.keys(this.pools) as PropKind[]) out[k] = this.pools[k].used;
    return out;
  }

  private put(owned: [PropKind, number][], kind: PropKind, x: number, z: number, scale: number, yaw: number, tilt: number, r: number): void {
    const pool = this.pools[kind];
    const slot = pool.alloc();
    if (slot < 0) {
      this.overflow++;
      return;
    }
    const y = this.world.height(x, z) - (kind === 'rock' ? 0.25 * scale : 0.08);
    _p.set(x, y, z);
    _q.setFromAxisAngle(_up, yaw);
    if (tilt) _q.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), tilt));
    _s.set(scale, scale * (kind === 'rock' ? 0.8 + r * 0.5 : 1), scale);
    pool.mesh.setMatrixAt(slot, _m.compose(_p, _q, _s));
    const fam = TINTS[kind];
    const c = fam[Math.floor(r * fam.length) % fam.length]!;
    const v = 0.9 + 0.2 * ((r * 7.31) % 1);
    pool.tint.setXYZ(slot, c[0] * v, c[1] * v, c[2] * v);
    pool.dirty = true;
    owned.push([kind, slot]);
  }

  /** Scatters the props of one chunk (deterministic per chunk), the work of one "props" job step. */
  place(c: Chunk): void {
    if (c.propsPlaced) return;
    const w = this.world;
    const owned: [PropKind, number][] = [];
    const cell = 8;
    const cells = CHUNK_SIZE / cell;
    const d = this.opts.density;
    const x0 = c.cx * CHUNK_SIZE;
    const z0 = c.cz * CHUNK_SIZE;
    for (let j = 0; j < cells; j++) {
      for (let i = 0; i < cells; i++) {
        const gx = c.cx * cells + i;
        const gz = c.cz * cells + j;
        const h = (k: number) => hash2(gx, gz, w.seed + k * 7919);
        // Tree (or lone tree in the open).
        {
          const x = x0 + (i + 0.15 + 0.7 * h(1)) * cell;
          const z = z0 + (j + 0.15 + 0.7 * h(2)) * cell;
          if (w.canGrow(x, z)) {
            const f = w.forest(x, z);
            const ny = w.normalY(x, z, 1.5);
            const p = f > 0.52 ? 0.55 + (f - 0.52) * 2 : 0.05;
            if (h(3) < p * d && ny > 0.8) {
              const r = h(4);
              const dry = w.ground(x, z, ny) === 'dry';
              const kind: PropKind = r < (dry ? 0.25 : 0.55) ? 'conifer' : r < (dry ? 0.55 : 0.85) ? 'round' : 'birch';
              this.put(owned, kind, x, z, 0.8 + 0.75 * h(5), h(6) * 6.283, 0, h(7));
            }
          }
        }
        // Bush.
        {
          const x = x0 + (i + h(8)) * cell;
          const z = z0 + (j + h(9)) * cell;
          if (w.canGrow(x, z) && h(10) < (0.22 + w.forest(x, z) * 0.25) * d && w.normalY(x, z) > 0.78) {
            this.put(owned, 'bush', x, z, 0.7 + 0.8 * h(11), h(12) * 6.283, 0, h(13));
          }
        }
        // Rock: more on steep ground, a few anywhere (some by the road too).
        {
          const x = x0 + (i + h(14)) * cell;
          const z = z0 + (j + h(15)) * cell;
          const ny = w.normalY(x, z, 1.5);
          const p = ny < 0.86 ? 0.45 : 0.09;
          if (Math.abs(w.roadDistance(x, z)) > 4.2 && h(16) < p * d) {
            const big = h(17) > 0.85;
            this.put(owned, 'rock', x, z, big ? 1.6 + 1.4 * h(18) : 0.35 + 0.8 * h(18), h(19) * 6.283, (h(20) - 0.5) * 0.4, h(21));
          }
        }
        // Flower patch on open grass.
        {
          const x = x0 + (i + h(22)) * cell;
          const z = z0 + (j + h(23)) * cell;
          if (h(24) < 0.07 * d && w.canGrow(x, z)) {
            const ny = w.normalY(x, z);
            if (w.ground(x, z, ny) === 'grass') this.put(owned, 'flowers', x, z, 0.9 + 0.6 * h(25), h(26) * 6.283, 0, h(27));
          }
        }
      }
    }
    this.owned.set(c.key, owned);
    c.propsPlaced = true;
  }

  /** Gives a dropped chunk's slots back. */
  release(c: Chunk): void {
    const owned = this.owned.get(c.key);
    if (!owned) return;
    for (const [kind, slot] of owned) this.pools[kind].release(slot);
    this.owned.delete(c.key);
  }

  /** Uploads changed instance buffers; call once per frame after place/release. */
  flush(): void {
    for (const p of Object.values(this.pools)) p.flush();
  }

  dispose(): void {
    for (const p of Object.values(this.pools)) {
      p.mesh.removeFromParent();
      p.mesh.dispose();
      (p.mesh.material as MeshLambertNodeMaterial).dispose();
    }
    for (const g of this.geos) g.dispose();
    this.owned.clear();
  }
}
