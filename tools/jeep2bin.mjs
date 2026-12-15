// Converts game_port's jeep.glb into a tiny texture-free mesh file: the base
// colour (and emissive) textures are sampled once per triangle at its UV
// centroid and stored as flat per-vertex colours. Output format (little endian):
//   'JEEP' u32 parts; per part: u8 nameLen, name, f32 tx ty tz, u32 n,
//   f32 pos[3n], i8 normal[4n] (w unused), u8 rgba[4n] (a = 255 if emissive)
import fs from 'node:fs';
import { PNG } from 'pngjs';
const [src, out] = process.argv.slice(2);
const buf = fs.readFileSync(src);
const jsonLen = buf.readUInt32LE(12);
const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
const binStart = 20 + jsonLen + 8;
const bin = buf.subarray(binStart);
const CT = { 5121: [Uint8Array, 1], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };
const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function read(i) {
  const a = json.accessors[i], bv = json.bufferViews[a.bufferView];
  const [T, sz] = CT[a.componentType]; const n = NC[a.type];
  const off = (bv.byteOffset || 0) + (a.byteOffset || 0);
  const stride = bv.byteStride || sz * n;
  const outA = new Float64Array(a.count * n);
  const dv = new DataView(bin.buffer, bin.byteOffset);
  for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) {
    const p = off + k * stride + c * sz;
    outA[k * n + c] = sz === 4 ? (T === Float32Array ? dv.getFloat32(p, true) : dv.getUint32(p, true)) : sz === 2 ? dv.getUint16(p, true) : dv.getUint8(p);
  }
  return outA;
}
const images = (json.images || []).map(im => {
  const bv = json.bufferViews[im.bufferView];
  return PNG.sync.read(Buffer.from(bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength)));
});
function tex(info) {
  if (!info) return null;
  const t = json.textures[info.index];
  return { img: images[t.source], uv: info.texCoord || 0 };
}
function sample(t, u, v) {
  const img = t.img;
  u = u - Math.floor(u); v = v - Math.floor(v);
  const x = Math.min(img.width - 1, Math.floor(u * img.width)), y = Math.min(img.height - 1, Math.floor(v * img.height));
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}
const parts = [];
for (const node of json.nodes) {
  if (node.mesh === undefined) continue;
  const mesh = json.meshes[node.mesh];
  mesh.primitives.forEach((p, pi) => {
    const mat = json.materials[p.material];
    const base = tex(mat.pbrMetallicRoughness?.baseColorTexture);
    const emis = tex(mat.emissiveTexture);
    const pos = read(p.attributes.POSITION), nor = read(p.attributes.NORMAL);
    const uvs = [read(p.attributes.TEXCOORD_0), p.attributes.TEXCOORD_1 !== undefined ? read(p.attributes.TEXCOORD_1) : null];
    const idx = read(p.indices);
    const n = idx.length;
    const P = new Float32Array(n * 3), N = new Int8Array(n * 4), C = new Uint8Array(n * 4);
    for (let t = 0; t < n; t += 3) {
      const col = base ? (() => {
        const uv = uvs[base.uv]; let u = 0, v = 0;
        for (let k = 0; k < 3; k++) { u += uv[idx[t + k] * 2] / 3; v += uv[idx[t + k] * 2 + 1] / 3; }
        return sample(base, u, v);
      })() : [200, 200, 200];
      let glow = false;
      if (emis) {
        const uv = uvs[emis.uv]; let u = 0, v = 0;
        for (let k = 0; k < 3; k++) { u += uv[idx[t + k] * 2] / 3; v += uv[idx[t + k] * 2 + 1] / 3; }
        const e = sample(emis, u, v);
        if (e[0] + e[1] + e[2] > 150) { glow = true; for (let c = 0; c < 3; c++) col[c] = Math.min(255, Math.max(col[c], e[c])); }
      }
      for (let k = 0; k < 3; k++) {
        const vi = idx[t + k], o = t + k;
        for (let c = 0; c < 3; c++) { P[o * 3 + c] = pos[vi * 3 + c]; N[o * 4 + c] = Math.round(nor[vi * 3 + c] * 127); C[o * 4 + c] = col[c]; }
        C[o * 4 + 3] = glow ? 255 : 0;
      }
    }
    const name = node.name + (mesh.primitives.length > 1 ? `#${pi}` : '');
    parts.push({ name, t: node.translation || [0, 0, 0], P, N, C, n });
    console.log(name, n / 3, 'tris', 'glow tris', C.filter((_, i) => i % 4 === 3 && _ === 255).length / 3);
  });
}
const chunks = [Buffer.from('JEEP'), u32(parts.length)];
function u32(x) { const b = Buffer.alloc(4); b.writeUInt32LE(x); return b; }
for (const p of parts) {
  const nm = Buffer.from(p.name);
  const h = Buffer.alloc(1 + nm.length + 12 + 4);
  h.writeUInt8(nm.length, 0); nm.copy(h, 1);
  p.t.forEach((v, i) => h.writeFloatLE(v, 1 + nm.length + i * 4));
  h.writeUInt32LE(p.n, 1 + nm.length + 12);
  chunks.push(h);
  // keep 4-byte alignment for the float array
  const total = Buffer.concat(chunks).length;
  if (total % 4) chunks.push(Buffer.alloc(4 - (total % 4)));
  chunks.push(Buffer.from(p.P.buffer), Buffer.from(p.N.buffer), Buffer.from(p.C.buffer));
}
fs.writeFileSync(out, Buffer.concat(chunks));
console.log('wrote', out, fs.statSync(out).size, 'bytes');
// Also dump a colour histogram of the body to see the palette.
