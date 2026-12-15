/**
 * Grass near the jeep: a 7 x 7 grid of 8 m tiles that follows it. Every tile
 * owns a fixed block of blade instances. When the jeep moves on, the tiles
 * that fell behind are reused for the ground ahead: the "grass" job lays out
 * their blades again (position on the height field, lean, colour from the
 * ground). A starved grass job leaves bare ground at the front edge for a
 * moment; the blades fade out with distance so the edge is soft.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshLambertNodeMaterial,
  Quaternion,
  Vector3,
  type Group,
  type Node,
} from 'three/webgpu';
import {
  distance,
  float,
  instanceIndex,
  instancedBufferAttribute,
  mix,
  positionLocal,
  renderGroup,
  sin,
  smoothstep,
  time,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { PALETTE, linear, mixRgb } from './palette';
import { hash2, type World } from './terrain';

export const GRASS_TILE = 8;
const GRID = 7;

function bladeGeometry(): BufferGeometry {
  // A tapered blade, 3 triangles, base at y = 0, height 1, width 0.12.
  const w = 0.06;
  const pos = [-w, 0, 0, w, 0, 0, -w * 0.7, 0.45, 0.02, w * 0.7, 0.45, 0.02, 0, 1, 0.08];
  const uvs = [0, 0, 1, 0, 0, 0.45, 1, 0.45, 0.5, 1];
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  // Both windings, so the back is a front face too: with side: DoubleSide the
  // back would get its normal flipped downwards and turn dark.
  g.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4, 2, 1, 0, 3, 1, 2, 4, 3, 2]);
  return g;
}

interface Tile {
  /** World tile coordinates this block currently holds. */
  tx: number;
  tz: number;
  /** Needs laying out again. */
  dirty: boolean;
}

const ZERO = new Matrix4().makeScale(0, 0, 0);
const _m = new Matrix4();
const _q = new Quaternion();
const _q2 = new Quaternion();
const _p = new Vector3();
const _s = new Vector3();
const _y = new Vector3(0, 1, 0);
const _x = new Vector3(1, 0, 0);

const COL = {
  light: linear(PALETTE.grassLight),
  dark: linear(PALETTE.grassDark),
  dry: linear(PALETTE.dryGrass),
};

export class Grass {
  readonly mesh: InstancedMesh;
  private readonly tint: InstancedBufferAttribute;
  /** Blade root (world x, z) per instance, for the wind phase and the distance fade. */
  private readonly root: InstancedBufferAttribute;
  private readonly tiles: Tile[] = [];
  private readonly material: MeshLambertNodeMaterial;
  /** Where the blades fade out, for the shader. renderGroup: refreshed every render (see index.ts). */
  readonly focus = uniform(new Vector3()).setGroup(renderGroup);
  private cx = Number.NaN;
  private cz = Number.NaN;
  private uploadPending = false;

  constructor(
    private readonly world: World,
    group: Group,
    private readonly perTile: number,
  ) {
    const n = GRID * GRID * perTile;
    const geo = bladeGeometry();
    this.tint = new InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this.tint.setUsage(DynamicDrawUsage);
    this.root = new InstancedBufferAttribute(new Float32Array(n * 2), 2);
    this.root.setUsage(DynamicDrawUsage);
    const root = instancedBufferAttribute(this.root, 'vec2') as unknown as Node<'vec2'>;
    const m = new MeshLambertNodeMaterial();
    const t = instancedBufferAttribute(this.tint, 'vec3') as unknown as Node<'vec3'>;
    const tip = uv().y;
    m.colorNode = vec4(t.mul(mix(float(0.78), float(1.12), tip)), 1);
    // Sway with the wind, more at the tip; shrink with distance from the jeep.
    const sway = sin(time.mul(1.7).add(float(instanceIndex).mul(0.731)))
      .mul(0.08)
      .add(sin(time.mul(0.6).add(root.x.mul(0.05)).add(root.y.mul(0.04))).mul(0.12));
    const bend = tip.mul(tip);
    const swayed = positionLocal.add(vec3(sway.mul(bend), 0, sway.mul(bend).mul(0.5)));
    // Fade by shrinking (no transparency): blades within 18 m full size, gone by 27 m.
    const fade = smoothstep(27, 18, distance(root, vec2(this.focus.x, this.focus.z)));
    m.positionNode = swayed.mul(vec3(1, fade, 1));
    this.material = m;
    this.mesh = new InstancedMesh(geo, m, n);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.layers.set(1);
    for (let i = 0; i < n; i++) this.mesh.setMatrixAt(i, ZERO);
    for (let i = 0; i < GRID * GRID; i++) this.tiles.push({ tx: Number.NaN, tz: Number.NaN, dirty: false });
    group.add(this.mesh);
  }

  /** Every frame: which world tiles should be around (x, z); marks blocks that must be laid out again. */
  focusOn(x: number, z: number): void {
    this.focus.value.set(x, 0, z);
    const cx = Math.floor(x / GRASS_TILE);
    const cz = Math.floor(z / GRASS_TILE);
    if (cx === this.cx && cz === this.cz) return;
    this.cx = cx;
    this.cz = cz;
    const half = (GRID - 1) / 2;
    for (let j = -half; j <= half; j++) {
      for (let i = -half; i <= half; i++) {
        const tx = cx + i;
        const tz = cz + j;
        // Each world tile always maps to the same block, so tiles that stay in range keep their blades.
        const b = (((tx % GRID) + GRID) % GRID) + (((tz % GRID) + GRID) % GRID) * GRID;
        const tile = this.tiles[b]!;
        if (tile.tx !== tx || tile.tz !== tz) {
          tile.tx = tx;
          tile.tz = tz;
          tile.dirty = true;
        }
      }
    }
  }

  /** Tiles waiting to be laid out. */
  get pending(): number {
    let n = 0;
    for (const t of this.tiles) if (t.dirty) n++;
    return n;
  }

  /** Lays out up to `count` dirty tiles, nearest first. The "grass" job. */
  layout(count: number): number {
    const dirty = this.tiles
      .map((t, b) => ({ t, b }))
      .filter(e => e.t.dirty)
      .sort((a, b) => (a.t.tx - this.cx) ** 2 + (a.t.tz - this.cz) ** 2 - ((b.t.tx - this.cx) ** 2 + (b.t.tz - this.cz) ** 2));
    let done = 0;
    for (const { t, b } of dirty) {
      if (done >= count) break;
      this.layTile(t, b);
      t.dirty = false;
      done++;
    }
    if (done > 0) this.uploadPending = true;
    return done;
  }

  private layTile(t: Tile, block: number): void {
    const w = this.world;
    const base = block * this.perTile;
    const x0 = t.tx * GRASS_TILE;
    const z0 = t.tz * GRASS_TILE;
    for (let k = 0; k < this.perTile; k++) {
      const h1 = hash2(t.tx * 4096 + k, t.tz, 11);
      const h2 = hash2(t.tx, t.tz * 4096 + k, 23);
      const h3 = hash2(k, t.tx ^ t.tz, 37);
      const x = x0 + h1 * GRASS_TILE;
      const z = z0 + h2 * GRASS_TILE;
      const ny = w.normalY(x, z, 0.8);
      const kind = w.ground(x, z, ny);
      if (kind === 'dirt' || kind === 'rock') {
        this.mesh.setMatrixAt(base + k, ZERO);
        continue;
      }
      const y = w.height(x, z) - 0.05;
      _p.set(x, y, z);
      _q.setFromAxisAngle(_y, h3 * 6.283);
      _q2.setFromAxisAngle(_x, (h1 - 0.5) * 0.5);
      _q.multiply(_q2);
      const hgt = (kind === 'dry' ? 0.42 : 0.3) + h2 * 0.3;
      _s.set(1 + h3, hgt, 1);
      this.mesh.setMatrixAt(base + k, _m.compose(_p, _q, _s));
      const mt = w.mottle(x, z);
      const c =
        kind === 'dry'
          ? mixRgb(COL.dry, COL.light, h3 * 0.4)
          : mixRgb(COL.light, COL.dark, Math.min(1, Math.max(0, mt * 1.1 - 0.15 + (h3 - 0.5) * 0.3)));
      this.tint.setXYZ(base + k, c[0], c[1], c[2]);
      this.root.setXY(base + k, x, z);
    }
  }

  /** Uploads the instance buffers if any tile changed. */
  flush(): void {
    if (!this.uploadPending) return;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.tint.needsUpdate = true;
    this.root.needsUpdate = true;
    this.uploadPending = false;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
    this.material.dispose();
  }
}
