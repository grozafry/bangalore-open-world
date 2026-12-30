// Offline vehicle pipeline: downloaded CC-BY Sketchfab models -> game-ready vehicles.
//
//   node tools/vehicles/build.mjs [srcDir] [--only id,id] [--preview dir]
//
// srcDir holds <src>/model.glb + source.json per downloaded model (default: the session scratchpad download folder).
// Per vehicle in config.mjs this script:
//   - bakes the node tree to world space, turns it to face -Z, scales it to the real length, puts the tyres on y = 0
//     (scans: levels and cuts away the ground they were scanned on);
//   - splits off the wheels (named wheel nodes, or cut out of fused scans with a fitted tyre circle) and keeps one wheel,
//     hub at the origin, axle along X, outer face +X; the hubs go in the manifest;
//   - merges everything else into one mesh with a 1024 texture atlas and a per-vertex kind:
//       0 fixed, 1 body paint (tinted per car), 2 glass, 3 head lamp, 4 tail / brake lamp, 5 turn indicator;
//   - simplifies it (meshoptimizer) to a near version and a far version (wheels baked in);
//   - writes data/generated/vehicles/<id>.glb (meshes "body", "body_far", "wheel"; meshopt-compressed),
//     data/generated/vehicles/manifest.json and src/traffic/vehicle-catalog.ts (the same data, typed, for the game).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { loadParts } from './source.mjs';
import { buildAtlas, components, ensureNormals, subPart, uvInRange } from './mesh.mjs';
import { blit, canvas, encodeJPEG, encodePNG, meanColour, rasterise } from './image.mjs';
import { BUDGET, VEHICLES } from './config.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const OUT = path.join(REPO, 'data/generated/vehicles');
const CATALOG = path.join(REPO, 'src/traffic/vehicle-catalog.ts');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const ONLY = opt('--only') ? new Set(opt('--only').split(',')) : undefined;
const PREVIEW = opt('--preview');
const SRC = path.resolve(args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) ?? '/private/tmp/claude-501/s/812337031481/scratchpad/vehicles');

export const KIND = { fixed: 0, paint: 1, glass: 2, head: 3, tail: 4, turn: 5 };
const PLATE = [0.93, 0.93, 0.9];
const PLATE_YELLOW = [0.95, 0.78, 0.12];

// ---------------------------------------------------------------- geometry helpers

function eachVertex(part, f) { for (let i = 0; i < part.pos.length; i += 3) f(i); }

function transformParts(parts, m) {
  // m: 3x3 rotation (row-major) applied to positions and normals
  for (const p of parts) eachVertex(p, (i) => {
    for (const a of [p.pos, p.nrm]) {
      const x = a[i], y = a[i + 1], z = a[i + 2];
      a[i] = m[0] * x + m[1] * y + m[2] * z; a[i + 1] = m[3] * x + m[4] * y + m[5] * z; a[i + 2] = m[6] * x + m[7] * y + m[8] * z;
    }
  });
}
const rotY = (deg) => { const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); return [c, 0, s, 0, 1, 0, -s, 0, c]; };

function bounds(parts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let t = 0; t < p.idx.length; t++) {
    const i = p.idx[t] * 3;
    for (let k = 0; k < 3; k++) { const v = p.pos[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  }
  return { min, max };
}

function scaleTranslate(parts, s, tx, ty, tz) {
  for (const p of parts) eachVertex(p, (i) => { p.pos[i] = (p.pos[i] + tx) * s; p.pos[i + 1] = (p.pos[i + 1] + ty) * s; p.pos[i + 2] = (p.pos[i + 2] + tz) * s; });
}

// ---------------------------------------------------------------- scans: level, cut the ground, keep the vehicle

function cropScan(parts, cfg) {
  const b = bounds(parts);
  const H = b.max[1] - b.min[1];
  // ground plane: least squares y = a x + c z + d through the lowest band
  let sxx = 0, sxz = 0, szz = 0, sx = 0, sz = 0, n = 0, sxy = 0, szy = 0, sy = 0;
  for (const p of parts) eachVertex(p, (i) => {
    const x = p.pos[i], y = p.pos[i + 1], z = p.pos[i + 2];
    if (y > b.min[1] + H * 0.12) return;
    sxx += x * x; sxz += x * z; szz += z * z; sx += x; sz += z; n++; sxy += x * y; szy += z * y; sy += y;
  });
  const M = [[sxx, sxz, sx], [sxz, szz, sz], [sx, sz, n]], R = [sxy, szy, sy];
  const det3 = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det3(M);
  const col = (k) => M.map((row, r) => row.map((v, c) => (c === k ? R[r] : v)));
  const [a, c, d] = [0, 1, 2].map((k) => det3(col(k)) / D);
  // level: rotate the plane normal (-a, 1, -c) onto +Y (small angles: two rotations)
  const ax = Math.atan(c), az = -Math.atan(a);
  const cx = Math.cos(ax), sxr = Math.sin(ax), cz = Math.cos(az), szr = Math.sin(az);
  const rx = [1, 0, 0, 0, cx, -sxr, 0, sxr, cx], rz = [cz, -szr, 0, szr, cz, 0, 0, 0, 1];
  const height = cfg.crop.y !== undefined ? (_x, y) => y - cfg.crop.y : (x, y, z) => y - (a * x + c * z + d);
  // cut below the ground (+cut) before rotating, using plane heights
  const cut = cfg.crop.cut ?? 0;
  let out = parts.map((p) => subPart(p, (t) => {
    let h = 0;
    for (let k = 0; k < 3; k++) { const i = p.idx[t + k] * 3; h += height(p.pos[i], p.pos[i + 1], p.pos[i + 2]); }
    return h / 3 > cut;
  })).filter((p) => p.idx.length);
  if (cfg.crop.y === undefined) { transformParts(out, rx); transformParts(out, rz); }
  // principal axis of the footprint -> Z
  let mx = 0, mz = 0, cnt = 0;
  for (const p of out) eachVertex(p, (i) => { mx += p.pos[i]; mz += p.pos[i + 2]; cnt++; });
  mx /= cnt; mz /= cnt;
  let cxx = 0, cxz = 0, czz = 0;
  for (const p of out) eachVertex(p, (i) => { const x = p.pos[i] - mx, z = p.pos[i + 2] - mz; cxx += x * x; cxz += x * z; czz += z * z; });
  const ang = 0.5 * Math.atan2(2 * cxz, czz - cxx); // angle of the main axis from +Z towards +X
  transformParts(out, rotY((-ang * 180) / Math.PI));
  return out;
}

// ---------------------------------------------------------------- wheels

/** Tyre circles of fused models: ground-contact clusters, then the radius that best fits a ring of vertices. */
function findHubs(parts, mode, radii) {
  const verts = [];
  for (const p of parts) for (let t = 0; t < p.idx.length; t++) { const i = p.idx[t] * 3; verts.push(p.pos[i], p.pos[i + 1], p.pos[i + 2]); }
  const ground = [];
  for (let i = 0; i < verts.length; i += 3) if (verts[i + 1] < 0.035) ground.push([verts[i], verts[i + 2]]);
  ground.sort((a, b) => a[1] - b[1]);
  const zc = [];
  for (const g of ground) { const last = zc[zc.length - 1]; if (last && g[1] - last[last.length - 1][1] < 0.25) last.push(g); else zc.push([g]); }
  const big = zc.filter((c) => c.length > 3);
  const front = big[0], rear = big[big.length - 1];
  const clusters = [];
  if (mode === 'two') clusters.push(front, rear);
  else if (mode === 'four') clusters.push(front.filter((g) => g[0] < 0), front.filter((g) => g[0] >= 0), rear.filter((g) => g[0] < 0), rear.filter((g) => g[0] >= 0));
  else {
    clusters.push(front);
    clusters.push(rear.filter((g) => g[0] < 0), rear.filter((g) => g[0] >= 0));
  }
  return clusters.map((c, k) => {
    const hz = c.reduce((s, g) => s + g[1], 0) / c.length;
    const hx = mode === 'two' || (mode === 'auto' && k === 0) ? 0 : c.reduce((s, g) => s + g[0], 0) / c.length;
    const xr = mode === 'two' ? 0.12 : 0.12;
    let best = 0, bestR = 0.25;
    for (let r = 0.15; r <= 0.6; r += 0.005) {
      let n = 0;
      for (let i = 0; i < verts.length; i += 3) {
        if (Math.abs(verts[i] - hx) > xr) continue;
        if (Math.abs(Math.hypot(verts[i + 1] - r, verts[i + 2] - hz) - r) < 0.012) n++;
      }
      const score = n / r;
      if (score > best) { best = score; bestR = r; }
    }
    if (radii) bestR = radii[k];
    let x0 = Infinity, x1 = -Infinity;
    for (let i = 0; i < verts.length; i += 3) {
      if (Math.abs(verts[i] - hx) > (mode === 'four' ? 0.45 : 0.2)) continue;
      const d = Math.hypot(verts[i + 1] - bestR, verts[i + 2] - hz);
      if (Math.abs(d - bestR) < 0.015 && verts[i + 1] < bestR * 0.5) { x0 = Math.min(x0, verts[i]); x1 = Math.max(x1, verts[i]); }
    }
    if (!(x1 > x0)) { x0 = hx - 0.06; x1 = hx + 0.06; }
    const w = Math.min(mode === 'four' ? 0.7 : mode === 'two' ? 0.13 : 0.3, Math.max(0.06, x1 - x0));
    return { x: (x0 + x1) / 2, y: bestR, z: hz, r: bestR, w };
  });
}

/** Wheels of models whose tyres are loose pieces inside bigger meshes: round pieces touching the ground, plus what sits inside them. */
function wheelComponents(parts) {
  const comps = [];
  for (const p of parts) {
    const comp = components(p);
    const box = new Map();
    for (let t = 0; t < comp.length; t++) {
      const bb = box.get(comp[t]) ?? [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let k = 0; k < 3; k++) { const i = p.idx[t * 3 + k] * 3; for (let a = 0; a < 3; a++) { bb[a] = Math.min(bb[a], p.pos[i + a]); bb[a + 3] = Math.max(bb[a + 3], p.pos[i + a]); } }
      box.set(comp[t], bb);
    }
    comps.push({ p, comp, box });
  }
  const tyres = [];
  for (const { box } of comps) for (const bb of box.values()) {
    const dy = bb[4] - bb[1], dz = bb[5] - bb[2], dx = bb[3] - bb[0];
    if (bb[1] < 0.06 && dy > 0.35 && Math.abs(dy - dz) < 0.15 * dy && dx < 0.6 * dy) tyres.push(bb);
  }
  const inTyre = (bb) => tyres.some((t) => bb[0] >= t[0] - 0.05 && bb[3] <= t[3] + 0.05 && bb[1] >= t[1] - 0.02 && bb[4] <= t[4] + 0.02 && bb[2] >= t[2] - 0.02 && bb[5] <= t[5] + 0.02);
  const wp = [], body = [];
  for (const { p, comp, box } of comps) {
    const w = subPart(p, (t) => inTyre(box.get(comp[t / 3])));
    const b = subPart(p, (t) => !inTyre(box.get(comp[t / 3])));
    // one wheel part per tyre so they group by position
    if (w.idx.length) for (const t of tyres) { const q = subPart(w, (k) => { const i = w.idx[k] * 3; return w.pos[i] >= t[0] - 0.05 && w.pos[i] <= t[3] + 0.05 && w.pos[i + 2] >= t[2] - 0.02 && w.pos[i + 2] <= t[5] + 0.02; }); if (q.idx.length) wp.push(q); }
    if (b.idx.length) body.push(b);
  }
  return [wp, body];
}

/** Groups wheel triangles (named wheel parts) into wheels by position: axles along z, sides by x. */
function groupWheels(wparts, single) {
  const items = [];
  for (const p of wparts) {
    const b = bounds([p]);
    items.push({ p, c: [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2) });
  }
  items.sort((a, b) => a.c[2] - b.c[2]);
  const axles = [];
  for (const it of items) { const last = axles[axles.length - 1]; if (last && it.c[2] - last.z1 < 0.45) { last.items.push(it); last.z1 = it.c[2]; } else axles.push({ items: [it], z1: it.c[2] }); }
  const wheels = [];
  for (const ax of axles) {
    const sides = single ? [ax.items] : [ax.items.filter((it) => it.c[0] < 0), ax.items.filter((it) => it.c[0] >= 0)];
    for (const s of sides) {
      if (!s.length) continue;
      const b = bounds(s.map((it) => it.p));
      const r = Math.max(b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2;
      wheels.push({ parts: s.map((it) => it.p), x: (b.min[0] + b.max[0]) / 2, y: (b.min[1] + b.max[1]) / 2, z: (b.min[2] + b.max[2]) / 2, r, w: b.max[0] - b.min[0] });
    }
  }
  return wheels;
}

/** Scans: which baked colours are body paint. */
const HUES = {
  blue: (r, g, b) => b > r + 0.04 && b > g + 0.015 && b > 0.08,
  sand: (r, g, b) => r > b * 1.3 && g > b * 1.12 && r > 0.25 && r - g < 0.2,
};

/** The texture colour at each vertex of p (bilinear, uvs wrapped). */
function sampleTexture(p, img) {
  const vcol = new Float32Array(p.pos.length);
  for (let v = 0; v < p.pos.length / 3; v++) {
    const u = p.uv[v * 2] - Math.floor(p.uv[v * 2]), w = p.uv[v * 2 + 1] - Math.floor(p.uv[v * 2 + 1]);
    const x = u * img.w - 0.5, y = w * img.h - 0.5, x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(img.w - 1, x0 + 1), y1 = Math.min(img.h - 1, y0 + 1), fx = Math.min(1, Math.max(0, x - x0)), fy = Math.min(1, Math.max(0, y - y0));
    for (let k = 0; k < 3; k++) {
      const a = img.data[(y0 * img.w + x0) * 4 + k], b = img.data[(y0 * img.w + x1) * 4 + k], c = img.data[(y1 * img.w + x0) * 4 + k], d = img.data[(y1 * img.w + x1) * 4 + k];
      vcol[v * 3 + k] = ((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy) / 255;
    }
  }
  return vcol;
}

/**
 * Textured models with one grey texture for everything: the body panels inside `zones` ({ y: [lo, hi], z: [lo, hi] },
 * metres) whose texture is not black become paint (baked highlights softened so they stay shading). The texture stays (decals, panel lines); the vertex colour lifts
 * the grey to white (1 / ref) so the instance colour shows at its own brightness.
 */
function paintZones(p, textures, zones, ref) {
  if (!p.mat.tex || !p.uv || !p.useTex) return;
  const tex = sampleTexture(p, textures.get(p.mat.tex).decode());
  p.vcol = new Float32Array(p.pos.length).fill(1);
  p.vkind = new Uint8Array(p.pos.length / 3);
  for (let v = 0; v < p.pos.length / 3; v++) {
    const y = p.pos[v * 3 + 1], z = p.pos[v * 3 + 2], l = 0.3 * tex[v * 3] + 0.59 * tex[v * 3 + 1] + 0.11 * tex[v * 3 + 2];
    if (l < 0.12 || !zones.some((zn) => y >= zn.y[0] && y <= zn.y[1] && z >= zn.z[0] && z <= zn.z[1])) continue;
    p.vkind[v] = KIND.paint;
    p.vcol[v * 3] = p.vcol[v * 3 + 1] = p.vcol[v * 3 + 2] = 1 / ref;
  }
  // baked shine above the panel grey would clip to white under the lift: soften it in the texels the paint covers
  // (grown by 2 texels so filtering at uv seams does not pick up unsoftened shine)
  const img = textures.get(p.mat.tex).decode(), done = (img.painted ??= new Uint8Array(img.w * img.h)), mask = new Uint8Array(img.w * img.h);
  for (let t = 0; t < p.idx.length; t += 3) {
    const [a, b, c] = [p.idx[t], p.idx[t + 1], p.idx[t + 2]];
    if (!p.vkind[a] && !p.vkind[b] && !p.vkind[c]) continue;
    const P = [a, b, c].map((v) => [(p.uv[v * 2] - Math.floor(p.uv[v * 2])) * img.w, (p.uv[v * 2 + 1] - Math.floor(p.uv[v * 2 + 1])) * img.h]);
    const d = (P[1][1] - P[2][1]) * (P[0][0] - P[2][0]) + (P[2][0] - P[1][0]) * (P[0][1] - P[2][1]);
    if (Math.abs(d) < 1e-9) continue;
    for (let y = Math.max(0, Math.floor(Math.min(P[0][1], P[1][1], P[2][1]))); y <= Math.min(img.h - 1, Math.ceil(Math.max(P[0][1], P[1][1], P[2][1]))); y++)
      for (let x = Math.max(0, Math.floor(Math.min(P[0][0], P[1][0], P[2][0]))); x <= Math.min(img.w - 1, Math.ceil(Math.max(P[0][0], P[1][0], P[2][0]))); x++) {
        const l0 = ((P[1][1] - P[2][1]) * (x + 0.5 - P[2][0]) + (P[2][0] - P[1][0]) * (y + 0.5 - P[2][1])) / d;
        const l1 = ((P[2][1] - P[0][1]) * (x + 0.5 - P[2][0]) + (P[0][0] - P[2][0]) * (y + 0.5 - P[2][1])) / d;
        if (l0 >= -0.05 && l1 >= -0.05 && l0 + l1 <= 1.05) mask[y * img.w + x] = 1;
      }
  }
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const i = y * img.w + x;
    if (done[i]) continue;
    let near = false;
    for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2 && !near; dx++) near = mask[Math.min(img.h - 1, Math.max(0, y + dy)) * img.w + Math.min(img.w - 1, Math.max(0, x + dx))] === 1;
    if (!near) continue;
    done[i] = 1;
    const l = (0.3 * img.data[i * 4] + 0.59 * img.data[i * 4 + 1] + 0.11 * img.data[i * 4 + 2]) / 255;
    if (l <= ref) continue;
    const f = (ref + (l - ref) * 0.25) / l;
    for (let k = 0; k < 3; k++) img.data[i * 4 + k] = Math.round(img.data[i * 4 + k] * f);
  }
}

/**
 * Untextured models drawn in one material: triangles whose centre is inside a zone ({ match: part key, x: |x|, y, z } metre
 * ranges, first zone wins) take its colour, or body paint for 'paint'; the rest keep their part's role. Corners are shared
 * only between triangles of the same zone, so colours meet at hard edges.
 */
function colourZones(p, key, zones) {
  const own = KIND[p.role === 'plate' ? 'fixed' : p.role], inR = (r, v) => !r || (v >= r[0] && v <= r[1]);
  const zoneAt = (x, y, z) => zones.findIndex((q) => (!q.match || q.match.test(key)) && inR(q.x, x) && inR(q.y, y) && inR(q.z, z));
  const remap = new Map(), pos = [], nrm = [], uv = [], vcol = [], vkind = [], idx = new Uint32Array(p.idx.length);
  for (let t = 0; t < p.idx.length; t += 3) {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < 3; k++) { const i = p.idx[t + k] * 3; cx += p.pos[i] / 3; cy += p.pos[i + 1] / 3; cz += p.pos[i + 2] / 3; }
    const zi = zoneAt(Math.abs(cx), cy, cz), zn = zones[zi];
    for (let k = 0; k < 3; k++) {
      const v = p.idx[t + k], key2 = v * (zones.length + 1) + zi + 1;
      let n = remap.get(key2);
      if (n === undefined) {
        n = pos.length / 3;
        remap.set(key2, n);
        pos.push(p.pos[v * 3], p.pos[v * 3 + 1], p.pos[v * 3 + 2]);
        nrm.push(p.nrm[v * 3], p.nrm[v * 3 + 1], p.nrm[v * 3 + 2]);
        if (p.uv) uv.push(p.uv[v * 2], p.uv[v * 2 + 1]);
        vcol.push(...(zn && zn.col !== 'paint' ? zn.col : [1, 1, 1]));
        vkind.push(!zn ? own : zn.col === 'paint' ? KIND.paint : KIND.fixed);
      }
      idx[t + k] = n;
    }
  }
  Object.assign(p, { pos: Float32Array.from(pos), nrm: Float32Array.from(nrm), idx, vcol: Float32Array.from(vcol), vkind: Uint8Array.from(vkind) });
  if (p.uv) p.uv = Float32Array.from(uv);
}

/** Scans: the texture sampled into vertex colours (their uv islands do not survive heavy simplification). */
function bakeTexture(p, textures, hue, ref) {
  if (!p.mat.tex || !p.uv) return;
  const vcol = sampleTexture(p, textures.get(p.mat.tex).decode());
  p.vcol = vcol;
  if (hue) {
    // paint: the body panels' hue; stored as grey (shading detail) so the instance colour shows through
    p.vkind = new Uint8Array(vcol.length / 3);
    for (let v = 0; v < vcol.length / 3; v++) {
      const r = vcol[v * 3], g = vcol[v * 3 + 1], b = vcol[v * 3 + 2];
      if (!hue(r, g, b)) continue;
      p.vkind[v] = KIND.paint;
      const l = Math.min(1, (0.3 * r + 0.59 * g + 0.11 * b) / ref);
      vcol[v * 3] = vcol[v * 3 + 1] = vcol[v * 3 + 2] = 0.35 + 0.65 * l;
    }
  }
  p.baked = true;
  p.useTex = false;
}

// ---------------------------------------------------------------- mesh assembly / simplification

class Accum {
  constructor() { this.pos = []; this.nrm = []; this.uv = []; this.col = []; this.kind = []; this.idx = []; }
  get vcount() { return this.pos.length / 3; }
  /** Appends part p (optionally offset / rotated by m about origin, then translated by off). */
  add(p, kind, colour, rect, off = [0, 0, 0], flip = false) {
    const base = this.vcount;
    eachVertex(p, (i) => {
      let x = p.pos[i], y = p.pos[i + 1], z = p.pos[i + 2], nx = p.nrm[i], ny = p.nrm[i + 1], nz = p.nrm[i + 2];
      if (flip) { x = -x; z = -z; nx = -nx; nz = -nz; } // rotation by pi about Y (left-side wheels)
      this.pos.push(x + off[0], y + off[1], z + off[2]);
      this.nrm.push(nx, ny, nz);
      const vi = (i / 3) * 2;
      const u = p.uv && rect.du ? p.uv[vi] : 0, v = p.uv && rect.dv ? p.uv[vi + 1] : 0;
      this.uv.push(rect.u0 + Math.min(1, Math.max(0, u)) * rect.du, rect.v0 + Math.min(1, Math.max(0, v)) * rect.dv);
      const vc = p.vcol ? [p.vcol[i], p.vcol[i + 1], p.vcol[i + 2]] : [1, 1, 1];
      this.col.push(colour[0] * vc[0], colour[1] * vc[1], colour[2] * vc[2]);
      this.kind.push(p.vkind ? p.vkind[i / 3] : kind);
    });
    for (let t = 0; t < p.idx.length; t++) this.idx.push(base + p.idx[t]);
  }
  arrays() {
    return { pos: Float32Array.from(this.pos), nrm: Float32Array.from(this.nrm), uv: Float32Array.from(this.uv), col: Float32Array.from(this.col), kind: Uint8Array.from(this.kind), idx: Uint32Array.from(this.idx) };
  }
}

/** Simplifies to ~target triangles: opaque and glass separately, glass triangles last (drawn after the cabin). */
function simplify(m, target, far, permissive = false, prune = far) {
  const glassT = [], lampT = [], opaqueT = [];
  for (let t = 0; t < m.idx.length; t += 3) {
    const k = m.kind[m.idx[t]];
    (k === KIND.glass ? glassT : k >= KIND.head ? lampT : opaqueT).push(m.idx[t], m.idx[t + 1], m.idx[t + 2]);
  }
  const tris = m.idx.length / 3;
  const run = (list, tgt, noPrune = false) => {
    const ix = Uint32Array.from(list);
    tgt = Math.max(1, Math.floor(tgt));
    if (ix.length / 3 <= tgt) return ix;
    const flags = [...(prune && !noPrune ? ['Prune'] : []), ...(permissive ? ['Permissive'] : [])];
    let res = ix;
    for (const err of far ? [0.02, 0.05, 0.1, 0.2] : [0.003, 0.006, 0.012, 0.025]) {
      [res] = permissive
        ? MeshoptSimplifier.simplifyWithAttributes(ix, m.pos, 3, m.col, 3, [0.6, 0.6, 0.6], null, tgt * 3, err, flags)
        : MeshoptSimplifier.simplify(ix, m.pos, 3, tgt * 3, err, flags);
      if (res.length / 3 <= tgt * 1.15) break;
    }
    if (res.length / 3 > tgt * 1.5) [res] = MeshoptSimplifier.simplifySloppy(res, m.pos, 3, null, tgt * 3, 0.5);
    return res;
  };
  const gShare = glassT.length / 3 / tris;
  const g = run(glassT, Math.max(far ? 150 : 300, target * gShare));
  // lamps kept apart so the far model still lights up at night
  const l = run(lampT, Math.max(far ? 40 : 150, (target * lampT.length) / 3 / tris), true);
  const o = run(opaqueT, target - g.length / 3 - l.length / 3);
  const idx = new Uint32Array(o.length + l.length + g.length);
  idx.set(o); idx.set(l, o.length); idx.set(g, o.length + l.length);
  // compact vertices
  const remap = new Int32Array(m.pos.length / 3).fill(-1);
  let n = 0;
  for (const v of idx) if (remap[v] < 0) remap[v] = n++;
  const pick = (a, k) => { const out = new a.constructor(n * k); remap.forEach((r, v) => { if (r >= 0) for (let j = 0; j < k; j++) out[r * k + j] = a[v * k + j]; }); return out; };
  return { pos: pick(m.pos, 3), nrm: pick(m.nrm, 3), uv: pick(m.uv, 2), col: pick(m.col, 3), kind: pick(m.kind, 1), idx: idx.map((v) => remap[v]) };
}

const LAMP_COLOUR = { head: [0.92, 0.9, 0.82], tail: [0.55, 0.04, 0.03], turn: [0.9, 0.45, 0.05] };

/**
 * Lamp lenses for models whose lamps are not separate parts: { kind: head | tail | turn, x, y, w, h, end: front | rear }
 * (metres; mirrored to -x when x > 0). Each is a small quad on the body surface found at that x / y.
 */
function lampQuads(specs, body) {
  const out = [];
  for (const sp of specs) for (const x of sp.x > 0 ? [sp.x, -sp.x] : [sp.x]) {
    const front = sp.end === 'front';
    let z = front ? Infinity : -Infinity;
    for (const p of body) eachVertex(p, (i) => {
      if (Math.abs(p.pos[i] - x) > sp.w / 2 + 0.04 || Math.abs(p.pos[i + 1] - sp.y) > sp.h / 2 + 0.04) return;
      z = front ? Math.min(z, p.pos[i + 2]) : Math.max(z, p.pos[i + 2]);
    });
    if (!Number.isFinite(z)) throw new Error(`lamp ${JSON.stringify(sp)}: no body surface there`);
    const zz = z + (front ? -0.012 : 0.012), nz = front ? -1 : 1, hw = sp.w / 2, hh = sp.h / 2;
    const pos = Float32Array.from([x - hw, sp.y - hh, zz, x + hw, sp.y - hh, zz, x + hw, sp.y + hh, zz, x - hw, sp.y + hh, zz]);
    const nrm = Float32Array.from([0, 0, nz, 0, 0, nz, 0, 0, nz, 0, 0, nz]);
    out.push({ kind: sp.kind, pos, nrm, idx: Uint32Array.from(front ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]) });
  }
  return out;
}

/** Far-model wheel: a 12-sided tyre with grey hub faces, hub at the origin (simplifying the real wheel that far loses it). */
function coarseWheel(r, w, white) {
  const pos = [], nrm = [], col = [], idx = [], N = 12, u = white.u0 + white.du / 2, v = white.v0 + white.dv / 2;
  const vert = (p, n, c) => { pos.push(...p); nrm.push(...n); col.push(...c); return pos.length / 3 - 1; };
  const TYRE = [0.05, 0.05, 0.055], HUB = [0.45, 0.46, 0.48];
  for (let k = 0; k < N; k++) {
    const a0 = (k / N) * Math.PI * 2, a1 = ((k + 1) / N) * Math.PI * 2;
    const p = (a, x, rr = r) => [x, Math.cos(a) * rr, Math.sin(a) * rr];
    const n0 = [0, Math.cos(a0), Math.sin(a0)], n1 = [0, Math.cos(a1), Math.sin(a1)];
    const A = vert(p(a0, -w / 2), n0, TYRE), B = vert(p(a0, w / 2), n0, TYRE), C = vert(p(a1, w / 2), n1, TYRE), D = vert(p(a1, -w / 2), n1, TYRE);
    idx.push(A, C, B, A, D, C);
    for (const s of [-1, 1]) {
      const c = vert([s * w / 2, 0, 0], [s, 0, 0], HUB), e0 = vert(p(a0, s * w / 2), [s, 0, 0], HUB), e1 = vert(p(a1, s * w / 2), [s, 0, 0], HUB);
      if (s > 0) idx.push(c, e0, e1); else idx.push(c, e1, e0);
    }
  }
  const n = pos.length / 3;
  return { pos: Float32Array.from(pos), nrm: Float32Array.from(nrm), uv: Float32Array.from({ length: n * 2 }, (_, i) => (i % 2 ? v : u)), col: Float32Array.from(col), kind: new Uint8Array(n), idx: Uint32Array.from(idx) };
}

/** Appends copies of meshes (moved by off, turned by pi about Y when flip) to m; glass stays last. */
function joinMeshes(m, copies) {
  const parts = [m, ...copies.map(({ m: c, off, flip }) => {
    const pos = c.pos.slice(), nrm = c.nrm.slice();
    for (let i = 0; i < pos.length; i += 3) {
      if (flip) { pos[i] = -pos[i]; pos[i + 2] = -pos[i + 2]; nrm[i] = -nrm[i]; nrm[i + 2] = -nrm[i + 2]; }
      pos[i] += off[0]; pos[i + 1] += off[1]; pos[i + 2] += off[2];
    }
    return { ...c, pos, nrm };
  })];
  const nv = parts.reduce((s, p) => s + p.pos.length / 3, 0);
  const out = { pos: new Float32Array(nv * 3), nrm: new Float32Array(nv * 3), uv: new Float32Array(nv * 2), col: new Float32Array(nv * 3), kind: new Uint8Array(nv), idx: [] };
  let base = 0;
  const glass = [];
  for (const p of parts) {
    out.pos.set(p.pos, base * 3); out.nrm.set(p.nrm, base * 3); out.uv.set(p.uv, base * 2); out.col.set(p.col, base * 3); out.kind.set(p.kind, base);
    for (let t = 0; t < p.idx.length; t += 3) (p.kind[p.idx[t]] === KIND.glass ? glass : out.idx).push(p.idx[t] + base, p.idx[t + 1] + base, p.idx[t + 2] + base);
    base += p.pos.length / 3;
  }
  out.idx = Uint32Array.from([...out.idx, ...glass]);
  return out;
}

// ---------------------------------------------------------------- export

function prim(doc, buf, m, mat) {
  const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  const p = doc.createPrimitive().setMaterial(mat)
    .setAttribute('POSITION', acc('VEC3', m.pos)).setAttribute('NORMAL', acc('VEC3', m.nrm)).setAttribute('TEXCOORD_0', acc('VEC2', m.uv))
    .setAttribute('COLOR_0', acc('VEC3', m.col)).setAttribute('_KIND', acc('SCALAR', m.kind))
    .setIndices(acc('SCALAR', m.pos.length / 3 > 65535 ? m.idx : Uint16Array.from(m.idx)));
  return p;
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

async function writeGLB(file, atlasJpg, meshes, wheels) {
  const doc = new Document();
  const buf = doc.createBuffer();
  const tex = doc.createTexture('atlas').setImage(atlasJpg).setMimeType('image/jpeg');
  const mat = doc.createMaterial('vehicle').setBaseColorTexture(tex).setRoughnessFactor(0.6).setMetallicFactor(0);
  const scene = doc.createScene('vehicle');
  for (const [name, m] of Object.entries(meshes)) {
    const mesh = doc.createMesh(name).addPrimitive(prim(doc, buf, m, mat));
    scene.addChild(doc.createNode(name).setMesh(mesh));
    if (name === 'wheel') wheels.forEach((w, i) => scene.addChild(doc.createNode(`wheel_${i}`).setMesh(mesh).setTranslation([w.x, w.y, w.z]).setRotation(w.x < 0 ? [0, 1, 0, 0] : [0, 0, 0, 1])));
  }
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  fs.writeFileSync(file, await io.writeBinary(doc));
}

// ---------------------------------------------------------------- one vehicle

const srcCache = new Map();
async function source(name) {
  if (!srcCache.has(name)) srcCache.set(name, await loadParts(path.join(SRC, name, 'model.glb')));
  const { parts, textures } = srcCache.get(name);
  // fresh copies: positions are transformed in place
  return { parts: parts.map((p) => ({ ...p, pos: p.pos.slice(), nrm: p.nrm.slice() })), textures };
}

const keyOf = (p) => `${p.path}|${p.mat.name}`;

async function buildVehicle(cfg) {
  const { parts: all, textures } = await source(cfg.src);
  let parts = all.filter((p) => (!cfg.filter || cfg.filter.test(p.path)) && !cfg.drop?.test(keyOf(p)) && p.mat.color[3] > 0.01 && p.idx.length);
  parts.forEach(ensureNormals);
  if (cfg.crop) parts = cropScan(parts, cfg);
  if (cfg.yaw) transformParts(parts, rotY(cfg.yaw));
  // normalise: real length, centred in x / z, lowest point y = 0
  let b = bounds(parts);
  const s = cfg.width ? cfg.width / (b.max[0] - b.min[0]) : cfg.length / (b.max[2] - b.min[2]);
  scaleTranslate(parts, s, -(b.min[0] + b.max[0]) / 2, -b.min[1], -(b.min[2] + b.max[2]) / 2);

  // two-wheelers scanned on their side stand: stand them up (top band centred over the tyre contact band)
  if (cfg.type === 'bike' || cfg.type === 'scooter') {
    const H0 = bounds(parts).max[1];
    const band = (lo, hi) => { let sx = 0, sy = 0, n = 0; for (const p of parts) eachVertex(p, (i) => { const y = p.pos[i + 1]; if (y >= lo && y <= hi) { sx += p.pos[i]; sy += y; n++; } }); return [sx / n, sy / n]; };
    const [xl, yl] = band(0, 0.15 * H0), [xh, yh] = band(0.55 * H0, 0.85 * H0);
    const th = Math.atan2(xh - xl, yh - yl), c = Math.cos(th), sn = Math.sin(th);
    transformParts(parts, [c, -sn, 0, sn, c, 0, 0, 0, 1]);
    b = bounds(parts);
    scaleTranslate(parts, 1, -(b.min[0] + b.max[0]) / 2, -b.min[1], 0);
  }
  // roles
  const roleOf = (p) => {
    const k = keyOf(p);
    if (cfg.plates?.test(k)) return 'plate';
    if (cfg.paint?.test(k)) return 'paint';
    if (cfg.turn?.test(k)) return 'turn';
    if (cfg.tail?.test(k)) return 'tail';
    if (cfg.head?.test(k)) return 'head';
    if (cfg.glass?.test(k) || (p.mat.alpha === 'BLEND' && p.mat.color[3] < 0.95)) return 'glass';
    return 'fixed';
  };
  // wheels
  let wheels;
  let body;
  const single = cfg.type === 'bike' || cfg.type === 'scooter';
  if (cfg.wheels || cfg.wheelComp) {
    let wp;
    if (cfg.wheels) {
      wp = parts.filter((p) => cfg.wheels.test(keyOf(p)));
      body = parts.filter((p) => !cfg.wheels.test(keyOf(p)));
    } else [wp, body] = wheelComponents(parts);
    wheels = groupWheels(wp, single);
    // spare wheels (on the tailgate / under the floor) are body
    const low = Math.min(...wheels.map((w) => w.y - w.r));
    for (const w of wheels.filter((q) => q.y - q.r > low + 0.12)) body.push(...w.parts);
    wheels = wheels.filter((q) => q.y - q.r <= low + 0.12);
  } else {
    const hubs = findHubs(parts, cfg.wheelCut, cfg.wheelR);
    const inHub = (p, t) => hubs.findIndex((h) => [0, 1, 2].every((k) => {
      const i = p.idx[t + k] * 3;
      return Math.abs(p.pos[i] - h.x) < h.w / 2 + 0.015 && Math.hypot(p.pos[i + 1] - h.y, p.pos[i + 2] - h.z) < h.r * 1.03;
    }));
    wheels = hubs.map((h) => ({ ...h, parts: [] }));
    body = [];
    for (const p of parts) {
      const which = new Int32Array(p.idx.length / 3);
      for (let t = 0; t < p.idx.length; t += 3) which[t / 3] = inHub(p, t);
      hubs.forEach((_, k) => { const sp = subPart(p, (t) => which[t / 3] === k); if (sp.idx.length) wheels[k].parts.push(sp); });
      const rest = subPart(p, (t) => which[t / 3] < 0);
      if (rest.idx.length) body.push(rest);
    }
  }
  for (const w of wheels) if (!w.parts.length) throw new Error(`${cfg.id}: empty wheel ${JSON.stringify({ ...w, parts: 0 })}`);
  if (wheels.length < (single ? 2 : 3)) throw new Error(`${cfg.id}: found ${wheels.length} wheels`);
  // tyres on the ground
  const ground = Math.min(...wheels.map((w) => w.y - w.r));
  for (const p of [...body, ...wheels.flatMap((w) => w.parts)]) eachVertex(p, (i) => { p.pos[i + 1] -= ground; });
  wheels.forEach((w) => { w.y -= ground; });
  b = bounds([...body, ...wheels.flatMap((w) => w.parts)]);
  const zFront = Math.min(...wheels.map((w) => w.z)), zRear = Math.max(...wheels.map((w) => w.z));
  wheels.forEach((w) => { w.front = w.z - zFront < 0.3; });
  // template wheel: the front right one (front one for two-wheelers), hub moved to the origin
  const tw = wheels.filter((w) => w.front).sort((a, c) => c.x - a.x)[0];

  // textures: atlas for in-range uvs, mean colour for tiled ones
  const used = [...body, ...wheels.flatMap((w) => w.parts)];
  for (const p of used) {
    p.role = roleOf(p);
    p.useTex = !!p.mat.tex && p.role !== 'plate' && !(p.role === 'paint' && cfg.paintFlat) && uvInRange(p);
  }
  if (cfg.crop) for (const p of used) bakeTexture(p, textures, HUES[cfg.paintHue], cfg.paintRef);
  if (cfg.paintZones) for (const p of body) paintZones(p, textures, cfg.paintZones, cfg.paintRef);
  if (cfg.zones) for (const p of body) if (p.role === 'paint' || p.role === 'fixed') colourZones(p, keyOf(p), cfg.zones);
  const atlas = buildAtlas(used, textures);
  const white = atlas.rects.get('__white');
  const colourOf = (p) => {
    const c = p.mat.color.slice(0, 3);
    if (p.role === 'plate') return cfg.type === 'auto' || cfg.type === 'truck' || cfg.type === 'bus' ? PLATE_YELLOW : PLATE;
    if (p.role === 'paint') return [1, 1, 1];
    if (p.baked) return c;
    if (p.mat.tex && !p.useTex) { const m = meanColour(textures.get(p.mat.tex).decode()); return [c[0] * m[0], c[1] * m[1], c[2] * m[2]]; }
    return c;
  };
  const kindOf = (p) => (p.role === 'plate' ? KIND.fixed : KIND[p.role]);
  const rectOf = (p) => (p.useTex ? atlas.rects.get(p.mat.tex) : white);

  const near = new Accum(), far = new Accum(), wheel = new Accum();
  for (const p of body) { near.add(p, kindOf(p), colourOf(p), rectOf(p)); far.add(p, kindOf(p), colourOf(p), rectOf(p)); }
  for (const lp of lampQuads(cfg.lamps ?? [], body)) { near.add(lp, KIND[lp.kind], LAMP_COLOUR[lp.kind], white); far.add(lp, KIND[lp.kind], LAMP_COLOUR[lp.kind], white); }
  for (const p of tw.parts) wheel.add(p, kindOf(p) === KIND.paint ? KIND.fixed : kindOf(p), colourOf(p), rectOf(p), [-tw.x, -tw.y, -tw.z]);

  const [nT, fT, wT] = cfg.budget ?? BUDGET[cfg.type];
  const scan = !!cfg.crop || !!cfg.permissive;
  const nearM = simplify(near.arrays(), nT, false, scan);
  const wheelM = simplify(wheel.arrays(), wT, false, scan);
  // models whose tyres are coloured like the rims: the outer ring of the wheel takes the tyre colour
  if (cfg.tyre) for (let v = 0; v < wheelM.col.length / 3; v++) if (Math.hypot(wheelM.pos[v * 3 + 1], wheelM.pos[v * 3 + 2]) > 0.58 * tw.r) wheelM.col.set(cfg.tyre, v * 3);
  // far: pruned body plus a coarse copy of the template wheel at each hub
  const coarse = coarseWheel(tw.r, tw.w, white);
  const farM = joinMeshes(simplify(far.arrays(), fT - wheels.length * coarse.idx.length / 3, true, scan), wheels.map((w) => ({ m: coarse, off: [w.x, w.y, w.z], flip: w.x < 0 })));

  // seat, door
  const W = b.max[0] - b.min[0], H = b.max[1] - b.min[1], L = b.max[2] - b.min[2];
  const wb = zRear - zFront;
  const track = Math.max(...wheels.map((w) => Math.abs(w.x))) * 2;
  let seat;
  if (cfg.type === 'bike' || cfg.type === 'scooter') seat = [0, (cfg.type === 'bike' ? 0.7 : 0.64) * H, zFront + 0.66 * wb];
  else if (cfg.type === 'auto') seat = [0, 0.6, zFront + 0.95];
  else if (cfg.type === 'bus') seat = [W * 0.3, 1.35, b.min[2] + 1.05];
  else if (cfg.type === 'truck') seat = [W * 0.24, 0.95, zFront + 0.15];
  else seat = [W * 0.22, Math.max(0.42, 0.27 * H), zFront + Math.min(1.2, 0.46 * wb)];
  if (cfg.seat) seat = cfg.seat;
  const door = cfg.type === 'bike' || cfg.type === 'scooter' ? [0.6, 0, seat[2] - 0.1] : cfg.type === 'auto' ? [W / 2 + 0.3, 0, seat[2]] : [W / 2 + 0.35, 0, seat[2] - 0.3];

  const jpg = encodeJPEG(atlas.img, 82);
  const file = path.join(OUT, `${cfg.id}.glb`);
  await writeGLB(file, jpg, { body: nearM, body_far: farM, wheel: wheelM }, wheels);
  const src = JSON.parse(fs.readFileSync(path.join(SRC, cfg.src, 'source.json'), 'utf8'));
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const entry = {
    id: cfg.id, type: cfg.type, file: `${cfg.id}.glb`, bytes: fs.statSync(file).size,
    length: r3(L), width: r3(W), height: r3(H), wheelbase: r3(wb), track: r3(track),
    wheels: wheels.map((w) => ({ x: r3(w.x), y: r3(w.y), z: r3(w.z), r: r3(w.r), w: r3(w.w), front: w.front })),
    seat: seat.map(r3), door: door.map(r3),
    paint: cfg.paint ? [...new Set(body.filter((p) => p.role === 'paint').map((p) => p.mat.name))] : [],
    colours: cfg.paint || cfg.paintHue || cfg.paintZones ? cfg.colours : null,
    ...(cfg.twoSided ? { twoSided: true } : {}),
    tris: { near: nearM.idx.length / 3, far: farM.idx.length / 3, wheel: wheelM.idx.length / 3 },
    sourceTris: all.filter((p) => !cfg.filter || cfg.filter.test(p.path)).reduce((n, p) => n + p.idx.length / 3, 0),
    credit: { title: src.name, author: src.author, authorUrl: src.authorUrl, url: src.url, licence: 'CC BY 4.0' },
  };
  if (PREVIEW) writePreview(path.join(PREVIEW, `${cfg.id}.png`), nearM, farM, wheelM, entry, atlas.img);
  return entry;
}

/** Contact sheet: near model with wheels and a stand-in driver, from four sides, plus the far model. */
function writePreview(file, nearM, farM, wheelM, e, atlasImg) {
  const tex = atlasImg;
  // paint shown in red when PREVIEW_PAINT is set (to check which parts take the per-car colour)
  const col = nearM.col.slice();
  if (process.env.PREVIEW_PAINT) for (let v = 0; v < nearM.kind.length; v++) if (nearM.kind[v] === KIND.paint) { col[v * 3] *= 0.85; col[v * 3 + 1] *= 0.1; col[v * 3 + 2] *= 0.1; }
  const meshes = [{ ...nearM, col, tex }];
  for (const w of e.wheels) {
    const pos = wheelM.pos.slice();
    for (let i = 0; i < pos.length; i += 3) { if (w.x < 0) { pos[i] = -pos[i]; pos[i + 2] = -pos[i + 2]; } pos[i] += w.x; pos[i + 1] += w.y; pos[i + 2] += w.z; }
    meshes.push({ ...wheelM, pos, tex });
  }
  // driver stand-in: hip box, torso, head
  const box = (cx, cy, cz, sx, sy, sz, rgb) => {
    const pos = [], col = [], idx = [];
    for (const [x, y, z] of [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]) { pos.push(cx + (x * sx) / 2, cy + (y * sy) / 2, cz + (z * sz) / 2); col.push(...rgb); }
    for (const f of [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [0, 3, 7, 4], [1, 2, 6, 5]]) idx.push(f[0], f[1], f[2], f[0], f[2], f[3]);
    return { pos: Float32Array.from(pos), col: Float32Array.from(col), idx: Uint32Array.from(idx) };
  };
  const [sx, sy, sz] = e.seat;
  meshes.push(box(sx, sy + 0.28, sz + 0.02, 0.36, 0.55, 0.22, [0.9, 0.2, 0.9]), box(sx, sy + 0.7, sz - 0.02, 0.2, 0.24, 0.22, [0.9, 0.6, 0.4]));
  meshes.push(box(e.door[0], 0.9, e.door[2], 0.1, 1.8, 0.1, [0.1, 0.9, 0.2]));
  const sheet = canvas(1280, 1200);
  ['side', 'front34', 'rear34', 'top'].forEach((v, i) => blit(sheet, rasterise(meshes, v, 640, 400), (i % 2) * 640, Math.floor(i / 2) * 400));
  blit(sheet, rasterise([{ ...farM, tex }], 'front34', 640, 400), 0, 800);
  blit(sheet, rasterise([{ ...nearM, tex }], 'left', 640, 400), 640, 800);
  fs.writeFileSync(file, encodePNG(sheet));
}

// ---------------------------------------------------------------- main

async function main() {
  await MeshoptSimplifier.ready;
  await MeshoptEncoder.ready;
  fs.mkdirSync(OUT, { recursive: true });
  if (PREVIEW) fs.mkdirSync(PREVIEW, { recursive: true });
  const manPath = path.join(OUT, 'manifest.json');
  const old = fs.existsSync(manPath) ? JSON.parse(fs.readFileSync(manPath, 'utf8')).vehicles : [];
  const entries = [];
  for (const cfg of VEHICLES) {
    if (ONLY && !ONLY.has(cfg.id)) { const o = old.find((e) => e.id === cfg.id); if (o) entries.push(o); continue; }
    const t0 = Date.now();
    const e = await buildVehicle(cfg);
    entries.push(e);
    console.log(`${cfg.id.padEnd(16)} ${cfg.type.padEnd(7)} ${e.length.toFixed(2)} x ${e.width.toFixed(2)} x ${e.height.toFixed(2)} m  wheels ${e.wheels.length}  tris ${e.sourceTris} -> ${e.tris.near} / ${e.tris.far} / wheel ${e.tris.wheel}  ${(e.bytes / 1024).toFixed(0)} KB  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  }
  const manifest = { kinds: KIND, vehicles: entries };
  fs.writeFileSync(manPath, JSON.stringify(manifest, null, 1));
  const ts = `// Generated by tools/vehicles/build.mjs from data/generated/vehicles/manifest.json. Do not edit.\n` +
    `// Vehicle-local metres: +X right, +Y up, -Z forward, origin on the ground at the centre of the body.\n` +
    `export interface VehicleWheel { x: number; y: number; z: number; r: number; w: number; front: boolean }\n` +
    `export interface VehicleCatalogEntry {\n  id: string; type: string; file: string; bytes: number;\n  length: number; width: number; height: number; wheelbase: number; track: number;\n` +
    `  wheels: VehicleWheel[]; seat: [number, number, number]; door: [number, number, number];\n  paint: string[]; colours: [number, number, number][] | null;\n` +
    `  tris: { near: number; far: number; wheel: number }; sourceTris: number; twoSided?: boolean;\n  credit: { title: string; author: string; authorUrl: string; url: string; licence: string };\n}\n` +
    `export const VEHICLE_CATALOG: VehicleCatalogEntry[] = ${JSON.stringify(entries)};\n`;
  fs.writeFileSync(CATALOG, ts);
  const total = entries.reduce((s, e) => s + e.bytes, 0);
  console.log(`${entries.length} vehicles, ${(total / 1024 / 1024).toFixed(1)} MB`);
}

main().catch((e) => { console.error(e); process.exit(1); });
