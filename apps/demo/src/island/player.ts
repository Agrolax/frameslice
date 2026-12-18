/**
 * Pip, the little bot you play, and the follow camera. The camera keeps one
 * fixed angle and glides after Pip, in the spirit of Bruno Simon's folio
 * (MIT). Keyboard on desktop, a thumb stick on phones.
 */
import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import { animateBot, makeBot, type Bot } from './bots';
import { height, SPOTS, walkable, type Colliders } from './world';

export class Input {
  readonly keys = new Set<string>();
  /** Thumb stick, -1..1 on both axes (y down is forward). */
  stick = { x: 0, y: 0 };
  /** On-screen driving buttons, held down. */
  readonly pad = { gas: false, back: false, left: false, right: false };
  private presses: string[] = [];

  constructor(target: Window) {
    target.addEventListener('keydown', e => {
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, .lil-gui')) return;
      const k = e.key.toLowerCase();
      if (!e.repeat) this.presses.push(k);
      this.keys.add(k);
      if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
    });
    target.addEventListener('keyup', e => this.keys.delete(e.key.toLowerCase()));
    target.addEventListener('blur', () => this.keys.clear());
  }

  /** Simulates a key press from an on-screen button. */
  press(k: string): void {
    this.presses.push(k);
  }

  /** True once per press of any of these keys. */
  took(...ks: string[]): boolean {
    const i = this.presses.findIndex(p => ks.includes(p));
    if (i < 0) return false;
    this.presses.splice(i, 1);
    return true;
  }

  endFrame(): void {
    this.presses.length = 0;
  }

  /** Driving: W/S or arrows for gas and reverse, A/D to steer, Shift to boost, Space to brake. */
  drive(): { throttle: number; steer: number; brake: boolean; boost: boolean } {
    const k = this.keys;
    const p = this.pad;
    const gas = k.has('w') || k.has('arrowup') || p.gas;
    const back = k.has('s') || k.has('arrowdown') || p.back;
    const left = k.has('a') || k.has('arrowleft') || p.left;
    const right = k.has('d') || k.has('arrowright') || p.right;
    return {
      throttle: (gas ? 1 : 0) - (back ? 1 : 0),
      // The jeep code counts +1 as a left turn (see controls.ts in the main app).
      steer: (left ? 1 : 0) - (right ? 1 : 0),
      brake: k.has(' '),
      boost: k.has('shift'),
    };
  }

  move(): { x: number; z: number; run: boolean } {
    const k = this.keys;
    let x = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0);
    let z = (k.has('s') || k.has('arrowdown') ? 1 : 0) - (k.has('w') || k.has('arrowup') ? 1 : 0);
    let run = k.has('shift');
    const s = Math.hypot(this.stick.x, this.stick.y);
    if (s > 0.15) {
      x = this.stick.x;
      z = this.stick.y;
      run = s > 0.92;
    }
    const len = Math.hypot(x, z);
    if (len > 1) {
      x /= len;
      z /= len;
    }
    return { x, z, run };
  }
}

const WALK = 4.6;
const RUN = 8.2;
const GRAVITY = 22;

export class Player {
  readonly bot: Bot;
  readonly pos = new Vector3();
  readonly vel = new Vector3();
  private vy = 0;
  private hopY = 0;
  face = 0;
  /** False while a dialogue is open. */
  canMove = true;
  speed = 0;
  /** Seconds left of a knockback, during which input does not steer. */
  private knock = 0;

  constructor(private readonly colliders: Colliders) {
    this.bot = makeBot('pip');
    this.bot.mark.visible = false;
    this.pos.set(SPOTS.spawn.x, height(SPOTS.spawn.x, SPOTS.spawn.z), SPOTS.spawn.z);
    this.bot.root.position.copy(this.pos);
    this.face = Math.PI; // looking towards the camera at the start
  }

  update(input: Input, dt: number, t: number): void {
    const m = this.canMove ? input.move() : { x: 0, z: 0, run: false };
    const target = m.run ? RUN : WALK;
    this.knock = Math.max(0, this.knock - dt);
    const k = 1 - Math.exp(-dt * (this.knock > 0 ? 2.5 : 10));
    if (this.knock > 0) {
      this.vel.x *= 1 - k;
      this.vel.z *= 1 - k;
    } else {
      this.vel.x += (m.x * target - this.vel.x) * k;
      this.vel.z += (m.z * target - this.vel.z) * k;
    }

    // Move one axis at a time so Pip slides along the shore and walls.
    const nx = this.pos.x + this.vel.x * dt;
    if (walkable(nx, this.pos.z)) this.pos.x = nx;
    else this.vel.x = 0;
    const nz = this.pos.z + this.vel.z * dt;
    if (walkable(this.pos.x, nz)) this.pos.z = nz;
    else this.vel.z = 0;
    this.colliders.resolve(this.pos, this.bot.radius * 0.8);

    // Hop.
    if (this.canMove && this.hopY <= 0 && input.took(' ', 'hop')) this.vy = 6.2;
    this.vy -= GRAVITY * dt;
    this.hopY = Math.max(0, this.hopY + this.vy * dt);
    if (this.hopY === 0) this.vy = Math.max(this.vy, 0);
    this.pos.y = Math.max(height(this.pos.x, this.pos.z), -0.15) + this.hopY;

    this.speed = Math.hypot(this.vel.x, this.vel.z);
    if (this.speed > 0.3) {
      const want = Math.atan2(this.vel.x, this.vel.z);
      let d = want - this.face;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.face += d * (1 - Math.exp(-dt * 12));
    }
    this.bot.root.position.copy(this.pos);
    this.bot.root.rotation.y = this.face;
    animateBot(this.bot, t, this.hopY > 0 ? 0 : this.speed, false);
  }

  /** Knocks Pip back (a fireball hit): a shove along (x, z) and a small hop. */
  push(x: number, z: number, up = 4): void {
    this.vel.x = x;
    this.vel.z = z;
    this.vy = Math.max(this.vy, up);
    this.knock = 0.45;
  }

  /** True while Pip is off the ground. */
  get airborne(): boolean {
    return this.hopY > 0;
  }

  /** Turns Pip to face a point (used when a talk starts). */
  lookAt(x: number, z: number): void {
    this.face = Math.atan2(x - this.pos.x, z - this.pos.z);
  }
}

/** A fixed-angle follow camera with wheel and pinch zoom. */
export class FollowCamera {
  readonly camera: PerspectiveCamera;
  zoom = 1;
  private readonly look = new Vector3();
  private z = 1;
  private readonly offset = new Vector3(0, 11, 13.5);
  /** When set, the camera glides to look at this point instead of Pip (the finale). */
  focus: Vector3 | null = null;

  constructor(aspect: number) {
    this.camera = new PerspectiveCamera(38, aspect, 0.3, 1000);
    window.addEventListener(
      'wheel',
      e => {
        if ((e.target as HTMLElement | null)?.closest?.('.lil-gui, .fs-ui')) return;
        this.zoom = Math.min(1.7, Math.max(0.55, this.zoom * (1 + Math.sign(e.deltaY) * 0.08)));
      },
      { passive: true },
    );
  }

  update(target: Vector3, dt: number, snap = false): void {
    const goal = this.focus ?? target;
    const k = snap ? 1 : 1 - Math.exp(-dt * (this.focus ? 1.6 : 5));
    this.look.x += (goal.x - this.look.x) * k;
    this.look.y += (goal.y + 0.9 - this.look.y) * k;
    this.look.z += (goal.z - this.look.z) * k;
    this.z += ((this.focus ? 2.1 : this.zoom) - this.z) * k;
    const z = this.z;
    this.camera.position.set(this.look.x + this.offset.x * z, this.look.y + this.offset.y * z, this.look.z + this.offset.z * z);
    this.camera.lookAt(this.look);
  }
}
