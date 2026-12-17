/**
 * Dust kicked up behind the rear wheels. The "dust" job moves every puff on
 * the CPU (rise, spread, fade) and uploads one small buffer; when it is
 * starved, the puffs hang in the air where they were.
 */
import {
  DynamicDrawUsage,
  InstancedBufferAttribute,
  Sprite,
  SpriteNodeMaterial,
  type Group,
  type Node,
} from "three/webgpu";
import {
  instancedBufferAttribute,
  length,
  mix,
  smoothstep,
  uniform,
  uv,
  vec3,
  vec4,
} from "three/tsl";
import { PALETTE, linear } from "./palette";

const N = 160;
const LIFE = 2.4;

export class Dust {
  readonly sprite: Sprite;
  private readonly data: InstancedBufferAttribute;
  private readonly vel = new Float32Array(N * 3);
  private readonly age = new Float32Array(N).fill(LIFE);
  private next = 0;
  private spawnAcc = 0;
  private readonly material: SpriteNodeMaterial;
  alive = 0;
  /** 0 = dry dust, 1 = mud splashes (heavier, browner, more of them). */
  readonly mud = uniform(0);

  constructor(group: Group) {
    // xyz = position, w = age 0..1 (1 = dead).
    this.data = new InstancedBufferAttribute(new Float32Array(N * 4), 4);
    this.data.setUsage(DynamicDrawUsage);
    for (let i = 0; i < N; i++) this.data.setW(i, 1);
    const d = instancedBufferAttribute(
      this.data,
      "vec4",
    ) as unknown as Node<"vec4">;
    const m = new SpriteNodeMaterial({ transparent: true, depthWrite: false });
    m.positionNode = d.xyz;
    const life = d.w;
    m.scaleNode = life
      .mul(1.3)
      .add(0.3)
      .mul(smoothstep(1, 0.98, life));
    const c = linear(PALETTE.dust);
    // Soft round puff: fade out towards the edge of the sprite.
    const edge = smoothstep(0.5, 0.15, length(uv().sub(0.5)));
    m.colorNode = vec4(
      mix(vec3(c[0], c[1], c[2]), vec3(0.12, 0.075, 0.04), this.mud),
      smoothstep(1, 0.1, life)
        .mul(mix(0.15, 0.55, this.mud))
        .mul(edge),
    );
    this.material = m;
    this.sprite = new Sprite(m);
    this.sprite.count = N;
    this.sprite.frustumCulled = false;
    this.sprite.layers.set(1);
    group.add(this.sprite);
  }

  /** Emits puffs at the given world points (the rear wheels) at a rate that grows with speed. */
  emit(
    points: readonly [number, number, number][],
    speed: number,
    dt: number,
  ): void {
    const rate = Math.max(0, Math.abs(speed) - 3) * 1.4 * (1 + this.mud.value);
    this.spawnAcc += rate * dt;
    while (this.spawnAcc >= 1) {
      this.spawnAcc -= 1;
      const p = points[this.next % points.length]!;
      const i = this.next % N;
      this.next++;
      this.data.setXYZ(
        i,
        p[0] + (Math.random() - 0.5) * 0.4,
        p[1] + 0.15,
        p[2] + (Math.random() - 0.5) * 0.4,
      );
      this.vel[i * 3] = (Math.random() - 0.5) * 1.2;
      this.vel[i * 3 + 1] = 0.5 + Math.random() * 0.6 + this.mud.value * 2.2;
      this.vel[i * 3 + 2] = (Math.random() - 0.5) * 1.2;
      this.age[i] = 0;
    }
  }

  /** Moves every live puff by dt seconds and uploads them: the "dust" job. */
  step(dt: number): void {
    const a = this.data.array as Float32Array;
    let alive = 0;
    for (let i = 0; i < N; i++) {
      if (this.age[i]! >= LIFE) {
        a[i * 4 + 3] = 1;
        continue;
      }
      alive++;
      this.age[i]! += dt;
      const drag = Math.exp(-1.4 * dt);
      this.vel[i * 3]! *= drag;
      this.vel[i * 3 + 2]! *= drag;
      this.vel[i * 3 + 1] =
        this.vel[i * 3 + 1]! * drag + (0.15 - 9 * this.mud.value) * dt;
      a[i * 4] = a[i * 4]! + this.vel[i * 3]! * dt;
      a[i * 4 + 1] = a[i * 4 + 1]! + this.vel[i * 3 + 1]! * dt;
      a[i * 4 + 2] = a[i * 4 + 2]! + this.vel[i * 3 + 2]! * dt;
      a[i * 4 + 3] = Math.min(1, this.age[i]! / LIFE);
    }
    this.alive = alive;
    this.data.needsUpdate = true;
  }

  get busy(): boolean {
    return this.alive > 0 || this.spawnAcc > 0;
  }

  dispose(): void {
    this.sprite.removeFromParent();
    this.material.dispose();
    this.sprite.geometry.dispose();
  }
}
