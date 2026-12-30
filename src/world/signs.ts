import * as THREE from 'three';
import type { Building, Poi, Vec2 } from '../core/types';
import { makeSignMaterial } from './materials';
import type { RingEdge } from './buildings';
import { distPointSeg, hashStr, MeshBuilder } from './util';

export interface SignBuilding {
  b: Building;
  ring: Vec2[];
  edges: RingEdge[];
}

export interface SignPlacement {
  poi: Poi;
  buildingId?: string;
  edgeIndex?: number;
  x: number; y: number; z: number; // centre
  nx: number; nz: number; // facing
  tx: number; tz: number; // 'right' direction as seen by a viewer
  w: number; h: number;
  freeStanding: boolean;
}

const SW = 384;
const SH = 96;

interface Style { bg: string; fg: string; border: string }

const CATS: Record<string, Style> = {};
const def = (cats: string[], s: Style) => cats.forEach((c) => (CATS[c] = s));
def(['pub', 'bar', 'nightclub', 'biergarten', 'lounge', 'brewery'], { bg: '#1b1426', fg: '#ffc94a', border: '#c43d6b' });
def(['restaurant', 'food_court'], { bg: '#9c2420', fg: '#fff1d0', border: '#e8b04a' });
def(['fast_food'], { bg: '#f2c230', fg: '#b3261e', border: '#b3261e' });
def(['cafe', 'ice_cream', 'bakery', 'confectionery', 'pastry', 'tea', 'coffee'], { bg: '#f4e8cf', fg: '#5a3418', border: '#b5753a' });
def(['bank', 'atm', 'insurance', 'estate_agent'], { bg: '#1e4b8f', fg: '#ffffff', border: '#9ec1f0' });
def(['pharmacy', 'hospital', 'clinic', 'doctors', 'dentist', 'hearing_aids', 'optician', 'chemist', 'medical_supply'], { bg: '#f3f7f2', fg: '#17743f', border: '#17743f' });
def(['supermarket', 'convenience', 'greengrocer', 'grocery', 'department_store', 'mall', 'kiosk', 'general'], { bg: '#2a7f3e', fg: '#ffffff', border: '#d9f0a8' });
def(['clothes', 'boutique', 'jewelry', 'shoes', 'fashion_accessories', 'bag', 'tailor', 'fabric'], { bg: '#6b2a6b', fg: '#ffe3f1', border: '#e08fc0' });
def(['school', 'college', 'kindergarten', 'university', 'library', 'coaching'], { bg: '#1f6f6f', fg: '#ffffff', border: '#9fe0d8' });
def(['place_of_worship', 'temple'], { bg: '#c25a1a', fg: '#fff3d0', border: '#ffd35a' });
def(['fuel', 'car_repair', 'car', 'motorcycle', 'bicycle', 'car_wash', 'tyres'], { bg: '#2d3138', fg: '#ffd23a', border: '#ffd23a' });

const FALLBACK: Style[] = [
  { bg: '#e8d9b5', fg: '#3a2a1a', border: '#8a6b3a' },
  { bg: '#3b5b8c', fg: '#fff6e0', border: '#a8c4ee' },
  { bg: '#b8412c', fg: '#fff0d6', border: '#f0b074' },
  { bg: '#2d2f36', fg: '#f0f0f0', border: '#8f9097' },
  { bg: '#e9efe6', fg: '#26543a', border: '#26543a' },
];

function styleFor(poi: Poi): Style {
  return CATS[poi.category] ?? FALLBACK[hashStr(poi.name) % FALLBACK.length];
}

/**
 * Wall a place's sign goes on: a wall of at least 2.2 m that faces the nearest road and is close to the place's
 * map point; otherwise the wall nearest the point. Interiors put the street door on the same wall (frame.ts).
 */
export function pickSignEdge(px: number, pz: number, edges: RingEdge[], road?: { x: number; z: number }): { edge: number; u: number } | undefined {
  let best = -1, bestScore = Infinity, bestAny = -1, bestAnyD = Infinity, bestU = 0;
  edges.forEach((e, i) => {
    if (e.len < 2.2) return;
    const h = distPointSeg(px, pz, e.x0, e.z0, e.x1, e.z1);
    let f = 0;
    if (road) {
      const dx = road.x - h.x, dz = road.z - h.z, l = Math.hypot(dx, dz) || 1;
      f = (e.nx * dx + e.nz * dz) / l;
    }
    if (h.d < bestAnyD) { bestAnyD = h.d; bestAny = i; }
    if (f > 0.15) {
      const score = h.d - 2 * f;
      if (score < bestScore) { bestScore = score; best = i; bestU = h.t * e.len; }
    }
  });
  if (best < 0) {
    if (bestAny < 0) return undefined;
    const e = edges[bestAny];
    return { edge: bestAny, u: distPointSeg(px, pz, e.x0, e.z0, e.x1, e.z1).t * e.len };
  }
  return { edge: best, u: bestU };
}

/** Places whose name is on their own street front (src/interiors/fronts.ts), so they get no board on the building. */
const OWN_FRONT_OSM = new Set([3280223481]); // Bob's Bar: plaque on its compound wall
/** Their buildings: no shop bays or awnings either, the street front stands in front of them. */
export const OWN_FRONT_BUILDINGS = new Set(['bld_w352617403']);

export function placeSigns(
  pois: Poi[],
  buildings: Map<string, SignBuilding>,
  nearbyBuildings: (x: number, z: number) => SignBuilding[],
  nearestRoadPoint: (x: number, z: number) => { x: number; z: number } | undefined
): SignPlacement[] {
  const out: SignPlacement[] = [];
  const occupied = new Map<string, { u0: number; u1: number; tier: number }[]>();
  const named = pois.filter((p) => p.name && p.name.trim().length && !OWN_FRONT_OSM.has(p.osmId));
  for (const poi of named) {
    let sb = poi.buildingId ? buildings.get(poi.buildingId) : undefined;
    if (!sb) {
      let bestD = 14;
      for (const c of nearbyBuildings(poi.x, poi.z)) {
        for (const e of c.edges) {
          const d = distPointSeg(poi.x, poi.z, e.x0, e.z0, e.x1, e.z1).d;
          if (d < bestD) { bestD = d; sb = c; }
        }
      }
    }
    const road = nearestRoadPoint(poi.x, poi.z);
    if (!sb) {
      // free-standing board on a post, facing the road
      let nx = 0, nz = 1;
      if (road) {
        const dx = road.x - poi.x, dz = road.z - poi.z, l = Math.hypot(dx, dz) || 1;
        nx = dx / l; nz = dz / l;
      }
      out.push({ poi, x: poi.x, y: 2.9, z: poi.z, nx, nz, tx: nz, tz: -nx, w: 2.4, h: 0.6, freeStanding: true });
      continue;
    }
    // choose wall
    const { b, edges } = sb;
    const pick = pickSignEdge(poi.x, poi.z, edges, road);
    if (!pick) continue;
    const best = pick.edge, bestU = pick.u;
    const e = edges[best];
    const w = Math.min(6, e.len * 0.92); // shop boards on 100 Feet Road span most of the frontage
    if (w < 1.6) continue;
    const hgt = w / 4;
    const key = b.id + '#' + best;
    const list = occupied.get(key) ?? [];
    occupied.set(key, list);
    const maxTier = b.height >= 7 ? 1 : 0;
    let placed = false;
    for (let tier = 0; tier <= maxTier && !placed; tier++) {
      const shifts = [0, 1, -1, 2, -2];
      for (const sh of shifts) {
        let u = bestU + sh * (w + 0.15);
        u = Math.max(w / 2 + 0.1, Math.min(e.len - w / 2 - 0.1, u));
        const u0 = u - w / 2, u1 = u + w / 2;
        if (list.some((o) => o.tier === tier && u0 < o.u1 + 0.05 && u1 > o.u0 - 0.05)) continue;
        let yc = tier === 0 ? 3.95 : 5.15;
        const topLimit = b.height - 0.3;
        if (yc + hgt / 2 > topLimit) yc = Math.max(hgt / 2 + 2.4, topLimit - hgt / 2);
        if (yc + hgt / 2 > b.height + 0.01) continue;
        list.push({ u0, u1, tier });
        out.push({
          poi, buildingId: b.id, edgeIndex: best,
          x: e.x0 + e.tx * u + e.nx * 0.07, y: yc, z: e.z0 + e.tz * u + e.nz * 0.07,
          nx: e.nx, nz: e.nz, tx: e.tx, tz: e.tz, w, h: hgt, freeStanding: false,
        });
        placed = true;
        break;
      }
    }
  }
  return out;
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxSize: number): number {
  let size = maxSize;
  for (; size > 14; size -= 2) {
    ctx.font = `bold ${size}px "Arial Black", Impact, "Helvetica Neue", Arial, sans-serif`;
    if (ctx.measureText(text).width <= maxW) break;
  }
  return size;
}

function drawSlot(ctx: CanvasRenderingContext2D, poi: Poi, ox: number, oy: number) {
  const st = styleFor(poi);
  ctx.fillStyle = st.bg;
  ctx.fillRect(ox, oy, SW, SH);
  ctx.strokeStyle = st.border;
  ctx.lineWidth = 5;
  ctx.strokeRect(ox + 4, oy + 4, SW - 8, SH - 8);
  ctx.fillStyle = st.fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const text = poi.name.trim();
  const maxW = SW - 30;
  const s1 = fitText(ctx, text, maxW, 62);
  let lines = [text];
  let size = s1;
  if (s1 < 38 && text.includes(' ')) {
    // two lines split nearest the middle
    let bestI = -1, bestD = Infinity;
    for (let i = 0; i < text.length; i++) if (text[i] === ' ' && Math.abs(i - text.length / 2) < bestD) { bestD = Math.abs(i - text.length / 2); bestI = i; }
    const a = text.slice(0, bestI), b = text.slice(bestI + 1);
    const s2 = Math.min(fitText(ctx, a, maxW, 40), fitText(ctx, b, maxW, 40));
    if (s2 > s1 * 0.95) { lines = [a, b]; size = s2; }
  }
  ctx.font = `bold ${size}px "Arial Black", Impact, "Helvetica Neue", Arial, sans-serif`;
  if (lines.length === 1) ctx.fillText(lines[0], ox + SW / 2, oy + SH / 2 + 2, maxW);
  else {
    ctx.fillText(lines[0], ox + SW / 2, oy + SH / 2 - size * 0.5 + 2, maxW);
    ctx.fillText(lines[1], ox + SW / 2, oy + SH / 2 + size * 0.55 + 2, maxW);
  }
}

export interface SignMesh {
  mesh: THREE.Mesh;
  dispose(): void;
  /** index ranges grouped by building id (for hide/show) */
  ranges: Map<string, { start: number; count: number }[]>;
}

export function buildSignMesh(placements: SignPlacement[]): SignMesh | undefined {
  const list = placements.slice(0, 200);
  if (!list.length || typeof document === 'undefined') return undefined;
  const cols = Math.min(5, list.length);
  const rows = Math.ceil(list.length / cols);
  const W = cols * SW, H = rows * SH;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  const mb = new MeshBuilder({ uv: true });
  const ranges = new Map<string, { start: number; count: number }[]>();
  const white: [number, number, number] = [1, 1, 1];
  list.forEach((p, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    drawSlot(ctx, p.poi, c * SW, r * SH);
    const u0 = (c * SW) / W, u1 = ((c + 1) * SW) / W;
    const v1 = 1 - (r * SH) / H, v0 = 1 - ((r + 1) * SH) / H;
    const hw = p.w / 2, hh = p.h / 2;
    const start = mb.idx.length;
    const P = (s: number, y: number): [number, number, number] => [p.x + p.tx * hw * s, p.y + y, p.z + p.tz * hw * s];
    mb.quadF(P(-1, -hh), P(1, -hh), P(1, hh), P(-1, hh), white, p.nx, 0, p.nz);
    // quadF may reorder vertices; recompute uvs by writing them explicitly for the 4 vertices just added
    const base = mb.vertexCount - 4;
    const setUv = (vi: number, s: number, y: number) => {
      const px = mb.pos[vi * 3], py = mb.pos[vi * 3 + 1], pz = mb.pos[vi * 3 + 2];
      const sx = Math.round(((px - p.x) * p.tx + (pz - p.z) * p.tz) / hw);
      const sy = Math.round((py - p.y) / hh);
      void s; void y;
      mb.uv![vi * 2] = sx < 0 ? u0 : u1;
      mb.uv![vi * 2 + 1] = sy < 0 ? v0 : v1;
    };
    for (let k = 0; k < 4; k++) setUv(base + k, 0, 0);
    if (p.freeStanding) {
      // board backing
      const bx = p.x - p.nx * 0.06, bz = p.z - p.nz * 0.06;
      mb.quadF([bx - p.tx * (hw + 0.05), p.y - hh - 0.05, bz - p.tz * (hw + 0.05)], [bx + p.tx * (hw + 0.05), p.y - hh - 0.05, bz + p.tz * (hw + 0.05)], [bx + p.tx * (hw + 0.05), p.y + hh + 0.05, bz + p.tz * (hw + 0.05)], [bx - p.tx * (hw + 0.05), p.y + hh + 0.05, bz - p.tz * (hw + 0.05)], [0.1, 0.1, 0.1], p.nx, 0, p.nz);
      const b2 = mb.vertexCount - 4;
      for (let k = 0; k < 4; k++) { mb.uv![(b2 + k) * 2] = u0 + 0.001; mb.uv![(b2 + k) * 2 + 1] = v0 + 0.001; }
    }
    if (p.buildingId) {
      const l = ranges.get(p.buildingId) ?? [];
      l.push({ start, count: mb.idx.length - start });
      ranges.set(p.buildingId, l);
    }
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  const mat = makeSignMaterial(tex);
  const geo = mb.toGeometry();
  geo.setAttribute('uv', geo.getAttribute('aWuv'));
  geo.deleteAttribute('aWuv');
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = true;
  return {
    mesh, ranges,
    dispose() {
      geo.dispose();
      mat.dispose();
      tex.dispose();
    },
  };
}
