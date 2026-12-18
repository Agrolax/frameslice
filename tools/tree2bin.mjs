// Converts Misha Kiiatkin's tree from infinite-terrain (MIT, see
// THIRD_PARTY_NOTICES.md) into one small file the scene can read anywhere
// (page, worker, tests). It keeps the skinned mesh in its bind pose (the bones
// only swayed it; our shader sways it instead) and his leaf cut-out picture,
// shrunk to 128 x 128. What each vertex is comes from his shader: TEXCOORD_1.y
// >= 0.5 marks leaves; on the trunk, uv.y < 0.5 is the white bark, the rest
// the dark bark. Output (little endian):
//   'KTRE' u32 vertices, u32 indices, u32 alphaSize;
//   f32 pos[3n]; i8 normal[3n] + u8 part[n] (0 white bark, 1 dark bark, 2 leaf)
//   packed as 4 bytes a vertex; u16 uv[2n] (0..65535 for 0..1); u16 index[m];
//   u8 alpha[alphaSize^2], bottom row first.
// Usage: node tools/tree2bin.mjs tree.glb alpha_leaves.png out.bin
import fs from 'node:fs';
import zlib from 'node:zlib';

/** 8-bit, not interlaced PNG to { width, height, channels, data } (rows top first). */
function readPng(b) {
  let pos = 8, width = 0, height = 0, channels = 0;
  const idat = [];
  while (pos < b.length) {
    const len = b.readUInt32BE(pos), type = b.toString('ascii', pos + 4, pos + 8);
    const d = b.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = d.readUInt32BE(0); height = d.readUInt32BE(4);
      channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[d[9]];
    } else if (type === 'IDAT') idat.push(d);
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels, data = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= channels ? data[y * stride + x - channels] : 0;
      const up = y > 0 ? data[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? data[(y - 1) * stride + x - channels] : 0;
      const pr = a + up - c, pa = Math.abs(pr - a), pb = Math.abs(pr - up), pc = Math.abs(pr - c);
      const pred = [0, a, up, (a + up) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? up : c][f];
      data[y * stride + x] = (v + pred) & 255;
    }
  }
  return { width, height, channels, data };
}
const [src, alphaSrc, out] = process.argv.slice(2);
const buf = fs.readFileSync(src);
const jsonLen = buf.readUInt32LE(12);
const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
const bin = buf.subarray(20 + jsonLen + 8);
const CT = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 };
const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function read(i) {
  const a = json.accessors[i], bv = json.bufferViews[a.bufferView];
  const sz = CT[a.componentType], n = NC[a.type];
  const off = (bv.byteOffset || 0) + (a.byteOffset || 0);
  const stride = bv.byteStride || sz * n;
  const dv = new DataView(bin.buffer, bin.byteOffset);
  const o = new Float64Array(a.count * n);
  for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) {
    const p = off + k * stride + c * sz;
    o[k * n + c] = a.componentType === 5126 ? dv.getFloat32(p, true) : sz === 4 ? dv.getUint32(p, true) : sz === 2 ? dv.getUint16(p, true) : dv.getUint8(p);
  }
  return o;
}
const prim = json.meshes.find(m => m.primitives[0].attributes.TEXCOORD_1 !== undefined).primitives[0];
const pos = read(prim.attributes.POSITION), nor = read(prim.attributes.NORMAL);
const uv0 = read(prim.attributes.TEXCOORD_0), uv1 = read(prim.attributes.TEXCOORD_1);
const idx = read(prim.indices);
const n = pos.length / 3, m = idx.length;

const png = readPng(fs.readFileSync(alphaSrc));
const S = 128, k = png.width / S;
const alpha = new Uint8Array(S * S);
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  let s = 0;
  for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += png.data[((y * k + j) * png.width + (x * k + i)) * png.channels];
  // glTF uv has v down from the top; the texture is stored bottom row first with flipY off, so row y of the image is v = y / S.
  alpha[y * S + x] = Math.round(s / (k * k));
}

const size = 16 + n * 12 + n * 4 + n * 4 + m * 2 + S * S;
const o = Buffer.alloc(size + ((4 - (size % 4)) % 4));
o.write('KTRE', 0, 'ascii');
o.writeUInt32LE(n, 4); o.writeUInt32LE(m, 8); o.writeUInt32LE(S, 12);
let p = 16;
for (let i = 0; i < n * 3; i++, p += 4) o.writeFloatLE(pos[i], p);
let leaves = 0;
for (let i = 0; i < n; i++, p += 4) {
  for (let c = 0; c < 3; c++) o.writeInt8(Math.max(-127, Math.min(127, Math.round(nor[i * 3 + c] * 127))), p + c);
  const part = uv1[i * 2 + 1] >= 0.5 ? 2 : uv0[i * 2 + 1] < 0.5 ? 0 : 1;
  if (part === 2) leaves++;
  o.writeUInt8(part, p + 3);
}
for (let i = 0; i < n * 2; i++, p += 2) o.writeUInt16LE(Math.round(Math.max(0, Math.min(1, uv0[i])) * 65535), p);
for (let i = 0; i < m; i++, p += 2) o.writeUInt16LE(idx[i], p);
o.set(alpha, p);
fs.writeFileSync(out, o);
console.log(`${n} vertices (${leaves} leaf), ${m / 3} triangles, ${o.length} bytes`);
