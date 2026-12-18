/**
 * The jeep's driving model: a rigid body on four sprung wheels over the
 * height field. Plain math, no physics engine, so it runs (and is tested)
 * anywhere. Heading 0 faces +z, the road's direction; the body frame is
 * x right, y up, z forward.
 *
 * Driving stays arcade: on its wheels the jeep moves along its heading at
 * `speed` and turns with a bicycle model, as before. Up and down is real
 * physics now: each wheel is a spring and damper pushing on the body where
 * it is mounted, gravity pulls, and nothing holds the jeep to the ground.
 * Off a crest, a cliff or a ramp it flies until the wheels come down, and
 * the springs take the landing. If it ends up on its side or its roof, it
 * hops and turns itself back upright after a moment, the way Bruno Simon's
 * car does (folio-2025, PhysicsVehicle `flip.jump`, MIT; see
 * THIRD_PARTY_NOTICES.md).
 */
import type { World } from "./terrain";

export interface DriveInput {
  /** -1 (reverse) .. 1 (full throttle). */
  throttle: number;
  /** -1 (left) .. 1 (right). */
  steer: number;
  brake: boolean;
  /** Bruno's boost (Shift): pulls harder and raises the top speed. */
  boost?: boolean;
  /** Ours: held for a barrel roll. Each press in the air rolls once more. */
  roll?: boolean;
}

/** Wheel positions in the jeep's frame: x right, z forward (metres). FL, FR, RL, RR. */
export const WHEELS: readonly (readonly [number, number])[] = [
  [-0.74, 0.836],
  [0.74, 0.836],
  [-0.74, -0.836],
  [0.74, -0.836],
];
export const WHEEL_RADIUS = 0.4;
/** Height of a wheel's centre below the body origin with the springs at rest. */
export const WHEEL_REST_Y = -0.639;
/** Spring length at rest; the wheel can drop SUSPENSION_DROOP below that and rise SUSPENSION_BUMP above it. */
export const SUSPENSION_REST = 0.28;
export const SUSPENSION_DROOP = 0.12;
export const SUSPENSION_BUMP = 0.2;
const MOUNT_Y = WHEEL_REST_Y + SUSPENSION_REST;
const L_MAX = SUSPENSION_REST + SUSPENSION_DROOP;
const L_BUMP = SUSPENSION_REST - SUSPENSION_BUMP;
const WHEELBASE = 1.672;
const STEP = 1 / 120;
const G = 9.8;
/** Per wheel, per kilogram of jeep: spring rate, its preload length, damping. */
const K_SPRING = 40;
const L_FREE = SUSPENSION_REST + G / 4 / K_SPRING;
const C_SPRING = 3.4;
/** The bump stop past SUSPENSION_BUMP, and the most one wheel can push. */
const K_BUMP = 420;
const MAX_WHEEL_FORCE = 48;
/** Inertia per kilogram about the body's x (pitch), y (yaw) and z (roll) axes. */
const INERTIA: readonly [number, number, number] = [0.9, 0.9, 0.42];
/** Points of the body that can touch the ground when the wheels can't (sides, roof, wheel rims). */
const HULL: readonly (readonly [number, number, number])[] = (() => {
  const pts: [number, number, number][] = [];
  for (const x of [-0.6, 0.6])
    for (const y of [-0.55, 0.88])
      for (const z of [-1.45, 1.45]) pts.push([x, y, z]);
  for (const [r, f] of [
    [-0.74, 0.836],
    [0.74, 0.836],
    [-0.74, -0.836],
    [0.74, -0.836],
  ] as const)
    pts.push([r * 1.18, WHEEL_REST_Y, f]);
  return pts;
})();
const K_HULL = 600;
const C_HULL = 24;
const HULL_FRICTION = 0.7;
const ENGINE = 7.5;
const BRAKE = 14;
const MAX_SPEED = 24;
/** Top speed while boosting (his PhysicsVehicle raises it the same way). */
export const MAX_BOOST_SPEED = 36;
/** His boostMultiplier: the engine pulls (1 + 2) times harder. */
const BOOST_MULTIPLIER = 2;
const MAX_REVERSE = 6;
const MAX_STEER = 0.55;
/** His upsideDown test: up·(0,-1,0)·0.5 + 0.5 over 0.3, i.e. the roof's up axis under 0.4. */
const UPSIDE_DOWN_UP = 0.4;
/** How long it lies there before hopping back (his Player waits 3 s; Md wanted "a moment"). */
export const FLIP_DELAY = 1.6;
/** On the wheels: the pull towards the slope under them (rad/s² per rad) and its damping (1/s). */
const GROUND_ALIGN = 60;
const GROUND_DAMP = 3;
/** In the air: how fast the spin dies down (1/s), and the pull towards level (rad/s²). */
const AIR_DAMP = 1.8;
const AIR_LEVEL = 8;
/** His flip.force: the upward kick, in m/s. */
const FLIP_KICK = 5.5;
/** Ours: one barrel roll takes this long (seconds). */
export const ROLL_TIME = 0.55;
const ROLL_RATE = (2 * Math.PI) / ROLL_TIME;
/**
 * Each roll is a kick, like a small double jump: it stops the fall and then
 * pushes this many m/s, aimed 45 degrees above where the nose points, so a
 * chain of rolls climbs the air step by step.
 */
export const ROLL_KICK = 8.5;
/** Each further roll in the same jump kicks this much less (x0.88, x0.77, ...). */
const ROLL_KICK_FADE = 0.88;
/** Only the first this many rolls of a jump stop the fall; later ones just add. */
const ROLL_CATCHES = 6;
/** A well-timed roll (at the top of the jump, or pressed as the last one ends) kicks harder. */
export const ROLL_PERFECT = 1.3;
/** Rising faster than this (m/s) is not allowed, so it can't fly off for ever. */
const ROLL_MAX_VY = 16;
/** The last part of a roll (rad) where pressing again counts as well timed. */
const ROLL_WINDOW = 0.6 * Math.PI;
/** Fastest a roll spins when it has to finish before the landing (rad/s). */
const ROLL_MAX_RATE = 3 * ROLL_RATE;
/** How much the springs bounce during a roll (m). */
const ROLL_WOBBLE = 0.07;
/**
 * Air control, Rocket League style: W tips the nose down and S (or pulling
 * back) tips it up, left and right tilt the jeep that way (rad/s).
 */
const AIR_PITCH_RATE = 3.2;
const AIR_TILT_RATE = 3.6;
/** ... up to these angles (rad), so it can be aimed but not tumbled; the R roll is the full turn. */
const AIR_PITCH_MAX = 1.2;
const AIR_TILT_MAX = 1.0;
/** Boost in the air pushes along the nose (m/s²; more than gravity, so nose up climbs) ... */
export const AIR_BOOST = 17;
/** ... for this many seconds per jump. */
export const AIR_BOOST_TIME = 1.6;
/** Fastest the rolls can push it (m/s). */
export const ROLL_MAX_SPEED = 52;

type V3 = [number, number, number];
type Quat = [number, number, number, number];

/** Rotates v by the unit quaternion q. */
function rotate(q: Quat, x: number, y: number, z: number): V3 {
  const [qx, qy, qz, qw] = q;
  const ix = qw * x + qy * z - qz * y;
  const iy = qw * y + qz * x - qx * z;
  const iz = qw * z + qx * y - qy * x;
  const iw = -qx * x - qy * y - qz * z;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

/** a ⊗ b */
function mul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    ax * bw + aw * bx + ay * bz - az * by,
    ay * bw + aw * by + az * bx - ax * bz,
    az * bw + aw * bz + ax * by - ay * bx,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function axisAngle(x: number, y: number, z: number, a: number): Quat {
  const s = Math.sin(a / 2);
  return [x * s, y * s, z * s, Math.cos(a / 2)];
}

function normalize(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export class Vehicle {
  x = 0;
  z = 0;
  /** Body origin height. */
  y = 0;
  heading = 0;
  /** Forward speed in m/s (negative when reversing). */
  speed = 0;
  /** Smoothed steering angle (radians). */
  steerAngle = 0;
  /** Nose up, and left side up (radians), read off the orientation. */
  pitch = 0;
  roll = 0;
  /** The body's orientation (x, y, z, w), for drawing. */
  quaternion: Quat = [0, 0, 0, 1];
  /** Spin of the wheels (radians), for drawing. */
  wheelSpin = 0;
  /** Each wheel's spring length now (FL, FR, RL, RR): 0 at full bump, SUSPENSION_REST + SUSPENSION_DROOP hanging. */
  readonly suspension = WHEELS.map(() => SUSPENSION_REST);
  /** Which wheels are on the ground. */
  readonly contact = WHEELS.map(() => true);
  /** Metres driven so far. */
  odometer = 0;
  /** True while the boost is held and the jeep is driving forward under throttle. */
  boosting = false;
  /** True while the brakes are on at speed. */
  braking = false;
  /** No wheel on the ground. */
  airborne = false;
  /** Seconds in the air so far (0 on the ground). */
  airTime = 0;
  /** Seconds since the wheels last came down after a jump (Infinity before any). */
  sinceLanding = Infinity;
  /** Sideways pull in a turn (m/s²), for the skid marks. */
  lateral = 0;
  /** The body's up axis against the world's: 1 upright, 0 on its side, -1 on its roof. */
  upright = 1;
  /** Times it has hopped back onto its wheels. */
  flips = 0;
  /** Seconds since the last self-righting hop (Infinity before any). */
  sinceFlip = Infinity;
  /** Barrel rolls started so far, and seconds since the last one began. */
  barrelRolls = 0;
  sinceRoll = Infinity;
  /** Radians of barrel roll still to turn (0 when not rolling). */
  rollLeft = 0;
  private rollDir = 1;
  /** How far the current roll has turned (rad, signed), its axis and the arm from that axis to the body's origin. */
  private rollAngle = 0;
  private rollHeld = false;
  /** Rolls in this jump, well-timed rolls so far, and whether the current roll saw an early press. */
  rollsThisAir = 0;
  perfectRolls = 0;
  lastRollPerfect = false;
  private rollQueued = false;
  /** Pressed too early in this roll: the next one still follows, but not as a well-timed one. */
  private rollEarly = false;
  private sinceRollEnd = Infinity;
  /** Air steering, W/S and boost are on (the page turns them on while you drive yourself). */
  airControl = false;
  /** Seconds of air boost left in this jump. */
  airBoostLeft = AIR_BOOST_TIME;
  /** Throttle and steering held since the take-off are ignored until let go, so driving off a ramp doesn't tip the nose. */
  private latchTh = 0;
  private latchSt = 0;
  /** Off while a bench runs: no barrel rolls (and the scene keeps no score). */
  stunts = true;
  /**
   * Extra height on top of the ground at (x, z): the jump ramps. Set by the
   * scene; ramps the landmarks job has not built yet give 0.
   */
  lift: (x: number, z: number) => number = () => 0;
  private vx = 0;
  private vy = 0;
  /** Vertical speed, m/s (negative falling). */
  get verticalSpeed(): number {
    return this.vy;
  }
  private vz = 0;
  /** Angular velocity, world frame (rad/s). */
  private w: V3 = [0, 0, 0];
  private readonly prevLen = WHEELS.map(() => SUSPENSION_REST);
  private readonly underWheels = WHEELS.map(() => 0);
  private lying = 0;
  private righting = 0;
  private acc = 0;

  constructor(private readonly world: World) {}

  private ground(x: number, z: number): number {
    return this.world.height(x, z) + this.lift(x, z);
  }

  /** Puts the jeep on the road at depth z, facing along it, resting on its springs. */
  placeOnRoad(z: number): void {
    this.z = z;
    this.x = this.world.roadX(z);
    this.heading = Math.atan(this.world.roadSlope(z));
    this.speed = 0;
    this.quaternion = axisAngle(0, 1, 0, this.heading);
    const h = WHEELS.map(([r, f]) => {
      const [wx, wz] = this.toWorld(r, f);
      return this.ground(wx, wz);
    });
    const front = (h[0]! + h[1]!) / 2;
    const rear = (h[2]! + h[3]!) / 2;
    const left = (h[0]! + h[2]!) / 2;
    const right = (h[1]! + h[3]!) / 2;
    const pitch = Math.atan2(front - rear, WHEELBASE);
    const roll = Math.atan2(left - right, 2 * WHEELS[1]![0]);
    this.quaternion = normalize(
      mul(mul(axisAngle(0, 1, 0, this.heading), axisAngle(1, 0, 0, -pitch)), axisAngle(0, 0, 1, -roll)),
    );
    this.y = (front + rear) / 2 + WHEEL_RADIUS - WHEEL_REST_Y;
    this.vx = this.vy = this.vz = 0;
    this.w = [0, 0, 0];
    this.suspension.fill(SUSPENSION_REST);
    this.prevLen.fill(SUSPENSION_REST);
    this.airborne = false;
    this.airTime = 0;
    this.lying = 0;
    this.righting = 0;
    this.readAngles();
  }

  get forwardX(): number {
    return Math.sin(this.heading);
  }

  get forwardZ(): number {
    return Math.cos(this.heading);
  }

  /** World x, z of a point given in the jeep's frame (right, forward), on the ground plane. */
  toWorld(right: number, fwd: number): [number, number] {
    const s = Math.sin(this.heading);
    const c = Math.cos(this.heading);
    return [this.x + fwd * s + right * c, this.z + fwd * c - right * s];
  }

  /** Heading, pitch and roll from the orientation (three's YXZ order). */
  private readAngles(): void {
    const q = this.quaternion;
    const f = rotate(q, 0, 0, 1);
    const r = rotate(q, 1, 0, 0);
    const u = rotate(q, 0, 1, 0);
    if (Math.abs(f[1]) < 0.999) this.heading = Math.atan2(f[0], f[2]);
    this.pitch = Math.asin(Math.max(-1, Math.min(1, f[1])));
    this.roll = -Math.atan2(r[1], u[1]);
    this.upright = u[1];
  }

  /** Advances by dt seconds (in fixed steps, so the result does not depend on the frame rate). */
  update(dt: number, input: DriveInput): void {
    const roll = !!input.roll;
    if (roll && !this.rollHeld) this.barrelRoll(input.steer);
    this.rollHeld = roll;
    this.sinceRoll += Math.min(dt, 0.25);
    this.sinceRollEnd += Math.min(dt, 0.25);
    this.acc += Math.min(dt, 0.25);
    while (this.acc >= STEP) {
      this.step(STEP, input);
      this.acc -= STEP;
    }
  }

  private step(dt: number, input: DriveInput): void {
    const q = this.quaternion;
    const R = rotate(q, 1, 0, 0);
    const U = rotate(q, 0, 1, 0);
    const F = rotate(q, 0, 0, 1);
    const [wx, wy, wz] = this.w;
    let fx = 0;
    let fy = 0;
    let fz = 0;
    let tx = 0;
    let ty = 0;
    let tz = 0;
    const push = (rx: number, ry: number, rz: number, px: number, py: number, pz: number) => {
      fx += px;
      fy += py;
      fz += pz;
      tx += ry * pz - rz * py;
      ty += rz * px - rx * pz;
      tz += rx * py - ry * px;
    };

    // The wheels: a spring and damper each, mounted on the body, pushing it up.
    // They work while the jeep is the right way up and fade out as it tips over.
    const grip = Math.max(0, Math.min(1, (U[1] - 0.25) / 0.3));
    let onGround = 0;
    const under = this.underWheels;
    for (let i = 0; i < WHEELS.length; i++) {
      const [r, f] = WHEELS[i]!;
      const ox = R[0] * r + U[0] * MOUNT_Y + F[0] * f;
      const oy = R[1] * r + U[1] * MOUNT_Y + F[1] * f;
      const oz = R[2] * r + U[2] * MOUNT_Y + F[2] * f;
      const mx = this.x + ox;
      const mz = this.z + oz;
      const gy = this.ground(mx, mz);
      under[i] = gy;
      const len =
        U[1] > 0.2 ? (this.y + oy - gy) / U[1] - WHEEL_RADIUS : L_MAX + 1;
      const was = Math.min(this.prevLen[i]!, L_MAX);
      this.prevLen[i] = len;
      if (len >= L_MAX || grip === 0) {
        this.contact[i] = false;
        // Mid-roll the springs wobble, left and right out of step.
        this.suspension[i] =
          this.rollLeft > 0 ? L_MAX - ROLL_WOBBLE * (0.5 + 0.5 * Math.sin(2 * Math.abs(this.rollAngle) + (r > 0 ? 0 : Math.PI))) : L_MAX;
        continue;
      }
      this.contact[i] = true;
      onGround++;
      const rate = (was - len) / dt; // > 0 while compressing
      let force = K_SPRING * (L_FREE - len) + C_SPRING * rate;
      if (len < L_BUMP) force += K_BUMP * (L_BUMP - len) + 4 * C_SPRING * rate;
      force = Math.max(0, Math.min(MAX_WHEEL_FORCE, force)) * grip;
      this.suspension[i] = Math.max(0.02, len);
      push(ox, oy, oz, 0, force, 0);
    }

    // The body itself on the ground: corners, roof and wheel rims, each a stiff
    // spring with friction. Holds it when it lands on its side or its roof.
    let hullTouch = 0;
    for (const [hx, hy, hz] of HULL) {
      const ox = R[0] * hx + U[0] * hy + F[0] * hz;
      const oy = R[1] * hx + U[1] * hy + F[1] * hz;
      const oz = R[2] * hx + U[2] * hy + F[2] * hz;
      const gy = this.ground(this.x + ox, this.z + oz);
      const pen = gy - (this.y + oy);
      if (pen <= 0) continue;
      hullTouch++;
      // Velocity of that point: v + w × r.
      const pvx = this.vx + (wy * oz - wz * oy);
      const pvy = this.vy + (wz * ox - wx * oz);
      const pvz = this.vz + (wx * oy - wy * ox);
      const n = Math.max(0, K_HULL * Math.min(pen, 0.3) - C_HULL * pvy);
      // Friction only while no wheel holds it: on its wheels the tyres set the
      // sideways motion, and a scraping bumper must not trip it over its nose.
      const h = Math.hypot(pvx, pvz);
      const k = h > 1e-4 && onGround === 0 ? Math.min((HULL_FRICTION * n) / h, 12) : 0;
      push(ox, oy, oz, -pvx * k, n, -pvz * k);
    }

    // Driving: arcade on the wheels, as before.
    const wheels = onGround > 0;
    const w = this.world;
    const hfx = Math.sin(this.heading);
    const hfz = Math.cos(this.heading);
    const t = Math.max(-1, Math.min(1, input.throttle));
    const braking =
      input.brake || (t < 0 && this.speed > 0.5) || (t > 0 && this.speed < -0.5);
    this.braking = wheels && braking && Math.abs(this.speed) > 4;
    let turn = 0;
    if (wheels) {
      const slope =
        (w.height(this.x + hfx, this.z + hfz) - w.height(this.x - hfx, this.z - hfz)) / 2;
      let a = -G * slope * 0.6 - 0.012 * this.speed * Math.abs(this.speed) - 0.15 * this.speed;
      if (braking) {
        a -= Math.sign(this.speed) * BRAKE;
        if (Math.abs(this.speed) < BRAKE * dt) this.speed = 0;
      } else if (t === 0 && Math.abs(this.speed) < 2.5 && Math.abs(slope) < 0.4) {
        // Left alone at a crawl, it holds still (in gear) instead of rolling down the hill.
        a = -this.speed / Math.max(dt, 0.25);
      } else {
        a += t * ENGINE * (input.boost && t > 0 ? 1 + BOOST_MULTIPLIER : 1);
      }
      // Past the top speed (after letting go of the boost) the jeep coasts down to it rather than snapping.
      const top = input.boost ? MAX_BOOST_SPEED : MAX_SPEED;
      const next = this.speed + a * dt;
      const cap = this.speed > top ? Math.max(top, this.speed - 4 * dt) : top;
      this.speed = Math.max(-MAX_REVERSE, Math.min(cap, next));
    }
    this.boosting = !!input.boost && t > 0 && this.speed > 0 && wheels;
    // Steering: smoothed, and less lock at speed so the jeep stays drivable.
    const lock = MAX_STEER / (1 + Math.abs(this.speed) / 14);
    const target = Math.max(-1, Math.min(1, input.steer)) * lock;
    this.steerAngle += (target - this.steerAngle) * Math.min(1, dt * 8);
    if (wheels) turn = (this.speed * Math.tan(this.steerAngle)) / WHEELBASE;
    this.lateral = Math.abs(turn * this.speed);
    // Leaning out of turns (the old model's lean), as a torque about the nose axis.
    if (wheels) {
      const lean = -Math.tan(this.steerAngle) * this.speed * this.speed * 0.0016;
      const t2 = -lean * 60 * grip;
      tx += F[0] * t2;
      ty += F[1] * t2;
      tz += F[2] * t2;
    }

    // Linear motion: gravity and the pushes; on the wheels the tyres hold it to its heading.
    this.vy += (fy - G) * dt;
    if (wheels) {
      this.vx = this.speed * hfx;
      this.vz = this.speed * hfz;
    } else {
      this.vx += fx * dt;
      this.vz += fz * dt;
      if (hullTouch > 0) this.speed = this.vx * hfx + this.vz * hfz;
      // Ours: boost in the air pushes along the nose, so nose up and boost climbs.
      if (input.boost && this.airControl && this.stunts && this.airBoostLeft > 0 && hullTouch === 0) {
        this.airBoostLeft -= dt;
        const a = AIR_BOOST * dt;
        this.vy = Math.min(ROLL_MAX_VY, this.vy + F[1] * a);
        const along = (F[0] * hfx + F[2] * hfz) * a;
        const add = Math.max(0, Math.min(along, MAX_BOOST_SPEED - this.speed));
        this.speed += add;
        this.vx += hfx * add;
        this.vz += hfz * add;
        this.boosting = true;
      }
    }
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.z += this.vz * dt;
    const d = Math.hypot(this.vx, this.vz) * dt * Math.sign(this.speed || 1);
    this.odometer += Math.abs(d);
    if (wheels || this.airborne) this.wheelSpin += (this.speed * dt) / WHEEL_RADIUS;

    // Turning: torques through the inertia (body frame), then integrate.
    const tb: V3 = [
      tx * R[0] + ty * R[1] + tz * R[2],
      tx * U[0] + ty * U[1] + tz * U[2],
      tx * F[0] + ty * F[1] + tz * F[2],
    ];
    const a0 = tb[0] / INERTIA[0];
    const a1 = tb[1] / INERTIA[1];
    const a2 = tb[2] / INERTIA[2];
    let nwx = wx + (R[0] * a0 + U[0] * a1 + F[0] * a2) * dt;
    let nwy = wy + (R[1] * a0 + U[1] * a1 + F[1] * a2) * dt;
    let nwz = wz + (R[2] * a0 + U[2] * a1 + F[2] * a2) * dt;
    if (wheels) {
      // The tyres decide the yaw: drop any spin about the body's own up axis.
      const s = nwx * U[0] + nwy * U[1] + nwz * U[2];
      nwx -= U[0] * s;
      nwy -= U[1] * s;
      nwz -= U[2] * s;
      // Ours, for the hills: while its wheels are down the body is pulled
      // towards the slope under them (the old model's spring to the ground's
      // pitch and roll), so driving into a steep bank climbs it instead of
      // wheelieing over backwards, and a hillside does not roll it.
      const along = (under[0]! + under[1]! - under[2]! - under[3]!) / 2 / WHEELBASE;
      const across = (under[1]! + under[3]! - under[0]! - under[2]!) / 2 / (2 * WHEELS[1]![0]);
      const hrx = Math.cos(this.heading);
      const hrz = -Math.sin(this.heading);
      let n0 = -hfx * along - hrx * across;
      let n2 = -hfz * along - hrz * across;
      const nl = Math.hypot(n0, 1, n2);
      n0 /= nl;
      const n1 = 1 / nl;
      n2 /= nl;
      // up × n, scaled by how many wheels are down.
      const k = GROUND_ALIGN * grip * (onGround / 4);
      nwx += (U[1] * n2 - U[2] * n1) * k * dt - nwx * GROUND_DAMP * dt;
      nwy += (U[2] * n0 - U[0] * n2) * k * dt - nwy * GROUND_DAMP * dt;
      nwz += (U[0] * n1 - U[1] * n0) * k * dt - nwz * GROUND_DAMP * dt;
    }
    // Self-righting: while the hop lasts, a pull back to upright (up × world up) with damping.
    if (this.righting > 0) {
      this.righting -= dt;
      const cx = -U[2];
      const cz = U[0];
      const k = U[1] < 0 && Math.hypot(cx, cz) < 0.3 ? 0 : 26;
      nwx += (k * cx - 3.5 * nwx) * dt;
      nwy += -3.5 * nwy * dt;
      nwz += (k * cz - 3.5 * nwz) * dt;
      if (wheels && U[1] > 0.85) this.righting = 0;
    } else if (this.rollLeft > 0 && !wheels && hullTouch === 0) {
      // Ours: a barrel roll. The spin about the nose axis is set to the roll's
      // rate; the rest of the spin dies down so it rolls cleanly.
      // Arcade touch: speed the roll up (to 3x) so it ends before the landing.
      let rate =
        Math.max(ROLL_RATE, Math.min(ROLL_MAX_RATE, this.rollLeft / Math.max(0.05, this.timeToLand() * 0.85))) *
        this.rollDir;
      // The last step turns exactly what is left, so each roll ends square.
      if (Math.abs(rate) * dt > this.rollLeft) rate = (Math.sign(rate) * this.rollLeft) / dt;
      const s = nwx * F[0] + nwy * F[1] + nwz * F[2];
      const k = 1 - 4 * dt;
      nwx = (nwx - F[0] * s) * k + F[0] * rate;
      nwy = (nwy - F[1] * s) * k + F[1] * rate;
      nwz = (nwz - F[2] * s) * k + F[2] * rate;
      // Keep the nose level while it rolls (the pull towards level, less its
      // part about the nose axis, which is the roll itself).
      const cx = -U[2] * AIR_LEVEL;
      const cz = U[0] * AIR_LEVEL;
      const cf = cx * F[0] + cz * F[2];
      nwx += (cx - F[0] * cf) * dt;
      nwy += -F[1] * cf * dt;
      nwz += (cz - F[2] * cf) * dt;
      this.rollLeft -= Math.abs(rate) * dt;
      // It turns about its own centre of mass (the body's middle).
      this.rollAngle += rate * dt;
      if (this.rollLeft <= 0) {
        // Done: stop the roll, keep the rest.
        nwx -= F[0] * rate;
        nwy -= F[1] * rate;
        nwz -= F[2] * rate;
        this.rollLeft = 0;
        this.sinceRollEnd = 0;
        // A press during the roll starts the next one now.
        if (this.rollQueued) {
          this.rollQueued = false;
          this.startRoll(this.rollDir, false);
        }
      }
    } else if (!wheels && hullTouch === 0) {
      // In the air: the spin dies down a little and the jeep is pulled gently
      // towards level, so an ordinary jump lands on its wheels (an arcade
      // touch; a hard crash still tips it over).
      // Ours, Rocket League style: W tips the nose down and S tips it up, left
      // and right tilt the jeep that way, while they are held.
      const [th, st] = this.airSticks(input);
      const aiming = Math.max(Math.abs(st), Math.abs(th));
      const k = 1 - AIR_DAMP * dt;
      const level = AIR_LEVEL * (1 - aiming);
      nwx = nwx * k - U[2] * level * dt;
      nwy *= k;
      nwz = nwz * k + U[0] * level * dt;
      const ease = Math.min(1, 10 * dt);
      // A spin about the body's right axis tips the nose down; about the nose axis, tilts left.
      const spin = (ax: V3, want: number) => {
        const d = (want - (nwx * ax[0] + nwy * ax[1] + nwz * ax[2])) * ease;
        nwx += ax[0] * d;
        nwy += ax[1] * d;
        nwz += ax[2] * d;
      };
      // Held, they turn it up to a limit and hold it there; let go, it eases back to level.
      if (Math.abs(th) > 0.05) spin(R, (th < 0 ? this.pitch < AIR_PITCH_MAX : this.pitch > -AIR_PITCH_MAX) ? th * AIR_PITCH_RATE : 0);
      const tilt = Math.asin(Math.max(-1, Math.min(1, R[1])));
      if (Math.abs(st) > 0.05) spin(F, (st > 0 ? tilt < AIR_TILT_MAX : tilt > -AIR_TILT_MAX) ? st * AIR_TILT_RATE : 0);
    }
    this.w = [nwx, nwy, nwz];
    let nq = this.quaternion;
    if (turn !== 0) nq = mul(axisAngle(0, 1, 0, turn * dt), nq);
    const dq = mul([nwx, nwy, nwz, 0], nq);
    nq = normalize([
      nq[0] + 0.5 * dq[0] * dt,
      nq[1] + 0.5 * dq[1] * dt,
      nq[2] + 0.5 * dq[2] * dt,
      nq[3] + 0.5 * dq[3] * dt,
    ]);
    this.quaternion = nq;
    this.readAngles();

    // Air time and landings.
    this.sinceLanding += dt;
    if (!wheels) {
      this.airTime += dt;
    } else {
      this.rollLeft = 0;
      this.rollQueued = false;
      this.rollsThisAir = 0;
      this.airBoostLeft = AIR_BOOST_TIME;
      this.latchTh = Math.abs(input.throttle) > 0.3 ? Math.sign(input.throttle) : 0;
      this.latchSt = Math.abs(input.steer) > 0.3 ? Math.sign(input.steer) : 0;
      if (this.airTime > 0.25) this.sinceLanding = 0;
      this.airTime = 0;
    }
    this.airborne = !wheels;
    this.sinceFlip += dt;

    // Bruno's flip: lying on its side or roof for a moment, it hops up and turns over.
    // (Ours: also when it rests on its body with no wheel down, so it can't get stuck half over.)
    if ((this.upright < UPSIDE_DOWN_UP || !wheels) && hullTouch > 0) this.lying += dt;
    else if (wheels || this.upright >= UPSIDE_DOWN_UP) this.lying = 0;
    if (this.lying > FLIP_DELAY) this.flip();

    // Never lost: if the numbers ever break, or it ends up under the ground, put it back on the road.
    if (
      !Number.isFinite(this.x + this.y + this.z + this.quaternion[3]) ||
      this.y < this.world.height(this.x, this.z) - 4
    )
      this.placeOnRoad(Number.isFinite(this.z) ? this.z : 0);
  }

  /**
   * Ours: a barrel roll, only in the air, about the jeep's centre of mass, and
   * a kick like a small double jump. Steering left rolls left, otherwise right.
   * Each roll stops the fall and pushes the jeep up, 45 degrees above where
   * its nose points, so a chain of rolls climbs. Pressed at the top of the
   * jump, or as the last roll ends, it kicks harder. Pressed early, it rolls
   * again as soon as this roll ends. Each roll in the same jump kicks a little
   * less, so it comes down in the end.
   */
  barrelRoll(steer = 0): boolean {
    if (!this.stunts || !this.airborne || this.airTime < 0.08 || this.righting > 0) return false;
    if (this.rollLeft > 0) {
      if (this.rollLeft > ROLL_WINDOW || this.rollEarly) {
        this.rollQueued = true;
        this.rollEarly = true;
        return true;
      }
      // In the last part of the roll: the next one follows on, well timed.
      if (!this.startRoll(this.rollDir, true, true)) this.rollQueued = true;
      return true;
    }
    const perfect = this.sinceRollEnd < 0.3 || (this.rollsThisAir === 0 && Math.abs(this.vy) < 2.5);
    return this.startRoll(steer > 0.2 ? 1 : -1, perfect);
  }

  /** The kick and the turn of one roll; false when it couldn't finish before the landing. */
  private startRoll(dir: number, perfect: boolean, chained = false): boolean {
    const kick = ROLL_KICK * Math.pow(ROLL_KICK_FADE, this.rollsThisAir) * (perfect ? ROLL_PERFECT : 1);
    // Aimed 45 degrees above the nose, but never past straight up or below level.
    const aim = Math.min(1.45, Math.max(0.35, this.pitch + Math.PI / 4));
    const up = kick * Math.sin(aim);
    const along = kick * Math.cos(aim);
    const vy = Math.min(ROLL_MAX_VY, (this.rollsThisAir < ROLL_CATCHES ? Math.max(this.vy, 0) : this.vy) + up);
    const left = (chained ? this.rollLeft : 0) + 2 * Math.PI;
    // A roll that can't finish before the landing, even at full spin, is refused,
    // so mashing the button doesn't end on the roof.
    if (left > 0.7 * ROLL_MAX_RATE * this.timeToLand(vy - this.vy)) return false;
    if (!chained) {
      this.rollDir = dir;
      this.rollAngle = 0;
    }
    this.rollEarly = false;
    this.rollLeft = left;
    this.vy = vy;
    const hfx = Math.sin(this.heading);
    const hfz = Math.cos(this.heading);
    const add = Math.max(0, Math.min(along, ROLL_MAX_SPEED - this.speed));
    this.speed += add;
    this.vx += hfx * add;
    this.vz += hfz * add;
    this.barrelRolls++;
    this.rollsThisAir++;
    this.lastRollPerfect = perfect;
    if (perfect) this.perfectRolls++;
    this.sinceRoll = 0;
    return true;
  }

  /** W/S and steering in the air, less anything held since the take-off (until let go). */
  private airSticks(input: DriveInput): [number, number] {
    if (!this.airControl || !this.stunts) return [0, 0];
    let th = Math.max(-1, Math.min(1, input.throttle));
    let st = Math.max(-1, Math.min(1, input.steer));
    if (this.latchTh !== 0 && (Math.abs(th) < 0.3 || Math.sign(th) !== this.latchTh)) this.latchTh = 0;
    if (this.latchSt !== 0 && (Math.abs(st) < 0.3 || Math.sign(st) !== this.latchSt)) this.latchSt = 0;
    if (this.latchTh !== 0) th = 0;
    if (this.latchSt !== 0) st = 0;
    return [th, st];
  }

  /** Seconds until the body falls to riding height over the ground below it (a guess: flat ground, no drag). */
  private timeToLand(extraVy = 0): number {
    // The ground here or a little ahead, whichever is higher (it lands sooner on a rise).
    const g = Math.max(this.ground(this.x, this.z), this.ground(this.x + this.vx * 0.4, this.z + this.vz * 0.4));
    // Rolled on its side, the body reaches a little lower than the wheels do, so allow for it.
    const h = Math.max(0, this.y - 0.3 - g - (WHEEL_RADIUS - WHEEL_REST_Y));
    const vy = this.vy + extraVy;
    return (vy + Math.sqrt(vy * vy + 2 * G * h)) / G;
  }

  /** Bruno's flip.jump: an upward kick, and a turn about the axis that brings the roof up. */
  private flip(): void {
    const U = rotate(this.quaternion, 0, 1, 0);
    const F = rotate(this.quaternion, 0, 0, 1);
    this.vy = Math.max(this.vy, 0) + FLIP_KICK;
    const angle = Math.acos(Math.max(-1, Math.min(1, U[1])));
    // Axis that turns `up` towards the sky: up × (0,1,0).
    let ax = -U[2];
    let az = U[0];
    let ay = 0;
    const l = Math.hypot(ax, az);
    if (l < 0.3) {
      // Flat on the roof: roll over about the nose axis, like his upside-down case.
      ax = F[0];
      ay = F[1];
      az = F[2];
    } else {
      ax /= l;
      az /= l;
    }
    const spin = angle / 0.75;
    this.w = [ax * spin, ay * spin, az * spin];
    this.speed *= 0.3;
    this.lying = 0;
    this.righting = 1.6;
    this.flips++;
    this.sinceFlip = 0;
  }

  /** Test hook: tips the jeep over by `roll` radians about its nose axis (and lifts it clear). */
  tip(roll: number, lift = 0.6): void {
    this.quaternion = normalize(mul(this.quaternion, axisAngle(0, 0, 1, -roll)));
    this.y += lift;
    this.readAngles();
  }
}

/**
 * Drives along the road by itself: steers at a point on the road ahead
 * (pure pursuit) and slows down for bends. Hands control back as soon as
 * the person drives.
 */
export class Autopilot {
  cruise = 12;
  /** Cruise speed while the boost is held. */
  boostCruise = 22;

  constructor(private readonly world: World) {}

  input(v: Vehicle, boost = false): DriveInput {
    const w = this.world;
    const look = 9 + Math.abs(v.speed) * 0.7;
    const tz = v.z + look;
    const tx = w.roadX(tz);
    const want = Math.atan2(tx - v.x, tz - v.z);
    let diff = want - v.heading;
    while (diff > Math.PI) diff -= 2 * Math.PI;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    // How much the road bends over the next stretch.
    const bend = Math.abs(
      Math.atan(w.roadSlope(v.z + 40)) - Math.atan(w.roadSlope(v.z)),
    );
    const target =
      (boost ? this.boostCruise : this.cruise) *
      (1 - Math.min(0.5, bend * 1.6));
    const throttle = Math.max(-1, Math.min(1, (target - v.speed) * 0.5));
    return {
      throttle,
      steer: Math.max(-1, Math.min(1, diff * 2.4)),
      brake: false,
      boost,
    };
  }
}
