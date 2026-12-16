/**
 * Md's boards: three big painted signs beside the road for his website, his
 * YouTube and his Instagram. They come round again and again along the
 * endless road (one every BOARD_SPACING metres, in turn), so only three
 * meshes exist; each frame moves each one to its nearest spot.
 *
 * The pictures are one atlas PNG (assets/boards.png), read by png.ts so it
 * loads the same on the page, in the worker and in the headless run.
 */
import {
  BoxGeometry,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  PlaneGeometry,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  type BufferGeometry,
  type Group,
  type Node,
} from 'three/webgpu';
import { attribute, color, texture, uv, vec2 } from 'three/tsl';
import { defaultMaterial, type ShadingContext } from './foliage';
import { Builder, at } from './kit';
import { linear } from './palette';
import type { Pixels } from './png';
import type { World } from './terrain';

export const BOARDS = [
  { id: 'site', label: 'mosabbir.tech', url: 'https://mosabbir.tech' },
  { id: 'youtube', label: 'YouTube @mister_code.76', url: 'https://www.youtube.com/@mister_code.76' },
  { id: 'instagram', label: 'Instagram @mister_code.76', url: 'https://www.instagram.com/mister_code.76' },
] as const;
export type BoardId = (typeof BOARDS)[number]['id'];

export interface NearBoard {
  id: BoardId;
  label: string;
  url: string;
  /** Metres from the jeep. */
  distance: number;
}

/** Metres of road between one board and the next. */
export const BOARD_SPACING = 230;
/** Where along the road the first board stands. */
export const BOARD_FIRST = 70;
/** How far from the road's centre line. */
const OFFSET = 9.5;
/** Board face size (m); the atlas cells are 2:1. */
const FACE_W = 6;
const FACE_H = 3;
const FACE_Y = 3.6;

/** The spot of board number n (any integer) along the road: which board, where, which way it faces. */
export function boardSpot(world: World, n: number): { board: (typeof BOARDS)[number]; x: number; z: number; yaw: number } {
  const z = BOARD_FIRST + n * BOARD_SPACING;
  const board = BOARDS[((n % 3) + 3) % 3]!;
  const side = ((n % 2) + 2) % 2 ? 1 : -1;
  const slope = world.roadSlope(z);
  const x = world.roadX(z) + side * OFFSET * Math.sqrt(1 + slope * slope);
  // Face a point on the road some way back, where the jeep comes from.
  const tz = z - 32;
  const tx = world.roadX(tz);
  return { board, x, z, yaw: Math.atan2(tx - x, tz - z) };
}

function frameGeometry(): BufferGeometry {
  const wood = linear(0x9a6b45);
  const dark = linear(0x6e4a2f);
  const cut = linear(0xe3c48f);
  const b = new Builder();
  for (const x of [-2.2, 2.2]) b.add(new BoxGeometry(0.32, FACE_Y + 3, 0.32), at(x, (FACE_Y + 3) / 2 - 1.6, -0.36), dark, { top: cut });
  b.add(new BoxGeometry(FACE_W + 0.5, FACE_H + 0.5, 0.24), at(0, FACE_Y, -0.13), wood, { top: cut });
  // A little roof plank to keep the rain off.
  b.add(new BoxGeometry(FACE_W + 0.9, 0.16, 0.7), at(0, FACE_Y + FACE_H / 2 + 0.35, 0.05, 0.25), dark, { top: wood });
  return b.build();
}

export class Boards {
  private readonly frames: Mesh[] = [];
  private readonly faces: Mesh[] = [];
  private readonly tex: DataTexture | null;
  private readonly frameGeo = frameGeometry();
  private readonly faceGeos: PlaneGeometry[] = [];
  private readonly mats: { dispose(): void }[] = [];
  private near: NearBoard | null = null;

  constructor(
    private readonly world: World,
    group: Group,
    ctx: ShadingContext,
    night: Node<'float'>,
    pixels: Pixels | null,
    shadows: boolean,
  ) {
    this.tex = pixels ? new DataTexture(pixels.data, pixels.width, pixels.height, RGBAFormat, UnsignedByteType) : null;
    if (this.tex) {
      this.tex.colorSpace = SRGBColorSpace;
      this.tex.generateMipmaps = true;
      this.tex.minFilter = LinearMipmapLinearFilter;
      this.tex.magFilter = LinearFilter;
      this.tex.anisotropy = 8;
      this.tex.needsUpdate = true;
    }
    const frameMat = defaultMaterial(ctx, { colorNode: attribute<'vec3'>('color', 'vec3') });
    this.mats.push(frameMat);
    BOARDS.forEach((_, i) => {
      const frame = new Mesh(this.frameGeo, frameMat);
      frame.castShadow = shadows;
      frame.receiveShadow = true;
      const geo = new PlaneGeometry(FACE_W, FACE_H);
      geo.translate(0, FACE_Y, 0.02);
      this.faceGeos.push(geo);
      // Row i of the atlas, counted from the top (the atlas is stored bottom row first).
      const cell = vec2(uv().x, uv().y.add(BOARDS.length - 1 - i).div(BOARDS.length));
      const paint = this.tex ? texture(this.tex, cell).rgb : color(i === 0 ? 0xfbf1d9 : i === 1 ? 0xe8322b : 0xd0508c);
      const faceMat = defaultMaterial(ctx, {
        colorNode: paint as unknown as Node<'vec3'>,
        lightBounce: false,
        // A sign painter's trick: faintly lit at night so it still reads.
        glowNode: night.mul(0.55).add(0.18) as unknown as Node<'float'>,
      });
      this.mats.push(faceMat);
      const face = new Mesh(geo, faceMat);
      // Painted face: no received shadow, so thin posts behind it never streak across the letters.
      face.receiveShadow = false;
      frame.add(face);
      frame.matrixAutoUpdate = true;
      group.add(frame);
      this.frames.push(frame);
      this.faces.push(face);
    });
  }

  /** Moves each board to its spot nearest the jeep; notes the nearest board ahead or beside. */
  update(jx: number, jz: number): void {
    const n0 = Math.round((jz - BOARD_FIRST) / BOARD_SPACING);
    let best: NearBoard | null = null;
    for (let k = 0; k < BOARDS.length; k++) {
      // The occurrence of board k nearest n0.
      let n = n0 - 1;
      while (((n % 3) + 3) % 3 !== k) n++;
      const s = boardSpot(this.world, n);
      const f = this.frames[k]!;
      f.position.set(s.x, this.world.height(s.x, s.z), s.z);
      f.rotation.set(0, s.yaw, 0);
      const d = Math.hypot(s.x - jx, s.z - jz);
      // Close, and not yet far behind.
      if (d < 45 && s.z > jz - 12 && (!best || d < best.distance)) best = { id: s.board.id, label: s.board.label, url: s.board.url, distance: d };
    }
    this.near = best;
  }

  nearest(): NearBoard | null {
    return this.near;
  }

  dispose(): void {
    for (const f of this.frames) f.removeFromParent();
    this.frameGeo.dispose();
    for (const g of this.faceGeos) g.dispose();
    for (const m of this.mats) m.dispose();
    this.tex?.dispose();
  }
}
