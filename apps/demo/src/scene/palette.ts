/**
 * Bright, warm late-morning colours. Picked by eye for this demo; the mood
 * (warm light, long soft shadows, golden dry grass, blue sky fading to cream
 * at the horizon) follows our notes on low-poly driving games, not any one
 * game's palette.
 */
export const PALETTE = {
  skyTop: 0x4b8fd6,
  skyHorizon: 0xf1e6cf,
  fog: 0xe4dcc8,
  sun: 0xffe2b0,
  hemiSky: 0xd4e6f6,
  hemiGround: 0x8c7b55,
  grassLight: 0xb8d26e,
  grassDark: 0x6f9a48,
  dryGrass: 0xdcbf68,
  dirt: 0xbb8d5d,
  dirtDark: 0x94683f,
  rock: 0xa1978c,
  rockDark: 0x7c736a,
  conifer: 0x4f7f3f,
  coniferDark: 0x3c6634,
  leafy: 0x7aa846,
  autumn: 0xe3a33c,
  autumnRed: 0xd2693a,
  trunk: 0x6b4b36,
  birch: 0xe8e2d6,
  bush: 0x5f8f3e,
  flowerPink: 0xf08fa4,
  flowerYellow: 0xf7d54a,
  flowerWhite: 0xf6f1e6,
  dust: 0xd9bf98,
} as const;

/** Unit vector towards the sun: about 32 degrees up, from the front left of the road. */
export const SUN_DIR = (() => {
  const elev = (32 * Math.PI) / 180;
  const az = (215 * Math.PI) / 180;
  return [Math.cos(elev) * Math.sin(az), Math.sin(elev), Math.cos(elev) * Math.cos(az)] as const;
})();

export function rgb(hex: number): [number, number, number] {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

/** sRGB hex to linear floats, for vertex colours (three's vertex colours are linear). */
export function linear(hex: number): [number, number, number] {
  return rgb(hex).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
}

export function mixRgb(a: readonly number[], b: readonly number[], t: number): [number, number, number] {
  return [a[0]! + (b[0]! - a[0]!) * t, a[1]! + (b[1]! - a[1]!) * t, a[2]! + (b[2]! - a[2]!) * t];
}
