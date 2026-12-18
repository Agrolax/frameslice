/**
 * A round map of the whole island. The "minimap" job first paints the
 * ground a few rows per turn, then redraws the markers every few frames.
 */
import { groundAt, height } from './world';

const RES = 150;
const SPAN = 74; // world metres from the centre to the edge of the map

const GROUND: Record<string, [number, number, number]> = {
  sand: [238, 220, 170],
  grass: [148, 198, 98],
  path: [206, 168, 116],
  rock: [170, 160, 150],
};

export interface Marker {
  x: number;
  z: number;
  color: string;
  size: number;
  ring?: boolean;
}

export class Minimap {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly img: ImageData;
  private readonly base: HTMLCanvasElement;
  private row = 0;
  private probe = 0;
  private scratch = new ImageData(RES, 1);

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.img = new ImageData(RES, RES);
    this.base = document.createElement('canvas');
    this.base.width = this.base.height = RES;
  }

  get baked(): boolean {
    return this.row >= RES;
  }

  /** Paints a few rows of ground colour; extra=true paints into a throwaway row. */
  bakeRows(rows: number, extra = false): void {
    // Once the map is baked, heavy copies repaint rows further down into the scratch row, so pressure still costs.
    const start = extra && this.row >= RES ? (this.probe = (this.probe + rows) % RES) : this.row;
    const end = Math.min(RES, start + rows);
    for (let r = start; r < end; r++) {
      const z = -SPAN + ((r + 0.5) / RES) * 2 * SPAN;
      const out = extra ? this.scratch.data : this.img.data;
      const off = extra ? 0 : r * RES * 4;
      for (let c = 0; c < RES; c++) {
        const x = -SPAN + ((c + 0.5) / RES) * 2 * SPAN;
        const h = height(x, z);
        let col: [number, number, number];
        if (h < -0.05) {
          const k = Math.min(1, -h / 3);
          col = [Math.round(120 - 60 * k), Math.round(210 - 30 * k), Math.round(214 - 6 * k)];
        } else {
          const g = groundAt(x, z, h);
          const b = GROUND[g] ?? GROUND.grass!;
          const shade = 1 + Math.min(0.12, h * 0.012);
          col = [Math.min(255, b[0] * shade), Math.min(255, b[1] * shade), Math.min(255, b[2] * shade)];
        }
        const i = off + c * 4;
        out[i] = col[0];
        out[i + 1] = col[1];
        out[i + 2] = col[2];
        out[i + 3] = 255;
      }
    }
    if (extra) return;
    this.row = end;
    if (this.baked) this.base.getContext('2d')!.putImageData(this.img, 0, 0);
  }

  draw(markers: Marker[], heading: number): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    ctx.clearRect(0, 0, w, w);
    ctx.save();
    ctx.beginPath();
    ctx.arc(w / 2, w / 2, w / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#5fbfcc';
    ctx.fillRect(0, 0, w, w);
    if (this.baked) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.base, 0, 0, w, w);
    } else {
      // Show what is painted so far.
      this.base.getContext('2d')!.putImageData(this.img, 0, 0);
      ctx.drawImage(this.base, 0, 0, w, w);
    }
    const toPx = (x: number, z: number) => [((x + SPAN) / (2 * SPAN)) * w, ((z + SPAN) / (2 * SPAN)) * w] as const;
    for (const m of markers) {
      const [px, py] = toPx(m.x, m.z);
      ctx.beginPath();
      ctx.arc(px, py, m.size, 0, Math.PI * 2);
      if (m.ring) {
        ctx.lineWidth = 3;
        ctx.strokeStyle = m.color;
        ctx.stroke();
      } else {
        ctx.fillStyle = m.color;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(255,250,240,0.95)';
        ctx.stroke();
      }
    }
    ctx.restore();
    // Pip: an arrow pointing the way it faces.
    const pip = markers[0];
    if (pip) {
      const [px, py] = toPx(pip.x, pip.z);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(-heading + Math.PI);
      ctx.beginPath();
      ctx.moveTo(0, -13);
      ctx.lineTo(9, 9);
      ctx.lineTo(0, 4);
      ctx.lineTo(-9, 9);
      ctx.closePath();
      ctx.fillStyle = '#e8833a';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#fffaf0';
      ctx.stroke();
      ctx.restore();
    }
  }
}
