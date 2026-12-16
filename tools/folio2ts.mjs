// Pulls the tree, bush and foliage data out of Bruno Simon's folio-2025
// (MIT, https://github.com/brunosimon/folio-2025) into one TypeScript module,
// so the scene needs no model loader, no image decoding and no extra request
// (it runs the same on the main thread, in a Web Worker and in Node).
//
//   node tools/folio2ts.mjs <folio-2025 checkout> apps/demo/src/scene/folio-data.ts
//
// What is taken, unchanged in shape:
// - each tree kind's trunk ("treeBody*" mesh in <kind>TreesVisual.glb); its
//   palette texture is sampled once per vertex at the vertex's UV and stored as
//   a vertex colour (the palette is flat bands, so this is the same colour)
// - each tree kind's leaf balls ("treeLeaves*" nodes): position and scale
// - static/foliage/foliageSDF.png, the leaf shape, as one byte per texel (red)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(new URL(import.meta.url).pathname);

// The models are Draco-compressed; three ships the decoder.
const dracoFile = path.join(here, '../node_modules/three/examples/jsm/libs/draco/gltf/draco_decoder.js');
const draco = await new Function('module', 'exports', 'require', '__dirname', fs.readFileSync(dracoFile, 'utf8') + ';return DracoDecoderModule;')(
  {}, {}, require, path.dirname(dracoFile),
)();

/** Minimal PNG reader: 8-bit greyscale, RGB or RGBA, not interlaced. Returns RGBA. */
function readPng(buf) {
  let o = 8, w = 0, h = 0, type = 0;
  const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), tag = buf.toString('ascii', o + 4, o + 8), d = buf.subarray(o + 8, o + 8 + len);
    if (tag === 'IHDR') {
      w = d.readUInt32BE(0); h = d.readUInt32BE(4); type = d[9];
      if (d[8] !== 8 || d[12] !== 0) throw new Error('unsupported PNG');
    } else if (tag === 'IDAT') idat.push(d);
    o += 12 + len;
  }
  const bpp = { 0: 1, 2: 3, 6: 4 }[type];
  if (!bpp) throw new Error('unsupported PNG colour type ' + type);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp, px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0, b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      px[y * stride + x] = (line[x] + pred) & 255;
    }
  }
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = px[i * bpp + (bpp === 1 ? 0 : c)];
    data[i * 4 + 3] = bpp === 4 ? px[i * 4 + 3] : 255;
  }
  return { width: w, height: h, data };
}

/** Decodes a KHR_draco_mesh_compression primitive into plain arrays. */
function decodeDraco(bin, json, ext) {
  const bv = json.bufferViews[ext.bufferView];
  const bytes = new Int8Array(bin.buffer, bin.byteOffset + (bv.byteOffset || 0), bv.byteLength);
  const decoder = new draco.Decoder(), mesh = new draco.Mesh();
  const st = decoder.DecodeArrayToMesh(bytes, bytes.length, mesh);
  if (!st.ok()) throw new Error('draco: ' + st.error_msg());
  const attr = (id, n) => {
    const a = decoder.GetAttributeByUniqueId(mesh, id), arr = new draco.DracoFloat32Array();
    decoder.GetAttributeFloatForAllPoints(mesh, a, arr);
    const r = []; for (let i = 0; i < mesh.num_points() * n; i++) r.push(arr.GetValue(i));
    draco.destroy(arr);
    return r;
  };
  const out = {
    POSITION: attr(ext.attributes.POSITION, 3), NORMAL: attr(ext.attributes.NORMAL, 3), TEXCOORD_0: attr(ext.attributes.TEXCOORD_0, 2),
  };
  const nf = mesh.num_faces(), ia = new draco.DracoInt32Array(), idx = [];
  for (let f = 0; f < nf; f++) { decoder.GetFaceFromMesh(mesh, f, ia); idx.push(ia.GetValue(0), ia.GetValue(1), ia.GetValue(2)); }
  draco.destroy(ia); draco.destroy(mesh); draco.destroy(decoder);
  out.indices = idx;
  return out;
}

const [root, out] = process.argv.slice(2);
const CT = { 5121: [1, 'u8'], 5123: [2, 'u16'], 5125: [4, 'u32'], 5126: [4, 'f32'] };
const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function glb(file) {
  const buf = fs.readFileSync(file);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const bin = buf.subarray(20 + jsonLen + 8);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const read = i => {
    const a = json.accessors[i], bv = json.bufferViews[a.bufferView];
    const [sz, t] = CT[a.componentType], n = NC[a.type];
    const off = (bv.byteOffset || 0) + (a.byteOffset || 0), stride = bv.byteStride || sz * n;
    const r = new Array(a.count * n);
    for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) {
      const p = off + k * stride + c * sz;
      r[k * n + c] = t === 'f32' ? dv.getFloat32(p, true) : t === 'u32' ? dv.getUint32(p, true) : t === 'u16' ? dv.getUint16(p, true) : dv.getUint8(p);
    }
    return r;
  };
  const images = (json.images || []).map(im => {
    const bv = json.bufferViews[im.bufferView];
    return readPng(Buffer.from(bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength)));
  });
  return { json, read, images, bin };
}

const r4 = x => Math.round(x * 1e4) / 1e4;
const kinds = {};
for (const kind of ['oak', 'birch', 'cherry']) {
  const { json, read, images, bin } = glb(path.join(root, `static/${kind}Trees/${kind}TreesVisual.glb`));
  const palette = images[0];
  const leaves = [];
  let body = null;
  for (const node of json.nodes) {
    if (node.mesh === undefined) continue;
    if (node.name.startsWith('treeLeaves')) {
      const t = node.translation || [0, 0, 0];
      leaves.push([...t.map(r4), r4((node.scale || [1])[0])]);
    } else if (node.name.startsWith('treeBody')) {
      if (node.translation || node.rotation || node.scale) throw new Error(`${kind}: treeBody has a transform`);
      const p = json.meshes[node.mesh].primitives[0];
      const ext = p.extensions?.KHR_draco_mesh_compression;
      const d = ext ? decodeDraco(bin, json, ext) : null;
      const pos = d ? d.POSITION : read(p.attributes.POSITION), nor = d ? d.NORMAL : read(p.attributes.NORMAL);
      const uv = d ? d.TEXCOORD_0 : read(p.attributes.TEXCOORD_0), idx = d ? d.indices : read(p.indices);
      const col = [];
      for (let v = 0; v < pos.length / 3; v++) {
        const u = uv[v * 2] - Math.floor(uv[v * 2]), w = uv[v * 2 + 1] - Math.floor(uv[v * 2 + 1]);
        const x = Math.min(palette.width - 1, Math.floor(u * palette.width));
        const y = Math.min(palette.height - 1, Math.floor(w * palette.height));
        const i = (y * palette.width + x) * 4;
        col.push(palette.data[i], palette.data[i + 1], palette.data[i + 2]);
      }
      body = { position: pos.map(r4), normal: nor.map(r4), color: col, index: idx };
    }
  }
  kinds[kind] = { body, leaves };
  console.log(kind, 'body verts', body.position.length / 3, 'tris', body.index.length / 3, 'leaf balls', leaves.length);
}

const sdf = readPng(fs.readFileSync(path.join(root, 'static/foliage/foliageSDF.png')));
const red = Buffer.alloc(sdf.width * sdf.height);
for (let i = 0; i < red.length; i++) red[i] = sdf.data[i * 4];

const src = `// Generated by tools/folio2ts.mjs from Bruno Simon's folio-2025 (MIT).
// Copyright (c) 2025 Bruno Simon. See THIRD_PARTY_NOTICES.md. Do not edit.
/* eslint-disable */

export interface FolioTree {
  /** Trunk mesh: positions, normals, sRGB vertex colours (0-255), triangle indices. */
  body: { position: number[]; normal: number[]; color: number[]; index: number[] };
  /** Leaf balls in tree space: x, y, z, scale. */
  leaves: [number, number, number, number][];
}

export const FOLIO_TREES: Record<'oak' | 'birch' | 'cherry', FolioTree> = ${JSON.stringify(kinds)};

/** foliageSDF.png, red channel, ${sdf.width} x ${sdf.height}, base64. */
export const FOLIAGE_SDF = { width: ${sdf.width}, height: ${sdf.height}, base64: '${red.toString('base64')}' };
`;
fs.writeFileSync(out, src);
console.log('wrote', out, fs.statSync(out).size, 'bytes');
