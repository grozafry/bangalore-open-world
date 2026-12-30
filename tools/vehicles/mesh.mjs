// Mesh helpers shared by the offline model pipelines (tools/vehicles, tools/trees): normals, triangle subsets,
// connected pieces and the texture atlas. Parts are the flat per-primitive records from source.mjs loadParts().
import { blit, canvas, resize } from './image.mjs';

function eachVertex(part, f) { for (let i = 0; i < part.pos.length; i += 3) f(i); }

/** Smooth normals for parts that came without any. */
export function ensureNormals(p) {
  if (p.hasNormals) return;
  p.nrm.fill(0);
  for (let t = 0; t < p.idx.length; t += 3) {
    const a = p.idx[t] * 3, b = p.idx[t + 1] * 3, c = p.idx[t + 2] * 3;
    const ux = p.pos[b] - p.pos[a], uy = p.pos[b + 1] - p.pos[a + 1], uz = p.pos[b + 2] - p.pos[a + 2];
    const vx = p.pos[c] - p.pos[a], vy = p.pos[c + 1] - p.pos[a + 1], vz = p.pos[c + 2] - p.pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) { p.nrm[v] += nx; p.nrm[v + 1] += ny; p.nrm[v + 2] += nz; }
  }
  eachVertex(p, (i) => { const l = Math.hypot(p.nrm[i], p.nrm[i + 1], p.nrm[i + 2]) || 1; p.nrm[i] /= l; p.nrm[i + 1] /= l; p.nrm[i + 2] /= l; });
  p.hasNormals = true;
}

/** A copy of part p holding only the triangles t (indices into idx / 3) for which keep(t) is true. */
export function subPart(p, keep) {
  const idx = [];
  for (let t = 0; t < p.idx.length; t += 3) if (keep(t)) idx.push(p.idx[t], p.idx[t + 1], p.idx[t + 2]);
  return { ...p, idx: Uint32Array.from(idx) };
}

/** Connected components over triangles (vertices welded by position). Returns a component id per triangle. */
export function components(p) {
  const key = new Map(), weld = new Uint32Array(p.pos.length / 3);
  eachVertex(p, (i) => {
    const k = `${Math.round(p.pos[i] * 1e4)},${Math.round(p.pos[i + 1] * 1e4)},${Math.round(p.pos[i + 2] * 1e4)}`;
    let w = key.get(k);
    if (w === undefined) key.set(k, (w = key.size));
    weld[i / 3] = w;
  });
  const parent = new Int32Array(key.size).map((_, i) => i);
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let t = 0; t < p.idx.length; t += 3) {
    const a = find(weld[p.idx[t]]), b = find(weld[p.idx[t + 1]]), c = find(weld[p.idx[t + 2]]);
    parent[b] = a; parent[find(c)] = a;
  }
  const comp = new Int32Array(p.idx.length / 3);
  for (let t = 0; t < p.idx.length; t += 3) comp[t / 3] = find(weld[p.idx[t]]);
  return comp;
}

export function triArea(p) {
  let a = 0;
  for (let t = 0; t < p.idx.length; t += 3) {
    const i = p.idx[t] * 3, j = p.idx[t + 1] * 3, k = p.idx[t + 2] * 3;
    const ux = p.pos[j] - p.pos[i], uy = p.pos[j + 1] - p.pos[i + 1], uz = p.pos[j + 2] - p.pos[i + 2];
    const vx = p.pos[k] - p.pos[i], vy = p.pos[k + 1] - p.pos[i + 1], vz = p.pos[k + 2] - p.pos[i + 2];
    a += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return a;
}
export function uvInRange(p) {
  if (!p.uv) return false;
  for (let t = 0; t < p.idx.length; t++) { const u = p.uv[p.idx[t] * 2], v = p.uv[p.idx[t] * 2 + 1]; if (u < -0.02 || u > 1.02 || v < -0.02 || v > 1.02) return false; }
  return true;
}

/** Packs the textures the parts use into one ATLAS x ATLAS image. Returns per texture key the uv rect, plus a white texel. */
export function buildAtlas(parts, textures, ATLAS = 1024, maxItem = 512) {
  const area = new Map();
  for (const p of parts) if (p.useTex) area.set(p.mat.tex, (area.get(p.mat.tex) ?? 0) + Math.max(1e-4, triArea(p)));
  const keys = [...area.keys()];
  const total = [...area.values()].reduce((s, a) => s + a, 0);
  const pad = 4;
  for (let scale = 1; scale > 0.05; scale *= 0.85) {
    const items = keys.map((k) => {
      const img = textures.get(k).decode();
      const want = Math.sqrt(area.get(k) / total) * ATLAS * scale;
      const s = Math.max(32, Math.min(maxItem, 2 ** Math.floor(Math.log2(Math.max(32, want)))));
      const w = Math.min(s, img.w), h = Math.min(Math.max(16, Math.round((s * img.h) / img.w)), img.h);
      return { k, img, w, h };
    }).sort((a, b) => b.h - a.h);
    items.unshift({ k: '__white', img: canvas(8, 8, [255, 255, 255, 255]), w: 8, h: 8 });
    // shelf packing
    let x = 0, y = 0, shelf = 0, ok = true;
    for (const it of items) {
      if (x + it.w + pad * 2 > ATLAS) { x = 0; y += shelf; shelf = 0; }
      it.x = x + pad; it.y = y + pad;
      x += it.w + pad * 2; shelf = Math.max(shelf, it.h + pad * 2);
      if (y + shelf > ATLAS) { ok = false; break; }
    }
    if (!ok) continue;
    const H = Math.max(64, 2 ** Math.ceil(Math.log2(y + shelf)));
    const img = canvas(ATLAS, H, [128, 128, 128, 255]);
    const rects = new Map();
    for (const it of items) {
      const src = resize(it.img, it.w, it.h);
      // gutter: replicate the edges into the padding so mip-maps do not bleed
      const g = canvas(it.w + pad * 2, it.h + pad * 2);
      for (let yy = 0; yy < g.h; yy++) for (let xx = 0; xx < g.w; xx++) {
        const sx = Math.min(it.w - 1, Math.max(0, xx - pad)), sy = Math.min(it.h - 1, Math.max(0, yy - pad));
        g.data.set(src.data.subarray((sy * it.w + sx) * 4, (sy * it.w + sx) * 4 + 4), (yy * g.w + xx) * 4);
      }
      blit(img, g, it.x - pad, it.y - pad);
      rects.set(it.k, { u0: (it.x + 0.5) / ATLAS, v0: (it.y + 0.5) / H, du: (it.w - 1) / ATLAS, dv: (it.h - 1) / H, tex: src });
    }
    const wr = rects.get('__white');
    rects.set('__white', { u0: wr.u0 + 3 / ATLAS, v0: wr.v0 + 3 / H, du: 0, dv: 0 });
    return { img, rects };
  }
  throw new Error('atlas does not fit');
}
