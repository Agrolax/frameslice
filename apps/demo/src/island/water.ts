/**
 * The sea: one big low-poly plane whose vertices the "water" job moves every
 * turn on the CPU. Flat shading turns the moving facets into sparkle.
 */
import { Mesh, MeshStandardMaterial, PlaneGeometry, type BufferAttribute } from 'three/webgpu';

const SIZE = 260;
const SEG = 96;

export class Water {
  readonly mesh: Mesh;
  private readonly pos: BufferAttribute;
  private readonly base: Float32Array;
  private readonly scratch: Float32Array;
  private t = 0;

  constructor() {
    const geo = new PlaneGeometry(SIZE, SIZE, SEG, SEG);
    geo.rotateX(-Math.PI / 2);
    this.pos = geo.getAttribute('position') as BufferAttribute;
    this.base = Float32Array.from(this.pos.array as Float32Array);
    this.scratch = new Float32Array(this.base.length);
    this.mesh = new Mesh(
      geo,
      new MeshStandardMaterial({ color: 0x3fb6c8, transparent: true, opacity: 0.78, roughness: 0.25, metalness: 0.05, flatShading: true }),
    );
    this.mesh.name = 'water';
    this.mesh.position.y = -0.05;
    this.mesh.receiveShadow = true;
  }

  /** Moves the waves forward by `dt` seconds (catch-up included). */
  update(dt: number, extra = false): void {
    if (!extra) this.t += dt;
    const t = this.t;
    // Load-test copies do the same maths into a scratch buffer.
    const arr = extra ? this.scratch : (this.pos.array as Float32Array);
    const b = this.base;
    for (let i = 0; i < arr.length; i += 3) {
      const x = b[i]!;
      const z = b[i + 2]!;
      const y =
        0.12 * Math.sin(x * 0.21 + t * 1.3) +
        0.09 * Math.sin(z * 0.27 - t * 1.1) +
        0.05 * Math.sin((x + z) * 0.6 + t * 2.1);
      arr[i + 1] = y;
    }
    if (!extra) this.pos.needsUpdate = true;
  }
}
