/**
 * The two shrine puzzles in the Tanglewood, and the seal they open.
 *
 * West of the shrine, a sun stone shines a beam east across a grid of stone
 * mirrors. Each mirror sits on a turning base; the talk button turns it a
 * quarter. Turn them so the beam bends round to the crystal post and the post
 * lights up.
 *
 * East of the shrine, two stone blocks sit in a walled yard with two pressure
 * pads. Walk into a block for a moment and it slides one step, as long as
 * nothing is in the way. Put both blocks on the pads. A stone at the gate puts
 * the blocks back if they get stuck.
 *
 * Six bars of light stand round the spark core's pedestal. Each solved puzzle
 * turns its three bars gold; with both solved, the bars sink and the core can
 * be taken. Everything is our own design (stone, brass and glass), no living
 * things.
 *
 * Who runs what: collisions and the talk button run in the mandatory player
 * job; turning, sliding, the beam trace and the glow run in the "puzzles" job,
 * which the scheduler can delay or skip.
 */
import {
  AdditiveBlending,
  BoxGeometry,
  Color,
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OctahedronGeometry,
  type BufferGeometry,
  type Vector3,
} from 'three/webgpu';
import type { Hud } from './hud';
import type { Input, Player } from './player';
import { height, WOOD, type Colliders } from './world';

const CELL = 1.5;

const std = (color: number, rough = 0.8, metal = 0, emissive?: number, glow = 0) => {
  const m = new MeshStandardMaterial({ color, roughness: rough, metalness: metal, flatShading: true });
  if (emissive !== undefined) {
    m.emissive = new Color(emissive);
    m.emissiveIntensity = glow;
  }
  return m;
};
const part = (geo: BufferGeometry, m: MeshStandardMaterial | MeshBasicMaterial, shadow = true) => {
  const x = new Mesh(geo, m);
  x.castShadow = shadow;
  x.receiveShadow = true;
  return x;
};

const STONE = std(0x9c958a, 0.85);
const STONE_DARK = std(0x7b756c, 0.9);
const MOSS = std(0x6f8f3a, 0.95);
const BRASS = std(0xd2a04a, 0.35, 0.4);
// The yard walls sit low and dark so the warm push-blocks stand out against them.
const WALL = std(0x6c675f, 0.95);
const WALL_DARK = std(0x5d5952, 0.95);
const SAND = std(0xd8b483, 0.8);
const SAND_DARK = std(0xb98f5c, 0.85);
const GLASS = std(0xcfe6ee, 0.12, 0.7);

const BEAM_COLOR = 0xffd98a;
const SEAL_IDLE = 0x5fd0c8;
const SEAL_DONE = 0xffc65a;

type Dir = { i: number; j: number };

interface Mirror {
  i: number;
  j: number;
  /** 0 turns (di,dj) into (-dj,-di); 1 turns it into (dj,di). */
  state: 0 | 1;
  spin: Group;
  angle: number;
  root: Group;
}

interface Block {
  i: number;
  j: number;
  /** Start cell, for the reset stone. */
  i0: number;
  j0: number;
  mesh: Group;
  /** Slide from (fi,fj) to (i,j); k runs 0 to 1. */
  fi: number;
  fj: number;
  k: number;
}

interface Pad {
  i: number;
  j: number;
  glow: MeshStandardMaterial;
}

export interface PuzzleHooks {
  onSound(kind: 'turn' | 'grind' | 'checkpoint' | 'seal', at: { x: number; y: number; z: number }): void;
  /** One puzzle was solved (1 or 2 done so far). */
  onSolved(which: 'beam' | 'blocks', done: number): void;
  /** Both done: the seal sinks and the core is free. */
  onOpen(): void;
}

export class Puzzles {
  readonly group = new Group();
  beamSolved = false;
  blocksSolved = false;
  /** True when a puzzle thing is what the talk button would use. */
  near = false;
  /** False once the seal has sunk. */
  sealed = true;

  // ---- light beam ----
  private readonly B = WOOD.beams;
  private readonly beamY: number;
  private readonly mirrors: Mirror[] = [];
  private readonly emitter = { i: 0, j: 0, dir: { i: 1, j: 0 } as Dir };
  private readonly receptor = { i: 6, j: -1 };
  private readonly receptorGlow: MeshStandardMaterial;
  private readonly shaft: Mesh;
  private readonly beams: Mesh[] = [];
  private readonly halos: Mesh[] = [];
  /** Cells the beam passes through, for drawing; filled by trace(). */
  private path: { i: number; j: number }[] = [];
  private lit = false;

  // ---- push blocks ----
  private readonly K = WOOD.blocks;
  private readonly blocks: Block[] = [];
  private readonly pads: Pad[] = [];
  private readonly pillars = [{ i: 3, j: 2 }];
  private readonly resetAt: { x: number; z: number };
  private pushTime = 0;
  private pushKey = '';

  // ---- seal ----
  private readonly bars: Mesh[] = [];
  private readonly barMats: MeshStandardMaterial[] = [];
  private sink = -1;

  constructor(
    colliders: Colliders,
    private readonly hud: Hud,
    private readonly hooks: PuzzleHooks,
  ) {
    const B = this.B;
    this.beamY = height(B.x + 4.5, B.z + 1.5) + 1.05;

    // A worn stone floor under the beam grid, so it reads as one place.
    for (let i = -1; i <= 7; i++)
      for (let j = -1; j <= 3; j++) {
        if ((i + j) % 3 === 0) continue;
        const { x, z } = this.beamCell(i, j);
        const tile = part(new BoxGeometry(CELL * 0.92, 0.12, CELL * 0.92), (i * 7 + j) % 4 ? STONE : STONE_DARK, false);
        tile.position.set(x, height(x, z) + 0.02, z);
        tile.rotation.y = ((i * 13 + j * 7) % 5 - 2) * 0.03;
        this.group.add(tile);
      }

    // The sun stone: a squat block with a crystal set in its east face.
    {
      const { x, z } = this.beamCell(0, 0);
      const y = height(x, z);
      const g = new Group();
      g.position.set(x, y, z);
      const body = part(new BoxGeometry(1.0, 1.3, 1.0), STONE);
      body.position.y = 0.65;
      const cap = part(new BoxGeometry(1.15, 0.22, 1.15), STONE_DARK);
      cap.position.y = 1.38;
      const moss = part(new BoxGeometry(0.7, 0.1, 0.9), MOSS);
      moss.position.set(-0.15, 1.53, 0.05);
      const ring = part(new CylinderGeometry(0.3, 0.3, 0.1, 8), BRASS);
      ring.rotation.z = Math.PI / 2;
      ring.position.set(0.52, this.beamY - y, 0);
      const gem = part(new OctahedronGeometry(0.2, 0), std(0xffe6a0, 0.2, 0, BEAM_COLOR, 2.2), false);
      gem.position.set(0.58, this.beamY - y, 0);
      gem.scale.set(0.7, 1, 1);
      g.add(body, cap, moss, ring, gem);
      this.group.add(g);
      colliders.add({ x, z, r: 0.7 });
    }

    // The crystal post the beam has to reach.
    {
      const { x, z } = this.beamCell(this.receptor.i, this.receptor.j);
      const y = height(x, z);
      const g = new Group();
      g.position.set(x, y, z);
      const post = part(new CylinderGeometry(0.32, 0.42, this.beamY - y - 0.2, 6), STONE);
      post.position.y = (this.beamY - y - 0.2) / 2;
      const cup = part(new CylinderGeometry(0.4, 0.26, 0.22, 6), BRASS);
      cup.position.y = this.beamY - y - 0.12;
      this.receptorGlow = std(0x9fe6ff, 0.15, 0, 0x7fd8ff, 0.15);
      const crystal = part(new OctahedronGeometry(0.3, 0), this.receptorGlow, false);
      crystal.position.y = this.beamY - y + 0.18;
      crystal.scale.set(0.8, 1.3, 0.8);
      g.add(post, cup, crystal);
      this.shaft = part(
        new CylinderGeometry(0.12, 0.2, 9, 8, 1, true),
        new MeshBasicMaterial({ color: 0xbfeaff, transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false }),
        false,
      );
      this.shaft.position.y = this.beamY - y + 4.8;
      g.add(this.shaft);
      this.group.add(g);
      colliders.add({ x, z, r: 0.5 });
    }

    // The mirrors. Wrong to start with; A \, B \, C / solves it. D is a decoy.
    const set: [number, number, 0 | 1][] = [
      [3, 0, 0],
      [3, 3, 0],
      [6, 3, 1],
      [0, 3, 1],
    ];
    for (const [i, j, state] of set) {
      const { x, z } = this.beamCell(i, j);
      const y = height(x, z);
      const root = new Group();
      root.position.set(x, y, z);
      const base = part(new CylinderGeometry(0.5, 0.58, 0.32, 8), STONE_DARK);
      base.position.y = 0.16;
      const disc = part(new CylinderGeometry(0.44, 0.44, 0.08, 8), BRASS);
      disc.position.y = 0.36;
      root.add(base, disc);
      const spin = new Group();
      spin.position.y = 0.4;
      const panelY = this.beamY - y - 0.4;
      for (const s of [-1, 1]) {
        const postM = part(new BoxGeometry(0.1, panelY + 0.5, 0.1), BRASS);
        postM.position.set(s * 0.5, (panelY + 0.5) / 2, 0);
        spin.add(postM);
      }
      const top = part(new BoxGeometry(1.12, 0.1, 0.12), BRASS);
      top.position.y = panelY + 0.5;
      const panel = part(new BoxGeometry(0.9, 0.85, 0.06), GLASS);
      panel.position.y = panelY;
      const back = part(new BoxGeometry(0.92, 0.87, 0.03), STONE_DARK);
      back.position.set(0, panelY, -0.05);
      spin.add(top, panel, back);
      root.add(spin);
      const angle = this.mirrorAngle(state);
      spin.rotation.y = angle;
      this.group.add(root);
      this.mirrors.push({ i, j, state, spin, angle, root });
      colliders.add({ x, z, r: 0.55 });
    }

    // Beam segments: a bright core inside a soft glow.
    const coreMat = new MeshBasicMaterial({ color: 0xfff2c8 });
    const haloMat = new MeshBasicMaterial({ color: BEAM_COLOR, transparent: true, opacity: 0.45, blending: AdditiveBlending, depthWrite: false });
    const box = new BoxGeometry(1, 1, 1);
    for (let n = 0; n < 16; n++) {
      const b = part(box, coreMat, false);
      const h = part(box, haloMat, false);
      b.visible = h.visible = false;
      b.castShadow = h.castShadow = false;
      this.beams.push(b);
      this.halos.push(h);
      this.group.add(b, h);
    }

    // ---- The block yard ----
    const K = this.K;
    for (let i = -1; i <= 6; i++)
      for (let j = -1; j <= 5; j++) {
        const edge = i === -1 || i === 6 || j === -1 || j === 5;
        if (!edge) continue;
        if (i === -1 && j === 2) continue; // the gate, facing the shrine
        const { x, z } = this.blockCell(i, j);
        const y = height(x, z);
        const h = 0.42 + ((i * 5 + j * 3) % 3) * 0.1;
        const wall = part(new BoxGeometry(CELL * 0.98, h, CELL * 0.98), (i + j) % 2 ? WALL : WALL_DARK);
        wall.position.set(x, y + h / 2 - 0.05, z);
        this.group.add(wall);
        if ((i * 3 + j) % 4 === 0) {
          const m = part(new BoxGeometry(CELL * 0.8, 0.08, CELL * 0.7), MOSS);
          m.position.set(x, y + h - 0.02, z);
          this.group.add(m);
        }
        colliders.add({ x, z, r: 0.85 });
      }
    // Floor slabs.
    for (let i = 0; i <= 5; i++)
      for (let j = 0; j <= 4; j++) {
        const { x, z } = this.blockCell(i, j);
        const tile = part(new BoxGeometry(CELL * 0.94, 0.1, CELL * 0.94), (i + j) % 2 ? STONE : STONE_DARK, false);
        tile.position.set(x, height(x, z) + 0.02, z);
        this.group.add(tile);
      }
    for (const p of [{ i: 2, j: 3 }, { i: 3, j: 1 }]) {
      const { x, z } = this.blockCell(p.i, p.j);
      const y = height(x, z);
      const plate = part(new BoxGeometry(1.25, 0.08, 1.25), STONE_DARK, false);
      plate.position.set(x, y + 0.1, z);
      const glow = std(0x6a6458, 0.5, 0, SEAL_IDLE, 0.25);
      const rune = part(new BoxGeometry(0.9, 0.04, 0.9), glow, false);
      rune.position.set(x, y + 0.15, z);
      rune.rotation.y = Math.PI / 4;
      this.group.add(plate, rune);
      this.pads.push({ ...p, glow });
    }
    for (const p of this.pillars) {
      const { x, z } = this.blockCell(p.i, p.j);
      const y = height(x, z);
      const pil = part(new CylinderGeometry(0.5, 0.6, 1.6, 7), STONE);
      pil.position.set(x, y + 0.8, z);
      const ring = part(new CylinderGeometry(0.56, 0.56, 0.12, 7), BRASS);
      ring.position.set(x, y + 1.2, z);
      this.group.add(pil, ring);
      colliders.add({ x, z, r: 0.75 });
    }
    for (const [i, j] of [
      [2, 1],
      [4, 3],
    ] as const) {
      const mesh = new Group();
      const body = part(new BoxGeometry(1.36, 1.2, 1.36), SAND);
      body.position.y = 0.6;
      const band = part(new BoxGeometry(1.4, 0.14, 1.4), BRASS);
      band.position.y = 0.92;
      const face = part(new BoxGeometry(1.38, 0.5, 1.38), SAND_DARK);
      face.position.y = 0.3;
      // A diamond rune on top, the same shape as the pads it belongs on.
      const top = part(new BoxGeometry(0.62, 0.06, 0.62), std(0x6a6458, 0.5, 0, SEAL_IDLE, 0.7), false);
      top.position.y = 1.22;
      top.rotation.y = Math.PI / 4;
      mesh.add(body, band, face, top);
      this.group.add(mesh);
      this.blocks.push({ i, j, i0: i, j0: j, mesh, fi: i, fj: j, k: 1 });
    }
    this.placeBlocks();
    // The reset stone, just outside the gate.
    {
      const { x, z } = this.blockCell(-2, 3.4);
      const y = height(x, z);
      const st = part(new CylinderGeometry(0.3, 0.4, 0.9, 6), STONE);
      st.position.set(x, y + 0.45, z);
      const knob = part(new OctahedronGeometry(0.18, 0), std(0xc9e4ea, 0.2, 0, SEAL_IDLE, 0.8), false);
      knob.position.set(x, y + 1.05, z);
      this.group.add(st, knob);
      colliders.add({ x, z, r: 0.4 });
      this.resetAt = { x, z };
    }

    // ---- The seal round the core ----
    const S = WOOD.shrine;
    const sy = height(S.x, S.z);
    for (let n = 0; n < 6; n++) {
      const a = (n / 6) * Math.PI * 2 + Math.PI / 6;
      const mat = std(0xdff6f2, 0.3, 0, SEAL_IDLE, 1.3);
      const bar = part(new BoxGeometry(0.16, 1.9, 0.16), mat, false);
      bar.position.set(S.x + Math.cos(a) * 1.08, sy + 0.95, S.z + Math.sin(a) * 1.08);
      bar.rotation.y = -a;
      this.bars.push(bar);
      this.barMats.push(mat);
      this.group.add(bar);
    }
    this.trace();
  }

  // ---- grid helpers ----

  private beamCell(i: number, j: number): { x: number; z: number } {
    return { x: this.B.x + i * CELL, z: this.B.z + j * CELL };
  }

  private blockCell(i: number, j: number): { x: number; z: number } {
    return { x: this.K.x + i * CELL, z: this.K.z + j * CELL };
  }

  /** Panel angle for a mirror state: the panel lies along (1,-1) or (1,1). */
  private mirrorAngle(state: 0 | 1): number {
    return state === 0 ? Math.PI / 4 : -Math.PI / 4;
  }

  /** Walks the beam cell by cell from the sun stone, bending at mirrors. */
  private trace(): boolean {
    const path: { i: number; j: number }[] = [{ i: this.emitter.i, j: this.emitter.j }];
    let { i, j } = this.emitter;
    let d: Dir = { ...this.emitter.dir };
    let hit = false;
    for (let step = 0; step < 30; step++) {
      i += d.i;
      j += d.j;
      if (i < -2 || i > 7 || j < -3 || j > 5) {
        path.push({ i, j });
        break;
      }
      if (i === this.receptor.i && j === this.receptor.j) {
        path.push({ i, j });
        hit = true;
        break;
      }
      if (i === this.emitter.i && j === this.emitter.j) {
        path.push({ i, j });
        break;
      }
      const m = this.mirrors.find(x => x.i === i && x.j === j);
      if (m) {
        path.push({ i, j });
        d = m.state === 0 ? { i: -d.j, j: -d.i } : { i: d.j, j: d.i };
      }
    }
    this.path = path;
    return hit;
  }

  private placeBlocks(): void {
    for (const b of this.blocks) {
      const e = b.k < 1 ? 1 - (1 - b.k) * (1 - b.k) : 1;
      const a = this.blockCell(b.fi, b.fj);
      const c = this.blockCell(b.i, b.j);
      const x = a.x + (c.x - a.x) * e;
      const z = a.z + (c.z - a.z) * e;
      b.mesh.position.set(x, height(x, z) + 0.06, z);
    }
  }

  private blockFree(i: number, j: number, self: Block): boolean {
    if (i < 0 || i > 5 || j < 0 || j > 4) return false;
    if (this.pillars.some(p => p.i === i && p.j === j)) return false;
    return !this.blocks.some(b => b !== self && b.i === i && b.j === j);
  }

  // ---- mandatory part, in the player job ----

  /** Keeps Pip out of the blocks and pushes a block after a short shove. */
  collide(player: Player, dt: number): void {
    const p = player.pos;
    const r = player.bot.radius * 0.8;
    let pushing = '';
    for (const b of this.blocks) {
      const c = b.mesh.position;
      const half = 0.7;
      const qx = Math.max(c.x - half, Math.min(p.x, c.x + half));
      const qz = Math.max(c.z - half, Math.min(p.z, c.z + half));
      const dx = p.x - qx;
      const dz = p.z - qz;
      const d = Math.hypot(dx, dz);
      if (d >= r) continue;
      // Out along the face Pip touched.
      let nx = 0;
      let nz = 0;
      if (d > 1e-4) {
        nx = dx / d;
        nz = dz / d;
      } else {
        const ox = p.x - c.x;
        const oz = p.z - c.z;
        if (Math.abs(ox) > Math.abs(oz)) nx = Math.sign(ox) || 1;
        else nz = Math.sign(oz) || 1;
      }
      p.x = qx + nx * r;
      p.z = qz + nz * r;
      // A shove: walking into a flat face along a grid axis.
      if (b.k < 1 || this.blocksSolved) continue;
      const axisX = Math.abs(nx) > 0.92;
      const axisZ = Math.abs(nz) > 0.92;
      if (!axisX && !axisZ) continue;
      const di = axisX ? -Math.sign(nx) : 0;
      const dj = axisZ ? -Math.sign(nz) : 0;
      const into = player.vel.x * di + player.vel.z * dj;
      if (into < 1.2) continue;
      pushing = `${this.blocks.indexOf(b)}:${di},${dj}`;
      if (pushing === this.pushKey) this.pushTime += dt;
      else this.pushTime = 0;
      if (this.pushTime > 0.35 && this.blockFree(b.i + di, b.j + dj, b)) {
        b.fi = b.i;
        b.fj = b.j;
        b.i += di;
        b.j += dj;
        b.k = 0;
        this.pushTime = 0;
        this.hooks.onSound('grind', b.mesh.position);
      }
    }
    this.pushKey = pushing;
    if (!pushing) this.pushTime = 0;
  }

  /** The talk button on a mirror or the reset stone; the prompt at the seal. */
  check(input: Input, player: Player, busy: boolean, corePos: Vector3, coreTaken: boolean): void {
    this.near = false;
    if (busy) return;
    const p = player.pos;
    if (!this.beamSolved) {
      for (const m of this.mirrors) {
        const { x, z } = this.beamCell(m.i, m.j);
        if (Math.hypot(x - p.x, z - p.z) > 1.6) continue;
        this.near = true;
        this.hud.prompt('Turn the mirror');
        if (input.took('e', 'enter', 'talk')) {
          m.state = m.state === 0 ? 1 : 0;
          player.lookAt(x, z);
          this.hooks.onSound('turn', m.root.position);
        }
        return;
      }
    }
    if (!this.blocksSolved && Math.hypot(this.resetAt.x - p.x, this.resetAt.z - p.z) < 1.5) {
      this.near = true;
      this.hud.prompt('Put the blocks back');
      if (input.took('e', 'enter', 'talk')) {
        for (const b of this.blocks) {
          b.fi = b.i;
          b.fj = b.j;
          b.i = b.i0;
          b.j = b.j0;
          b.k = 0;
        }
        this.hooks.onSound('grind', p);
      }
      return;
    }
    if (this.sealed && !coreTaken && Math.hypot(corePos.x - p.x, corePos.z - p.z) < 2.2) {
      this.near = true;
      const left = [!this.beamSolved && 'light the crystal post', !this.blocksSolved && 'fill both pads'].filter(Boolean).join(' and ');
      this.hud.prompt(`Sealed: ${left}`);
    }
  }

  // ---- the "puzzles" job ----

  update(dt: number, t: number, extra: boolean): void {
    if (extra) {
      // Load test: trace the beam many more times, thrown away.
      let n = 0;
      for (let k = 0; k < 400; k++) n += this.trace() ? 1 : 0;
      if (n < 0) console.log(n);
      return;
    }
    // Mirrors turn smoothly to their state.
    for (const m of this.mirrors) {
      const want = this.mirrorAngle(m.state);
      m.angle += (want - m.angle) * (1 - Math.exp(-dt * 12));
      m.spin.rotation.y = m.angle;
    }
    // Beam.
    const hit = this.trace();
    this.drawBeam(t);
    this.lit = hit;
    this.receptorGlow.emissiveIntensity += ((hit ? 2.4 : 0.15) - this.receptorGlow.emissiveIntensity) * (1 - Math.exp(-dt * 6));
    const sm = this.shaft.material as MeshBasicMaterial;
    sm.opacity += ((hit ? 0.35 + Math.sin(t * 3) * 0.08 : 0) - sm.opacity) * (1 - Math.exp(-dt * 4));
    this.shaft.visible = sm.opacity > 0.01;
    if (hit && !this.beamSolved) {
      this.beamSolved = true;
      const { x, z } = this.beamCell(this.receptor.i, this.receptor.j);
      this.hooks.onSound('checkpoint', { x, y: this.beamY, z });
      this.hooks.onSolved('beam', this.done);
    }

    // Blocks slide.
    for (const b of this.blocks) if (b.k < 1) b.k = Math.min(1, b.k + dt / 0.28);
    this.placeBlocks();
    let onPads = 0;
    for (const pad of this.pads) {
      const on = this.blocks.some(b => b.k >= 1 && b.i === pad.i && b.j === pad.j);
      if (on) onPads++;
      pad.glow.emissive.setHex(on ? SEAL_DONE : SEAL_IDLE);
      pad.glow.emissiveIntensity = on ? 1.6 : 0.25 + 0.15 * Math.sin(t * 2 + pad.i);
    }
    if (onPads === this.pads.length && !this.blocksSolved) {
      this.blocksSolved = true;
      const { x, z } = this.blockCell(2.5, 2);
      this.hooks.onSound('checkpoint', { x, y: height(x, z) + 1, z });
      this.hooks.onSolved('blocks', this.done);
    }

    // The seal: three bars per puzzle, gold when it is solved, then all sink.
    for (let n = 0; n < 6; n++) {
      const solved = n < 3 ? this.beamSolved : this.blocksSolved;
      const m = this.barMats[n]!;
      m.emissive.setHex(solved ? SEAL_DONE : SEAL_IDLE);
      m.emissiveIntensity = 1.1 + Math.sin(t * 3 + n) * 0.25;
    }
    if (this.beamSolved && this.blocksSolved && this.sink < 0) {
      this.sink = 0;
      const S = WOOD.shrine;
      this.hooks.onSound('seal', { x: S.x, y: height(S.x, S.z) + 1, z: S.z });
    }
    if (this.sink >= 0 && this.sink < 1) {
      this.sink = Math.min(1, this.sink + dt / 1.8);
      const S = WOOD.shrine;
      const sy = height(S.x, S.z);
      for (const bar of this.bars) {
        bar.position.y = sy + 0.95 - this.sink * 2.0;
        bar.visible = this.sink < 1;
      }
      if (this.sink >= 1) {
        this.sealed = false;
        this.hooks.onOpen();
      }
    }
  }

  private get done(): number {
    return (this.beamSolved ? 1 : 0) + (this.blocksSolved ? 1 : 0);
  }

  private drawBeam(t: number): void {
    const pts = this.path;
    let n = 0;
    const thick = 0.07 + Math.sin(t * 9) * 0.008;
    for (let s = 0; s + 1 < pts.length && n < this.beams.length; s++) {
      const a = this.beamCell(pts[s]!.i, pts[s]!.j);
      const b = this.beamCell(pts[s + 1]!.i, pts[s + 1]!.j);
      // Start at the sun stone's face; stop at the edge of the last thing hit.
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 1e-3) continue;
      const ux = (b.x - a.x) / len;
      const uz = (b.z - a.z) / len;
      const from = s === 0 ? 0.6 : 0;
      const last = s + 2 === pts.length;
      const end = last ? len - (this.lit ? 0.25 : 0) : len;
      const mx = a.x + ux * (from + end) * 0.5;
      const mz = a.z + uz * (from + end) * 0.5;
      const L = end - from;
      const core = this.beams[n]!;
      const halo = this.halos[n]!;
      core.visible = halo.visible = true;
      core.position.set(mx, this.beamY, mz);
      halo.position.copy(core.position);
      const alongX = Math.abs(ux) > 0.5;
      core.scale.set(alongX ? L : thick, thick, alongX ? thick : L);
      halo.scale.set(alongX ? L : thick * 3.2, thick * 3.2, alongX ? thick * 3.2 : L);
      n++;
    }
    for (; n < this.beams.length; n++) this.beams[n]!.visible = this.halos[n]!.visible = false;
  }
}
