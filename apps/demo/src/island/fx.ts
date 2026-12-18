/**
 * Small effects: sparkles that point out things to find, confetti for the
 * finale and slow clouds. Each is cheap alone; together they make the
 * optional "sparkles" and "sky" jobs.
 */
import {
  BoxGeometry,
  Color,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  OctahedronGeometry,
  Vector3,
} from 'three/webgpu';
import { hash } from './merge';

const PER_TARGET = 6;
const MAX_TARGETS = 8;

export class Sparkles {
  readonly mesh: InstancedMesh;
  targets: Vector3[] = [];
  private readonly d = new Object3D();
  private t = 0;

  constructor() {
    this.mesh = new InstancedMesh(new OctahedronGeometry(0.07, 0), new MeshBasicMaterial({ color: 0xfff2a8 }), PER_TARGET * MAX_TARGETS);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  update(dt: number, extra = false): void {
    if (!extra) this.t += dt;
    let n = 0;
    for (const p of this.targets.slice(0, MAX_TARGETS)) {
      for (let i = 0; i < PER_TARGET; i++) {
        const a = this.t * (0.9 + i * 0.13) + i * 1.7;
        const r = 0.55 + 0.2 * Math.sin(this.t * 2 + i);
        this.d.position.set(p.x + Math.cos(a) * r, p.y + 0.3 + ((this.t * 0.5 + i / PER_TARGET) % 1) * 1.1, p.z + Math.sin(a) * r);
        const s = Math.max(0.2, Math.sin(this.t * 4 + i * 2));
        this.d.scale.setScalar(s);
        this.d.updateMatrix();
        if (!extra) this.mesh.setMatrixAt(n, this.d.matrix);
        n++;
      }
    }
    if (extra) return;
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

const CONFETTI = 280;
const PAPER = [0xf6c84c, 0xf08a7a, 0x8fd3f0, 0x9bd17c, 0xc59ee6, 0xffffff, 0xe8833a];

export class Confetti {
  readonly mesh: InstancedMesh;
  private readonly p: Float32Array = new Float32Array(CONFETTI * 3);
  private readonly v: Float32Array = new Float32Array(CONFETTI * 3);
  private readonly spin: Float32Array = new Float32Array(CONFETTI);
  private readonly d = new Object3D();
  private life = 0;
  /** Keeps the load-test maths from being optimised away. */
  sink = 0;

  constructor() {
    this.mesh = new InstancedMesh(new BoxGeometry(0.16, 0.02, 0.1), new MeshStandardMaterial({ roughness: 0.6 }), CONFETTI);
    (this.mesh.material as MeshStandardMaterial).userData.keepShading = true; // per-piece colours
    const c = new Color();
    for (let i = 0; i < CONFETTI; i++) this.mesh.setColorAt(i, c.set(PAPER[i % PAPER.length]!));
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  burst(at: Vector3): void {
    for (let i = 0; i < CONFETTI; i++) {
      const a = hash(i, 1) * Math.PI * 2;
      const up = 7 + hash(i, 2) * 7;
      const out = 2 + hash(i, 3) * 5;
      this.p.set([at.x, at.y, at.z], i * 3);
      this.v.set([Math.cos(a) * out, up, Math.sin(a) * out], i * 3);
      this.spin[i] = (hash(i, 4) - 0.5) * 12;
    }
    this.life = 7;
    this.mesh.count = CONFETTI;
  }

  get active(): boolean {
    return this.life > 0;
  }

  update(dt: number, extra = false): void {
    if (this.life <= 0) return;
    if (extra) {
      // Same maths on throwaway copies.
      let s = 0;
      for (let i = 0; i < CONFETTI * 3; i++) s += this.p[i]! + this.v[i]! * dt;
      this.sink = s;
      return;
    }
    this.life -= dt;
    for (let i = 0; i < CONFETTI; i++) {
      const k = i * 3;
      this.v[k + 1] = Math.max(this.v[k + 1]! - 9 * dt, -1.6); // paper falls slowly
      this.v[k] = this.v[k]! * (1 - dt * 0.6);
      this.v[k + 2] = this.v[k + 2]! * (1 - dt * 0.6);
      this.p[k] = this.p[k]! + this.v[k]! * dt + Math.sin(this.life * 3 + i) * dt * 0.6;
      this.p[k + 1] = this.p[k + 1]! + this.v[k + 1]! * dt;
      this.p[k + 2] = this.p[k + 2]! + this.v[k + 2]! * dt;
      this.d.position.set(this.p[k]!, this.p[k + 1]!, this.p[k + 2]!);
      this.d.rotation.set(this.life * this.spin[i]!, this.life * this.spin[i]! * 0.7, 0);
      this.d.updateMatrix();
      this.mesh.setMatrixAt(i, this.d.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.life <= 0) this.mesh.count = 0;
  }
}

export class Clouds {
  readonly group = new Group();
  private readonly list: { g: Group; speed: number }[] = [];

  constructor() {
    const mat = new MeshStandardMaterial({ color: 0xffffff, flatShading: true, roughness: 1, emissive: 0xffffff, emissiveIntensity: 0.25 });
    const blob = new IcosahedronGeometry(1, 1);
    for (let i = 0; i < 10; i++) {
      const g = new Group();
      const parts = 3 + Math.floor(hash(i, 5) * 3);
      for (let k = 0; k < parts; k++) {
        const m = new Mesh(blob, mat);
        const s = 2.2 + hash(i, k) * 2.4;
        m.scale.set(s * 1.3, s * 0.8, s);
        m.position.set((k - parts / 2) * 2.6, hash(k, i) * 1.2, hash(k + 3, i) * 2 - 1);
        g.add(m);
      }
      g.position.set(-130 + hash(i, 6) * 260, 30 + hash(i, 7) * 14, -110 + hash(i, 8) * 200);
      this.group.add(g);
      this.list.push({ g, speed: 1.2 + hash(i, 9) * 1.6 });
    }
  }

  update(dt: number, extra = false): void {
    for (const c of this.list) {
      const x = c.g.position.x + c.speed * dt;
      if (!extra) c.g.position.x = x > 140 ? -140 : x;
    }
  }
}
