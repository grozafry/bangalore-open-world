// Offline tree pipeline: downloaded CC-BY Sketchfab trees and bushes -> game-ready instanced models.
//
//   node tools/trees/build.mjs [srcDir] [--preview dir]
//
// srcDir holds <src>/model.glb + source.json per downloaded model (default: the session scratchpad download folder).
// Per source in config.mjs this script:
//   - bakes the node tree to world space, puts the trunk base on the origin (y = 0 ground) and scales each variant to its
//     real height (the rain tree is reshaped: short trunk, wide flat canopy);
//   - packs every leaf / card texture into one atlas (alpha kept; every source cutoff mapped to 0.5, colour bled into
//     the cut-away texels so mip-maps do not fringe); tiled bark keeps its own texture;
//   - reduces each variant to a near model (bark + leaves) and a far model (one mesh, bark in its mean colour):
//     surfaces are simplified (meshoptimizer), leaf cards are thinned and the kept cards enlarged;
//   - bends leaf normals toward the canopy outside (soft, volume-like shading) and darkens the canopy inside;
//   - measures the trunk radius at 0.3-1.2 m (the game's trunk colliders use it);
//   - writes data/generated/trees/<file>.glb (meshes "<id>", "<id>_bark", "<id>_far"; meshopt-compressed),
//     data/generated/trees/manifest.json and src/world/tree-catalog.ts (the same data, typed, for the game).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { loadParts } from '../vehicles/source.mjs';
import { buildAtlas, components, ensureNormals, triArea } from '../vehicles/mesh.mjs';
import { blit, canvas, decodeImage, encodeJPEG, encodePNG, meanColour, rasterise, resize } from '../vehicles/image.mjs';
import { TREES } from './config.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const OUT = path.join(REPO, 'data/generated/trees');
const CATALOG = path.join(REPO, 'src/world/tree-catalog.ts');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const PREVIEW = opt('--preview');
const SRC = path.resolve(args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) ?? '/private/tmp/claude-501/s/812337031481/scratchpad/trees');
const BARK_MAX = 512;

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const hash = (n) => { let h = (n * 2654435761) >>> 0; h ^= h >>> 15; h = Math.imul(h, 2246822519) >>> 0; h ^= h >>> 13; return (h >>> 0) / 4294967296; };

// ---------------------------------------------------------------- parts

const copyPart = (p) => ({ ...p, pos: p.pos.slice(), nrm: p.nrm.slice(), uv: p.uv?.slice(), vcol: p.vcol?.slice() });

function bounds(parts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) for (let k = 0; k < 3; k++) {
    const v = p.pos[i + k];
    if (v < min[k]) min[k] = v;
    if (v > max[k]) max[k] = v;
  }
  return { min, max };
}

/** The image repeated su times across and sv times down (rows run top to bottom; glTF v grows downward). */
function repeatImage(img, su, sv) {
  const out = canvas(img.w * su, img.h * sv);
  for (let a = 0; a < su; a++) for (let b = 0; b < sv; b++) blit(out, img, a * img.w, b * img.h);
  return out;
}

/**
 * Texture use of a part: 'atlas' when every triangle's uvs lie in one unit tile (tiles other than 0..1 are shifted
 * onto it; vertices are split where neighbouring triangles sit on different tiles), else 'tiled' (repeating bark).
 */
function uvMode(p, textures) {
  if (!p.uv || !p.mat.tex) return 'plain';
  const n = p.idx.length / 3;
  let straddle = 0, moved = 0;
  const cell = new Int32Array(n * 2);
  for (let t = 0; t < n; t++) {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let k = 0; k < 3; k++) { const i = p.idx[t * 3 + k] * 2; u0 = Math.min(u0, p.uv[i]); u1 = Math.max(u1, p.uv[i]); v0 = Math.min(v0, p.uv[i + 1]); v1 = Math.max(v1, p.uv[i + 1]); }
    const cu = Math.floor(u0 + 0.01), cv = Math.floor(v0 + 0.01);
    if (u1 > cu + 1.02 || v1 > cv + 1.02) straddle++;
    cell[t * 2] = cu; cell[t * 2 + 1] = cv;
    if (cu || cv) moved++;
  }
  if (straddle > n * 0.03) {
    // a texture repeated once or twice across the part (palm fronds: twice along the frond) becomes one image holding
    // the repeats, so the part can still go into the atlas
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let t = 0; t < p.idx.length; t++) { const i = p.idx[t] * 2; u0 = Math.min(u0, p.uv[i]); u1 = Math.max(u1, p.uv[i]); v0 = Math.min(v0, p.uv[i + 1]); v1 = Math.max(v1, p.uv[i + 1]); }
    const fu = Math.floor(u0 + 0.01), fv = Math.floor(v0 + 0.01), su = Math.ceil(u1 - 0.01) - fu, sv = Math.ceil(v1 - 0.01) - fv;
    if (su * sv > 2 || !textures) return 'tiled';
    const key = `${p.mat.tex}_r${fu}_${fv}_${su}_${sv}`;
    if (!textures.has(key)) {
      const base = textures.get(p.mat.tex);
      let img;
      textures.set(key, { decode: () => (img ??= repeatImage(base.decode(), su, sv)) });
    }
    for (let i = 0; i < p.uv.length; i += 2) { p.uv[i] = (p.uv[i] - fu) / su; p.uv[i + 1] = (p.uv[i + 1] - fv) / sv; }
    p.mat = { ...p.mat, tex: key };
    return 'atlas';
  }
  if (moved) {
    // un-share vertices, shift each triangle's uvs onto tile 0
    const nv = n * 3, pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), vcol = p.vcol ? new Float32Array(nv * 3) : undefined;
    for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) {
      const s = p.idx[t * 3 + k], d = t * 3 + k;
      pos.set(p.pos.subarray(s * 3, s * 3 + 3), d * 3); nrm.set(p.nrm.subarray(s * 3, s * 3 + 3), d * 3);
      if (vcol) vcol.set(p.vcol.subarray(s * 3, s * 3 + 3), d * 3);
      uv[d * 2] = p.uv[s * 2] - cell[t * 2]; uv[d * 2 + 1] = p.uv[s * 2 + 1] - cell[t * 2 + 1];
    }
    Object.assign(p, { pos, nrm, uv, vcol, idx: Uint32Array.from({ length: nv }, (_, i) => i) });
  }
  return 'atlas';
}

/** Trunk base: centre of the lowest wood band; lowest point. */
function trunkBase(parts) {
  const b = bounds(parts), H = b.max[1] - b.min[1];
  let sx = 0, sz = 0, n = 0;
  for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) if (p.pos[i + 1] < b.min[1] + H * 0.04) { sx += p.pos[i]; sz += p.pos[i + 2]; n++; }
  return [sx / n, b.min[1], sz / n];
}

/** Trunk radius in the band y0..y1 (default 0.3-1.2 m): 70th percentile distance from the band's centre (roots ignored). */
function trunkRadius(parts, y0 = 0.3, y1 = 1.2) {
  const pts = [];
  for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) { const y = p.pos[i + 1]; if (y > y0 && y < y1) pts.push([p.pos[i], p.pos[i + 2]]); }
  const lim = (y1 - y0) * 2.2;
  const near = pts.filter((q) => Math.hypot(q[0], q[1]) < lim);
  let cx = 0, cz = 0;
  for (const q of near) { cx += q[0]; cz += q[1]; }
  cx /= near.length || 1; cz /= near.length || 1;
  const d = near.map((q) => Math.hypot(q[0] - cx, q[1] - cz)).sort((a, b) => a - b);
  return d.length ? d[Math.floor(d.length * 0.7)] : 0.2;
}

/**
 * Moves the trunk base to the origin and scales to the variant's height. Rain tree (warp): the scan is a tall tree, so
 * its trunk (to the first fork, ~38 % of its height) becomes a short thick trunk and its crown is used three times,
 * tilted outward round the trunk top like a rain tree's splaying limbs. Returns the crown copies (rotation, offset) for
 * the warp, after which crown parts carry p.crown and sit with the fork at the origin.
 */
function place(parts, v) {
  const [bx, by, bz] = trunkBase(parts);
  for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) { p.pos[i] -= bx; p.pos[i + 1] -= by; p.pos[i + 2] -= bz; }
  const H0 = bounds(parts).max[1];
  if (!v.warp) {
    const s = v.height ? v.height / H0 : 1;
    for (const p of parts) for (let i = 0; i < p.pos.length; i++) p.pos[i] *= s;
    return undefined;
  }
  const w = v.warp, yb = H0 * 0.38, sc = w.crownScale;
  const r0 = trunkRadius(parts, (0.3 * yb) / w.trunkH, (1.2 * yb) / w.trunkH);
  const split = [];
  for (const p of parts) {
    const cy = (t) => (p.pos[p.idx[t] * 3 + 1] + p.pos[p.idx[t + 1] * 3 + 1] + p.pos[p.idx[t + 2] * 3 + 1]) / 3;
    const trunk = { ...copyPart(p), idx: subIdx(p, (t) => cy(t) < yb) };
    const crown = { ...copyPart(p), idx: subIdx(p, (t) => cy(t) >= yb), crown: true };
    // trunk: thick and short, widening into the crown scale at the fork
    for (let i = 0; i < trunk.pos.length; i += 3) {
      const y = trunk.pos[i + 1], f = (w.trunkR / r0) * (1 - smooth(0.55 * yb, yb, y)) + sc * smooth(0.55 * yb, yb, y);
      trunk.pos[i] *= f; trunk.pos[i + 2] *= f; trunk.pos[i + 1] = (y / yb) * w.trunkH;
      const nx = trunk.nrm[i] / f, ny = trunk.nrm[i + 1] / (w.trunkH / yb), nz = trunk.nrm[i + 2] / f, l = Math.hypot(nx, ny, nz) || 1;
      trunk.nrm[i] = nx / l; trunk.nrm[i + 1] = ny / l; trunk.nrm[i + 2] = nz / l;
    }
    for (let i = 0; i < crown.pos.length; i += 3) { crown.pos[i] *= sc; crown.pos[i + 1] = (crown.pos[i + 1] - yb) * sc; crown.pos[i + 2] *= sc; }
    if (trunk.idx.length) split.push(trunk);
    if (crown.idx.length) split.push(crown);
  }
  parts.length = 0;
  parts.push(...split);
  // three copies: spun about their own axis, tilted outward, spread round the trunk top
  return [0, 1, 2].map((k) => {
    const a = (k / 3) * Math.PI * 2 + 0.3, b = k * 2.1 + 0.7, th = w.tilt;
    const Ry = (q) => [Math.cos(q), 0, Math.sin(q), 0, 1, 0, -Math.sin(q), 0, Math.cos(q)];
    const Rx = (q) => [1, 0, 0, 0, Math.cos(q), -Math.sin(q), 0, Math.sin(q), Math.cos(q)];
    const mul = (A, B) => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]));
    return { R: mul(Ry(a), mul(Rx(th), Ry(b))), T: [Math.sin(a) * w.spread, w.trunkH, Math.cos(a) * w.spread] };
  });
}

/** Triangle indices of p for which keep(t) holds (t = index into idx of the triangle's first corner). */
function subIdx(p, keep) {
  const out = [];
  for (let t = 0; t < p.idx.length; t += 3) if (keep(t)) out.push(p.idx[t], p.idx[t + 1], p.idx[t + 2]);
  return Uint32Array.from(out);
}

/** Crown parts placed at each copy (rotation R row-major, offset T), cut off below clear (m); other parts unchanged. */
function expand(parts, copies, clear = 0) {
  if (!copies) return parts;
  return parts.flatMap((p) => (!p.crown ? [p] : copies.map(({ R, T }) => {
    const q = copyPart(p);
    for (let i = 0; i < q.pos.length; i += 3) for (const [a, add] of [[q.pos, T], [q.nrm, [0, 0, 0]]]) {
      const x = a[i], y = a[i + 1], z = a[i + 2];
      a[i] = R[0] * x + R[1] * y + R[2] * z + add[0]; a[i + 1] = R[3] * x + R[4] * y + R[5] * z + add[1]; a[i + 2] = R[6] * x + R[7] * y + R[8] * z + add[2];
    }
    q.idx = subIdx(q, (t) => q.pos[q.idx[t] * 3 + 1] + q.pos[q.idx[t + 1] * 3 + 1] + q.pos[q.idx[t + 2] * 3 + 1] > clear * 3);
    return q;
  })));
}

/**
 * Leaf shading: normals bent toward the outside of the canopy ellipsoid (weight w(y)), colour darkened toward the
 * canopy inside. Applies to card parts, and to scanned trees above the trunk.
 */
function canopyShade(parts, crown, weight) {
  const { c, r } = crown;
  for (const p of parts) {
    const vc = p.vcol ?? new Float32Array(p.pos.length).fill(1);
    for (let i = 0; i < p.pos.length; i += 3) {
      const w = weight(p, p.pos[i + 1]);
      if (w <= 0) continue;
      const dx = (p.pos[i] - c[0]) / r[0], dy = (p.pos[i + 1] - c[1]) / r[1], dz = (p.pos[i + 2] - c[2]) / r[2];
      const rho = Math.hypot(dx, dy, dz);
      let nx = dx / r[0], ny = dy / r[1] + 0.25 / r[1], nz = dz / r[2];
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx = p.nrm[i] * (1 - w) + (nx / nl) * w; ny = p.nrm[i + 1] * (1 - w) + (ny / nl) * w; nz = p.nrm[i + 2] * (1 - w) + (nz / nl) * w;
      const l = Math.hypot(nx, ny, nz) || 1;
      p.nrm[i] = nx / l; p.nrm[i + 1] = ny / l; p.nrm[i + 2] = nz / l;
      const ao = 1 - w * (1 - (0.62 + 0.38 * Math.min(1, rho)));
      vc[i] *= ao; vc[i + 1] *= ao; vc[i + 2] *= ao;
    }
    p.vcol = vc;
  }
}

/** Crown ellipsoid: box of the vertices above the trunk (yMin). */
function crownOf(parts, yMin) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) {
    if (p.pos[i + 1] < yMin) continue;
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p.pos[i + k]); max[k] = Math.max(max[k], p.pos[i + k]); }
  }
  const R = Math.max(max[0] - min[0], max[2] - min[2]) / 2;
  return { c: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2], r: [R, Math.max(0.3, (max[1] - min[1]) / 2), R] };
}

// ---------------------------------------------------------------- reduction

/** Simplifies a part to ~target triangles (meshoptimizer; uvs stay valid: only original vertices are kept). */
function simplifyPart(p, target, far) {
  const tgt = Math.max(1, Math.floor(target));
  if (p.idx.length / 3 <= tgt) return p;
  let res = p.idx;
  for (const err of far ? [0.01, 0.03, 0.08, 0.2] : [0.004, 0.01, 0.03, 0.08]) {
    [res] = MeshoptSimplifier.simplify(p.idx, p.pos, 3, tgt * 3, err, []);
    if (res.length / 3 <= tgt * 1.15) break;
  }
  if (res.length / 3 > tgt * 1.3) [res] = MeshoptSimplifier.simplifySloppy(res, p.pos, 3, null, tgt * 3, 0.5);
  return { ...p, idx: Uint32Array.from(res) };
}

/** Thins a card part to ~target triangles: keeps whole cards (connected pieces) and enlarges them (grows) about their centre. */
function thinCards(p, target, seed, grows = true) {
  const tris = p.idx.length / 3;
  if (tris <= target) return p;
  const keep = target / tris;
  const comp = components(p);
  const ids = [...new Set(comp)];
  const kept = new Set(ids.filter((id, k) => hash(seed * 7919 + k) < keep));
  const grow = grows ? Math.min(2.4, 1 / Math.sqrt(keep)) : 1;
  const out = copyPart(p);
  const centre = new Map();
  for (let t = 0; t < tris; t++) {
    if (!kept.has(comp[t])) continue;
    const c = centre.get(comp[t]) ?? [0, 0, 0, 0];
    for (let k = 0; k < 3; k++) { const i = p.idx[t * 3 + k] * 3; c[0] += p.pos[i]; c[1] += p.pos[i + 1]; c[2] += p.pos[i + 2]; c[3]++; }
    centre.set(comp[t], c);
  }
  const done = new Uint8Array(p.pos.length / 3), idx = [];
  for (let t = 0; t < tris; t++) {
    const c = centre.get(comp[t]);
    if (!c) continue;
    for (let k = 0; k < 3; k++) {
      const v = p.idx[t * 3 + k];
      idx.push(v);
      if (done[v]) continue;
      done[v] = 1;
      for (let a = 0; a < 3; a++) out.pos[v * 3 + a] = c[a] / c[3] + (p.pos[v * 3 + a] - c[a] / c[3]) * grow;
    }
  }
  out.idx = Uint32Array.from(idx);
  return out;
}

/** Reduces a set of parts to ~budget triangles: cards thinned, surfaces simplified (each in proportion to its size). */
function reduce(parts, budget, cards, far, leaves = cards) {
  const isCard = (p) => !!cards?.test(p.path);
  const cardT = parts.filter(isCard).reduce((s, p) => s + p.idx.length / 3, 0);
  const surfT = parts.filter((p) => !isCard(p)).reduce((s, p) => s + p.idx.length / 3, 0);
  if (cardT + surfT <= budget) return parts;
  // surfaces (bark) keep at most 40 % (far: 15 %) of the budget when there are cards
  const surfB = cardT ? Math.min(surfT, budget * (far ? 0.15 : 0.4)) : budget;
  const cardB = budget - Math.min(surfT, surfB);
  return parts.map((p, k) => {
    const n = p.idx.length / 3;
    return isCard(p) ? thinCards(p, (n / cardT) * cardB, k + (far ? 101 : 1), !!leaves?.test(p.path)) : simplifyPart(p, (n / surfT) * surfB, far);
  });
}

// ---------------------------------------------------------------- assembly

/** Merges parts into one mesh: uv mapped into the atlas rect (or kept for the tiled bark texture), colour per vertex. */
function assemble(parts, rectOf, colourOf) {
  const pos = [], nrm = [], uv = [], col = [], idx = [];
  for (const p of parts) {
    const rect = rectOf(p), colour = colourOf(p);
    // only the vertices the triangles use
    const remap = new Int32Array(p.pos.length / 3).fill(-1);
    for (let t = 0; t < p.idx.length; t++) {
      const v = p.idx[t];
      if (remap[v] < 0) {
        remap[v] = pos.length / 3;
        pos.push(p.pos[v * 3], p.pos[v * 3 + 1], p.pos[v * 3 + 2]);
        nrm.push(p.nrm[v * 3], p.nrm[v * 3 + 1], p.nrm[v * 3 + 2]);
        const u = p.uv ? p.uv[v * 2] : 0, w = p.uv ? p.uv[v * 2 + 1] : 0;
        if (rect) uv.push(rect.u0 + Math.min(1, Math.max(0, u)) * rect.du, rect.v0 + Math.min(1, Math.max(0, w)) * rect.dv);
        else uv.push(u, w);
        const vc = p.vcol ? [p.vcol[v * 3], p.vcol[v * 3 + 1], p.vcol[v * 3 + 2]] : [1, 1, 1];
        col.push(Math.min(1, colour[0] * vc[0]), Math.min(1, colour[1] * vc[1]), Math.min(1, colour[2] * vc[2]));
      }
      idx.push(remap[v]);
    }
  }
  return { pos: Float32Array.from(pos), nrm: Float32Array.from(nrm), uv: Float32Array.from(uv), col: Float32Array.from(col), idx: Uint32Array.from(idx) };
}
const trisOf = (m) => m.idx.length / 3;

/** Every source alpha cutoff mapped to 0.5 (opaque textures: alpha 1). */
function remapAlpha(img, cut) {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) {
    if (cut === null) { d[i] = 255; continue; }
    const a = d[i] / 255;
    d[i] = Math.round(255 * (a < cut ? (a / cut) * 0.5 : 0.5 + ((a - cut) / (1 - cut)) * 0.5));
  }
}

/** Bleeds opaque colour into the cut-away texels (a few rings), so mip-maps and filtering do not show dark fringes. */
function bleed(img, rings = 8) {
  const { w, h, data } = img;
  let solid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) solid[i] = data[i * 4 + 3] >= 110 ? 1 : 0;
  for (let r = 0; r < rings; r++) {
    const next = solid.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (solid[i]) continue;
      let cr = 0, cg = 0, cb = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (!solid[j]) continue;
        cr += data[j * 4]; cg += data[j * 4 + 1]; cb += data[j * 4 + 2]; n++;
      }
      if (!n) continue;
      data[i * 4] = cr / n; data[i * 4 + 1] = cg / n; data[i * 4 + 2] = cb / n;
      next[i] = 1;
    }
    solid = next;
  }
}

// ---------------------------------------------------------------- export

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

async function writeGLB(file, atlasPng, barkJpg, meshes, barkName = 'bark') {
  const doc = new Document();
  const buf = doc.createBuffer();
  const leafTex = doc.createTexture('atlas').setImage(atlasPng).setMimeType('image/png');
  const leaf = doc.createMaterial('leaf').setBaseColorTexture(leafTex).setAlphaMode('MASK').setAlphaCutoff(0.5).setDoubleSided(true).setRoughnessFactor(0.9).setMetallicFactor(0);
  const bark = barkJpg ? doc.createMaterial(barkName).setBaseColorTexture(doc.createTexture('bark').setImage(barkJpg).setMimeType('image/jpeg')).setRoughnessFactor(0.95).setMetallicFactor(0) : undefined;
  const scene = doc.createScene('trees');
  const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  for (const [name, m] of Object.entries(meshes)) {
    const p = doc.createPrimitive().setMaterial(name.endsWith('_bark') ? bark : leaf)
      .setAttribute('POSITION', acc('VEC3', m.pos)).setAttribute('NORMAL', acc('VEC3', m.nrm)).setAttribute('TEXCOORD_0', acc('VEC2', m.uv))
      .setAttribute('COLOR_0', acc('VEC3', m.col))
      .setIndices(acc('SCALAR', m.pos.length / 3 > 65535 ? m.idx : Uint16Array.from(m.idx)));
    scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(p)));
  }
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  fs.writeFileSync(file, await io.writeBinary(doc));
}

// ---------------------------------------------------------------- one source

async function buildSource(cfg) {
  const { parts: all, textures } = await loadParts(path.join(SRC, cfg.src, 'model.glb'));
  const usable = all.filter((p) => !cfg.drop?.test(p.path) && p.idx.length && p.mat.color[3] > 0.01);
  usable.forEach(ensureNormals);
  // cut-out leaf textures on materials the source marked opaque
  for (const p of usable) if (cfg.mask?.test(p.path)) p.mat = { ...p.mat, alpha: 'MASK', cutoff: 0.5 };
  const variants = [];
  for (const v of cfg.variants) {
    const near = usable.filter((p) => !v.filter || v.filter.test(p.path)).map(copyPart);
    const farSrc = v.far ? usable.filter((p) => v.far.test(p.path)).map(copyPart) : undefined;
    const nb = trunkBase(near), H0 = bounds(near).max[1] - nb[1];
    const copies = place(near, v);
    if (farSrc) {
      // the far parts stand elsewhere in the source: their own trunk base in x / z, the near model's ground and scale
      const s = v.height ? v.height / H0 : 1, fb = trunkBase(farSrc);
      for (const p of farSrc) for (let i = 0; i < p.pos.length; i += 3) { p.pos[i] = (p.pos[i] - fb[0]) * s; p.pos[i + 1] = (p.pos[i + 1] - nb[1]) * s; p.pos[i + 2] = (p.pos[i + 2] - fb[2]) * s; }
    }
    variants.push({ v, near, farSrc, copies });
  }
  // texture use per part, alpha cut-offs
  const cutOf = (p) => (p.mat.alpha === 'OPAQUE' ? null : cfg.cutoff ?? (p.mat.alpha === 'BLEND' ? 0.5 : p.mat.cutoff));
  const allParts = variants.flatMap((x) => [...x.near, ...(x.farSrc ?? [])]);
  for (const p of allParts) {
    p.mode = uvMode(p, textures);
    if (p.mode === 'tiled' && cfg.barkTex === false) p.mode = 'mean';
  }
  if (cfg.barkPhoto) {
    const img = decodeImage(fs.readFileSync(path.join(SRC, cfg.src, cfg.barkPhoto.file)), 'image/jpeg');
    textures.set('__photo', { decode: () => img });
    for (const p of allParts) if (cfg.barkPhoto.parts.test(p.path)) Object.assign(p, { mode: 'tiled', mat: { ...p.mat, tex: '__photo', color: cfg.barkPhoto.tint } });
  }
  const remapped = new Set();
  // masked leaves drawn on black without an alpha channel: black is the cut-away
  const keyed = new Set();
  for (const p of allParts) if (cfg.mask?.test(p.path) && p.mat.tex && !keyed.has(p.mat.tex)) {
    keyed.add(p.mat.tex);
    const d = textures.get(p.mat.tex).decode().data;
    for (let i = 0; i < d.length; i += 4) d[i + 3] = Math.round(255 * Math.min(1, Math.max(0, (Math.max(d[i], d[i + 1], d[i + 2]) - 10) / 30)));
  }
  for (const p of allParts) if (p.mode === 'atlas' && !remapped.has(p.mat.tex)) { remapped.add(p.mat.tex); remapAlpha(textures.get(p.mat.tex).decode(), cutOf(p)); }
  for (const p of allParts) p.useTex = p.mode === 'atlas';
  // one texture and nothing in a flat colour (the scanned tree): the texture is the atlas
  const keys = [...new Set(allParts.filter((p) => p.useTex).map((p) => p.mat.tex))];
  const single = keys.length === 1 && allParts.every((p) => p.useTex);
  // atlas items are at most half the atlas on their longer side (long strips would otherwise shrink every item)
  if (!single) for (const k of keys) {
    const t = textures.get(k), img = t.decode(), s = Math.min(1, (cfg.atlas / 2 - 12) / Math.max(img.w, img.h));
    if (s < 1) { const small = resize(img, Math.max(8, Math.round(img.w * s)), Math.round(img.h * s)); t.decode = () => small; }
  }
  const atlas = single
    ? { img: textures.get(keys[0]).decode(), rects: new Map([[keys[0], { u0: 0, v0: 0, du: 1, dv: 1 }]]) }
    : buildAtlas(allParts, textures, cfg.atlas, cfg.atlas);
  bleed(atlas.img);
  if (PREVIEW) fs.writeFileSync(path.join(PREVIEW, `${cfg.file}_atlas.png`), encodePNG(atlas.img, true));
  const white = atlas.rects.get('__white');
  // tiled bark: the biggest one keeps its texture (near model); any other is drawn in its mean colour
  const tiled = allParts.filter((p) => p.mode === 'tiled');
  const barkKey = tiled.length ? [...tiled.reduce((m, p) => m.set(p.mat.tex, (m.get(p.mat.tex) ?? 0) + triArea(p)), new Map())].sort((a, b) => b[1] - a[1])[0][0] : undefined;
  for (const p of tiled) if (p.mat.tex !== barkKey) p.mode = 'mean';
  let barkJpg;
  if (barkKey) {
    const img = textures.get(barkKey).decode();
    const s = Math.min(1, (cfg.barkPhoto ? 1024 : BARK_MAX) / Math.max(img.w, img.h));
    barkJpg = encodeJPEG(resize(img, Math.round(img.w * s), Math.round(img.h * s)), 82);
  }
  const mean = (p) => { const c = p.mat.color, m = p.mat.tex ? meanColour(textures.get(p.mat.tex).decode()) : [1, 1, 1]; return [c[0] * m[0], c[1] * m[1], c[2] * m[2]]; };

  const meshes = {}, entries = [];
  for (const { v, near, farSrc, copies } of variants) {
    const scan = !v.cards && near.every((p) => p.mat.alpha !== 'OPAQUE');
    const trunkR = trunkRadius(near.filter((p) => !p.crown && (p.mat.alpha === 'OPAQUE' || scan)));
    const [nB, fB] = v.budget;
    // rain tree: the crown is drawn three times, so it gets a third of the budget left after the trunk
    const cut = (parts, budget, cards, far) => (copies
      ? [...reduce(parts.filter((p) => !p.crown), budget * 0.06, cards, far), ...reduce(parts.filter((p) => p.crown), (budget * 0.94) / copies.length, cards, far)]
      : reduce(parts, budget, cards, far, v.leaves));
    const nearR = expand(cut(near, nB, v.cards, false), copies, v.warp?.clear).map(copyPart);
    const farR = expand(farSrc ? cut(farSrc, fB, /./, true) : cut(near, fB, v.cards, true), copies, v.warp?.clear).map(copyPart);
    // leaf shading
    const H = bounds(nearR).max[1];
    const trunkH = v.warp ? v.warp.trunkH : H * 0.3;
    const crown = crownOf(nearR, trunkH);
    const cardPart = (p) => !!v.cards?.test(p.path) || p.mat.alpha !== 'OPAQUE';
    const weight = (p, y) => (scan ? 0.8 * smooth(trunkH * 0.8, trunkH * 1.4, y) : cardPart(p) ? 0.7 : 0);
    canopyShade(nearR, crown, weight);
    canopyShade(farR, crown, weight);
    const rect = (p) => (p.mode === 'atlas' ? atlas.rects.get(p.mat.tex) : white);
    const colour = (p) => (p.mode === 'atlas' ? p.mat.color : mean(p));
    const leafM = assemble(nearR.filter((p) => p.mode !== 'tiled'), rect, colour);
    const barkParts = nearR.filter((p) => p.mode === 'tiled');
    const barkM = barkParts.length ? assemble(barkParts, () => undefined, (p) => p.mat.color) : undefined;
    const farM = assemble(farR, rect, colour);
    meshes[v.id] = leafM;
    if (barkM) meshes[`${v.id}_bark`] = barkM;
    meshes[`${v.id}_far`] = farM;
    const fb = bounds([{ pos: leafM.pos }, ...(barkM ? [{ pos: barkM.pos }] : [])]);
    const r3 = (x) => Math.round(x * 1000) / 1000;
    entries.push({
      id: v.id, file: `${cfg.file}.glb`, bark: !!barkM,
      height: r3(fb.max[1]), radius: r3(Math.max(fb.max[0], -fb.min[0], fb.max[2], -fb.min[2])), trunkR: r3(trunkR),
      tris: { near: trisOf(leafM) + (barkM ? trisOf(barkM) : 0), far: trisOf(farM) },
      sourceTris: near.reduce((s, p) => s + p.idx.length / 3, 0),
    });
    if (PREVIEW) writePreview(path.join(PREVIEW, `${v.id}.png`), leafM, barkM, farM, atlas.img, barkKey ? textures.get(barkKey).decode() : undefined);
  }
  const file = path.join(OUT, `${cfg.file}.glb`);
  // 'bark_projected': the game maps the bark photo from model position, not uv
  await writeGLB(file, encodePNG(atlas.img, true), barkJpg, meshes, cfg.barkPhoto ? 'bark_projected' : 'bark');
  const src = JSON.parse(fs.readFileSync(path.join(SRC, cfg.src, 'source.json'), 'utf8'));
  return {
    file: { file: `${cfg.file}.glb`, bytes: fs.statSync(file).size, credit: { title: src.name, author: src.author, authorUrl: src.authorUrl, url: src.url, licence: 'CC BY 4.0' } },
    models: entries,
  };
}

/** Contact sheet: near model from the side and 3/4 above, top view, far model. */
function writePreview(file, leafM, barkM, farM, atlasImg, barkImg) {
  const near = [{ ...leafM, tex: atlasImg, alphaTest: 0.5 }, ...(barkM ? [{ ...barkM, tex: barkImg }] : [])];
  const sheet = canvas(1280, 800);
  blit(sheet, rasterise(near, 'side', 640, 400), 0, 0);
  blit(sheet, rasterise(near, 'front34', 640, 400), 640, 0);
  blit(sheet, rasterise(near, 'top', 640, 400), 0, 400);
  blit(sheet, rasterise([{ ...farM, tex: atlasImg, alphaTest: 0.5 }], 'side', 640, 400), 640, 400);
  fs.writeFileSync(file, encodePNG(sheet));
}

// ---------------------------------------------------------------- main

async function main() {
  await MeshoptSimplifier.ready;
  await MeshoptEncoder.ready;
  fs.mkdirSync(OUT, { recursive: true });
  if (PREVIEW) fs.mkdirSync(PREVIEW, { recursive: true });
  const files = [], models = [];
  for (const cfg of TREES) {
    const t0 = Date.now();
    const r = await buildSource(cfg);
    files.push(r.file);
    models.push(...r.models);
    for (const e of r.models) console.log(`${e.id.padEnd(13)} ${e.height.toFixed(1)} m tall, radius ${e.radius.toFixed(1)} m, trunk r ${e.trunkR.toFixed(2)} m  tris ${e.sourceTris} -> ${e.tris.near} / ${e.tris.far}`);
    console.log(`  ${r.file.file}  ${(r.file.bytes / 1024).toFixed(0)} KB  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  }
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ files, models }, null, 1));
  const ts = `// Generated by tools/trees/build.mjs from data/generated/trees/manifest.json. Do not edit.\n` +
    `// Model-local metres: +Y up, trunk base at the origin. Meshes in each file: "<id>" (near: leaves, and bark when\n// bark is false), "<id>_bark" (near: tiled bark, when bark is true), "<id>_far" (far: one mesh).\n` +
    `export interface TreeFile { file: string; bytes: number; credit: { title: string; author: string; authorUrl: string; url: string; licence: string } }\n` +
    `export interface TreeModel { id: string; file: string; bark: boolean; height: number; radius: number; trunkR: number; tris: { near: number; far: number }; sourceTris: number }\n` +
    `export const TREE_FILES: TreeFile[] = ${JSON.stringify(files)};\n` +
    `export const TREE_MODELS: TreeModel[] = ${JSON.stringify(models)};\n`;
  fs.writeFileSync(CATALOG, ts);
  const total = files.reduce((s, f) => s + f.bytes, 0);
  console.log(`${models.length} models in ${files.length} files, ${(total / 1024 / 1024).toFixed(1)} MB`);
}

main().catch((e) => { console.error(e); process.exit(1); });
