/**
 * A small PNG reader (8-bit RGB or RGBA, not interlaced) that needs no canvas,
 * so the board pictures load the same way on the page, in the worker and in
 * the headless test run. The pixels come out as RGBA, bottom row first, ready
 * for a DataTexture.
 */

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, 4 bytes a pixel, bottom row first (a texture's v = 0). */
  data: Uint8Array;
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export async function decodePng(buf: ArrayBuffer | Uint8Array): Promise<Pixels> {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((v, i) => b[i] === v)) throw new Error('not a PNG');
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  while (pos < b.length) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(b[pos + 4]!, b[pos + 5]!, b[pos + 6]!, b[pos + 7]!);
    const body = b.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      const depth = body[8];
      const colour = body[9];
      const interlace = body[12];
      if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) throw new Error('unsupported PNG');
      channels = colour === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const total = idat.reduce((n, c) => n + c.length, 0);
  const packed = new Uint8Array(total);
  let o = 0;
  for (const c of idat) packed.set(c, (o += c.length) - c.length);
  const raw = await inflate(packed);

  const stride = width * channels;
  const prev = new Uint8Array(stride);
  const line = new Uint8Array(stride);
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    const filter = raw[at]!;
    for (let i = 0; i < stride; i++) {
      const x = raw[at + 1 + i]!;
      const a = i >= channels ? line[i - channels]! : 0;
      const up = prev[i]!;
      const c = i >= channels ? prev[i - channels]! : 0;
      line[i] =
        filter === 0 ? x
        : filter === 1 ? x + a
        : filter === 2 ? x + up
        : filter === 3 ? x + ((a + up) >> 1)
        : x + paeth(a, up, c);
    }
    // Bottom row first.
    const row = (height - 1 - y) * width * 4;
    for (let px = 0; px < width; px++) {
      out[row + px * 4] = line[px * channels]!;
      out[row + px * 4 + 1] = line[px * channels + 1]!;
      out[row + px * 4 + 2] = line[px * channels + 2]!;
      out[row + px * 4 + 3] = channels === 4 ? line[px * channels + 3]! : 255;
    }
    prev.set(line);
  }
  return { width, height, data: out };
}
