/*
 * Wind offset adapted from Bruno Simon's folio-2025 (sources/Game/Wind.js):
 * two noise lookups scrolling along one wind direction, summed and scaled.
 * Changed: procedural MaterialX noise instead of his Perlin texture, time
 * driven by the scene clock, constants retuned for a small island.
 *
 * Copyright (c) 2025 Bruno Simon. MIT License, see THIRD_PARTY_NOTICES.md.
 */
import { Vector2, type Node } from 'three/webgpu';
import { mx_noise_float, uniform, vec3 } from 'three/tsl';

const ANGLE = Math.PI * 0.6;
const TIME_FREQUENCY = 1.2;

export const wind = {
  /** Wind direction on the ground plane (x, z). */
  direction: uniform(new Vector2(Math.sin(ANGLE), Math.cos(ANGLE))),
  /** Spatial frequency of the gusts (per world unit). */
  positionFrequency: uniform(3.0),
  strength: uniform(0.7),
  localTime: uniform(0),
};

/** Sets the gust clock for scene time t (seconds). */
export function updateWind(t: number): void {
  wind.localTime.value = t * TIME_FREQUENCY * wind.strength.value;
}

/** Horizontal wind offset (x, z) at a ground position (x, z). */
export function windOffset(position: Node<'vec2'>): Node<'vec2'> {
  const p = position.mul(wind.positionFrequency);
  const uv1 = p.mul(0.2).add(wind.direction.mul(wind.localTime));
  const noise1 = mx_noise_float(vec3(uv1.x, uv1.y, 0.0)).mul(0.5);
  const uv2 = p.mul(0.1).add(wind.direction.mul(wind.localTime.mul(0.2)));
  const noise2 = mx_noise_float(vec3(uv2.x, uv2.y, 7.3)).mul(0.5);
  const intensity = noise1.add(noise2);
  return wind.direction.mul(intensity).mul(wind.strength);
}
