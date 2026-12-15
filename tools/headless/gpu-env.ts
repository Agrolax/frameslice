/**
 * Dev-only WebGPU environment for Node: Dawn (npm "webgpu") on whatever Vulkan
 * driver the machine has (Mesa lavapipe in CI-like containers), a fake canvas
 * whose "webgpu" context renders into a texture we can read back, a PNG
 * writer, and counters of live GPU buffers and textures (our stand-in for GPU
 * memory in the soak test).
 */
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
// @ts-expect-error no types for the dawn package entry in this setup
import { create, globals } from 'webgpu';

export interface GpuCounters {
  buffers: number;
  bufferBytes: number;
  textures: number;
  textureBytes: number;
  errors: string[];
  lost: string | null;
}

export const counters: GpuCounters = { buffers: 0, bufferBytes: 0, textures: 0, textureBytes: 0, errors: [], lost: null };

const BPP: Record<string, number> = {
  rgba8unorm: 4, 'rgba8unorm-srgb': 4, bgra8unorm: 4, 'bgra8unorm-srgb': 4, rgba16float: 8, rgba32float: 16,
  depth24plus: 4, 'depth24plus-stencil8': 4, depth32float: 4, 'depth32float-stencil8': 5, r8unorm: 1, rg8unorm: 2,
  r16float: 2, rg16float: 4, r32float: 4, rg32float: 8, rg11b10ufloat: 4, rgb10a2unorm: 4,
};

export function installWebGPU(flags: string[] = []): void {
  Object.assign(globalThis, globals);
  const g = globalThis as any;
  g.self ??= globalThis;
  if (typeof g.requestAnimationFrame !== 'function') {
    g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16) as unknown as number;
    g.cancelAnimationFrame = (id: number) => clearTimeout(id);
  }
  if (typeof (globalThis as any).addEventListener !== 'function') {
    const et = new EventTarget();
    Object.assign(globalThis, { addEventListener: et.addEventListener.bind(et), removeEventListener: et.removeEventListener.bind(et) });
  }
  const gpu = create(flags);
  Object.defineProperty(globalThis.navigator, 'gpu', { value: gpu, configurable: true });

  // Count live buffers and textures by wrapping create/destroy. Objects that
  // are dropped without destroy() are counted until garbage collected.
  const finalizer = new FinalizationRegistry<{ kind: 'b' | 't'; bytes: number; done: { v: boolean } }>(h => {
    if (h.done.v) return;
    h.done.v = true;
    if (h.kind === 'b') (counters.buffers--, (counters.bufferBytes -= h.bytes));
    else (counters.textures--, (counters.textureBytes -= h.bytes));
  });
  const G = globalThis as any;
  const devProto = G.GPUDevice.prototype;
  const origBuf = devProto.createBuffer;
  devProto.createBuffer = function (desc: any) {
    const b = origBuf.call(this, desc);
    const h = { kind: 'b' as const, bytes: desc.size ?? 0, done: { v: false } };
    counters.buffers++;
    counters.bufferBytes += h.bytes;
    finalizer.register(b, h);
    const d = b.destroy.bind(b);
    b.destroy = () => {
      if (!h.done.v) (h.done.v = true, counters.buffers--, (counters.bufferBytes -= h.bytes));
      d();
    };
    return b;
  };
  const origTex = devProto.createTexture;
  devProto.createTexture = function (desc: any) {
    const t = origTex.call(this, desc);
    const s = desc.size;
    const [w, hgt, d] = Array.isArray(s) ? [s[0], s[1] ?? 1, s[2] ?? 1] : [s.width, s.height ?? 1, s.depthOrArrayLayers ?? 1];
    const bytes = w * hgt * d * (BPP[desc.format] ?? 4) * (desc.sampleCount ?? 1) * (desc.mipLevelCount > 1 ? 1.34 : 1);
    const h = { kind: 't' as const, bytes, done: { v: false } };
    counters.textures++;
    counters.textureBytes += bytes;
    finalizer.register(t, h);
    const dd = t.destroy.bind(t);
    t.destroy = () => {
      if (!h.done.v) (h.done.v = true, counters.textures--, (counters.textureBytes -= h.bytes));
      dd();
    };
    return t;
  };
  // Catch every uncaptured error and device loss, on any device.
  const origReq = G.GPUAdapter.prototype.requestDevice;
  G.GPUAdapter.prototype.requestDevice = async function (desc: any) {
    const dev = await origReq.call(this, desc);
    dev.addEventListener('uncapturederror', (e: any) => {
      const m = String(e.error?.message ?? e.error ?? 'GPU error');
      if (counters.errors.length < 50) counters.errors.push(m);
    });
    void dev.lost.then((i: any) => (counters.lost = `${i.reason}: ${i.message}`));
    return dev;
  };
}

/** A canvas stand-in: getContext('webgpu') renders into a readable texture. */
export class FakeCanvas {
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  style = {};
  private ctx: FakeContext | null = null;
  constructor(w: number, h: number) {
    this.width = this.clientWidth = w;
    this.height = this.clientHeight = h;
  }
  getContext(kind: string): FakeContext | null {
    if (kind !== 'webgpu') return null;
    this.ctx ??= new FakeContext(this);
    return this.ctx;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  setAttribute(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
  }
  /** Reads the last presented frame as RGBA bytes. */
  async read(): Promise<{ data: Uint8Array; width: number; height: number }> {
    if (!this.ctx) throw new Error('no context');
    return this.ctx.read();
  }
}

class FakeContext {
  device: any = null;
  format = 'bgra8unorm';
  private tex: any = null;
  constructor(readonly canvas: FakeCanvas) {}
  configure(c: { device: any; format: string }): void {
    this.device = c.device;
    this.format = c.format;
    this.tex?.destroy();
    this.tex = null;
  }
  unconfigure(): void {}
  getCurrentTexture(): any {
    const { width, height } = this.canvas;
    if (!this.tex || this.tex.width !== width || this.tex.height !== height) {
      this.tex?.destroy();
      const G = globalThis as any;
      this.tex = this.device.createTexture({
        size: [width, height],
        format: this.format,
        usage: G.GPUTextureUsage.RENDER_ATTACHMENT | G.GPUTextureUsage.COPY_SRC | G.GPUTextureUsage.TEXTURE_BINDING,
      });
    }
    return this.tex;
  }
  async read(): Promise<{ data: Uint8Array; width: number; height: number }> {
    const G = globalThis as any;
    const t = this.getCurrentTexture();
    const { width, height } = t;
    const bpr = Math.ceil((width * 4) / 256) * 256;
    const buf = this.device.createBuffer({ size: bpr * height, usage: G.GPUBufferUsage.COPY_DST | G.GPUBufferUsage.MAP_READ });
    const enc = this.device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: t }, { buffer: buf, bytesPerRow: bpr }, [width, height]);
    this.device.queue.submit([enc.finish()]);
    await buf.mapAsync(G.GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange());
    const out = new Uint8Array(width * height * 4);
    const bgra = this.format.startsWith('bgra');
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const s = y * bpr + x * 4;
        const d = (y * width + x) * 4;
        out[d] = src[s + (bgra ? 2 : 0)]!;
        out[d + 1] = src[s + 1]!;
        out[d + 2] = src[s + (bgra ? 0 : 2)]!;
        out[d + 3] = 255;
      }
    }
    buf.unmap();
    buf.destroy();
    return { data: out, width, height };
  }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
export function writePng(path: string, img: { data: Uint8Array; width: number; height: number }): void {
  const { data, width, height } = img;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = y * (width * 3 + 1) + 1 + x * 3;
      raw[d] = data[s]!;
      raw[d + 1] = data[s + 1]!;
      raw[d + 2] = data[s + 2]!;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array()),
  ]);
  writeFileSync(path, png);
}
