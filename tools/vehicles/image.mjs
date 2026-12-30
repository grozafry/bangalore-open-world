// Image helpers for the vehicle pipeline: decode (any format macOS `sips` reads, via TGA), resize, PNG / JPEG encode,
// and a tiny software rasteriser used to write preview pictures of each built vehicle.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'veh-img-'));
let seq = 0;

/** Decodes an RLE / raw TGA (24/32 bit) to RGBA, top row first. */
function readTGA(b) {
  const idLen = b[0], type = b[2];
  const cmapLen = b.readUInt16LE(5), cmapBits = b[7];
  const w = b.readUInt16LE(12), h = b.readUInt16LE(14), bpp = b[16], desc = b[17];
  const grey = type === 3 || type === 11;
  if ((type !== 2 && type !== 10 && !grey) || (bpp !== 24 && bpp !== 32 && !(grey && (bpp === 8 || bpp === 16)))) throw new Error(`unsupported TGA (type ${type}, ${bpp} bpp)`);
  let o = 18 + idLen + cmapLen * Math.ceil(cmapBits / 8);
  const px = bpp / 8, n = w * h;
  const raw = new Uint8Array(n * 4);
  const put = grey
    ? (i, s) => { raw[i * 4] = raw[i * 4 + 1] = raw[i * 4 + 2] = b[s]; raw[i * 4 + 3] = px === 2 ? b[s + 1] : 255; }
    : (i, s) => { raw[i * 4] = b[s + 2]; raw[i * 4 + 1] = b[s + 1]; raw[i * 4 + 2] = b[s]; raw[i * 4 + 3] = px === 4 ? b[s + 3] : 255; };
  if (type === 2 || type === 3) for (let i = 0; i < n; i++, o += px) put(i, o);
  else {
    let i = 0;
    while (i < n) {
      const c = b[o++], cnt = (c & 0x7f) + 1;
      if (c & 0x80) { for (let k = 0; k < cnt; k++) put(i++, o); o += px; } else for (let k = 0; k < cnt; k++, o += px) put(i++, o);
    }
  }
  if (desc & 0x20) return { w, h, data: raw };
  const out = new Uint8Array(n * 4), row = w * 4;
  for (let y = 0; y < h; y++) out.set(raw.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  return { w, h, data: out };
}

/** Encoded image bytes (PNG / JPEG / WebP ...) to RGBA. */
export function decodeImage(bytes, mime) {
  const ext = (mime || 'image/png').split('/')[1].replace('jpeg', 'jpg');
  const src = path.join(TMP, `d${seq++}.${ext}`), dst = src + '.tga';
  fs.writeFileSync(src, bytes);
  execFileSync('sips', ['-s', 'format', 'tga', src, '--out', dst], { stdio: 'ignore' });
  const img = readTGA(fs.readFileSync(dst));
  fs.rmSync(src); fs.rmSync(dst);
  return img;
}

/** Box-filter / bilinear resize to (dw, dh). */
export function resize(img, dw, dh) {
  const { w, h, data } = img;
  if (w === dw && h === dh) return img;
  const out = new Uint8Array(dw * dh * 4);
  const fx = w / dw, fy = h / dh;
  if (fx >= 1 && fy >= 1) {
    for (let y = 0; y < dh; y++) {
      const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
      for (let x = 0; x < dw; x++) {
        const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
          const i = (yy * w + xx) * 4;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; a += data[i + 3]; n++;
        }
        const o = (y * dw + x) * 4;
        out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
      }
    }
    return { w: dw, h: dh, data: out };
  }
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const sx = Math.min(w - 1, Math.floor((x + 0.5) * fx)), sy = Math.min(h - 1, Math.floor((y + 0.5) * fy));
    out.set(data.subarray((sy * w + sx) * 4, (sy * w + sx) * 4 + 4), (y * dw + x) * 4);
  }
  return { w: dw, h: dh, data: out };
}

export function canvas(w, h, rgba = [255, 255, 255, 255]) {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { w, h, data };
}

export function blit(dst, src, dx, dy) {
  for (let y = 0; y < src.h; y++) dst.data.set(src.data.subarray(y * src.w * 4, (y + 1) * src.w * 4), ((dy + y) * dst.w + dx) * 4);
}

/** Mean RGBA of an image (0..1). */
export function meanColour(img) {
  let r = 0, g = 0, b = 0, a = 0;
  const d = img.data, n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; a += d[i + 3]; }
  return [r / n / 255, g / n / 255, b / n / 255, a / n / 255];
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
export function encodePNG(img, alpha = false) {
  const ch = alpha ? 4 : 3, row = img.w * ch + 1;
  const raw = Buffer.alloc(row * img.h);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let c = 0; c < ch; c++) raw[y * row + 1 + x * ch + c] = img.data[(y * img.w + x) * 4 + c];
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}
export function encodeJPEG(img, quality = 82) {
  const p = path.join(TMP, `e${seq++}.png`), j = p.replace(/\.png$/, '.jpg');
  fs.writeFileSync(p, encodePNG(img, false));
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), p, '--out', j], { stdio: 'ignore' });
  const bytes = fs.readFileSync(j);
  fs.rmSync(p); fs.rmSync(j);
  return bytes;
}

/**
 * Orthographic preview: renders triangles (positions xyz, uv, rgb colour per vertex, optional texture) seen from direction
 * `view` ('side' looks along -X onto the right flank, 'front34' a 3/4 front view, 'top', 'front', 'rear').
 * A mesh with alphaTest skips texels whose texture alpha is below it. Returns an RGBA image.
 */
export function rasterise(meshes, view, W = 640, H = 400) {
  const rot = {
    side: (p) => [-p[2], p[1], p[0]],
    left: (p) => [p[2], p[1], -p[0]],
    front: (p) => [-p[0], p[1], -p[2]],
    rear: (p) => [-p[0], p[1], p[2]],
    top: (p) => [p[0], -p[2], p[1]],
    front34: (p) => { const c = Math.cos(0.75), s = Math.sin(0.75); const x = p[0] * c - p[2] * s, z = -p[0] * s - p[2] * c; const e = 0.35; return [x, p[1] * Math.cos(e) - z * Math.sin(e), p[1] * Math.sin(e) + z * Math.cos(e)]; },
    rear34: (p) => { const c = Math.cos(2.4), s = Math.sin(2.4); const x = p[0] * c - p[2] * s, z = -p[0] * s - p[2] * c; const e = 0.35; return [x, p[1] * Math.cos(e) - z * Math.sin(e), p[1] * Math.sin(e) + z * Math.cos(e)]; },
  }[view];
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  const Ps = meshes.map(({ pos }) => {
    const n = pos.length / 3;
    const P = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const q = rot([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]);
      P[i * 3] = q[0]; P[i * 3 + 1] = q[1]; P[i * 3 + 2] = q[2];
      minx = Math.min(minx, q[0]); maxx = Math.max(maxx, q[0]); miny = Math.min(miny, q[1]); maxy = Math.max(maxy, q[1]);
    }
    return P;
  });
  const sc = Math.min((W - 20) / (maxx - minx || 1), (H - 20) / (maxy - miny || 1));
  const ox = W / 2 - ((minx + maxx) / 2) * sc, oy = H / 2 + ((miny + maxy) / 2) * sc;
  const out = canvas(W, H, [200, 210, 220, 255]);
  const zb = new Float32Array(W * H).fill(-Infinity);
  const L = [0.4, 0.75, 0.52];
  const order = meshes.map((m, i) => i).sort((a, b) => (meshes[a].glass ? 1 : 0) - (meshes[b].glass ? 1 : 0));
  for (const mi of order) {
  const { uv, col, idx, tex, kind } = meshes[mi];
  const P = Ps[mi];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ax = P[a * 3] * sc + ox, ay = oy - P[a * 3 + 1] * sc, bx = P[b * 3] * sc + ox, by = oy - P[b * 3 + 1] * sc, cx = P[c * 3] * sc + ox, cy = oy - P[c * 3 + 1] * sc;
    // face normal in view space for shading
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const shade = 0.45 + 0.55 * Math.max(0, nx * L[0] + ny * L[1] + nz * L[2]);
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(den) < 1e-9) continue;
    const k = kind ? kind[a] : meshes[mi].glass ? 2 : 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den, w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den, w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const z = w0 * P[a * 3 + 2] + w1 * P[b * 3 + 2] + w2 * P[c * 3 + 2];
      if (z <= zb[y * W + x]) continue;
      let r = w0 * col[a * 3] + w1 * col[b * 3] + w2 * col[c * 3];
      let g = w0 * col[a * 3 + 1] + w1 * col[b * 3 + 1] + w2 * col[c * 3 + 1];
      let bl = w0 * col[a * 3 + 2] + w1 * col[b * 3 + 2] + w2 * col[c * 3 + 2];
      if (tex && uv) {
        const u = w0 * uv[a * 2] + w1 * uv[b * 2] + w2 * uv[c * 2], v = w0 * uv[a * 2 + 1] + w1 * uv[b * 2 + 1] + w2 * uv[c * 2 + 1];
        const tx = Math.min(tex.w - 1, Math.max(0, Math.floor((u - Math.floor(u)) * tex.w))), ty = Math.min(tex.h - 1, Math.max(0, Math.floor((v - Math.floor(v)) * tex.h)));
        const ti = (ty * tex.w + tx) * 4;
        if (meshes[mi].alphaTest && tex.data[ti + 3] < meshes[mi].alphaTest * 255) continue;
        r *= tex.data[ti] / 255; g *= tex.data[ti + 1] / 255; bl *= tex.data[ti + 2] / 255;
      }
      zb[y * W + x] = z;
      const o = (y * W + x) * 4;
      const glass = k === 2;
      const s = k >= 3 ? 1 : shade;
      if (glass) { out.data[o] = out.data[o] * 0.5 + 20; out.data[o + 1] = out.data[o + 1] * 0.5 + 30; out.data[o + 2] = out.data[o + 2] * 0.5 + 40; zb[y * W + x] = -Infinity; continue; }
      out.data[o] = Math.min(255, r * s * 255); out.data[o + 1] = Math.min(255, g * s * 255); out.data[o + 2] = Math.min(255, bl * s * 255); out.data[o + 3] = 255;
    }
  }
  }
  return out;
}
