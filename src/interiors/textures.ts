// Canvas-drawn surface pictures for interiors (all drawn here, no photo pixels): octagon-and-dot floor tiles,
// black-and-white pebble mosaic, and a black line-drawing mural on a white wall. Canvases are cached per pattern.
import * as THREE from 'three';
import type { DecalDef, FloorPattern } from './schema';

const cache = new Map<string, HTMLCanvasElement>();

function canvas(key: string, w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): HTMLCanvasElement | undefined {
  if (typeof document === 'undefined') return undefined;
  const hit = cache.get(key);
  if (hit) return hit;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const c = cv.getContext('2d');
  if (!c) return undefined;
  draw(c);
  cache.set(key, cv);
  return cv;
}

/** Small deterministic random (same picture every load). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/** One 0.3 m tile: off-white with faint grout, a quarter of a black diamond in each corner (they meet into diamonds). */
function octagonDot(c: CanvasRenderingContext2D) {
  const s = 256, r = rng(7);
  c.fillStyle = '#eeede8'; c.fillRect(0, 0, s, s);
  for (let i = 0; i < 400; i++) { c.fillStyle = `rgba(${r() < 0.5 ? '200,198,190' : '255,255,255'},${0.15 + r() * 0.2})`; c.fillRect(r() * s, r() * s, 2 + r() * 6, 2 + r() * 6); }
  c.strokeStyle = 'rgba(150,146,138,0.55)'; c.lineWidth = 3; c.strokeRect(0, 0, s, s);
  const k = s * 0.2;
  c.fillStyle = '#151515';
  for (const [x, y] of [[0, 0], [s, 0], [0, s], [s, s]]) {
    c.beginPath(); c.moveTo(x - k, y); c.lineTo(x, y - k); c.lineTo(x + k, y); c.lineTo(x, y + k); c.closePath(); c.fill();
  }
}

/** Black pebbles with white pebble rings and half-circles (Portuguese-pavement style), tiles seamlessly per 1.6 m. */
function pebbles(c: CanvasRenderingContext2D) {
  const s = 512, r = rng(11);
  c.fillStyle = '#1b1b1b'; c.fillRect(0, 0, s, s);
  const white = (x: number, y: number) => {
    const cx = s / 2, cy = s / 2;
    const d = Math.hypot(((x % s) + s) % s - cx, ((y % s) + s) % s - cy);
    const qx = ((x % (s / 2)) + s / 2) % (s / 2), qy = ((y % (s / 2)) + s / 2) % (s / 2);
    const dq = Math.hypot(qx, qy), dq2 = Math.hypot(qx - s / 2, qy - s / 2);
    return (d > 120 && d < 160) || d < 50 || dq < 60 || dq2 < 60 ? 1 : 0;
  };
  for (let y = 0; y < s; y += 9) for (let x = (y / 9) % 2 ? 0 : 4; x < s; x += 9) {
    const w = white(x, y);
    const v = w ? 215 + r() * 35 : 18 + r() * 30;
    c.fillStyle = `rgb(${v},${v - (w ? 4 : 0)},${v - (w ? 10 : 0)})`;
    c.beginPath();
    const n = 5 + Math.floor(r() * 3), rad = 3.2 + r() * 1.6;
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2 + r() * 0.6; const rr = rad * (0.7 + r() * 0.4); c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
    c.closePath(); c.fill();
  }
}

/** Our own line drawing: a reclining figure raising a glass, a bottle, leaves and a few loose loops. */
function mural(c: CanvasRenderingContext2D) {
  const W = 1024, H = 512;
  c.fillStyle = '#f3f1ec'; c.fillRect(0, 0, W, H);
  c.strokeStyle = '#111'; c.lineCap = 'round'; c.lineJoin = 'round';
  const path = (w: number, f: () => void) => { c.lineWidth = w; c.beginPath(); f(); c.stroke(); };
  // head and face profile
  path(7, () => { c.arc(300, 170, 70, Math.PI * 0.9, Math.PI * 2.35); });
  path(6, () => { c.moveTo(352, 210); c.quadraticCurveTo(372, 232, 356, 246); c.quadraticCurveTo(372, 262, 350, 278); c.quadraticCurveTo(320, 300, 280, 286); });
  path(5, () => { c.arc(326, 168, 12, 0, Math.PI * 2); });
  path(5, () => { c.moveTo(250, 120); c.bezierCurveTo(220, 60, 330, 40, 360, 110); });
  // body reclining to the left, arm raised with a glass
  path(7, () => { c.moveTo(280, 286); c.bezierCurveTo(240, 340, 160, 360, 60, 380); });
  path(7, () => { c.moveTo(300, 300); c.bezierCurveTo(360, 360, 520, 380, 640, 360); c.bezierCurveTo(720, 350, 800, 380, 900, 430); });
  path(7, () => { c.moveTo(420, 345); c.bezierCurveTo(460, 280, 500, 210, 560, 170); });
  path(6, () => { c.moveTo(560, 170); c.lineTo(600, 150); c.moveTo(560, 170); c.lineTo(590, 190); });
  path(5, () => { c.moveTo(585, 80); c.lineTo(600, 160); c.lineTo(650, 160); c.lineTo(665, 80); c.closePath(); });
  path(4, () => { c.moveTo(592, 112); c.lineTo(658, 112); });
  // bottle and a round table
  path(6, () => { c.moveTo(760, 330); c.lineTo(760, 230); c.quadraticCurveTo(760, 200, 778, 190); c.lineTo(778, 140); c.lineTo(798, 140); c.lineTo(798, 190); c.quadraticCurveTo(816, 200, 816, 230); c.lineTo(816, 330); c.closePath(); });
  path(5, () => { c.ellipse(790, 345, 120, 22, 0, 0, Math.PI * 2); });
  path(5, () => { c.moveTo(790, 367); c.lineTo(790, 470); c.moveTo(740, 470); c.lineTo(840, 470); });
  // leaves and loops
  for (const [x, y, a] of [[930, 90, 0.4], [970, 150, -0.3], [900, 180, 0.9], [120, 90, -0.6], [80, 160, 0.3]]) {
    c.save(); c.translate(x, y); c.rotate(a);
    path(4, () => { c.moveTo(-40, 0); c.quadraticCurveTo(0, -30, 40, 0); c.quadraticCurveTo(0, 30, -40, 0); c.moveTo(-40, 0); c.lineTo(40, 0); });
    c.restore();
  }
  path(3, () => { c.moveTo(440, 60); c.bezierCurveTo(480, 20, 520, 100, 480, 110); c.bezierCurveTo(440, 120, 470, 40, 520, 50); });
  path(3, () => { c.moveTo(150, 250); c.bezierCurveTo(120, 210, 200, 200, 190, 240); });
}

function texture(cv: HTMLCanvasElement, repeatX: number, repeatY: number): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatY);
  t.anisotropy = 8;
  return t;
}

/** Floor texture in metres (the slab's UVs are its plan coordinates). */
export function floorPatternTexture(p: FloorPattern): THREE.CanvasTexture | undefined {
  const tile = 0.32;
  const cv = p === 'octagon_dot' ? canvas('octagon_dot', 256, 256, octagonDot) : undefined;
  return cv ? texture(cv, 1 / tile, 1 / tile) : undefined;
}

/** Texture for a decal (repeats sized to the decal so patterns keep their real scale). */
export function decalTexture(d: DecalDef): THREE.CanvasTexture | undefined {
  if (d.pattern === 'pebble_mosaic') { const cv = canvas('pebbles', 512, 512, pebbles); return cv ? texture(cv, d.width / 1.6, d.height / 1.6) : undefined; }
  if (d.pattern === 'mural') { const cv = canvas('mural', 1024, 512, mural); return cv ? texture(cv, 1, 1) : undefined; }
  return undefined;
}
