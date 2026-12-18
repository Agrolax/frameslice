/**
 * Builds one low-poly mesh out of many small shapes: every shape is copied
 * into one big non-indexed geometry with a flat colour per shape, so a whole
 * tile of trees and rocks is a single draw call.
 */
import { BufferGeometry, Color, Float32BufferAttribute, Matrix4, Vector3, type ColorRepresentation } from 'three/webgpu';

export class Merger {
  private pos: number[] = [];
  private col: number[] = [];
  private readonly v = new Vector3();
  private readonly c = new Color();

  get empty(): boolean {
    return this.pos.length === 0;
  }

  /** Adds `geo` moved by `m`, painted `color`; `shade` darkens lower faces a little. */
  add(geo: BufferGeometry, m: Matrix4, color: ColorRepresentation, shade = 0): void {
    const src = geo.index ? geo.toNonIndexed() : geo;
    const p = src.getAttribute('position');
    this.c.set(color);
    let minY = Infinity;
    let maxY = -Infinity;
    if (shade) for (let i = 0; i < p.count; i++) {
      minY = Math.min(minY, p.getY(i));
      maxY = Math.max(maxY, p.getY(i));
    }
    for (let i = 0; i < p.count; i++) {
      this.v.fromBufferAttribute(p, i).applyMatrix4(m);
      this.pos.push(this.v.x, this.v.y, this.v.z);
      const k = shade ? 1 - shade * (1 - (p.getY(i) - minY) / Math.max(1e-3, maxY - minY)) : 1;
      this.col.push(this.c.r * k, this.c.g * k, this.c.b * k);
    }
    if (src !== geo) src.dispose();
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    this.pos = [];
    this.col = [];
    return g;
  }
}

/** Deterministic 0..1 hash of a position, so the island looks the same every visit. */
export function hash(x: number, z: number, salt = 0): number {
  const s = Math.sin(x * 127.1 + z * 311.7 + salt * 74.7) * 43758.5453;
  return s - Math.floor(s);
}
