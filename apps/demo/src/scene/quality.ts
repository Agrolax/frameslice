/**
 * Quality tiers. The scene was first tuned without real hardware, at what is
 * now "high"; on a small GPU (GT 1030 class, or integrated graphics) that is
 * too much work for 60 frames a second. Lower tiers draw fewer grass blades,
 * leaf cards, cloud puffs, particles, ripple layers and blur taps, turn off
 * MSAA and, on "low", render at three quarters of the screen resolution.
 */
export type QualityName = 'low' | 'medium' | 'high';

export interface Quality {
  name: QualityName;
  /** Multiplier on every job's work knob (instance counts, loop lengths). */
  scale: number;
  /** Cap on devicePixelRatio. Below 1 renders fewer pixels and lets the browser scale up. */
  pixelRatio: number;
  /** MSAA samples for the layer targets. Fixed when the scene is built. */
  msaa: 0 | 4;
}

export const QUALITY: Record<QualityName, Quality> = {
  low: { name: 'low', scale: 0.35, pixelRatio: 0.75, msaa: 0 },
  medium: { name: 'medium', scale: 0.6, pixelRatio: 1, msaa: 0 },
  high: { name: 'high', scale: 1, pixelRatio: 1, msaa: 4 },
};

export const QUALITY_ORDER: readonly QualityName[] = ['low', 'medium', 'high'];

export function isQualityName(s: string | null): s is QualityName {
  return s === 'low' || s === 'medium' || s === 'high';
}
