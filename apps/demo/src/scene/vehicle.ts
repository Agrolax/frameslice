/**
 * The jeep's driving model: an arcade car that sits on the height field.
 * No physics engine and nothing that can flip or tunnel: each fixed step
 * moves the jeep along its heading, pulls it down slopes, turns it with a
 * bicycle model, and lets the body pitch, roll and bounce on springs towards
 * the ground under its four wheels. Plain math, so it runs (and is tested)
 * anywhere. Heading 0 faces +z, the road's direction.
 */
import type { World } from './terrain';

export interface DriveInput {
  /** -1 (reverse) .. 1 (full throttle). */
  throttle: number;
  /** -1 (left) .. 1 (right). */
  steer: number;
  brake: boolean;
  /** Bruno's boost (Shift): pulls harder and raises the top speed. */
  boost?: boolean;
}

/** Wheel positions in the jeep's frame: x right, z forward (metres). FL, FR, RL, RR. */
export const WHEELS: readonly (readonly [number, number])[] = [
  [-0.646, 0.836],
  [0.646, 0.836],
  [-0.646, -0.836],
  [0.646, -0.836],
];
export const WHEEL_RADIUS = 0.31;
const WHEELBASE = 1.672;
/** Height of the body origin above the mean ground under the wheels, at rest. */
const RIDE_HEIGHT = 0.95;
const STEP = 1 / 120;
const G = 9.8;
const ENGINE = 7.5;
const BRAKE = 14;
const MAX_SPEED = 24;
/** Top speed while boosting (his PhysicsVehicle raises it the same way). */
export const MAX_BOOST_SPEED = 36;
/** His boostMultiplier: the engine pulls (1 + 2) times harder. */
const BOOST_MULTIPLIER = 2;
const MAX_REVERSE = 6;
const MAX_STEER = 0.55;

export class Vehicle {
  x = 0;
  z = 0;
  /** Body origin height (smoothed). */
  y = 0;
  heading = 0;
  /** Forward speed in m/s (negative when reversing). */
  speed = 0;
  /** Smoothed steering angle (radians). */
  steerAngle = 0;
  pitch = 0;
  roll = 0;
  /** Spin of the wheels (radians), for drawing. */
  wheelSpin = 0;
  /** Metres driven so far. */
  odometer = 0;
  /** True while the boost is held and the jeep is driving forward under throttle. */
  boosting = false;
  private vy = 0;
  private vPitch = 0;
  private vRoll = 0;
  private acc = 0;

  constructor(private readonly world: World) {}

  /** Puts the jeep on the road at depth z, facing along it. */
  placeOnRoad(z: number): void {
    this.z = z;
    this.x = this.world.roadX(z);
    this.heading = Math.atan(this.world.roadSlope(z));
    this.speed = 0;
    this.y = this.groundUnder().y;
    this.vy = this.vPitch = this.vRoll = 0;
  }

  get forwardX(): number {
    return Math.sin(this.heading);
  }

  get forwardZ(): number {
    return Math.cos(this.heading);
  }

  /** World x, z of a point given in the jeep's frame (right, forward). */
  toWorld(right: number, fwd: number): [number, number] {
    const s = Math.sin(this.heading);
    const c = Math.cos(this.heading);
    return [this.x + fwd * s + right * c, this.z + fwd * c - right * s];
  }

  /** Mean ground height under the wheels and the pitch and roll that fit it. */
  private groundUnder(): { y: number; pitch: number; roll: number } {
    const h = WHEELS.map(([r, f]) => {
      const [wx, wz] = this.toWorld(r, f);
      return this.world.height(wx, wz);
    });
    const front = (h[0]! + h[1]!) / 2;
    const rear = (h[2]! + h[3]!) / 2;
    const left = (h[0]! + h[2]!) / 2;
    const right = (h[1]! + h[3]!) / 2;
    return {
      y: (front + rear) / 2 + RIDE_HEIGHT,
      pitch: Math.atan2(front - rear, WHEELBASE),
      roll: Math.atan2(left - right, 1.292),
    };
  }

  /** Advances by dt seconds (in fixed steps, so the result does not depend on the frame rate). */
  update(dt: number, input: DriveInput): void {
    this.acc += Math.min(dt, 0.25);
    while (this.acc >= STEP) {
      this.step(STEP, input);
      this.acc -= STEP;
    }
  }

  private step(dt: number, input: DriveInput): void {
    const w = this.world;
    // Slope along the heading pulls the jeep downhill.
    const fx = this.forwardX;
    const fz = this.forwardZ;
    const slope = (w.height(this.x + fx, this.z + fz) - w.height(this.x - fx, this.z - fz)) / 2;
    let a = -G * slope * 0.6 - 0.012 * this.speed * Math.abs(this.speed) - 0.15 * this.speed;
    const t = Math.max(-1, Math.min(1, input.throttle));
    if (input.brake || (t < 0 && this.speed > 0.5) || (t > 0 && this.speed < -0.5)) {
      a -= Math.sign(this.speed) * BRAKE;
      if (Math.abs(this.speed) < BRAKE * dt) this.speed = 0;
    } else {
      a += t * ENGINE * (input.boost && t > 0 ? 1 + BOOST_MULTIPLIER : 1);
    }
    this.boosting = !!input.boost && t > 0 && this.speed > 0;
    // Past the top speed (after letting go of the boost) the jeep coasts down to it rather than snapping.
    const top = input.boost ? MAX_BOOST_SPEED : MAX_SPEED;
    const next = this.speed + a * dt;
    const cap = this.speed > top ? Math.max(top, this.speed - 4 * dt) : top;
    this.speed = Math.max(-MAX_REVERSE, Math.min(cap, next));

    // Steering: smoothed, and less lock at speed so the jeep stays drivable.
    const lock = MAX_STEER / (1 + Math.abs(this.speed) / 14);
    const target = Math.max(-1, Math.min(1, input.steer)) * lock;
    this.steerAngle += (target - this.steerAngle) * Math.min(1, dt * 8);
    this.heading += (this.speed * Math.tan(this.steerAngle)) / WHEELBASE * dt;

    const d = this.speed * dt;
    this.x += Math.sin(this.heading) * d;
    this.z += Math.cos(this.heading) * d;
    this.odometer += Math.abs(d);
    this.wheelSpin += d / WHEEL_RADIUS;

    // Body springs towards the ground under the wheels (bounce on bumps).
    const g = this.groundUnder();
    const k = 160;
    const c = 2 * Math.sqrt(k) * 0.55;
    if (this.y < g.y - 0.25) this.y = g.y - 0.25; // never sink into a hill
    this.vy += ((g.y - this.y) * k - this.vy * c) * dt;
    this.y += this.vy * dt;
    this.vPitch += ((g.pitch - this.pitch) * k - this.vPitch * c) * dt;
    this.pitch += this.vPitch * dt;
    // Lean out of turns a little.
    const lean = -Math.tan(this.steerAngle) * this.speed * this.speed * 0.0016;
    this.vRoll += ((g.roll + lean - this.roll) * k - this.vRoll * c) * dt;
    this.roll += this.vRoll * dt;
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
    const bend = Math.abs(Math.atan(w.roadSlope(v.z + 40)) - Math.atan(w.roadSlope(v.z)));
    const target = (boost ? this.boostCruise : this.cruise) * (1 - Math.min(0.5, bend * 1.6));
    const throttle = Math.max(-1, Math.min(1, (target - v.speed) * 0.5));
    return { throttle, steer: Math.max(-1, Math.min(1, diff * 2.4)), brake: false, boost };
  }
}
