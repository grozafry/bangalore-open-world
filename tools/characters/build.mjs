// Offline character pipeline: Microsoft Rocketbox FBX avatars + animations -> web-ready glTF for the game.
//
//   node tools/characters/build.mjs [rocketboxDir] [--only Name,Name]
//
// rocketboxDir holds raw/<Name>/Export/<Name>.fbx, raw/<Name>/Textures/*.tga and anims/*.max.fbx (see docs/legal/provenance.md).
// Writes data/generated/characters/:
//   <Name>.glb    skinned mesh + Bip01 skeleton, metres, facing -Z, no animations. Two materials: "skin" (opaque, colour +
//                 normal atlas: body | head | extras) and "hair" (alpha-tested hair cards / lashes, only if the avatar has them).
//                 Plus mesh "lod": a ~1.5k-triangle copy with one small RGBA atlas whose morph targets are 8 frames of the walk
//                 cycle and 1 idle frame (absolute frame = base + target), used as the far-crowd vertex-animation texture.
//   anims_m.glb, anims_f.glb   the clips (names in clips.mjs) on a bare Bip01 skeleton.
//   manifest.json  per character: gender, heights; per clip: duration, natural speed, loop.
// Needs only three (FBXLoader, GLTFExporter), meshoptimizer and macOS `sips` (JPEG encoding).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier } from 'meshoptimizer';
import { CLIP_NAMES, LOCOMOTION, clipNameFor } from './clips.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const OUT = path.join(REPO, 'data/generated/characters');
const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only');
const ONLY = onlyArg >= 0 ? new Set(args[onlyArg + 1].split(',')) : undefined;
const SRC = path.resolve(args.find((a, i) => !a.startsWith('--') && i !== onlyArg + 1) ?? '/private/tmp/claude-501/s/812337031481/scratchpad/rocketbox');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'chars-'));

/** Avatars and what they are used for in game (documentation only; the runtime has its own cast list). */
export const AVATARS = [
  'Business_Female_01', 'Business_Male_05', 'Business_Male_07', 'Chef_Female_01', 'Construction_Male_07', 'Delivery_Male_01',
  'Female_Adult_01', 'Female_Adult_03', 'Female_Adult_05', 'Female_Adult_06', 'Female_Adult_09', 'Female_Adult_12', 'Female_Child_02',
  'Gardener_Male_01', 'Male_Adult_04', 'Male_Adult_05', 'Male_Adult_09', 'Male_Adult_10', 'Male_Adult_12', 'Male_Adult_14',
  'Male_Adult_15', 'Male_Adult_17', 'Male_Child_02', 'Police_Male_01', 'Security_Male_01', 'Wood_Male_01',
  // Bob's Bar staff (slim, dark-haired; recoloured into the uniform at runtime)
  'Business_Male_06', 'Male_Adult_07', 'Medical_Male_01', 'Sports_Male_03',
];
const REF = { m: 'Male_Adult_17', f: 'Female_Adult_01' }; // skeletons used to measure the clips

const PART = 1024; // body / head colour size in the atlas
const NPART = 512; // body / head normal size
const HAIR = 512; // hair (opacity) RGBA texture
const LODP = 256; // part size in the far-LOD atlas
const VAT_FRAMES = 8;
const LOD_RATIO = 0.2;

// ---------------------------------------------------------------- node polyfills for GLTFExporter

/** Stands in for a canvas: carries already-encoded image bytes straight into the exporter's blob step. */
class EncodedImage {
  constructor(width = 1, height = 1) { this.width = width; this.height = height; this.bytes = undefined; this.mime = 'image/png'; }
  getContext() {
    const self = this;
    return { drawImage(img) { self.bytes = img.bytes; self.mime = img.mime; }, translate() {}, scale() {}, putImageData() { throw new Error('raw image data not supported'); } };
  }
  convertToBlob() { return Promise.resolve(new Blob([this.bytes], { type: this.mime })); }
}
globalThis.OffscreenCanvas = EncodedImage;
globalThis.FileReader = class {
  readAsArrayBuffer(blob) { blob.arrayBuffer().then((b) => { this.result = b; this.onload?.({ target: this }); this.onloadend?.({ target: this }); }); }
  readAsDataURL(blob) { blob.arrayBuffer().then((b) => { this.result = `data:${blob.type};base64,` + Buffer.from(b).toString('base64'); this.onload?.({ target: this }); this.onloadend?.({ target: this }); }); }
};

function encodedTexture(bytes, mime, w, h, srgb) {
  const img = new EncodedImage(w, h);
  img.bytes = bytes; img.mime = mime;
  const t = new THREE.Texture(img);
  t.flipY = false;
  t.userData.mimeType = mime;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// ---------------------------------------------------------------- images

/** Decodes an uncompressed or RLE TGA (24/32 bit) to RGBA, top row first. */
function readTGA(file) {
  const b = fs.readFileSync(file);
  const idLen = b[0], cmapType = b[1], type = b[2];
  const cmapLen = b.readUInt16LE(5), cmapBits = b[7];
  const w = b.readUInt16LE(12), h = b.readUInt16LE(14), bpp = b[16], desc = b[17];
  if (cmapType !== 0 || (type !== 2 && type !== 10) || (bpp !== 24 && bpp !== 32)) throw new Error(`${file}: unsupported TGA (type ${type}, ${bpp} bpp)`);
  let o = 18 + idLen + cmapLen * Math.ceil(cmapBits / 8);
  const px = bpp / 8, n = w * h;
  const raw = new Uint8Array(n * 4);
  const put = (i, s) => { raw[i * 4] = b[s + 2]; raw[i * 4 + 1] = b[s + 1]; raw[i * 4 + 2] = b[s]; raw[i * 4 + 3] = px === 4 ? b[s + 3] : 255; };
  if (type === 2) for (let i = 0; i < n; i++, o += px) put(i, o);
  else {
    let i = 0;
    while (i < n) {
      const c = b[o++], cnt = (c & 0x7f) + 1;
      if (c & 0x80) { for (let k = 0; k < cnt; k++) put(i++, o); o += px; } else for (let k = 0; k < cnt; k++, o += px) put(i++, o);
    }
  }
  const top = (desc & 0x20) !== 0;
  if (top) return { w, h, data: raw };
  const out = new Uint8Array(n * 4), row = w * 4;
  for (let y = 0; y < h; y++) out.set(raw.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  return { w, h, data: out };
}

/** Box-filter downscale to (dw, dh). With alpha, colours are alpha-weighted so transparent texels do not bleed in. */
function resize(img, dw, dh, alphaWeighted = false) {
  const { w, h, data } = img;
  const out = new Uint8Array(dw * dh * 4);
  const fx = w / dw, fy = h / dh;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let r = 0, g = 0, bl = 0, a = 0, wsum = 0, cnt = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
        const i = (yy * w + xx) * 4, wt = alphaWeighted ? data[i + 3] : 1;
        r += data[i] * wt; g += data[i + 1] * wt; bl += data[i + 2] * wt; wsum += wt; a += data[i + 3]; cnt++;
      }
      const o = (y * dw + x) * 4, k = wsum > 0 ? 1 / wsum : 0;
      out[o] = r * k; out[o + 1] = g * k; out[o + 2] = bl * k; out[o + 3] = a / cnt;
    }
  }
  return { w: dw, h: dh, data: out };
}

/** Fully transparent texels take the mean colour of the visible ones (no dark fringes when mip-mapped). */
function fillTransparent(img) {
  const d = img.data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
  if (!n) return img;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 8) { d[i] = r / n; d[i + 1] = g / n; d[i + 2] = b / n; }
  return img;
}

function blit(dst, src, dx, dy) {
  for (let y = 0; y < src.h; y++) dst.data.set(src.data.subarray(y * src.w * 4, (y + 1) * src.w * 4), ((dy + y) * dst.w + dx) * 4);
}

function canvas(w, h, rgba = [128, 128, 128, 255]) {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { w, h, data };
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePNG(img, alpha) {
  const ch = alpha ? 4 : 3, row = img.w * ch + 1;
  const raw = Buffer.alloc(row * img.h);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let c = 0; c < ch; c++) raw[y * row + 1 + x * ch + c] = img.data[(y * img.w + x) * 4 + c];
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}
function encodeJPEG(img, quality) {
  const p = path.join(TMP, `img${Math.random().toString(36).slice(2)}.png`), j = p.replace(/\.png$/, '.jpg');
  fs.writeFileSync(p, encodePNG(img, false));
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), p, '--out', j], { stdio: 'ignore' });
  const bytes = fs.readFileSync(j);
  fs.rmSync(p); fs.rmSync(j);
  return bytes;
}

// ---------------------------------------------------------------- FBX

function parseFBX(file) {
  const mgr = new THREE.LoadingManager();
  // Textures are read from disk by this script, not by the loader: hand back named placeholders.
  mgr.addHandler(/.*/, { path: '', setPath(p) { this.path = p; return this; }, load(n) { const t = new THREE.Texture(); t.userData.src = n.split(/[\\/]/).pop(); return t; } });
  const buf = fs.readFileSync(file);
  const warn = console.warn; console.warn = () => {};
  try { return new FBXLoader(mgr).parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), ''); } finally { console.warn = warn; }
}

/** Face rig bones (children of the head): not animated by the body clips, dropped from the clips. */
function faceBones(root) {
  const head = root.getObjectByName('Bip01_Head');
  const s = new Set();
  head?.traverse((o) => { if (o !== head) s.add(o.name); });
  return s;
}

// ---------------------------------------------------------------- animations

const FPS_LOCO = 30, FPS_LONG = 15;

function sampleTrack(track, times) {
  const itemSize = track.getValueSize();
  const interp = track.createInterpolant(new Float32Array(itemSize));
  const out = new Float32Array(times.length * itemSize);
  times.forEach((t, i) => out.set(interp.evaluate(t), i * itemSize));
  return out;
}

/** Greedy key reduction: drops keys that linear (or slerp) interpolation of the kept neighbours reproduces within tol. */
function reduceKeys(times, values, size, tol) {
  const n = times.length;
  if (n <= 2) return { times, values };
  const q = new THREE.Quaternion(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
  const err = (a, b, k) => {
    const t = (times[k] - times[a]) / (times[b] - times[a]);
    if (size === 4) {
      qa.fromArray(values, a * 4); qb.fromArray(values, b * 4); q.slerpQuaternions(qa, qb, t);
      const d = Math.abs(q.x * values[k * 4] + q.y * values[k * 4 + 1] + q.z * values[k * 4 + 2] + q.w * values[k * 4 + 3]);
      return 2 * Math.acos(Math.min(1, d));
    }
    let e = 0;
    for (let c = 0; c < size; c++) e = Math.max(e, Math.abs(values[a * size + c] + (values[b * size + c] - values[a * size + c]) * t - values[k * size + c]));
    return e;
  };
  const keep = [0];
  let a = 0;
  for (let b = 2; b < n; b++) {
    let ok = true;
    for (let k = a + 1; k < b && ok; k++) if (err(a, b, k) > tol) ok = false;
    if (!ok) { keep.push(b - 1); a = b - 1; }
  }
  keep.push(n - 1);
  const t2 = new Float32Array(keep.length), v2 = new Float32Array(keep.length * size);
  keep.forEach((k, i) => { t2[i] = times[k]; v2.set(values.subarray(k * size, (k + 1) * size), i * size); });
  return { times: t2, values: v2 };
}

/** Measures the left-minus-right foot offset along +Z (the clip's forward) per frame, on the reference skeleton. */
function footSeparation(refRoot, clip, times) {
  const mixer = new THREE.AnimationMixer(refRoot);
  const act = mixer.clipAction(clip);
  act.play();
  const lf = refRoot.getObjectByName('Bip01_L_Foot'), rf = refRoot.getObjectByName('Bip01_R_Foot');
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  const out = times.map((t) => {
    act.time = t; mixer.update(0);
    refRoot.updateMatrixWorld(true);
    lf.getWorldPosition(a); rf.getWorldPosition(b);
    return a.z - b.z;
  });
  act.stop(); mixer.uncacheRoot(refRoot);
  return out;
}

function processClip(file, refRoot, keepBones) {
  const info = clipNameFor(file);
  const src = parseFBX(file).animations[0];
  const loco = LOCOMOTION.has(info.name);
  const fps = loco || src.duration <= 6 ? FPS_LOCO : FPS_LONG;
  const n = Math.max(2, Math.round(src.duration * fps) + 1);
  const times = Array.from({ length: n }, (_, i) => (i / (n - 1)) * src.duration);
  const tracks = [];
  let speed = 0;
  for (const t of src.tracks) {
    const [node, prop] = t.name.split('.');
    if (!keepBones.has(node)) continue;
    if (prop === 'quaternion') {
      const v = sampleTrack(t, times);
      for (let i = 1; i < n; i++) { // hemisphere continuity
        const d = v[i * 4] * v[i * 4 - 4] + v[i * 4 + 1] * v[i * 4 - 3] + v[i * 4 + 2] * v[i * 4 - 2] + v[i * 4 + 3] * v[i * 4 - 1];
        if (d < 0) for (let c = 0; c < 4; c++) v[i * 4 + c] *= -1;
      }
      tracks.push({ node, prop, size: 4, v });
    } else if (prop === 'position' && node === 'Bip01') {
      const v = sampleTrack(t, times);
      // in place: remove the straight-line drift of x/z (the game moves the character), keep the sway
      const dx = v[(n - 1) * 3] - v[0], dz = v[(n - 1) * 3 + 2] - v[2];
      speed = Math.hypot(dx, dz) / src.duration / 100;
      const x0 = v[0], z0 = v[2];
      for (let i = 0; i < n; i++) { const f = i / (n - 1); v[i * 3] -= x0 + dx * f; v[i * 3 + 2] -= z0 + dz * f; }
      tracks.push({ node, prop, size: 3, v });
    }
  }
  // Locomotion: rotate the cycle so frame 0 is the left foot's forward-most point, so walk/run/sprint share a phase.
  let shift = 0;
  if (loco) {
    const clipForMeasure = new THREE.AnimationClip('m', src.duration, tracks.map((t) => new (t.size === 4 ? THREE.QuaternionKeyframeTrack : THREE.VectorKeyframeTrack)(`${t.node}.${t.prop}`, times, t.v)));
    const sep = footSeparation(refRoot, clipForMeasure, times);
    for (let i = 1; i < n - 1; i++) if (sep[i] > sep[shift]) shift = i;
    const m = n - 1; // unique frames; the last equals the first
    for (const t of tracks) {
      const v = new Float32Array(t.v.length);
      for (let k = 0; k < n; k++) v.set(t.v.subarray(((k + shift) % m) * t.size, ((k + shift) % m + 1) * t.size), k * t.size);
      v.set(v.subarray(0, t.size), m * t.size); // exact loop
      t.v = v;
    }
  }
  const ft = Float32Array.from(times);
  const out = tracks.map((t) => {
    const finger = /Finger/.test(t.node);
    const r = reduceKeys(ft, t.v, t.size, t.size === 4 ? (finger ? 0.012 : 0.004) : 0.15);
    return new (t.size === 4 ? THREE.QuaternionKeyframeTrack : THREE.VectorKeyframeTrack)(`${t.node}.${t.prop}`, r.times, r.values);
  });
  const clip = new THREE.AnimationClip(info.name, src.duration, out);
  const keys = out.reduce((s, t) => s + t.times.length, 0);
  return { ...info, clip, meta: { duration: +src.duration.toFixed(4), speed: +speed.toFixed(3), loop: true, keys } };
}

// ---------------------------------------------------------------- characters

const ROLE = (src) => (/_body_color/.test(src) ? 'body' : /_head_color/.test(src) ? 'head' : /_opacity_color/.test(src) ? 'hair' : 'extra');

/** Character root in the glb: centimetres -> metres and +Z forward -> -Z forward (the game's convention). */
function characterRoot() {
  const g = new THREE.Group();
  g.name = 'Character';
  g.scale.setScalar(0.01);
  g.rotation.y = Math.PI;
  return g;
}

function bakeSkin(sm, out, normalsOut, verts) {
  // world = (sum_i w_i * bone_i.matrixWorld * boneInverse_i) * bindMatrix * p   (bindMode attached)
  const pos = sm.geometry.attributes.position, nor = sm.geometry.attributes.normal;
  const si = sm.geometry.attributes.skinIndex, sw = sm.geometry.attributes.skinWeight;
  const bones = sm.skeleton.bones, inv = sm.skeleton.boneInverses;
  const boneM = bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, inv[i]));
  const m = new THREE.Matrix4(), acc = new THREE.Matrix4(), nm = new THREE.Matrix3(), p = new THREE.Vector3(), n = new THREE.Vector3();
  verts.forEach((vi, k) => {
    acc.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    for (let j = 0; j < 4; j++) {
      const w = sw.getComponent(vi, j);
      if (!w) continue;
      const e = boneM[si.getComponent(vi, j)].elements, a = acc.elements;
      for (let c = 0; c < 16; c++) a[c] += e[c] * w;
    }
    m.multiplyMatrices(acc, sm.bindMatrix);
    p.fromBufferAttribute(pos, vi).applyMatrix4(m);
    n.fromBufferAttribute(nor, vi).applyMatrix3(nm.getNormalMatrix(m)).normalize();
    // cm, +Z forward -> m, -Z forward
    out[k * 3] = -p.x * 0.01; out[k * 3 + 1] = p.y * 0.01; out[k * 3 + 2] = -p.z * 0.01;
    normalsOut[k * 3] = -n.x; normalsOut[k * 3 + 1] = n.y; normalsOut[k * 3 + 2] = -n.z;
  });
}

async function buildCharacter(name, clipsByGender) {
  const dir = path.join(SRC, 'raw', name);
  const obj = parseFBX(path.join(dir, 'Export', `${name}.fbx`));
  obj.traverse((o) => { if (o.name.startsWith('Bip02')) o.name = 'Bip01' + o.name.slice(5); });
  for (const c of [...obj.children]) if (c.isLight) obj.remove(c);
  obj.updateMatrixWorld(true);
  let sm;
  obj.traverse((o) => { if (o.isSkinnedMesh) sm = o; });
  const mats = [].concat(sm.material);
  const gender = name.startsWith('Female') || /_Female_/.test(name) ? 'f' : 'm';
  const bip = obj.getObjectByName('Bip01');
  const hipHeight = bip.position.y / 100;
  const height = new THREE.Box3().setFromObject(obj).max.y / 100;

  // ---- textures
  const roles = mats.map((m) => ROLE(m.map.userData.src));
  const extras = mats.map((m, i) => (roles[i] === 'extra' ? i : -1)).filter((i) => i >= 0);
  const hairIdx = roles.indexOf('hair');
  const atlasH = extras.length ? PART + PART / 2 : PART;
  // rects in atlas fractions (x, y, w, h), y down
  const rect = mats.map((_, i) => {
    if (roles[i] === 'body') return [0, 0, 0.5, PART / atlasH];
    if (roles[i] === 'head') return [0.5, 0, 0.5, PART / atlasH];
    if (roles[i] === 'hair') return [0, 0, 1, 1];
    const k = extras.indexOf(i);
    return [k * 0.25, PART / atlasH, 0.25, PART / 2 / atlasH];
  });
  const lodRect = mats.map((_, i) => {
    if (roles[i] === 'body') return [0, 0, 0.5, 0.5];
    if (roles[i] === 'head') return [0.5, 0, 0.5, 0.5];
    if (roles[i] === 'hair') return [0, 0.5, 0.5, 0.5];
    const k = extras.indexOf(i);
    return [0.5 + (k % 2) * 0.25, 0.5 + Math.floor(k / 2) * 0.25, 0.25, 0.25];
  });
  const color = canvas(2 * PART, atlasH), normal = canvas(2 * NPART, atlasH / 2, [128, 128, 255, 255]), lod = canvas(2 * LODP, 2 * LODP, [128, 128, 128, 255]);
  let hairTex;
  for (let i = 0; i < mats.length; i++) {
    const img = readTGA(path.join(dir, 'Textures', mats[i].map.userData.src));
    const [rx, ry, rw, rh] = rect[i], [lx, ly, lw, lh] = lodRect[i];
    if (roles[i] === 'hair') {
      hairTex = fillTransparent(resize(img, HAIR, HAIR, true));
    } else {
      blit(color, resize(img, Math.round(rw * color.w), Math.round(rh * color.h)), Math.round(rx * color.w), Math.round(ry * color.h));
      const nsrc = mats[i].normalMap?.userData.src;
      if (nsrc) blit(normal, resize(readTGA(path.join(dir, 'Textures', nsrc)), Math.round(rw * normal.w), Math.round(rh * normal.h)), Math.round(rx * normal.w), Math.round(ry * normal.h));
    }
    blit(lod, resize(img, Math.round(lw * lod.w), Math.round(lh * lod.h), roles[i] === 'hair'), Math.round(lx * lod.w), Math.round(ly * lod.h));
  }
  fillTransparent(lod);
  const colorJpg = encodeJPEG(color, 85), normalJpg = encodeJPEG(normal, 88), lodPng = encodePNG(lod, true);
  const hairPng = hairTex ? encodePNG(hairTex, true) : undefined;

  // ---- geometry: triangles reordered skin first, hair last; UVs remapped into the atlas (glTF: v down)
  const g0 = sm.geometry;
  const triMat = new Int32Array(g0.attributes.position.count / 3);
  for (const gr of g0.groups) for (let t = gr.start / 3; t < (gr.start + gr.count) / 3; t++) triMat[t] = gr.materialIndex;
  const order = [...triMat.keys()].sort((a, b) => (triMat[a] === hairIdx) - (triMat[b] === hairIdx) || a - b);
  const nSkinTris = order.filter((t) => triMat[t] !== hairIdx).length;
  const geo = new THREE.BufferGeometry();
  const lodUV = new Float32Array(order.length * 6);
  let uvOut = 0;
  for (const [nameA, attr] of Object.entries(g0.attributes)) {
    const sz = attr.itemSize, src = attr.array;
    const dst = new src.constructor(order.length * 3 * sz);
    order.forEach((t, k) => dst.set(src.subarray(t * 3 * sz, (t + 1) * 3 * sz), k * 3 * sz));
    if (nameA === 'uv') {
      order.forEach((t, k) => {
        const r = rect[triMat[t]], l = lodRect[triMat[t]];
        for (let v = 0; v < 3; v++) {
          const o = (k * 3 + v) * 2;
          let u = dst[o], w = 1 - dst[o + 1];
          if (u < -0.01 || u > 1.01 || w < -0.01 || w > 1.01) uvOut++;
          u = Math.min(1, Math.max(0, u)); w = Math.min(1, Math.max(0, w));
          dst[o] = r[0] + u * r[2]; dst[o + 1] = r[1] + w * r[3];
          lodUV[o] = l[0] + u * l[2]; lodUV[o + 1] = l[1] + w * l[3];
        }
      });
    }
    geo.setAttribute(nameA, new THREE.BufferAttribute(dst, sz, attr.normalized));
  }
  if (uvOut) console.warn(`  ${name}: ${uvOut} uv(s) outside 0..1 clamped`);
  geo.setAttribute('uv1', new THREE.BufferAttribute(lodUV, 2)); // carried through the merge, used by the LOD only
  geo.addGroup(0, nSkinTris * 3, 0);
  if (nSkinTris * 3 < order.length * 3) geo.addGroup(nSkinTris * 3, (order.length - nSkinTris) * 3, 1);
  const merged = mergeVertices(geo, 1e-4);
  const lodUVm = merged.getAttribute('uv1');
  merged.deleteAttribute('uv1');
  const skinMerged = mergeVertices(merged, 1e-4); // without uv1 more vertices merge
  skinMerged.groups = merged.groups;

  const skinMat = new THREE.MeshStandardMaterial({ name: 'skin', roughness: 0.82, metalness: 0 });
  skinMat.map = encodedTexture(colorJpg, 'image/jpeg', color.w, color.h, true);
  skinMat.normalMap = encodedTexture(normalJpg, 'image/jpeg', normal.w, normal.h, false);
  skinMat.normalScale.set(1, -1); // OpenGL-style map on flipY=false UVs: glTF convention, exported without re-encoding
  const outMats = [skinMat];
  if (hairPng) {
    const hm = new THREE.MeshStandardMaterial({ name: 'hair', roughness: 0.9, metalness: 0, alphaTest: 0.5, side: THREE.DoubleSide });
    hm.map = encodedTexture(hairPng, 'image/png', HAIR, HAIR, true);
    outMats.push(hm);
  }
  const outMesh = new THREE.SkinnedMesh(skinMerged, outMats.length > 1 ? outMats : outMats[0]);
  outMesh.name = 'body';
  outMesh.position.copy(sm.position); outMesh.quaternion.copy(sm.quaternion); outMesh.scale.copy(sm.scale);
  const root = characterRoot();
  obj.remove(bip);
  root.add(outMesh, bip);
  root.updateMatrixWorld(true);
  outMesh.bind(sm.skeleton, sm.bindMatrix);

  // ---- far LOD: simplified copy, frames baked on the source mesh with the walk cycle (+ idle)
  await MeshoptSimplifier.ready;
  const idx = Uint32Array.from(merged.index.array);
  const posArr = new Float32Array(merged.attributes.position.count * 3);
  for (let i = 0; i < merged.attributes.position.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(merged.attributes.position, i).applyMatrix4(sm.matrixWorld);
    posArr.set([v.x, v.y, v.z], i * 3);
  }
  const target = Math.floor((idx.length * LOD_RATIO) / 3) * 3;
  const [lodIdx] = MeshoptSimplifier.simplify(idx, posArr, 3, target, 0.05, []);
  const used = [...new Set(lodIdx)].sort((a, b) => a - b);
  const remap = new Map(used.map((v, i) => [v, i]));
  const lodGeo = new THREE.BufferGeometry();
  lodGeo.setIndex(Array.from(lodIdx, (v) => remap.get(v)));
  const uvL = new Float32Array(used.length * 2);
  used.forEach((v, i) => { uvL[i * 2] = lodUVm.getX(v); uvL[i * 2 + 1] = lodUVm.getY(v); });
  lodGeo.setAttribute('uv', new THREE.BufferAttribute(uvL, 2));
  // bake with a copy of the source mesh whose vertex order is `merged` (same skin attributes)
  const bakeMesh = new THREE.SkinnedMesh(merged, sm.material);
  bakeMesh.position.copy(sm.position); bakeMesh.quaternion.copy(sm.quaternion); bakeMesh.scale.copy(sm.scale);
  obj.add(bip); // back under the FBX root for posing
  obj.add(bakeMesh);
  obj.updateMatrixWorld(true);
  bakeMesh.bind(sm.skeleton, sm.bindMatrix);
  const clips = clipsByGender[gender];
  const hipScale = hipHeight / clips.hipHeight;
  const mixer = new THREE.AnimationMixer(obj);
  const frames = [];
  const poseAt = (clip, t) => {
    mixer.stopAllAction();
    const a = mixer.clipAction(scaleRoot(clip, hipScale));
    a.play(); a.time = t; mixer.update(0);
    obj.updateMatrixWorld(true);
    const p = new Float32Array(used.length * 3), nn = new Float32Array(used.length * 3);
    bakeSkin(bakeMesh, p, nn, used);
    frames.push({ p, nn });
  };
  const walk = clips.clips.walk;
  for (let k = 0; k < VAT_FRAMES; k++) poseAt(walk, (k / VAT_FRAMES) * walk.duration);
  poseAt(clips.clips.idle, 0);
  const idle = frames[VAT_FRAMES];
  lodGeo.setAttribute('position', new THREE.BufferAttribute(idle.p.slice(), 3));
  lodGeo.setAttribute('normal', new THREE.BufferAttribute(idle.nn.slice(), 3));
  lodGeo.morphAttributes.position = frames.map((f) => new THREE.BufferAttribute(f.p, 3));
  lodGeo.morphAttributes.normal = frames.map((f) => new THREE.BufferAttribute(f.nn, 3));
  const lodMat = new THREE.MeshStandardMaterial({ name: 'lod', roughness: 0.85, metalness: 0, alphaTest: 0.5, side: THREE.DoubleSide });
  lodMat.map = encodedTexture(lodPng, 'image/png', lod.w, lod.h, true);
  const lodMesh = new THREE.Mesh(lodGeo, lodMat);
  lodMesh.name = 'lod';
  lodMesh.updateMorphTargets();
  obj.remove(bakeMesh);
  root.add(bip);
  root.updateMatrixWorld(true);

  const scene = new THREE.Group();
  scene.name = name;
  scene.add(root, lodMesh);
  const glb = await new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: false });
  fs.writeFileSync(path.join(OUT, `${name}.glb`), Buffer.from(glb));
  const kb = (b) => Math.round(b.length / 1024);
  console.log(`${name}: ${(glb.byteLength / 1048576).toFixed(2)} MB  tris ${skinMerged.index.count / 3} (lod ${lodIdx.length / 3})  verts ${skinMerged.attributes.position.count}  colour ${kb(colorJpg)} KB normal ${kb(normalJpg)} KB hair ${hairPng ? kb(hairPng) : 0} KB lod ${kb(lodPng)} KB`);
  return { gender, height: +height.toFixed(3), hipHeight: +hipHeight.toFixed(4), hipScale: +hipScale.toFixed(4), hair: !!hairPng, lodFrames: VAT_FRAMES, bytes: glb.byteLength };
}

/** Clip copy whose root height and sway are scaled (children use the adult clips). */
function scaleRoot(clip, s) {
  if (Math.abs(s - 1) < 0.01) return clip;
  const c = clip.clone();
  for (const t of c.tracks) if (t.name === 'Bip01.position') t.values = t.values.map((v) => v * s);
  return c;
}

/** Lowest point of the seated body (thigh / buttock undersides) and the root height for a sit clip, metres. */
function seatOf(refObj, clip) {
  let sm;
  refObj.traverse((o) => { if (o.isSkinnedMesh) sm = o; });
  const mixer = new THREE.AnimationMixer(refObj);
  const a = mixer.clipAction(clip); a.play(); a.time = 0; mixer.update(0);
  refObj.updateMatrixWorld(true);
  const bones = sm.skeleton.bones;
  const hipBones = new Set(['Bip01_Pelvis', 'Bip01_L_Thigh', 'Bip01_R_Thigh', 'Bip01_Spine'].map((n) => bones.findIndex((b) => b.name === n)));
  const si = sm.geometry.attributes.skinIndex, sw = sm.geometry.attributes.skinWeight;
  const verts = [];
  for (let i = 0; i < si.count; i++) {
    let w = 0;
    for (let j = 0; j < 4; j++) if (hipBones.has(si.getComponent(i, j))) w += sw.getComponent(i, j);
    if (w > 0.9) verts.push(i);
  }
  const p = new Float32Array(verts.length * 3), n = new Float32Array(verts.length * 3);
  bakeSkin(sm, p, n, verts);
  let minY = Infinity;
  for (let i = 1; i < p.length; i += 3) minY = Math.min(minY, p[i]);
  mixer.stopAllAction();
  return +minY.toFixed(4);
}

// ---------------------------------------------------------------- main

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const manifest = { source: 'Microsoft Rocketbox (MIT), see docs/legal/provenance.md', anims: {}, characters: {} };
  const clipsByGender = {};
  const animFiles = fs.readdirSync(path.join(SRC, 'anims')).filter((f) => clipNameFor(f));
  for (const gender of ['m', 'f']) {
    const ref = parseFBX(path.join(SRC, 'raw', REF[gender], 'Export', `${REF[gender]}.fbx`));
    for (const c of [...ref.children]) if (c.isLight) ref.remove(c);
    ref.updateMatrixWorld(true);
    const face = faceBones(ref);
    const keep = new Set();
    ref.traverse((o) => { if (o.isBone && !face.has(o.name)) keep.add(o.name); });
    const clips = {}, meta = {};
    for (const f of animFiles.filter((f) => clipNameFor(f).gender === gender).sort()) {
      const r = processClip(path.join(SRC, 'anims', f), ref, keep);
      clips[r.name] = r.clip; meta[r.name] = r.meta;
    }
    const missing = Object.values(CLIP_NAMES).filter((n) => !clips[n]);
    if (missing.length) throw new Error(`${gender}: missing clips ${missing.join(', ')}`);
    const hipHeight = ref.getObjectByName('Bip01').position.y / 100;
    const sit = {};
    for (const n of ['sit_chair', 'sit_table', 'sit_relaxed']) {
      sit[n] = { seat: +(seatOf(ref, clips[n])).toFixed(3), hip: +(clips[n].tracks.find((t) => t.name === 'Bip01.position').values[1] / 100).toFixed(4) };
    }
    clipsByGender[gender] = { clips, hipHeight };
    // export: bare skeleton + clips
    const skel = characterRoot();
    skel.add(ref.getObjectByName('Bip01'));
    const scene = new THREE.Group(); scene.add(skel);
    const glb = await new GLTFExporter().parseAsync(scene, { binary: true, animations: Object.values(clips) });
    const file = `anims_${gender}.glb`;
    fs.writeFileSync(path.join(OUT, file), Buffer.from(glb));
    manifest.anims[gender] = { file, hipHeight: +hipHeight.toFixed(4), sit, clips: meta };
    console.log(`${file}: ${(glb.byteLength / 1048576).toFixed(2)} MB, ${Object.keys(clips).length} clips`);
  }
  const prev = fs.existsSync(path.join(OUT, 'manifest.json')) ? JSON.parse(fs.readFileSync(path.join(OUT, 'manifest.json'), 'utf8')) : undefined;
  for (const name of AVATARS) {
    if (ONLY && !ONLY.has(name)) { if (prev?.characters?.[name]) manifest.characters[name] = prev.characters[name]; continue; }
    manifest.characters[name] = { file: `${name}.glb`, ...(await buildCharacter(name, clipsByGender)) };
  }
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
  fs.rmSync(TMP, { recursive: true, force: true });
  const total = fs.readdirSync(OUT).reduce((s, f) => s + fs.statSync(path.join(OUT, f)).size, 0);
  console.log(`total ${(total / 1048576).toFixed(1)} MB in ${path.relative(REPO, OUT)}`);
}

await main();
