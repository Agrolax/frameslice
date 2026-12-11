import { Vector2, Vector3, type Camera, type Node } from 'three/webgpu';
import { cos, float, length, max, sin, smoothstep, uniform, vec2 } from 'three/tsl';
import { PALETTE, SUN_DIR, type F1 } from './shared';
import { updateWind } from './wind';

/**
 * Layout of the floating island and the state every layer shares: scene
 * time, camera basis for billboards, and the toy ball that rolls around the
 * lagoon. Every value here is a pure function of time, so a layer that was
 * starved and runs again simply jumps to "now".
 */

/** Height of the grassy top. */
export const ISLAND_TOP = 1.0;
/** Mean radius of the grassy top. */
export const ISLAND_R = 4.6;

/** Wobbly rim radius at polar angle theta. */
export function rimRadius(theta: number): number {
  return ISLAND_R + 0.18 * Math.sin(3 * theta + 0.4) + 0.1 * Math.sin(7 * theta + 1.3);
}

/** The lagoon: a bowl in the island top, off centre. */
export const LAGOON = { x: 0.55, z: 0.3 } as const;
/** Bowl depth below ISLAND_TOP at the centre of the lagoon. */
export const BOWL_DEPTH = 0.45;
const BOWL_IN = 0.74;
const BOWL_OUT = 1.55;
/** Water level. */
export const WATER_Y = ISLAND_TOP - 0.12;
/** Distance from the lagoon centre where the water meets the bowl. */
export const SHORE_R = shoreRadius();
/** Grass and trees keep out of this radius around the lagoon centre. */
export const SAND_R = BOWL_OUT + 0.05;

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Island top height at (x, z): flat, with the lagoon bowl pressed in. */
export function groundHeight(x: number, z: number): number {
  const d = Math.hypot(x - LAGOON.x, z - LAGOON.z);
  return ISLAND_TOP - BOWL_DEPTH * (1 - smooth(BOWL_IN, BOWL_OUT, d));
}

function shoreRadius(): number {
  let lo = 0;
  let hi = BOWL_OUT;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (groundHeight(LAGOON.x + mid, LAGOON.z) < WATER_Y) lo = mid;
    else hi = mid;
  }
  return lo;
}

export interface Tree {
  x: number;
  z: number;
  trunkH: number;
  /** Canopy radius. */
  r: number;
  /** Shadow side and lit side of the foliage. */
  colorA: number;
  colorB: number;
}

const SAGE = [0x5f8a62, 0xbcd58b] as const;
const AMBER = [0xc0663f, 0xf8b65e] as const;
const LIME = [0x7a9852, 0xe2de8c] as const;

/** Trees stand inside the ball's loop or out near the rim, never on its path. */
export const TREES: readonly Tree[] = [
  { x: -1.3, z: -0.9, trunkH: 1.15, r: 0.95, colorA: SAGE[0], colorB: SAGE[1] },
  { x: -2.38, z: 3.28, trunkH: 0.9, r: 0.8, colorA: AMBER[0], colorB: AMBER[1] },
  { x: -3.42, z: -2.17, trunkH: 1.0, r: 0.85, colorA: LIME[0], colorB: LIME[1] },
  { x: 2.57, z: -3.13, trunkH: 1.05, r: 0.9, colorA: AMBER[0], colorB: AMBER[1] },
  { x: 2.52, z: 3.17, trunkH: 0.85, r: 0.75, colorA: SAGE[0], colorB: SAGE[1] },
];

/** Canopy centre height of a tree. */
export function canopyY(t: Tree): number {
  return ISLAND_TOP + t.trunkH + t.r * 0.55;
}

/** The toy ball. */
export const BALL_R = 0.26;
const BALL_SPEED = 0.34; // rad/s, one lap in ~18 s
const BALL_PHASE = 0.4;
const BALL_LOOP_R = 3.0;
const BALL_WOBBLE = 0.32;

/** Ball centre on the island top at time t (seconds), x and z. */
export function ballXZ(t: number, out = new Vector2()): Vector2 {
  const a = t * BALL_SPEED + BALL_PHASE;
  const r = BALL_LOOP_R + BALL_WOBBLE * Math.sin(2 * a + 0.6);
  return out.set(Math.cos(a) * r, Math.sin(a) * r);
}

/** Same path as ballXZ, as a node, for the trail map. */
export function ballXZNode(t: F1): Node<'vec2'> {
  const a = t.mul(BALL_SPEED).add(BALL_PHASE);
  const r = sin(a.mul(2).add(0.6)).mul(BALL_WOBBLE).add(BALL_LOOP_R);
  return vec2(cos(a).mul(r), sin(a).mul(r));
}

// Shared uniforms, set once per batch by updateWorld().
/** Scene time in seconds. */
export const sceneTime = uniform(0);
/** Camera right and up vectors in world space, for billboards. */
export const camRight = uniform(new Vector3(1, 0, 0));
export const camUp = uniform(new Vector3(0, 1, 0));
/** Unit vector from the scene towards the camera (camera back axis). */
export const camBack = uniform(new Vector3(0, 0, 1));
/** Ball centre, world space. */
export const ballPos = uniform(new Vector3(BALL_LOOP_R, ISLAND_TOP + BALL_R, 0));

const _xz = new Vector2();

/** Updates the shared uniforms for time t. Call after the camera has moved. */
export function updateWorld(t: number, camera: Camera): void {
  sceneTime.value = t;
  camera.updateMatrixWorld();
  const e = camera.matrixWorld.elements;
  camRight.value.set(e[0]!, e[1]!, e[2]!).normalize();
  camUp.value.set(e[4]!, e[5]!, e[6]!).normalize();
  camBack.value.set(e[8]!, e[9]!, e[10]!).normalize();
  ballXZ(t, _xz);
  ballPos.value.set(_xz.x, ISLAND_TOP + BALL_R, _xz.y);
  updateWind(t);
}

// Soft blob shadows, toy style: a little offset away from the sun.
const SHADOW_SHIFT = new Vector2(-SUN_DIR.x, -SUN_DIR.z).normalize().multiplyScalar(0.35);

/** 0..1 shade on the island top at xz from the tree canopies and the ball. */
export function groundShadow(xz: Node<'vec2'>): F1 {
  let s: F1 = float(0);
  for (const t of TREES) {
    const h = canopyY(t) - ISLAND_TOP;
    const c = vec2(t.x + SHADOW_SHIFT.x * h, t.z + SHADOW_SHIFT.y * h);
    const blob = float(1).sub(smoothstep(t.r * 0.35, t.r * 1.2, length(xz.sub(c))));
    s = max(s, blob.mul(0.55));
  }
  const ballC = vec2(ballPos.x, ballPos.z).add(vec2(SHADOW_SHIFT.x, SHADOW_SHIFT.y).mul(BALL_R));
  const ball = float(1).sub(smoothstep(BALL_R * 0.3, BALL_R * 1.5, length(xz.sub(ballC))));
  return max(s, ball.mul(0.6));
}

/** Warm lavender the shadows lean towards. */
export const SHADOW_TINT = PALETTE.shadowTint;
