/**
 * What grows on a chunk. Trees, bushes and flowers are Bruno Simon's from
 * folio-2025 (see foliage.ts): oak, birch and cherry trees with his trunks and
 * leaf balls, his bushes, his white flowers in clusters. A fourth tree, with
 * leaf cards, is Misha Kiiatkin's from infinite-terrain (kiiatkin.ts), placed
 * when its file loaded. Rocks are ours: one
 * InstancedMesh of hash-dented icosahedrons.
 *
 * Every kind lives in a fixed pool of instance slots; a chunk borrows slots
 * when the "props" job scatters its props and gives them back when the chunk
 * is dropped, so streaming never creates or frees GPU buffers.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshLambertNodeMaterial,
  Quaternion,
  Vector3,
  type Group,
  type Node,
} from "three/webgpu";
import { attribute, instancedBufferAttribute, vec4 } from "three/tsl";
import { CHUNK_SIZE, type Chunk } from "./chunks";
import { FOLIO_TREES } from "./folio-data";
import {
  FolioFoliage,
  InstancePool,
  TREE_KINDS,
  type FoliageKind,
  type ShadingContext,
  type TreeKind,
} from "./foliage";
import { Kit, planKit, type KitKind } from "./kit";
import { terrainTreeMaterial, type TerrainTreeModel } from "./kiiatkin";
import { PALETTE, linear } from "./palette";
import { hash2, type World } from "./terrain";

type RGB = readonly [number, number, number];

/** A rock: a subdivided icosahedron pushed in and out by a hash, flattened a little. */
function rockGeometry(seed: number): BufferGeometry {
  const g = new IcosahedronGeometry(1, 1).toNonIndexed();
  const a = g.getAttribute("position");
  const v = new Vector3();
  for (let i = 0; i < a.count; i++) {
    v.fromBufferAttribute(a, i);
    const k =
      0.75 +
      0.45 *
        hash2(
          Math.round(v.x * 100),
          Math.round(v.z * 100) + Math.round(v.y * 37),
          seed,
        );
    a.setXYZ(i, v.x * k, v.y * k * 0.62, v.z * k);
  }
  const col = new Float32Array(a.count * 3).fill(1);
  g.setAttribute("color", new BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

const lin = (hex: number) => linear(hex);
const ROCK_TINTS: RGB[] = [
  lin(PALETTE.rock),
  lin(PALETTE.rockDark),
  lin(0xb3a898),
];

export type PropKind =
  | TreeKind
  | "terrainTree"
  | "bush"
  | "flowers"
  | "rock"
  | KitKind;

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
  /** Whether trees, bushes and rocks cast shadows. */
  shadows: boolean;
  /** Light direction, fog and ground colour for Bruno's shading. */
  shading: ShadingContext;
  /** 0 by day, 1 at night (lamps and embers glow). */
  night: Node<"float">;
  /** Misha Kiiatkin's tree (kiiatkin.ts); without it only Bruno's three kinds grow. */
  terrainTree?: TerrainTreeModel | null;
}

/** Leaf balls per tree kind, from his models. */
const LEAVES_PER_TREE = Math.max(
  ...TREE_KINDS.map((k) => FOLIO_TREES[k].leaves.length),
);

type Owned = [{ release(slot: number): void }, number];

export class Props {
  readonly foliage: FolioFoliage;
  /** Basalt, fences, lamps, camps, windmills and the rest (kit.ts). */
  readonly kit: Kit;
  /** Misha Kiiatkin's tree, or null when its file didn't load. */
  readonly terrainTrees: InstancePool | null = null;
  private readonly rocks: Pool;
  private readonly rockGeo: BufferGeometry;
  private readonly owned = new Map<string, Owned[]>();
  /** Instances placed but not shown because a pool was full. */
  overflow = 0;

  constructor(
    private readonly world: World,
    group: Group,
    private readonly opts: PropsOptions,
  ) {
    // Per-chunk budgets; pools are sized for every chunk that can be loaded.
    const per = (n: number) =>
      Math.ceil(n * opts.maxChunks * opts.density) + 16;
    const trees = { oak: per(8), birch: per(7), cherry: per(6) };
    this.foliage = new FolioFoliage(group, {
      ctx: opts.shading,
      shadows: opts.shadows,
      trunkCapacity: trees,
      leafCapacity: {
        oak: trees.oak * LEAVES_PER_TREE,
        birch: trees.birch * LEAVES_PER_TREE,
        cherry: trees.cherry * LEAVES_PER_TREE,
        bush: per(20),
      },
      flowerCapacity: per(48),
    });
    if (opts.terrainTree) {
      const pool = new InstancePool(opts.terrainTree.geometry, per(5));
      pool.mesh.material = terrainTreeMaterial(
        opts.shading,
        pool,
        opts.terrainTree,
        this.foliage.wind,
        this.foliage.perlin,
      );
      pool.mesh.castShadow = opts.shadows;
      pool.mesh.receiveShadow = true;
      group.add(pool.mesh);
      this.terrainTrees = pool;
    }

    this.rockGeo = rockGeometry(3);
    const cap = per(12);
    const tint = new InstancedBufferAttribute(
      new Float32Array(cap * 3).fill(1),
      3,
    );
    tint.setUsage(DynamicDrawUsage);
    const mat = new MeshLambertNodeMaterial({ flatShading: true });
    const t = instancedBufferAttribute(tint, "vec3") as unknown as Node<"vec3">;
    mat.colorNode = vec4(attribute<"vec3">("color", "vec3").mul(t), 1);
    this.rocks = new Pool(this.rockGeo, mat, cap, tint);
    this.rocks.mesh.castShadow = opts.shadows;
    this.rocks.mesh.receiveShadow = true;
    group.add(this.rocks.mesh);

    this.kit = new Kit(group, {
      ctx: opts.shading,
      wind: this.foliage.wind,
      night: opts.night,
      maxChunks: opts.maxChunks,
      density: opts.density,
      shadows: opts.shadows,
    });
  }

  /** Total instances in use, per kind. */
  counts(): Record<PropKind, number> {
    const f = this.foliage;
    return {
      oak: f.trunks.oak.used,
      birch: f.trunks.birch.used,
      cherry: f.trunks.cherry.used,
      terrainTree: this.terrainTrees?.used ?? 0,
      bush: f.leaves.bush.used,
      flowers: f.flowers.used,
      rock: this.rocks.used,
      ...this.kit.counts(),
    };
  }

  private slot(owned: Owned[], pool: InstancePool): number {
    const s = pool.alloc();
    if (s < 0) {
      this.overflow++;
      return -1;
    }
    owned.push([pool, s]);
    return s;
  }

  /** One of his trees: trunk plus its leaf balls, turned by `yaw` and scaled by `scale`. */
  private tree(
    owned: Owned[],
    kind: TreeKind,
    x: number,
    z: number,
    scale: number,
    yaw: number,
  ): void {
    const f = this.foliage;
    const y = this.world.height(x, z) - 0.15;
    const leaves = FOLIO_TREES[kind].leaves;
    // Check room first so a tree never shows without its leaves.
    if (
      f.trunks[kind].used >= f.trunks[kind].capacity ||
      f.leaves[kind].used + leaves.length > f.leaves[kind].capacity
    ) {
      this.overflow++;
      return;
    }
    const s = this.slot(owned, f.trunks[kind]);
    f.trunks[kind].set(s, x, y, z, scale, yaw, y);
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    let i = 0;
    for (const [lx, ly, lz, ls] of leaves) {
      const slot = this.slot(owned, f.leaves[kind]);
      // Same rotation as the trunk shader (yaw about y).
      const wx = x + (lx * c + lz * sn) * scale;
      const wz = z + (lz * c - lx * sn) * scale;
      const roll =
        hash2(Math.round(x * 10) + i, Math.round(z * 10), 911) * Math.PI * 2;
      f.leaves[kind].set(slot, wx, y + ly * scale, wz, ls * scale, roll, y);
      i++;
    }
  }

  /** Misha Kiiatkin's tree: one instance, the shader does the rest. */
  private terrainTree(
    owned: Owned[],
    x: number,
    z: number,
    scale: number,
    yaw: number,
  ): void {
    const pool = this.terrainTrees!;
    const s = this.slot(owned, pool);
    if (s < 0) return;
    const y = this.world.height(x, z) - 0.15;
    pool.set(s, x, y, z, scale, yaw, y);
  }

  private rock(
    owned: Owned[],
    x: number,
    z: number,
    scale: number,
    yaw: number,
    tilt: number,
    r: number,
  ): void {
    const pool = this.rocks;
    const slot = pool.alloc();
    if (slot < 0) {
      this.overflow++;
      return;
    }
    _p.set(x, this.world.height(x, z) - 0.25 * scale, z);
    _q.setFromAxisAngle(_up, yaw);
    if (tilt)
      _q.multiply(
        new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), tilt),
      );
    _s.set(scale, scale * (0.8 + r * 0.5), scale);
    pool.mesh.setMatrixAt(slot, _m.compose(_p, _q, _s));
    const c =
      ROCK_TINTS[Math.floor(r * ROCK_TINTS.length) % ROCK_TINTS.length]!;
    const v = 0.9 + 0.2 * ((r * 7.31) % 1);
    pool.tint.setXYZ(slot, c[0] * v, c[1] * v, c[2] * v);
    pool.dirty = true;
    owned.push([pool, slot]);
  }

  /** Scatters the props of one chunk (deterministic per chunk), the work of one "props" job step. */
  place(c: Chunk): void {
    if (c.propsPlaced) return;
    const w = this.world;
    const f = this.foliage;
    const owned: Owned[] = [];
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
        // Tree: in forests, now and then alone in the open.
        {
          const x = x0 + (i + 0.15 + 0.7 * h(1)) * cell;
          const z = z0 + (j + 0.15 + 0.7 * h(2)) * cell;
          if (w.canGrow(x, z)) {
            const fo = w.forest(x, z);
            const ny = w.normalY(x, z, 1.5);
            const p = fo > 0.52 ? 0.45 + (fo - 0.52) * 1.6 : 0.04;
            if (h(3) < p * d && ny > 0.8) {
              const r = h(4);
              const scale = 0.8 + 0.35 * h(5);
              if (this.terrainTrees && r >= 0.78) {
                this.terrainTree(owned, x, z, scale, h(6) * 6.283);
              } else {
                const q = this.terrainTrees ? r / 0.78 : r;
                const kind: TreeKind =
                  q < 0.4 ? "oak" : q < 0.75 ? "birch" : "cherry";
                this.tree(owned, kind, x, z, scale, h(6) * 6.283);
              }
            }
          }
        }
        // Bush: his foliage ball, half sunk into the ground.
        {
          const x = x0 + (i + h(8)) * cell;
          const z = z0 + (j + h(9)) * cell;
          if (
            w.canGrow(x, z) &&
            h(10) < (0.2 + w.forest(x, z) * 0.25) * d &&
            w.normalY(x, z) > 0.78
          ) {
            const scale = 0.75 + 0.35 * h(11);
            const y = w.height(x, z);
            const s = this.slot(owned, f.leaves.bush);
            if (s >= 0)
              f.leaves.bush.set(
                s,
                x,
                y + 0.35 * scale,
                z,
                scale,
                h(12) * 6.283,
                y,
              );
          }
        }
        // Rock: more on steep ground, a few anywhere (none on the road).
        {
          const x = x0 + (i + h(14)) * cell;
          const z = z0 + (j + h(15)) * cell;
          const ny = w.normalY(x, z, 1.5);
          const p = ny < 0.86 ? 0.45 : 0.09;
          if (
            Math.abs(w.roadDistance(x, z)) > 4.2 &&
            h(16) < p * d
          ) {
            const big = h(17) > 0.85;
            this.rock(
              owned,
              x,
              z,
              big ? 1.6 + 1.4 * h(18) : 0.35 + 0.8 * h(18),
              h(19) * 6.283,
              (h(20) - 0.5) * 0.4,
              h(21),
            );
          }
        }
        // Flowers: his clusters of 3 to 10 within 1.5 m, on open grass.
        {
          const cx = x0 + (i + h(22)) * cell;
          const cz = z0 + (j + h(23)) * cell;
          if (
            h(24) < 0.12 * d &&
            w.canGrow(cx, cz) &&
            w.ground(cx, cz, w.normalY(cx, cz)) === "grass"
          ) {
            const n = 3 + Math.floor(h(25) * 8);
            for (let k = 0; k < n; k++) {
              const q = (m: number) =>
                hash2(gx * 13 + k, gz * 17 + m, w.seed + 4241);
              const x = cx + (q(1) - 0.5) * 3;
              const z = cz + (q(2) - 0.5) * 3;
              if (Math.abs(w.roadDistance(x, z)) < 3.2)
                continue;
              const y = w.height(x, z);
              const s = this.slot(owned, f.flowers);
              if (s >= 0)
                f.flowers.set(
                  s,
                  x,
                  y + 0.25,
                  z,
                  0.6 + 0.4 * q(3),
                  q(4) * 6.283,
                  y,
                );
            }
          }
        }
      }
    }
    // The kit: landmarks, things along the road, small things on the grass.
    for (const p of planKit(w, c.cx, c.cz, CHUNK_SIZE, d)) {
      const pool = this.kit.pools[p.kind];
      const s = this.slot(owned, pool);
      if (s < 0) continue;
      const y = w.height(p.x, p.z);
      pool.set(s, p.x, y - p.sink * p.scale, p.z, p.scale, p.yaw, y);
    }
    this.owned.set(c.key, owned);
    c.propsPlaced = true;
  }

  /** Gives a dropped chunk's slots back. */
  release(c: Chunk): void {
    const owned = this.owned.get(c.key);
    if (!owned) return;
    for (const [pool, slot] of owned) pool.release(slot);
    this.owned.delete(c.key);
  }

  /** Uploads changed instance buffers; call once per frame after place/release. */
  flush(): void {
    this.foliage.flush();
    this.terrainTrees?.flush();
    this.kit.flush();
    this.rocks.flush();
  }

  dispose(): void {
    this.foliage.dispose();
    if (this.terrainTrees) {
      this.terrainTrees.mesh.removeFromParent();
      this.terrainTrees.geometry.dispose();
      (this.terrainTrees.mesh.material as MeshLambertNodeMaterial).dispose();
      this.opts.terrainTree?.alpha.dispose();
    }
    this.kit.dispose();
    this.rocks.mesh.removeFromParent();
    this.rocks.mesh.dispose();
    (this.rocks.mesh.material as MeshLambertNodeMaterial).dispose();
    this.rockGeo.dispose();
    this.owned.clear();
  }
}
