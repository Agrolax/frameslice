/**
 * Things that sit on the road itself, at fixed places along it: jump ramps,
 * speed camera gantries and tunnels. Each is found from its index along the
 * road with a hash, so every part of the code (the "landmarks" job that
 * builds them, the jeep that drives over a ramp, the camera that reads the
 * jeep's speed) agrees on where they are without sharing any state.
 *
 * No Three.js here: plain numbers, tested in Node.
 */
import { hash2, type World } from "./terrain";

/** One slot for a ramp every RAMP_STEP metres of road; most slots hold one. */
export const RAMP_STEP = 420;
export const RAMP_LENGTH = 6;
export const RAMP_HEIGHT = 1.15;
/** Half the ramp's width (the road is 6.4 m wide; the ramp takes the middle). */
export const RAMP_HALF_WIDTH = 1.9;

export const CAMERA_STEP = 640;
/** The speed limit the cameras read against (km/h). */
export const SPEED_LIMIT_KMH = 60;

export const TUNNEL_STEP = 900;
export const TUNNEL_LENGTH = 42;
/** Distance between the arch pieces of a tunnel. */
export const TUNNEL_PIECE = 3;

/** The z of road feature `i` of a kind, or null when that slot is empty. */
function slot(
  world: World,
  i: number,
  step: number,
  offset: number,
  chance: number,
  salt: number,
): number | null {
  if (i < 1) return null; // none right at the start
  return hash2(i, salt, world.seed + 4409) < chance ? i * step + offset : null;
}

export function rampZ(world: World, i: number): number | null {
  return slot(world, i, RAMP_STEP, 140, 0.75, 11);
}

export function cameraZ(world: World, i: number): number | null {
  const z = slot(world, i, CAMERA_STEP, 330, 0.8, 23);
  // Keep a camera clear of a tunnel.
  return z !== null && tunnelAround(world, z) === null ? z : null;
}

/** Where tunnel `i` starts along z, or null. */
export function tunnelStart(world: World, i: number): number | null {
  const z = slot(world, i, TUNNEL_STEP, 560, 0.6, 37);
  // A ramp in a tunnel would put the jeep into the roof.
  if (z === null) return null;
  for (const r of featuresIn(
    world,
    z - 20,
    z + TUNNEL_LENGTH + 20,
    RAMP_STEP,
    rampZ,
  ))
    if (r) return null;
  return z;
}

/** The tunnel (start z, index) that covers z, if any. */
export function tunnelAround(
  world: World,
  z: number,
): { start: number; index: number } | null {
  const i = Math.floor((z - 560) / TUNNEL_STEP);
  for (const k of [i, i + 1]) {
    const s = tunnelStart(world, k);
    if (s !== null && z >= s - 6 && z <= s + TUNNEL_LENGTH + 6)
      return { start: s, index: k };
  }
  return null;
}

/** Every feature z of a kind between z0 and z1. */
export function featuresIn(
  world: World,
  z0: number,
  z1: number,
  step: number,
  at: (w: World, i: number) => number | null,
): number[] {
  const out: number[] = [];
  for (let i = Math.floor(z0 / step) - 1; i <= Math.ceil(z1 / step) + 1; i++) {
    const z = at(world, i);
    if (z !== null && z >= z0 && z < z1) out.push(z);
  }
  return out;
}

/** The ramp index whose slot covers z (whether or not the slot holds one). */
export function rampIndex(z: number): number {
  return Math.round((z - 140) / RAMP_STEP);
}

/**
 * How high a ramp lifts the ground at (x, z), 0 off the ramps. `live` says
 * whether ramp i stands in the world yet (the landmarks job has built it), so
 * the jeep never jumps off a ramp nobody can see.
 */
export function rampLift(
  world: World,
  x: number,
  z: number,
  live: (i: number) => boolean,
): number {
  const i = rampIndex(z);
  const rz = rampZ(world, i);
  if (rz === null || !live(i)) return 0;
  const u = z - rz;
  if (u < 0 || u > RAMP_LENGTH) return 0;
  // Across the road, measured square to its direction.
  const slope = world.roadSlope(rz);
  const across = (x - world.roadX(z)) / Math.sqrt(1 + slope * slope);
  if (Math.abs(across) > RAMP_HALF_WIDTH) return 0;
  return (u / RAMP_LENGTH) * RAMP_HEIGHT;
}

/** km/h from m/s. */
export const kmh = (ms: number) => ms * 3.6;
