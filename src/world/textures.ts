import * as THREE from 'three';
import { mulberry32 } from './util';

/**
 * Procedural texture atlases, painted once at startup with canvas 2D and shared by every cell.
 * Generic facades / surfaces are stylised, not surveyed.
 *
 * Every atlas is a grid of square slots; each tile is painted seamless (it repeats per floor / bay / metre)
 * and copied into its slot with a wrapped pad so mip-mapped sampling with fract() does not bleed.
 * Shaders sample with atlasTex() in materials.ts. Canvas rows are flipped on upload, so tile row 0 is the top row.
 */

type C2D = CanvasRenderingContext2D;
export interface AtlasInfo { cols: number; rows: number; pad: number } // pad as a fraction of the slot

export interface WorldTextures {
  /** building facades: 4x4 slots of 256 (see FACADE tile list in materials.ts) */
  facade: THREE.Texture;
  /** facade mask: r = takes the building's plaster colour, g = window glass (lit at night) */
  facadeMask: THREE.Texture;
  /** ground-floor shopfronts by trade: 4x4 slots of 256 (see SHOP tiles), same mask layout as facadeMask */
  shop: THREE.Texture;
  shopMask: THREE.Texture;
  /** street posters / boards / shade net: 4x4 slots of 256 (see STREET tiles) */
  street: THREE.Texture;
  /** ground surfaces: 4x3 slots of 512 (0-7 roads / footpaths / verges, 8 shop forecourt slabs, 9 granite kerb) */
  ground: THREE.Texture;
  /** props detail: 4x4 slots of 256 */
  detail: THREE.Texture;
  dispose(): void;
}

export const SHOP_ATLAS: AtlasInfo = { cols: 4, rows: 4, pad: 8 / 256 };
/** Shopfront tiles (shop atlas). */
export const SHOP = {
  cafe: 0, restaurant: 1, clothes: 2, shoes: 3, pharmacy: 4, grocery: 5, electronics: 6, bank: 7,
  jewellery: 8, salon: 9, books: 10, bar: 11, shutterGrey: 12, shutterPainted: 13, glass: 14, general: 15,
} as const;
export const STREET_ATLAS: AtlasInfo = { cols: 4, rows: 4, pad: 8 / 256 };
/** Street atlas tiles. All text is invented and brand-free. */
export const STREET = { workBoard: 0, tuition: 1, toLet: 2, wallAdA: 3, wallAdB: 4, autoStand: 5, teaBoard: 6, shadeNet: 7, yoga: 8 } as const;
export const FACADE_ATLAS: AtlasInfo = { cols: 4, rows: 4, pad: 8 / 256 };
export const GROUND_ATLAS: AtlasInfo = { cols: 4, rows: 3, pad: 16 / 512 };
export const DETAIL_ATLAS: AtlasInfo = { cols: 4, rows: 4, pad: 8 / 256 };
/** Detail tiles (props). */
export const DETAIL = {
  bark: 0, palm: 1, concrete: 2, galv: 3, paint: 4, shelter: 5, signNoParking: 6, signSpeed: 7,
  signCrossing: 8, manhole: 9, drain: 10, wall: 11, gate: 12, lens: 13, metalBox: 14, white: 15,
} as const;

// ---------------------------------------------------------------- noise

function lattice(seed: number, n: number): Float32Array {
  const r = mulberry32(seed);
  const g = new Float32Array(n * n);
  for (let i = 0; i < g.length; i++) g[i] = r();
  return g;
}
/** Periodic value noise on [0,1)^2 with n cells per side. */
function pnoise(g: Float32Array, n: number, u: number, v: number): number {
  const x = (((u % 1) + 1) % 1) * n, y = (((v % 1) + 1) % 1) * n;
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const x1 = (ix + 1) % n, y1 = (iy + 1) % n;
  const a = g[iy * n + ix], b = g[iy * n + x1], c = g[y1 * n + ix], d = g[y1 * n + x1];
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function makeFbm(seed: number) {
  const L = [4, 8, 16, 32, 64].map((n, i) => ({ n, g: lattice(seed + i * 101, n) }));
  return (u: number, v: number, oct = 5, base = 0): number => {
    let s = 0, w = 0.5, tot = 0;
    for (let i = base; i < Math.min(L.length, base + oct); i++) { s += pnoise(L[i].g, L[i].n, u, v) * w; tot += w; w *= 0.5; }
    return s / tot;
  };
}

/** Multiply every pixel of a canvas by fn(u, v) (u,v in 0..1). Optional per-pixel grain. */
function shade(c: C2D, S: number, fn: (u: number, v: number) => number, grain = 0, seed = 1) {
  const img = c.getImageData(0, 0, S, S);
  const d = img.data;
  const r = mulberry32(seed);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const k = (y * S + x) * 4;
      const m = fn(x / S, y / S) * (1 + grain * (r() - 0.5));
      d[k] = Math.min(255, d[k] * m); d[k + 1] = Math.min(255, d[k + 1] * m); d[k + 2] = Math.min(255, d[k + 2] * m);
    }
  c.putImageData(img, 0, 0);
}

// ---------------------------------------------------------------- tile + atlas plumbing

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function ctx2d(c: HTMLCanvasElement): C2D {
  return c.getContext('2d', { willReadFrequently: true })!;
}

/** Pen draws the same shape into the colour canvas and (optionally) the mask canvas. */
class Pen {
  constructor(public c: C2D, public m?: C2D) {}
  /** mask class: 'wall' (plaster colour), 'glass' (window), 'other' */
  rect(x: number, y: number, w: number, h: number, col: string, cls: 'wall' | 'glass' | 'other' = 'other') {
    this.c.fillStyle = col;
    this.c.fillRect(x, y, w, h);
    if (this.m) { this.m.fillStyle = cls === 'wall' ? '#ff0000' : cls === 'glass' ? '#00ff00' : '#000000'; this.m.fillRect(x, y, w, h); }
  }
  grad(x: number, y: number, w: number, h: number, top: string, bot: string, cls: 'wall' | 'glass' | 'other' = 'other') {
    const g = this.c.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, top); g.addColorStop(1, bot);
    this.c.fillStyle = g;
    this.c.fillRect(x, y, w, h);
    if (this.m) { this.m.fillStyle = cls === 'wall' ? '#ff0000' : cls === 'glass' ? '#00ff00' : '#000000'; this.m.fillRect(x, y, w, h); }
  }
}

/** Paint a seamless S x S tile. */
function tile(S: number, mask: boolean, paint: (p: Pen, S: number) => void): { c: HTMLCanvasElement; m?: HTMLCanvasElement } {
  const c = canvas(S, S);
  const m = mask ? canvas(S, S) : undefined;
  const cc = ctx2d(c), mc = m ? ctx2d(m) : undefined;
  if (mc) { mc.fillStyle = '#ff0000'; mc.fillRect(0, 0, S, S); }
  paint(new Pen(cc, mc), S);
  return { c, m };
}

/** Copy a tile into slot (col,row) with a wrapped pad. */
function place(atlas: C2D, t: HTMLCanvasElement, col: number, row: number, slot: number, pad: number) {
  const inner = slot - pad * 2;
  const x0 = col * slot, y0 = row * slot;
  atlas.save();
  atlas.beginPath();
  atlas.rect(x0, y0, slot, slot);
  atlas.clip();
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) atlas.drawImage(t, 0, 0, t.width, t.height, x0 + pad + dx * inner, y0 + pad + dy * inner, inner, inner);
  atlas.restore();
}

/** Build a mip-mapped DataTexture from a colour canvas (+ optional alpha canvas), rows flipped (v=0 at bottom). */
function toTexture(c: HTMLCanvasElement, alpha: HTMLCanvasElement | undefined, srgb: boolean): THREE.DataTexture {
  const W = c.width, H = c.height;
  const src = ctx2d(c).getImageData(0, 0, W, H).data;
  const a = alpha ? ctx2d(alpha).getImageData(0, 0, W, H).data : undefined;
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    const sy = H - 1 - y;
    for (let x = 0; x < W; x++) {
      const s = (sy * W + x) * 4, d = (y * W + x) * 4;
      out[d] = src[s]; out[d + 1] = src[s + 1]; out[d + 2] = src[s + 2];
      out[d + 3] = a ? a[s] : 255;
    }
  }
  const t = new THREE.DataTexture(out, W, H, THREE.RGBAFormat);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

function white(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- facades (slot 256, tile 240 = one bay ~3.1 m x one floor)

const PLASTER = '#ece8df';

function plaster(p: Pen, S: number) {
  p.rect(0, 0, S, S, PLASTER, 'wall');
  p.rect(0, 0, S, 5, '#cfcac0', 'wall'); // slab line at the floor top
}

/** Window with frame, glass, grill and sill. x,y,w,h = opening. */
function window_(p: Pen, x: number, y: number, w: number, h: number, frame: string, grill: boolean, split = 2) {
  const c = p.c;
  p.rect(x - 6, y - 6, w + 12, h + 12, '#b9b3a6', 'wall'); // reveal
  p.rect(x - 3, y - 3, w + 6, h + 6, frame);
  p.grad(x, y, w, h, '#6f8ea6', '#2c3a45', 'glass');
  // reflection streak
  c.fillStyle = 'rgba(255,255,255,0.10)';
  c.beginPath(); c.moveTo(x + w * 0.2, y); c.lineTo(x + w * 0.45, y); c.lineTo(x + w * 0.15, y + h); c.lineTo(x, y + h); c.lineTo(x, y + h * 0.6); c.fill();
  // curtains on some panes
  c.fillStyle = 'rgba(190,150,110,0.55)';
  c.fillRect(x + 2, y + 2, w * 0.18, h - 4);
  for (let i = 1; i < split; i++) p.rect(x + (w * i) / split - 2, y, 4, h, frame);
  p.rect(x, y + h * 0.3 - 2, w, 4, frame);
  if (grill) {
    for (let gx = x + 9; gx < x + w - 4; gx += 12) p.rect(gx, y, 3, h, '#2a2b2e');
    p.rect(x, y + h * 0.55, w, 3, '#2a2b2e');
  }
  p.rect(x - 10, y + h + 3, w + 20, 7, '#d8d3c8', 'wall'); // sill
  p.grad(x - 10, y + h + 10, w + 20, 8, 'rgba(0,0,0,0.18)', 'rgba(0,0,0,0)', 'wall');
}

/** Baked shade under the chajja (the ledge itself is geometry). */
function chajjaShade(p: Pen, S: number, y: number) {
  p.grad(0, y, S, 22, 'rgba(60,50,40,0.35)', 'rgba(60,50,40,0)', 'wall');
}

function drainPipe(p: Pen, x: number, S: number) {
  p.rect(x, 0, 7, S, '#5a5a58');
  p.rect(x + 1, 0, 2, S, '#7a7a76');
}

const FACADE_PAINTERS: ((p: Pen, S: number) => void)[] = [
  // 0 single casement window with grill
  (p, S) => { plaster(p, S); chajjaShade(p, S, 62); window_(p, 62, 78, 116, 112, '#e9e6df', true); },
  // 1 twin windows
  (p, S) => { plaster(p, S); chajjaShade(p, S, 62); window_(p, 26, 80, 72, 108, '#3f5c48', true, 1); window_(p, 142, 80, 72, 108, '#3f5c48', true, 1); },
  // 2 balcony: door + MS railing
  (p, S) => {
    plaster(p, S); chajjaShade(p, S, 40);
    p.rect(66, 48, 108, 192, '#b9b3a6', 'wall');
    p.rect(70, 52, 100, 188, '#6b4a32');
    p.grad(78, 60, 38, 100, '#6f8ea6', '#2c3a45', 'glass');
    p.grad(124, 60, 38, 100, '#6f8ea6', '#2c3a45', 'glass');
    p.rect(118, 52, 4, 188, '#4a3322');
    p.grad(0, 150, S, 90, 'rgba(0,0,0,0.0)', 'rgba(0,0,0,0.25)', 'wall');
    p.rect(0, 146, S, 6, '#2c2d30');
    p.rect(0, 232, S, 8, '#9d988c', 'wall');
    for (let x = 4; x < S; x += 14) p.rect(x, 152, 3, 80, '#2c2d30');
    for (let x = 18; x < S; x += 56) { p.c.strokeStyle = '#2c2d30'; p.c.lineWidth = 3; p.c.beginPath(); p.c.arc(x + 10, 192, 14, 0, Math.PI * 2); p.c.stroke(); }
    // potted plant
    p.rect(190, 206, 26, 26, '#a0522d');
    p.c.fillStyle = '#3f7a34'; p.c.beginPath(); p.c.arc(203, 196, 18, 0, Math.PI * 2); p.c.fill();
  },
  // 3 window with louvred shutters
  (p, S) => {
    plaster(p, S); chajjaShade(p, S, 62);
    window_(p, 78, 80, 84, 108, '#ece9e2', false, 2);
    for (const sx of [34, 168]) {
      p.rect(sx, 76, 38, 116, '#2f6b4f');
      for (let y = 82; y < 188; y += 7) p.rect(sx + 3, y, 32, 3, '#24523d');
    }
  },
  // 4 small vent window + pipe (service side)
  (p, S) => { plaster(p, S); chajjaShade(p, S, 62); window_(p, 70, 90, 70, 50, '#d8d4cc', true, 1); drainPipe(p, 196, S); p.rect(186, 150, 28, 8, '#5a5a58'); },
  // 5 blank wall with stain
  (p, S) => { plaster(p, S); p.grad(150, 0, 60, S, 'rgba(90,80,60,0.18)', 'rgba(90,80,60,0.02)', 'wall'); },
  // 6 office glazing
  (p, S) => {
    p.rect(0, 0, S, S, '#8e9396', 'wall');
    p.grad(0, 0, S, 196, '#7da2b4', '#2e4656', 'glass');
    for (let x = 0; x < S; x += 60) p.rect(x, 0, 6, 196, '#b7bcbf');
    p.rect(0, 0, S, 6, '#b7bcbf');
    p.rect(0, 96, S, 4, '#b7bcbf');
    p.rect(0, 196, S, 44, '#4b5257');
    p.rect(0, 196, S, 4, '#b7bcbf');
    p.c.fillStyle = 'rgba(255,255,255,0.12)';
    p.c.beginPath(); p.c.moveTo(40, 0); p.c.lineTo(110, 0); p.c.lineTo(30, 196); p.c.lineTo(0, 196); p.c.lineTo(0, 100); p.c.fill();
  },
  // 7 split-AC outdoor unit front (used on AC box faces, uv mapped)
  (p, S) => {
    p.rect(0, 0, S, S, '#d9d8d2');
    p.rect(8, 8, S - 16, S - 16, '#cfcec8');
    p.c.fillStyle = '#3a3b3d'; p.c.beginPath(); p.c.arc(95, 120, 78, 0, Math.PI * 2); p.c.fill();
    p.c.strokeStyle = '#9a9a96'; p.c.lineWidth = 3;
    for (let r = 20; r < 80; r += 12) { p.c.beginPath(); p.c.arc(95, 120, r, 0, Math.PI * 2); p.c.stroke(); }
    for (let a = 0; a < 4; a++) { p.c.beginPath(); p.c.moveTo(95, 120); p.c.lineTo(95 + Math.cos(a * 1.57) * 78, 120 + Math.sin(a * 1.57) * 78); p.c.stroke(); }
    for (let y = 40; y < 200; y += 10) p.rect(190, y, 36, 4, '#a9a8a2');
  },
  // 8 shop: rolling shutter (grey steel)
  (p, S) => shopShutter(p, S, '#9a9c9c', 1),
  // 9 shop: shutter half up, lit interior below
  (p, S) => shopShutter(p, S, '#5d7c86', 0.45),
  // 10 shop: glass shopfront with door
  (p, S) => {
    shopFrame(p, S);
    p.grad(12, 58, 216, 182, '#e3d3b0', '#8d7a5c', 'glass');
    shelves(p, 12, 58, 216, 182, 7);
    p.c.fillStyle = 'rgba(160,200,220,0.22)'; p.c.fillRect(12, 58, 216, 182);
    for (const x of [12, 84, 154, 224]) p.rect(x, 58, 5, 182, '#b9bec2');
    p.rect(12, 150, 216, 4, '#b9bec2');
    p.rect(98, 120, 3, 40, '#555');
  },
  // 11 shop: open front with goods
  (p, S) => {
    shopFrame(p, S);
    p.grad(12, 58, 216, 182, '#c9b48e', '#5c4c38', 'glass');
    shelves(p, 12, 58, 216, 150, 11);
    p.rect(12, 196, 216, 44, '#7a5a3a');
    p.rect(12, 196, 216, 6, '#9a7a52');
    for (let i = 0; i < 6; i++) p.rect(20 + i * 34, 176, 26, 20, ['#d33', '#3a3', '#fc3', '#36c', '#e83', '#c3c'][i]);
  },
  // 12 residential ground: MS gate to parking
  (p, S) => {
    plaster(p, S);
    p.rect(20, 52, 200, 188, '#3a3631');
    p.grad(24, 56, 192, 184, '#4a453e', '#1e1c19', 'glass');
    p.rect(20, 52, 200, 8, '#1f2024');
    for (let x = 26; x < 220; x += 13) p.rect(x, 60, 4, 180, '#1f2024');
    p.rect(20, 130, 200, 5, '#1f2024');
    p.rect(118, 60, 5, 180, '#1f2024');
    p.rect(0, 222, S, 18, '#a39d90', 'wall');
  },
  // 13 front door with steps and fanlight
  (p, S) => {
    plaster(p, S); chajjaShade(p, S, 46);
    p.rect(74, 52, 92, 162, '#b9b3a6', 'wall');
    p.grad(80, 58, 80, 20, '#f2d79a', '#c9a86a', 'glass');
    p.rect(80, 80, 80, 134, '#6e4628');
    for (const [x, y] of [[88, 90], [124, 90], [88, 150], [124, 150]]) p.rect(x, y, 28, 52, '#5a3820');
    p.rect(150, 145, 6, 12, '#d4b04a');
    p.rect(60, 214, 120, 10, '#bdb7aa');
    p.rect(52, 224, 136, 16, '#a7a196');
    window_(p, 186, 96, 40, 70, '#e9e6df', true, 1);
  },
  // 14 roof concrete (world mapped)
  (p, S) => {
    p.rect(0, 0, S, S, '#c4c0b8');
    p.c.strokeStyle = 'rgba(70,64,56,0.35)'; p.c.lineWidth = 1.5;
    const r = mulberry32(14);
    for (let i = 0; i < 7; i++) { p.c.beginPath(); let x = r() * S, y = r() * S; p.c.moveTo(x, y); for (let k = 0; k < 6; k++) { x += (r() - 0.5) * 50; y += (r() - 0.5) * 50; p.c.lineTo(x, y); } p.c.stroke(); }
  },
  // 15 plaster (world mapped)
  (p, S) => { p.rect(0, 0, S, S, PLASTER, 'wall'); },
];

function shopFrame(p: Pen, S: number) {
  p.rect(0, 0, S, S, PLASTER, 'wall');
  p.rect(0, 0, S, 52, '#d8d3c8', 'wall'); // lintel / fascia band (POI boards sit here)
  p.grad(0, 52, S, 6, '#6b665c', '#8a857a', 'wall');
  p.rect(0, 52, 12, 188, '#ddd8cc', 'wall');
  p.rect(228, 52, 12, 188, '#ddd8cc', 'wall');
}

function shelves(p: Pen, x: number, y: number, w: number, h: number, seed: number) {
  const r = mulberry32(seed);
  const cols = ['#c0392b', '#e1b12c', '#2e86de', '#27ae60', '#e67e22', '#8e44ad', '#ecf0f1', '#d35400'];
  for (let sy = y + 18; sy < y + h - 10; sy += 34) {
    p.rect(x + 4, sy + 24, w - 8, 4, '#4b3a28');
    for (let sx = x + 6; sx < x + w - 14;) {
      const bw = 6 + r() * 12, bh = 10 + r() * 14;
      p.c.fillStyle = cols[Math.floor(r() * cols.length)];
      p.c.fillRect(sx, sy + 24 - bh, bw, bh);
      sx += bw + 1 + r() * 3;
    }
  }
}

/** Assorted boxes, tins and hanging packets on racks (general store look). */
function goods(p: Pen, x: number, y: number, w: number, h: number, seed: number) {
  const r = mulberry32(seed);
  const cols = ['#c0392b', '#e1b12c', '#2e86de', '#27ae60', '#e67e22', '#ecf0f1', '#d35400', '#6c3483'];
  for (let gx = x + 8; gx < x + w - 10; gx += 22) {
    p.rect(gx, y + 4, 2, h * 0.5, '#5a4a3a');
    for (let gy = y + 10; gy < y + h * 0.5; gy += 16) { p.c.fillStyle = cols[Math.floor(r() * cols.length)]; p.c.fillRect(gx - 6, gy, 14, 12); }
  }
  for (let gx = x + 6; gx < x + w - 20; gx += 24 + r() * 10) {
    const bh = 18 + r() * 26;
    p.c.fillStyle = cols[Math.floor(r() * cols.length)];
    p.c.fillRect(gx, y + h - bh, 20, bh);
    p.c.fillStyle = 'rgba(255,255,255,0.25)'; p.c.fillRect(gx + 3, y + h - bh + 4, 14, 5);
  }
}

function shopShutter(p: Pen, S: number, col: string, closed: number) {
  shopFrame(p, S);
  const top = 58, bottom = 240, sh = (bottom - top) * closed;
  if (closed < 1) {
    p.grad(12, top + sh, 216, bottom - top - sh, '#e8d6ad', '#7d6a4e', 'glass');
    goods(p, 12, top + sh, 216, bottom - top - sh, 3);
  }
  p.rect(12, top, 216, sh, col);
  for (let y = top; y < top + sh; y += 7) { p.rect(12, y, 216, 2, 'rgba(255,255,255,0.18)'); p.rect(12, y + 4, 216, 2, 'rgba(0,0,0,0.22)'); }
  p.rect(12, top + sh - 8, 216, 8, '#55575a');
  if (closed >= 1) { p.rect(110, top + sh - 22, 20, 10, '#3a3a3a'); p.rect(14, top + sh - 4, 212, 4, '#3a3a3a'); }
  p.c.fillStyle = 'rgba(120,70,30,0.18)';
  for (let i = 0; i < 4; i++) p.c.fillRect(30 + i * 50, top + sh * 0.6, 6, sh * 0.4);
}

// ---------------------------------------------------------------- shopfronts (slot 256, tile 240 = one ~3 m bay)

function glassFront(p: Pen, S: number, top: string, bot: string, frame = '#b9bec2', door = true) {
  shopFrame(p, S);
  p.grad(12, 58, 216, 182, top, bot, 'glass');
  return () => {
    p.c.fillStyle = 'rgba(170,205,225,0.16)'; p.c.fillRect(12, 58, 216, 182);
    p.c.fillStyle = 'rgba(255,255,255,0.10)';
    p.c.beginPath(); p.c.moveTo(40, 58); p.c.lineTo(90, 58); p.c.lineTo(30, 240); p.c.lineTo(12, 240); p.c.lineTo(12, 140); p.c.fill();
    for (const x of door ? [12, 96, 150, 224] : [12, 120, 224]) p.rect(x, 58, 4, 182, frame);
    p.rect(12, 58, 216, 4, frame);
    p.rect(12, 228, 216, 12, frame);
    if (door) { p.rect(140, 130, 3, 40, '#333'); p.rect(106, 130, 3, 40, '#333'); }
  };
}
function lamps(p: Pen, xs: number[], y: number, col: string) {
  for (const x of xs) { p.rect(x, 58, 1, y - 62, '#2a2a2a'); p.c.fillStyle = col; p.c.beginPath(); p.c.arc(x, y, 7, Math.PI, 0); p.c.fill(); p.c.fillStyle = 'rgba(255,230,160,0.35)'; p.c.beginPath(); p.c.arc(x, y + 6, 16, 0, Math.PI * 2); p.c.fill(); }
}
function table(p: Pen, x: number, y: number, top: string) {
  p.rect(x - 2, y, 4, 34, '#3a2a1e');
  p.c.fillStyle = top; p.c.beginPath(); p.c.ellipse(x, y, 20, 5, 0, 0, Math.PI * 2); p.c.fill();
  for (const dx of [-22, 22]) { p.rect(x + dx - 6, y + 8, 12, 4, '#4a3020'); p.rect(x + dx + (dx < 0 ? -6 : 4), y - 10, 3, 42, '#4a3020'); }
}
function menuBoard(p: Pen, x: number) {
  p.rect(x, 186, 30, 44, '#2b2b2b');
  p.rect(x + 3, 189, 24, 36, '#1d3a2a');
  for (let y = 194; y < 222; y += 6) p.rect(x + 6, y, 10 + ((y * 7) % 9), 2, '#e8e2c8');
  p.rect(x + 2, 230, 3, 10, '#2b2b2b'); p.rect(x + 25, 230, 3, 10, '#2b2b2b');
}
function mannequin(p: Pen, x: number, y: number, cloth: string, skirt: boolean) {
  p.c.fillStyle = '#e9e2d6';
  p.c.beginPath(); p.c.arc(x, y, 8, 0, Math.PI * 2); p.c.fill();
  p.rect(x - 2, y + 7, 4, 6, '#e9e2d6');
  p.c.fillStyle = cloth;
  p.c.beginPath(); p.c.moveTo(x - 14, y + 13); p.c.lineTo(x + 14, y + 13); p.c.lineTo(x + (skirt ? 22 : 12), y + 78); p.c.lineTo(x - (skirt ? 22 : 12), y + 78); p.c.fill();
  p.rect(x - 1, y + 78, 3, 36, '#8a8a8a');
  p.rect(x - 12, y + 112, 25, 4, '#8a8a8a');
}

const SHOP_PAINTERS: ((p: Pen, S: number) => void)[] = [
  // 0 cafe: warm interior, pendant lamps, small tables, counter, A-board outside
  (p, S) => {
    const fin = glassFront(p, S, '#e8b878', '#7a4a28', '#3a2a1e');
    p.rect(12, 150, 216, 24, '#5a3a24'); p.rect(12, 146, 216, 5, '#c8a070');
    p.rect(150, 96, 60, 40, '#2a1a10'); for (let i = 0; i < 4; i++) p.rect(156, 102 + i * 9, 48, 2, '#e8d8b0');
    lamps(p, [50, 100, 190], 90, '#f6d48a');
    table(p, 52, 190, '#d8c8a8'); table(p, 124, 196, '#d8c8a8');
    fin(); menuBoard(p, 190);
  },
  // 1 restaurant: red-and-cream interior, framed panes, plant, menu stand
  (p, S) => {
    const fin = glassFront(p, S, '#e9c9a0', '#8a3a2a', '#5a2a1a', false);
    p.rect(12, 62, 216, 50, '#9a2e24');
    for (let x = 20; x < 224; x += 40) p.rect(x, 70, 26, 34, '#e8c890');
    table(p, 60, 182, '#f2eee4'); table(p, 170, 182, '#f2eee4');
    lamps(p, [60, 170], 120, '#ffd890');
    fin();
    p.rect(14, 200, 26, 30, '#7a4a2a'); p.c.fillStyle = '#3f7a34'; p.c.beginPath(); p.c.arc(27, 190, 18, 0, Math.PI * 2); p.c.fill();
    menuBoard(p, 196);
  },
  // 2 clothes: bright interior, mannequins, hanging rack
  (p, S) => {
    const fin = glassFront(p, S, '#f4efe8', '#cfc6b8');
    p.rect(20, 92, 200, 3, '#9a9a9a');
    const r = mulberry32(2);
    const cl = ['#2c3e70', '#a83250', '#e0c070', '#3a6a4a', '#1e1e1e', '#d07a50', '#8a8ac8'];
    for (let x = 24; x < 214; x += 9) p.rect(x, 95, 7, 38 + r() * 14, cl[Math.floor(r() * cl.length)]);
    mannequin(p, 60, 120, '#b8323a', true); mannequin(p, 120, 118, '#2c3e70', false); mannequin(p, 182, 120, '#e0c070', true);
    fin();
  },
  // 3 shoes: wall of small shelves with shoe shapes
  (p, S) => {
    const fin = glassFront(p, S, '#f2ece2', '#c8bca8');
    const r = mulberry32(3);
    const cl = ['#1e1e1e', '#7a4a2a', '#e8e4dc', '#a02a2a', '#2a4a8a', '#c8a060'];
    for (let y = 80; y < 220; y += 28) {
      p.rect(16, y + 18, 208, 4, '#e0d8c8');
      for (let x = 22; x < 214; x += 26) {
        p.c.fillStyle = cl[Math.floor(r() * cl.length)];
        p.c.beginPath(); p.c.moveTo(x, y + 18); p.c.lineTo(x + 20, y + 18); p.c.lineTo(x + 20, y + 12); p.c.quadraticCurveTo(x + 8, y + 10, x + 4, y + 4); p.c.lineTo(x, y + 6); p.c.fill();
      }
    }
    fin();
  },
  // 4 pharmacy: white shelves of small boxes, green cross on the glass
  (p, S) => {
    const fin = glassFront(p, S, '#f8fbf8', '#d8e0dc');
    const r = mulberry32(4);
    const cl = ['#ffffff', '#d8e8f0', '#f0d8d8', '#2e86de', '#27ae60', '#f0e0a0'];
    for (let y = 78; y < 200; y += 24) {
      p.rect(16, y + 18, 208, 3, '#ffffff');
      for (let x = 18; x < 220; x += 9 + r() * 4) { p.c.fillStyle = cl[Math.floor(r() * cl.length)]; p.c.fillRect(x, y + 18 - (8 + r() * 8), 7, 8 + r() * 8); }
    }
    p.rect(30, 200, 180, 28, '#e8eef0');
    fin();
    p.rect(98, 66, 44, 14, '#1fa64a', 'glass'); p.rect(113, 51 + 0, 14, 44, '#1fa64a', 'glass');
  },
  // 5 grocery / provisions: open front, stacked goods, jute sacks at the door
  (p, S) => {
    shopFrame(p, S);
    p.grad(12, 58, 216, 182, '#c8a878', '#4a3a28', 'glass');
    goods(p, 12, 58, 216, 120, 5);
    p.rect(12, 178, 216, 6, '#6a4a2a');
    const sack = (x: number, w: number, fill: string) => {
      p.c.fillStyle = '#c8b088'; p.c.beginPath(); p.c.ellipse(x, 214, w, 24, 0, 0, Math.PI * 2); p.c.fill();
      p.c.fillStyle = fill; p.c.beginPath(); p.c.ellipse(x, 194, w - 4, 6, 0, 0, Math.PI * 2); p.c.fill();
      p.c.strokeStyle = 'rgba(90,70,40,0.5)'; p.c.lineWidth = 1; for (let k = -w + 4; k < w; k += 5) { p.c.beginPath(); p.c.moveTo(x + k, 196); p.c.lineTo(x + k, 236); p.c.stroke(); }
    };
    sack(44, 26, '#f2efe4'); sack(104, 26, '#c89a3a'); sack(164, 26, '#8a5a2a'); sack(214, 18, '#e8c840');
    p.rect(12, 236, 216, 4, '#6a5a48');
  },
  // 6 electronics / mobiles: dark interior, bright screens, display counter
  (p, S) => {
    const fin = glassFront(p, S, '#26303c', '#12161c');
    const scr = ['#7fd8ff', '#ffffff', '#ffd27f', '#9fffb0', '#ff9fd0'];
    let k = 0;
    for (let y = 72; y < 150; y += 40) for (let x = 22; x < 210; x += 48) { p.rect(x, y, 40, 28, '#0a0a0a'); p.rect(x + 2, y + 2, 36, 24, scr[k++ % scr.length], 'glass'); }
    p.rect(24, 170, 192, 40, '#3a4048'); p.rect(24, 166, 192, 6, '#8aa0b0');
    for (let x = 34; x < 206; x += 22) p.rect(x, 176, 12, 22, '#bfe8ff', 'glass');
    fin();
  },
  // 7 bank / ATM: frosted glass doors, ATM panel
  (p, S) => {
    const fin = glassFront(p, S, '#cfe0ea', '#8aa4b4', '#c8ccd0');
    p.c.fillStyle = 'rgba(255,255,255,0.35)'; p.c.fillRect(12, 120, 216, 40);
    p.rect(150, 96, 60, 132, '#5a6068'); p.rect(156, 104, 48, 34, '#7fc8ff', 'glass'); p.rect(160, 146, 40, 24, '#2a2e34');
    for (let i = 0; i < 9; i++) p.rect(162 + (i % 3) * 12, 150 + Math.floor(i / 3) * 7, 8, 4, '#c8ccd0');
    p.rect(156, 180, 48, 4, '#1a1a1a');
    fin();
  },
  // 8 jewellery: rich interior, lit glass counters with gold
  (p, S) => {
    const fin = glassFront(p, S, '#8a2a24', '#3a1210', '#d8b860');
    for (let x = 30; x < 220; x += 46) { p.c.fillStyle = 'rgba(255,240,200,0.5)'; p.c.beginPath(); p.c.arc(x, 76, 9, 0, Math.PI * 2); p.c.fill(); }
    p.rect(20, 160, 200, 60, '#4a2a1a');
    p.rect(24, 150, 192, 26, '#f8ecc8', 'glass');
    const r = mulberry32(8);
    for (let i = 0; i < 40; i++) { p.c.fillStyle = r() < 0.7 ? '#e8c040' : '#f8f8f0'; p.c.beginPath(); p.c.arc(28 + r() * 184, 156 + r() * 16, 2 + r() * 2, 0, Math.PI * 2); p.c.fill(); }
    p.rect(30, 90, 180, 50, '#5a1a18'); for (let x = 40; x < 200; x += 30) { p.c.strokeStyle = '#e8c040'; p.c.lineWidth = 3; p.c.beginPath(); p.c.arc(x + 10, 108, 9, 0, Math.PI); p.c.stroke(); }
    fin();
  },
  // 9 salon: mirrors, chairs, pastel wall
  (p, S) => {
    const fin = glassFront(p, S, '#f2d8e0', '#c8a8b4');
    for (const x of [24, 98, 172]) {
      p.rect(x, 78, 50, 70, '#d8d0c0'); p.rect(x + 4, 82, 42, 62, '#cfe4ee', 'glass');
      p.rect(x + 10, 156, 30, 34, '#2a1a1e'); p.rect(x + 6, 186, 38, 10, '#2a1a1e'); p.rect(x + 22, 196, 6, 30, '#9a9a9a'); p.rect(x + 12, 224, 26, 4, '#9a9a9a');
    }
    fin();
  },
  // 10 bookshop: bookshelves
  (p, S) => { const fin = glassFront(p, S, '#e3d3b0', '#8d7a5c'); shelves(p, 12, 58, 216, 182, 7); fin(); },
  // 11 bar / pub: dark interior, warm low light, bottle wall behind the counter
  (p, S) => {
    const fin = glassFront(p, S, '#3a2418', '#120a08', '#2a1a12');
    const r = mulberry32(11);
    for (let y = 76; y < 150; y += 22) {
      p.rect(20, y + 16, 200, 3, '#6a4a2a');
      for (let x = 24; x < 214; x += 8) { p.c.fillStyle = ['#6a2a1a', '#2a5a2a', '#c89a3a', '#e8d8b0'][Math.floor(r() * 4)]; p.c.fillRect(x, y + 16 - (10 + r() * 6), 5, 10 + r() * 6); }
    }
    p.rect(12, 172, 216, 56, '#4a2a18'); p.rect(12, 168, 216, 6, '#a87a4a');
    lamps(p, [60, 120, 180], 140, '#ffb860');
    fin();
  },
  // 12 rolled steel shutter (closed)
  (p, S) => shopShutter(p, S, '#9a9c9c', 1),
  // 13 painted shutter (closed)
  (p, S) => shopShutter(p, S, '#3f6e5a', 1),
  // 14 plain glass (sparse interior)
  (p, S) => { const fin = glassFront(p, S, '#eae6de', '#b4aca0'); p.rect(40, 180, 160, 40, '#d8d0c0'); p.rect(60, 100, 120, 40, '#c8c0b0'); fin(); },
  // 15 general store: shutter half up, goods
  (p, S) => shopShutter(p, S, '#7a5a4a', 0.4),
];

function buildShops(): { c: HTMLCanvasElement; m: HTMLCanvasElement } {
  const slot = 256, pad = 8, T = slot - pad * 2;
  const c = canvas(slot * 4, slot * 4), m = canvas(slot * 4, slot * 4);
  const cc = ctx2d(c), mc = ctx2d(m);
  const fbm = makeFbm(91);
  SHOP_PAINTERS.forEach((paint, i) => {
    const t = tile(T, true, paint);
    shade(ctx2d(t.c), T, (u, v) => 0.9 + 0.16 * fbm(u, v, 4, 0), 0.04, 200 + i);
    place(cc, t.c, i % 4, Math.floor(i / 4), slot, pad);
    place(mc, t.m!, i % 4, Math.floor(i / 4), slot, pad);
  });
  return { c, m };
}

// ---------------------------------------------------------------- street posters and boards (invented text)

function lettering(c: C2D, lines: [string, number, string][], S: number, top: number, gap: number, font = 'Arial Black, Impact, Arial, sans-serif') {
  c.textAlign = 'center'; c.textBaseline = 'middle';
  let y = top;
  for (const [t, size, col] of lines) {
    c.font = `bold ${size}px ${font}`;
    c.fillStyle = col;
    c.fillText(t, S / 2, y, S - 16);
    y += size + gap;
  }
}

const STREET_PAINTERS: ((p: Pen, S: number) => void)[] = [
  // 0 roadwork board
  (p, S) => {
    p.rect(0, 0, S, S, '#f2c418');
    p.rect(6, 6, S - 12, S - 12, '#f6d23a');
    for (let x = -S; x < S; x += 40) { p.c.fillStyle = '#1a1a1a'; p.c.beginPath(); p.c.moveTo(x, S); p.c.lineTo(x + 20, S); p.c.lineTo(x + 60, S - 40); p.c.lineTo(x + 40, S - 40); p.c.fill(); }
    lettering(p.c, [['WORK IN', 44, '#1a1a1a'], ['PROGRESS', 44, '#1a1a1a'], ['INCONVENIENCE', 18, '#7a1a10'], ['REGRETTED', 18, '#7a1a10']], S, 40, 8);
  },
  // 1 tuition poster
  (p, S) => {
    p.rect(0, 0, S, S, '#f4f0e2');
    p.rect(0, 0, S, 60, '#1f4fa0');
    lettering(p.c, [['TUITION', 40, '#ffffff']], S, 30, 0);
    lettering(p.c, [['CLASSES', 30, '#c0251d'], ['1st to 10th STD', 22, '#1a1a1a'], ['ALL SUBJECTS', 22, '#1a1a1a'], ['MATHS · SCIENCE', 20, '#1f4fa0'], ['CALL 98XXX XXXXX', 20, '#1a1a1a']], S, 82, 10);
  },
  // 2 to-let
  (p, S) => {
    p.rect(0, 0, S, S, '#fbfaf4');
    p.c.strokeStyle = '#c0251d'; p.c.lineWidth = 6; p.c.strokeRect(8, 8, S - 16, S - 16);
    lettering(p.c, [['TO-LET', 54, '#c0251d'], ['2 BHK', 34, '#1a1a1a'], ['FAMILY ONLY', 22, '#1a1a1a'], ['ENQUIRE WITHIN', 20, '#555']], S, 54, 14);
  },
  // 3 painted wall ad (tuition / computer classes)
  (p, S) => {
    p.rect(0, 0, S, S, '#2a6aa8');
    lettering(p.c, [['COMPUTER', 40, '#ffe25a'], ['CLASSES', 40, '#ffffff'], ['TALLY · TYPING', 22, '#ffffff'], ['ADMISSIONS OPEN', 22, '#ffe25a']], S, 50, 14);
  },
  // 4 painted wall ad (waterproofing)
  (p, S) => {
    p.rect(0, 0, S, S, '#f0c020');
    p.rect(0, S - 50, S, 50, '#b8231b');
    lettering(p.c, [['WATER', 46, '#1a1a1a'], ['PROOFING', 40, '#1a1a1a'], ['& PAINTING WORKS', 20, '#1a1a1a']], S, 50, 10);
    lettering(p.c, [['CALL 97XXX XXXXX', 22, '#ffffff']], S, S - 25, 0);
  },
  // 5 auto stand
  (p, S) => {
    p.rect(0, 0, S, S, '#f2c418');
    p.c.strokeStyle = '#1a1a1a'; p.c.lineWidth = 8; p.c.strokeRect(8, 8, S - 16, S - 16);
    lettering(p.c, [['AUTO', 60, '#1a1a1a'], ['STAND', 60, '#1a1a1a']], S, 70, 20);
  },
  // 6 tea stall board
  (p, S) => {
    p.rect(0, 0, S, S, '#7a1f18');
    lettering(p.c, [['TEA', 64, '#ffe8a0'], ['COFFEE', 34, '#ffffff'], ['SNACKS', 28, '#ffe8a0']], S, 60, 16);
  },
  // 7 green shade net (world mapped)
  (p, S) => {
    p.rect(0, 0, S, S, '#1f5a34');
    for (let i = 0; i < S; i += 6) { p.rect(i, 0, 2, S, 'rgba(120,200,140,0.35)'); p.rect(0, i, S, 2, 'rgba(10,40,20,0.4)'); }
  },
  // 8 yoga poster
  (p, S) => {
    p.rect(0, 0, S, S, '#f7e8d0');
    p.rect(0, S - 70, S, 70, '#d2691e');
    lettering(p.c, [['YOGA', 54, '#d2691e'], ['MORNING BATCH', 22, '#1a1a1a'], ['6 AM – 7 AM', 22, '#1a1a1a']], S, 50, 16);
    lettering(p.c, [['ALL AGES WELCOME', 22, '#ffffff']], S, S - 35, 0);
  },
];

function buildStreet(): HTMLCanvasElement {
  const slot = 256, pad = 8, T = slot - pad * 2;
  const c = canvas(slot * 4, slot * 4);
  const cc = ctx2d(c);
  const fbm = makeFbm(123);
  STREET_PAINTERS.forEach((paint, i) => {
    const t = tile(T, false, paint);
    // sun-faded, grimy print
    shade(ctx2d(t.c), T, (u, v) => 0.82 + 0.22 * fbm(u, v, 4, 0), 0.05, 300 + i);
    place(cc, t.c, i % 4, Math.floor(i / 4), slot, pad);
  });
  return c;
}

function buildFacades(): { c: HTMLCanvasElement; m: HTMLCanvasElement } {
  const slot = 256, pad = 8, T = slot - pad * 2;
  const c = canvas(slot * 4, slot * 4), m = canvas(slot * 4, slot * 4);
  const cc = ctx2d(c), mc = ctx2d(m);
  const fbm = makeFbm(77);
  FACADE_PAINTERS.forEach((paint, i) => {
    const t = tile(T, true, paint);
    // weathering: low-frequency blotches + vertical monsoon streaks + grain
    const tc = ctx2d(t.c);
    const streak = lattice(900 + i, 16);
    shade(tc, T, (u, v) => {
      const b = fbm(u, v, 4, 0);
      const s = pnoise(streak, 16, u, 0.5) > 0.7 ? 1 - 0.12 * (1 - v) * (pnoise(streak, 16, u, 0.5) - 0.7) * 3 : 1;
      return (0.86 + 0.24 * b) * s;
    }, 0.06, i + 1);
    place(cc, t.c, i % 4, Math.floor(i / 4), slot, pad);
    place(mc, t.m!, i % 4, Math.floor(i / 4), slot, pad);
  });
  return { c, m };
}

// ---------------------------------------------------------------- ground (slot 512, tile 480)

const GROUND_PAINTERS: ((p: Pen, S: number) => void)[] = [
  // 0 asphalt
  (p, S) => {
    p.rect(0, 0, S, S, '#56575a');
    const r = mulberry32(5);
    for (let i = 0; i < 9000; i++) { const g = 60 + r() * 70; p.c.fillStyle = `rgb(${g},${g},${g + 3})`; p.c.fillRect(r() * S, r() * S, 1 + r() * 2, 1 + r() * 2); }
    // repair patches + oil stains (drawn wrapped)
    for (let i = 0; i < 4; i++) wrap(p.c, S, r() * S, r() * S, (x, y) => { p.c.fillStyle = 'rgba(30,30,34,0.35)'; p.c.fillRect(x, y, 60 + r() * 90, 40 + r() * 60); });
    for (let i = 0; i < 6; i++) wrap(p.c, S, r() * S, r() * S, (x, y) => { p.c.fillStyle = 'rgba(15,15,18,0.25)'; p.c.beginPath(); p.c.ellipse(x, y, 20 + r() * 30, 10 + r() * 16, r() * 3, 0, Math.PI * 2); p.c.fill(); });
    p.c.strokeStyle = 'rgba(20,20,22,0.55)'; p.c.lineWidth = 1.5;
    for (let i = 0; i < 5; i++) wrap(p.c, S, r() * S, r() * S, (x, y) => { p.c.beginPath(); p.c.moveTo(x, y); for (let k = 0; k < 8; k++) { x += (r() - 0.5) * 40; y += (r() - 0.3) * 30; p.c.lineTo(x, y); } p.c.stroke(); });
  },
  // 1 footpath: 60 cm concrete slabs
  (p, S) => {
    const r = mulberry32(6), n = 4, w = S / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const g = 150 + r() * 30;
      p.rect(i * w, j * w, w, w, `rgb(${g},${g - 4},${g - 10})`);
      p.c.fillStyle = 'rgba(0,0,0,0.08)'; p.c.fillRect(i * w + r() * w * 0.5, j * w + r() * w * 0.5, w * 0.4, w * 0.3);
    }
    for (let i = 0; i <= n; i++) { p.rect(i * w - 2, 0, 4, S, '#6d6a64'); p.rect(0, i * w - 2, S, 4, '#6d6a64'); }
  },
  // 2 grass
  (p, S) => {
    p.rect(0, 0, S, S, '#5d8a3a');
    const r = mulberry32(7);
    for (let i = 0; i < 14000; i++) {
      const g = r();
      p.c.strokeStyle = g < 0.5 ? '#4b7a2e' : g < 0.85 ? '#79a548' : '#9bb35a';
      const x = r() * S, y = r() * S;
      p.c.beginPath(); p.c.moveTo(x, y); p.c.lineTo(x + (r() - 0.5) * 4, y - 3 - r() * 5); p.c.stroke();
    }
  },
  // 3 red laterite soil
  (p, S) => {
    p.rect(0, 0, S, S, '#a8714a');
    const r = mulberry32(8);
    for (let i = 0; i < 5000; i++) { const g = r(); p.c.fillStyle = g < 0.6 ? 'rgba(90,50,30,0.5)' : 'rgba(220,180,140,0.5)'; p.c.fillRect(r() * S, r() * S, 1 + r() * 3, 1 + r() * 3); }
    for (let i = 0; i < 300; i++) { p.c.fillStyle = `rgb(${120 + r() * 60},${110 + r() * 50},${100 + r() * 40})`; p.c.beginPath(); p.c.arc(r() * S, r() * S, 1.5 + r() * 3, 0, Math.PI * 2); p.c.fill(); }
  },
  // 4 concrete
  (p, S) => {
    p.rect(0, 0, S, S, '#b5b2aa');
    const r = mulberry32(9);
    for (let i = 0; i < 6000; i++) { const g = 140 + r() * 70; p.c.fillStyle = `rgba(${g},${g},${g - 6},0.6)`; p.c.fillRect(r() * S, r() * S, 1.5, 1.5); }
    p.rect(0, 0, S, 2, '#8d8a83'); p.rect(0, 0, 2, S, '#8d8a83');
  },
  // 5 interlocking zig-zag pavers, grey (Bengaluru footpaths), 2.4 m tile: 20 x 10 cm blocks laid in stretcher bond
  (p, S) => zigzagPavers(p.c, S),
  // 6 dry grass / dusty verge
  (p, S) => {
    p.rect(0, 0, S, S, '#9a8a56');
    const r = mulberry32(11);
    for (let i = 0; i < 9000; i++) {
      const g = r();
      p.c.strokeStyle = g < 0.4 ? '#7d7a3e' : g < 0.8 ? '#b4a06a' : '#8c6a44';
      const x = r() * S, y = r() * S;
      p.c.beginPath(); p.c.moveTo(x, y); p.c.lineTo(x + (r() - 0.5) * 5, y - 2 - r() * 4); p.c.stroke();
    }
  },
  // 7 gravel
  (p, S) => {
    p.rect(0, 0, S, S, '#8a8378');
    const r = mulberry32(12);
    for (let i = 0; i < 4000; i++) { const g = 90 + r() * 110; p.c.fillStyle = `rgb(${g},${g - 6},${g - 14})`; p.c.beginPath(); p.c.arc(r() * S, r() * S, 1 + r() * 2.5, 0, Math.PI * 2); p.c.fill(); }
  },
  // 8 shop forecourt: 40 cm grey cement tiles (tile = 4.8 m), joints, oil stains, tyre scuffs, worn and broken slabs
  (p, S) => forecourtSlabs(p.c, S),
  // 9 granite kerb / step edging: flamed grey granite blocks with biotite and feldspar flecks (tile = 2.4 m)
  (p, S) => graniteBlocks(p.c, S),
  // 10 white-topped concrete carriageway (tile = 7.2 m); panel joints are drawn as road-aligned marks
  (p, S) => whiteTopping(p.c, S),
];

function forecourtSlabs(c: C2D, S: number) {
  const r = mulberry32(21), n = 12, w = S / n, specks = Math.round(14400 / (n * n));
  const blob = (x: number, y: number, rx: number, ry: number, rot: number, col: string) => { c.fillStyle = col; c.beginPath(); c.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2); c.fill(); };
  const worn = Math.floor(r() * n * n), broken = (worn + 5 + Math.floor(r() * 6)) % (n * n), patched = (broken + 3) % (n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const k = i * n + j, x0 = i * w, y0 = j * w;
    // slab body: grey-beige with per-slab tone (each pour cures a little differently)
    const g = 172 + r() * 18, warm = r() * 4;
    c.fillStyle = `rgb(${g + warm},${g - 3 + warm * 0.6},${g - 14})`;
    c.fillRect(x0, y0, w, w);
    // broom-finish streaks in one direction per slab
    const across = r() < 0.5;
    c.strokeStyle = 'rgba(90,84,74,0.06)'; c.lineWidth = 1;
    for (let t = 2; t < w; t += 2 + r() * 2) {
      c.beginPath();
      if (across) { c.moveTo(x0 + t, y0 + 2); c.lineTo(x0 + t + (r() - 0.5) * 3, y0 + w - 2); } else { c.moveTo(x0 + 2, y0 + t); c.lineTo(x0 + w - 2, y0 + t + (r() - 0.5) * 3); }
      c.stroke();
    }
    // fine aggregate speckle
    for (let q = 0; q < specks; q++) {
      const v = r();
      c.fillStyle = v < 0.5 ? `rgba(110,104,94,${0.25 + r() * 0.3})` : v < 0.85 ? `rgba(215,210,198,${0.25 + r() * 0.3})` : `rgba(140,112,88,0.35)`;
      c.fillRect(x0 + r() * w, y0 + r() * w, 1 + r(), 1 + r());
    }
    // dirt settling toward the joints
    const gr = c.createRadialGradient(x0 + w / 2, y0 + w / 2, w * 0.25, x0 + w / 2, y0 + w / 2, w * 0.72);
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(60,52,40,0.16)');
    c.fillStyle = gr; c.fillRect(x0, y0, w, w);
    if (k === worn) {
      // worn slab: cement skin gone, exposed aggregate
      c.fillStyle = 'rgba(120,112,100,0.35)'; c.fillRect(x0 + 6, y0 + 6, w - 12, w - 12);
      for (let q = 0; q < 700; q++) {
        const v = 110 + r() * 90;
        blob(x0 + 8 + r() * (w - 16), y0 + 8 + r() * (w - 16), 1 + r() * 2.2, 1 + r() * 1.8, r() * 3, `rgb(${v},${v - 8 - r() * 12},${v - 20})`);
      }
    }
    if (k === patched) {
      // cement repair patch, smoother and paler than the slab
      c.fillStyle = 'rgba(196,192,182,0.85)';
      c.beginPath(); c.moveTo(x0 + w * 0.2, y0 + w * 0.3);
      for (let a = 0; a < 7; a++) { const ang = (a / 7) * Math.PI * 2; c.lineTo(x0 + w * (0.48 + Math.cos(ang) * (0.22 + r() * 0.08)), y0 + w * (0.5 + Math.sin(ang) * (0.18 + r() * 0.08))); }
      c.closePath(); c.fill();
      c.strokeStyle = 'rgba(90,84,74,0.4)'; c.lineWidth = 1.2; c.stroke();
    }
    if (k === broken) {
      // broken slab: cracked into pieces, one corner gone to soil and rubble
      const cx = x0 + w * (0.35 + r() * 0.3), cy = y0 + w * (0.35 + r() * 0.3);
      c.fillStyle = '#5a4634';
      c.beginPath(); c.moveTo(x0 + w, y0 + w); c.lineTo(x0 + w * 0.55, y0 + w); c.lineTo(cx + w * 0.12, cy + w * 0.18); c.lineTo(x0 + w, y0 + w * 0.5); c.closePath(); c.fill();
      for (let q = 0; q < 40; q++) blob(x0 + w * (0.62 + r() * 0.34), y0 + w * (0.62 + r() * 0.34), 1.5 + r() * 3, 1.2 + r() * 2.5, r() * 3, r() < 0.5 ? '#8f877a' : '#6e6253');
      c.strokeStyle = 'rgba(40,36,30,0.85)'; c.lineWidth = 1.6;
      for (const [ex, ey] of [[x0, y0 + w * 0.3], [x0 + w * 0.7, y0], [x0 + w * 0.2, y0 + w]]) {
        c.beginPath(); c.moveTo(cx, cy);
        const steps = 5;
        for (let s2 = 1; s2 <= steps; s2++) c.lineTo(cx + ((ex - cx) * s2) / steps + (r() - 0.5) * 6, cy + ((ey - cy) * s2) / steps + (r() - 0.5) * 6);
        c.stroke();
      }
    }
    // chipped arrises at a few corners
    for (let q = 0; q < 2; q++) if (r() < 0.45) {
      const ccx = x0 + (r() < 0.5 ? 3 : w - 3), ccy = y0 + (r() < 0.5 ? 3 : w - 3);
      blob(ccx, ccy, 3 + r() * 5, 2 + r() * 4, r() * 3, 'rgba(92,84,72,0.7)');
    }
  }
  // joints: dark sealant line with a pale arris on each side
  for (let i = 0; i <= n; i++) {
    const o = i * w;
    c.fillStyle = 'rgba(214,208,196,0.55)'; c.fillRect(o - 3, 0, 6, S); c.fillRect(0, o - 3, S, 6);
    c.fillStyle = '#58534a'; c.fillRect(o - 1.6, 0, 3.2, S); c.fillRect(0, o - 1.6, S, 3.2);
  }
  // hairline cracks
  c.lineWidth = 1;
  for (let q = 0; q < 4; q++) wrap(c, S, r() * S, r() * S, (x, y) => {
    c.strokeStyle = 'rgba(48,44,38,0.55)';
    c.beginPath(); c.moveTo(x, y);
    let a = r() * Math.PI * 2;
    for (let s2 = 0; s2 < 9; s2++) { a += (r() - 0.5) * 0.9; x += Math.cos(a) * 9; y += Math.sin(a) * 9; c.lineTo(x, y); }
    c.stroke();
  });
  // oil stains where two-wheelers stand: soft dark cores with irregular haloes
  for (let q = 0; q < 6; q++) {
    const x = r() * S, y = r() * S, big = 10 + r() * 22;
    wrap(c, S, x, y, (sx, sy) => {
      for (let m = 0; m < 5; m++) {
        const ox = sx + (r() - 0.5) * big, oy = sy + (r() - 0.5) * big * 0.7, rr = big * (0.4 + r() * 0.6);
        const g2 = c.createRadialGradient(ox, oy, 0, ox, oy, rr);
        g2.addColorStop(0, 'rgba(34,30,26,0.38)'); g2.addColorStop(0.6, 'rgba(40,36,30,0.16)'); g2.addColorStop(1, 'rgba(40,36,30,0)');
        c.fillStyle = g2; c.fillRect(ox - rr, oy - rr, rr * 2, rr * 2);
      }
    });
  }
  // tyre scuffs and drips
  c.lineCap = 'round';
  for (let q = 0; q < 5; q++) wrap(c, S, r() * S, r() * S, (x, y) => {
    c.strokeStyle = `rgba(30,28,26,${0.07 + r() * 0.07})`; c.lineWidth = 6 + r() * 6;
    c.beginPath(); c.arc(x, y, 60 + r() * 120, r() * 6, r() * 6 + 0.5 + r() * 0.6); c.stroke();
  });
  for (let q = 0; q < 30; q++) wrap(c, S, r() * S, r() * S, (x, y) => blob(x, y, 1 + r() * 2.5, 1 + r() * 2, 0, `rgba(28,26,24,${0.3 + r() * 0.3})`));
  c.lineCap = 'butt';
}

function zigzagPavers(c: C2D, S: number) {
  const r = mulberry32(10), cols = 12, rows = 24, w = S / cols, h = S / rows, a = h * 0.22;
  c.fillStyle = '#6a665e'; c.fillRect(0, 0, S, S);
  const edge = (x: number, y: number) => [[x, y], [x + w * 0.25, y + a], [x + w * 0.5, y], [x + w * 0.75, y + a], [x + w, y]];
  for (let j = 0; j < rows; j++) for (let i = 0; i <= cols; i++) {
    const x = i * w - (j % 2) * w * 0.5, y = j * h;
    const g = 128 + r() * 34, t = r() * 6;
    wrap(c, S, x, y, (sx, sy) => {
      c.beginPath();
      for (const [px, py] of edge(sx, sy)) c.lineTo(px, py);
      for (const [px, py] of edge(sx, sy + h).reverse()) c.lineTo(px, py);
      c.closePath();
      c.fillStyle = `rgb(${g + t},${g + t * 0.5},${g - 4})`; c.fill();
      c.strokeStyle = '#5d5952'; c.lineWidth = 2.2; c.stroke();
    });
  }
  // cement dust, dark grime in joints, a few sunk or stained blocks
  for (let q = 0; q < 9000; q++) { const v = r(); c.fillStyle = v < 0.5 ? `rgba(90,86,78,${0.2 + r() * 0.3})` : `rgba(205,200,190,${0.2 + r() * 0.3})`; c.fillRect(r() * S, r() * S, 1 + r(), 1 + r()); }
  for (let q = 0; q < 14; q++) wrap(c, S, r() * S, r() * S, (x, y) => {
    const rr = 14 + r() * 40, g2 = c.createRadialGradient(x, y, 0, x, y, rr);
    g2.addColorStop(0, `rgba(48,44,38,${0.12 + r() * 0.12})`); g2.addColorStop(1, 'rgba(48,44,38,0)');
    c.fillStyle = g2; c.fillRect(x - rr, y - rr, rr * 2, rr * 2);
  });
}

function whiteTopping(c: C2D, S: number) {
  const r = mulberry32(23);
  c.fillStyle = '#aaa8a2'; c.fillRect(0, 0, S, S);
  // exposed fine aggregate and cement skin
  for (let q = 0; q < 22000; q++) {
    const v = r();
    c.fillStyle = v < 0.45 ? `rgba(118,114,106,${0.25 + r() * 0.35})` : v < 0.9 ? `rgba(206,203,196,${0.25 + r() * 0.35})` : 'rgba(150,130,108,0.35)';
    c.fillRect(r() * S, r() * S, 1 + r() * 1.4, 1 + r() * 1.4);
  }
  // tyre polish and grime: broad soft darker blotches
  for (let q = 0; q < 18; q++) wrap(c, S, r() * S, r() * S, (x, y) => {
    const rr = 30 + r() * 90, g2 = c.createRadialGradient(x, y, 0, x, y, rr);
    g2.addColorStop(0, `rgba(70,68,64,${0.06 + r() * 0.08})`); g2.addColorStop(1, 'rgba(70,68,64,0)');
    c.fillStyle = g2; c.fillRect(x - rr, y - rr, rr * 2, rr * 2);
  });
  // a pale cement repair patch and hairline cracks
  wrap(c, S, r() * S, r() * S, (x, y) => { c.fillStyle = 'rgba(196,193,186,0.7)'; c.fillRect(x, y, 40 + r() * 40, 24 + r() * 30); });
  c.lineWidth = 1;
  for (let q = 0; q < 5; q++) wrap(c, S, r() * S, r() * S, (x, y) => {
    c.strokeStyle = 'rgba(60,58,54,0.5)'; c.beginPath(); c.moveTo(x, y);
    let ang = r() * Math.PI * 2;
    for (let k = 0; k < 10; k++) { ang += (r() - 0.5) * 0.8; x += Math.cos(ang) * 8; y += Math.sin(ang) * 8; c.lineTo(x, y); }
    c.stroke();
  });
  // oil drips from parked and idling vehicles
  for (let q = 0; q < 40; q++) wrap(c, S, r() * S, r() * S, (x, y) => { c.fillStyle = `rgba(36,34,32,${0.15 + r() * 0.25})`; c.beginPath(); c.ellipse(x, y, 1.5 + r() * 4, 1 + r() * 3, r() * 3, 0, Math.PI * 2); c.fill(); });
}

function graniteBlocks(c: C2D, S: number) {
  const r = mulberry32(22), rows = 6, bw = S / 3, bh = S / rows;
  for (let j = 0; j < rows; j++) for (let i = 0; i < 4; i++) {
    const g = 128 + r() * 26;
    const x = i * bw - (j % 2) * bw * 0.5;
    wrap(c, S, x, j * bh, (sx, sy) => { c.fillStyle = `rgb(${g},${g - 2},${g - 3})`; c.fillRect(sx, sy, bw, bh); });
  }
  // biotite (black), feldspar (white / pink) and quartz flecks
  for (let q = 0; q < 16000; q++) {
    const v = r();
    c.fillStyle = v < 0.45 ? `rgba(30,30,32,${0.5 + r() * 0.4})` : v < 0.8 ? `rgba(225,222,215,${0.4 + r() * 0.4})` : v < 0.92 ? 'rgba(196,150,140,0.55)' : 'rgba(170,170,176,0.6)';
    const sz = 1 + r() * 2.2;
    c.fillRect(r() * S, r() * S, sz, sz * (0.6 + r() * 0.8));
  }
  // joints and worn arrises
  for (let j = 0; j <= rows; j++) { c.fillStyle = '#45433f'; c.fillRect(0, j * bh - 1.5, S, 3); }
  for (let j = 0; j < rows; j++) for (let i = 0; i <= 3; i++) {
    const x = i * bw - (j % 2) * bw * 0.5;
    wrap(c, S, x, j * bh, (sx, sy) => { c.fillStyle = '#45433f'; c.fillRect(sx - 1.5, sy, 3, bh); c.fillStyle = 'rgba(230,228,222,0.25)'; c.fillRect(sx + 1.5, sy + 2, 2, bh - 4); });
  }
  for (let q = 0; q < 30; q++) wrap(c, S, r() * S, r() * S, (x, y) => { c.fillStyle = 'rgba(40,38,34,0.18)'; c.beginPath(); c.ellipse(x, y, 6 + r() * 14, 3 + r() * 6, r() * 3, 0, Math.PI * 2); c.fill(); });
}

/** Draw something at (x,y) and at its wrapped copies so the tile stays seamless. */
function wrap(_c: C2D, S: number, x: number, y: number, draw: (x: number, y: number) => void) {
  for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) draw(x + dx, y + dy);
}

function buildGround(): HTMLCanvasElement {
  const slot = 512, pad = 16, T = slot - pad * 2;
  const c = canvas(slot * 4, slot * GROUND_ATLAS.rows);
  const cc = ctx2d(c);
  const fbm = makeFbm(31);
  GROUND_PAINTERS.forEach((paint, i) => {
    const t = tile(T, false, paint);
    shade(ctx2d(t.c), T, (u, v) => 0.84 + 0.3 * fbm(u, v, 4, 0), 0.08, 40 + i);
    place(cc, t.c, i % 4, Math.floor(i / 4), slot, pad);
  });
  return c;
}

// ---------------------------------------------------------------- props detail (slot 256, tile 240)

function signFace(p: Pen, S: number, draw: (c: C2D) => void) {
  p.rect(0, 0, S, S, '#f4f4f0');
  draw(p.c);
}

const DETAIL_PAINTERS: ((p: Pen, S: number) => void)[] = [
  // 0 bark
  (p, S) => {
    p.rect(0, 0, S, S, '#6a5340');
    const r = mulberry32(21);
    for (let i = 0; i < 260; i++) {
      const x = r() * S, w = 2 + r() * 5;
      p.c.fillStyle = r() < 0.5 ? 'rgba(40,30,22,0.6)' : 'rgba(150,130,110,0.35)';
      wrap(p.c, S, x, r() * S, (xx, yy) => p.c.fillRect(xx, yy, w, 20 + r() * 60));
    }
  },
  // 1 palm trunk rings
  (p, S) => {
    p.rect(0, 0, S, S, '#8c7a62');
    for (let y = 0; y < S; y += 15) { p.rect(0, y, S, 4, '#5e503f'); p.rect(0, y + 4, S, 2, '#a8977c'); }
  },
  // 2 concrete
  (p, S) => { p.rect(0, 0, S, S, '#b3b0a8'); },
  // 3 galvanised metal
  (p, S) => { p.grad(0, 0, S, S, '#a9adb1', '#8d9196'); for (let x = 0; x < S; x += 3) p.rect(x, 0, 1, S, 'rgba(255,255,255,0.05)'); },
  // 4 painted pole (worn green-grey paint)
  (p, S) => { p.rect(0, 0, S, S, '#5f6f66'); const r = mulberry32(4); for (let i = 0; i < 80; i++) { p.c.fillStyle = 'rgba(120,80,50,0.35)'; p.c.fillRect(r() * S, r() * S, 2 + r() * 8, 2 + r() * 14); } },
  // 5 bus shelter back panel (perforated steel, route board area)
  (p, S) => {
    p.rect(0, 0, S, S, '#3b6f8a');
    for (let y = 6; y < S; y += 10) for (let x = 6; x < S; x += 10) p.rect(x, y, 4, 4, '#2a5065');
    p.rect(20, 20, 200, 60, '#f1efe6');
    p.c.fillStyle = '#1b2a3a'; p.c.font = 'bold 34px Arial, sans-serif'; p.c.textAlign = 'center'; p.c.fillText('BUS STOP', 120, 64);
  },
  // 6 no parking
  (p, S) => signFace(p, S, (c) => {
    c.fillStyle = '#c0251d'; c.beginPath(); c.arc(120, 120, 112, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#2b5ea8'; c.beginPath(); c.arc(120, 120, 88, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#fff'; c.font = 'bold 120px Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('P', 120, 126);
    c.strokeStyle = '#c0251d'; c.lineWidth = 22; c.beginPath(); c.moveTo(56, 56); c.lineTo(184, 184); c.stroke();
  }),
  // 7 speed limit 40
  (p, S) => signFace(p, S, (c) => {
    c.fillStyle = '#c0251d'; c.beginPath(); c.arc(120, 120, 112, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#fff'; c.beginPath(); c.arc(120, 120, 86, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#111'; c.font = 'bold 96px Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('40', 120, 126);
  }),
  // 8 pedestrian crossing (triangle)
  (p, S) => signFace(p, S, (c) => {
    c.fillStyle = '#c0251d'; c.beginPath(); c.moveTo(120, 10); c.lineTo(232, 214); c.lineTo(8, 214); c.closePath(); c.fill();
    c.fillStyle = '#fff'; c.beginPath(); c.moveTo(120, 50); c.lineTo(200, 196); c.lineTo(40, 196); c.closePath(); c.fill();
    c.fillStyle = '#111';
    c.beginPath(); c.arc(120, 100, 12, 0, Math.PI * 2); c.fill();
    c.fillRect(112, 112, 16, 40); c.fillRect(100, 150, 10, 34); c.fillRect(130, 150, 10, 34);
    for (let i = 0; i < 5; i++) c.fillRect(62 + i * 24, 186, 14, 6);
  }),
  // 9 manhole cover
  (p, S) => {
    p.rect(0, 0, S, S, '#56575a');
    const c = p.c;
    c.fillStyle = '#2d2c2a'; c.beginPath(); c.arc(120, 120, 116, 0, Math.PI * 2); c.fill();
    c.strokeStyle = '#4a4844'; c.lineWidth = 5;
    for (let r = 30; r < 110; r += 24) { c.beginPath(); c.arc(120, 120, r, 0, Math.PI * 2); c.stroke(); }
    for (let a = 0; a < 8; a++) { c.beginPath(); c.moveTo(120, 120); c.lineTo(120 + Math.cos(a * 0.785) * 110, 120 + Math.sin(a * 0.785) * 110); c.stroke(); }
  },
  // 10 storm-drain grating / slab
  (p, S) => { p.rect(0, 0, S, S, '#8f8c84'); p.rect(10, 10, S - 20, S - 20, '#1c1b1a'); for (let x = 16; x < S - 16; x += 16) p.rect(x, 10, 7, S - 20, '#4d4b47'); },
  // 11 compound wall: plaster with coping band at the top
  (p, S) => { p.rect(0, 0, S, S, '#e4ddcc'); p.rect(0, 0, S, 26, '#bcb4a2'); p.rect(0, 26, S, 5, '#8f877a'); p.grad(0, 200, S, 40, 'rgba(90,70,50,0)', 'rgba(90,70,50,0.35)'); },
  // 12 MS gate (painted grille)
  (p, S) => {
    p.rect(0, 0, S, S, '#141414');
    for (let x = 4; x < S; x += 16) p.rect(x, 0, 5, S, '#2e3b47');
    for (const y of [6, 110, 228]) p.rect(0, y, S, 8, '#2e3b47');
    for (let x = 12; x < S; x += 32) { p.c.fillStyle = '#c9a23a'; p.c.beginPath(); p.c.moveTo(x, 0); p.c.lineTo(x + 6, -14); p.c.lineTo(x + 12, 0); p.c.fill(); }
  },
  // 13 lamp lens / diffuser
  (p, S) => { p.grad(0, 0, S, S, '#fffbe8', '#e9dfc0'); },
  // 14 metal box (transformer / junction box)
  (p, S) => { p.rect(0, 0, S, S, '#6a7076'); for (let y = 20; y < S; y += 30) p.rect(0, y, S, 6, '#565b60'); p.rect(90, 100, 60, 40, '#e3c23a'); },
  // 15 white
  (p, S) => p.rect(0, 0, S, S, '#ffffff'),
];

function buildDetail(): HTMLCanvasElement {
  const slot = 256, pad = 8, T = slot - pad * 2;
  const c = canvas(slot * 4, slot * 4);
  const cc = ctx2d(c);
  const fbm = makeFbm(55);
  DETAIL_PAINTERS.forEach((paint, i) => {
    const t = tile(T, false, paint);
    const flat = i >= DETAIL.signNoParking && i <= DETAIL.signCrossing || i === DETAIL.white || i === DETAIL.lens;
    if (!flat) shade(ctx2d(t.c), T, (u, v) => 0.85 + 0.28 * fbm(u, v, 4, 0), 0.1, 70 + i);
    place(cc, t.c, i % 4, Math.floor(i / 4), slot, pad);
  });
  return c;
}

// ---------------------------------------------------------------- entry

export function createWorldTextures(): WorldTextures {
  if (typeof document === 'undefined') {
    // tests (node): flat stand-ins
    const all = [white(), white(), white(), white(), white(), white(), white()];
    return { facade: all[0], facadeMask: all[1], ground: all[2], detail: all[3], shop: all[4], shopMask: all[5], street: all[6], dispose: () => all.forEach((t) => t.dispose()) };
  }
  const f = buildFacades();
  const facade = toTexture(f.c, undefined, true);
  const facadeMask = toTexture(f.m, undefined, false);
  const ground = toTexture(buildGround(), undefined, true);
  const detail = toTexture(buildDetail(), undefined, true);
  const sh = buildShops();
  const shop = toTexture(sh.c, undefined, true);
  const shopMask = toTexture(sh.m, undefined, false);
  const street = toTexture(buildStreet(), undefined, true);
  const all = [facade, facadeMask, ground, detail, shop, shopMask, street];
  return { facade, facadeMask, ground, detail, shop, shopMask, street, dispose: () => all.forEach((t) => t.dispose()) };
}
