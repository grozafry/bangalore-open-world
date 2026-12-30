import * as THREE from 'three';
import { pointInPoly } from '../core/collision';
import type { Building, Poi, Vec2 } from '../core/types';
import { SHOP } from './textures';
import { MeshBuilder, mixC, mulberry32, parseColour, rgb, scaleC, signedArea, type P3, type RGB } from './util';

const PALETTE: [RGB, number][] = [
  [rgb(0xefe3c2), 3], [rgb(0xf1dd8a), 2], [rgb(0xe8a58c), 1.5], [rgb(0xb9dcc3), 1], [rgb(0xa7cbe6), 1],
  [rgb(0xeceae2), 3], [rgb(0xc8745a), 1], [rgb(0xeab9c0), 1], [rgb(0xf2c9a0), 1.5], [rgb(0xbdbab2), 2],
  [rgb(0xd6a85a), 1], [rgb(0xc5d6a0), 1], [rgb(0xb89878), 1],
];
const PAL_TOTAL = PALETTE.reduce((a, p) => a + p[1], 0);
const ROOFS: RGB[] = [rgb(0x8a8680), rgb(0x9b958b), rgb(0x7e7a74), rgb(0x8f7f72), rgb(0x4d4d50), rgb(0xa5584a)];
const AWNING: RGB[] = [rgb(0xb23a30), rgb(0x2e6f8e), rgb(0xd9a21b), rgb(0x2f7a4a), rgb(0xc8662b), rgb(0x7a3f6b), rgb(0xeee0c0)];
const TANK = rgb(0x1c1e22);
const TANK_LID = rgb(0x2c2f35);
const STAND = rgb(0x77746e);
const AC_BODY = rgb(0xd9d8d2);
const OFFICE = new Set(['office', 'commercial', 'hotel', 'hospital', 'mall']);
/** facade kinds (aB.y), see materials.ts buildingMaterial */
const K_PLAIN = 0, K_RES = 1, K_SHOP = 2, K_OFFICE = 3, K_TILE = 4, K_SHOP_BAY = 10;

const TRADES: [number, string[]][] = [
  [SHOP.cafe, ['cafe', 'coffee', 'tea', 'ice_cream', 'bakery', 'pastry', 'confectionery', 'juice', 'dessert', 'chocolate']],
  [SHOP.restaurant, ['restaurant', 'fast_food', 'food_court', 'bbq']],
  [SHOP.clothes, ['clothes', 'boutique', 'fashion', 'fashion_accessories', 'tailor', 'fabric', 'bag', 'sports', 'department_store', 'baby_goods', 'gift']],
  [SHOP.shoes, ['shoes', 'shoe_repair']],
  [SHOP.pharmacy, ['pharmacy', 'chemist', 'clinic', 'doctors', 'dentist', 'medical_supply', 'optician', 'hearing_aids', 'hospital', 'veterinary']],
  [SHOP.grocery, ['supermarket', 'convenience', 'greengrocer', 'grocery', 'general', 'kiosk', 'deli', 'butcher', 'variety_store', 'dairy', 'spices', 'frozen_food', 'water']],
  [SHOP.electronics, ['electronics', 'mobile_phone', 'computer', 'telecommunication', 'appliance', 'hifi', 'camera', 'electrical', 'video_games']],
  [SHOP.bank, ['bank', 'atm', 'bureau_de_change', 'money_lender', 'insurance', 'money_transfer']],
  [SHOP.jewellery, ['jewelry', 'jewellery', 'watches']],
  [SHOP.salon, ['hairdresser', 'beauty', 'cosmetics', 'massage', 'spa', 'tattoo', 'perfumery']],
  [SHOP.books, ['books', 'stationery', 'newsagent']],
  [SHOP.bar, ['bar', 'pub', 'nightclub', 'biergarten', 'lounge', 'brewery', 'alcohol', 'wine']],
  [SHOP.general, ['hardware', 'furniture', 'doityourself', 'paint', 'motorcycle', 'car_repair', 'car_parts', 'tyres', 'bicycle', 'houseware', 'interior_decoration']],
  [SHOP.glass, ['travel_agency', 'estate_agent', 'office', 'coworking', 'courier', 'photo', 'copyshop', 'laundry', 'dry_cleaning']],
];
const TRADE_TILE = new Map<string, number>();
for (const [t, cats] of TRADES) for (const c of cats) TRADE_TILE.set(c, t);

/** Shopfront atlas tile for a bay with no known trade: closed shutters, plain glass or an open general store. */
function unknownShop(rnd: () => number): number {
  const r = rnd();
  return r < 0.3 ? SHOP.shutterGrey : r < 0.48 ? SHOP.shutterPainted : r < 0.7 ? SHOP.glass : SHOP.general;
}

/** Shopfront atlas tile for a POI from its OSM shop / amenity / cuisine tags (stylised, not the real shopfront). */
export function shopTileFor(poi: Poi, rnd: () => number): number {
  const keys = [poi.category, poi.tags.shop, poi.tags.amenity, poi.tags.healthcare, poi.tags.craft];
  for (const k of keys) {
    const t = k ? TRADE_TILE.get(k) : undefined;
    if (t !== undefined) return t === SHOP.restaurant && rnd() < 0.35 ? SHOP.cafe : t;
  }
  return unknownShop(rnd);
}

/** A trade along a shop wall: distance along the edge and its shopfront tile. */
export interface ShopSpot { u: number; tile: number }
const T_AC = 7, T_DOOR = 13;

/** One facade tile stretched over a quad (aB kind 4). */
function tileQuad(mb: MeshBuilder, a: P3, b: P3, c: P3, d: P3, tile: number, col: RGB) {
  const prev = mb.curAB;
  mb.curAB = [tile / 16, K_TILE, 1, 0];
  mb.quad(a, b, c, d, col, [[0.002, 0.002], [0.998, 0.002], [0.998, 0.998], [0.002, 0.998]]);
  mb.curAB = prev;
}

export interface RingEdge {
  x0: number; z0: number; x1: number; z1: number;
  len: number;
  tx: number; tz: number;
  nx: number; nz: number; // outward normal
}

/** Orientation-normalised ring: outward normal of edge (t) is (-tz, tx). Removes duplicate points. */
export function normalizeRing(fp: Vec2[]): Vec2[] {
  const r: Vec2[] = [];
  for (const p of fp) {
    const q = r[r.length - 1];
    if (!q || Math.hypot(q[0] - p[0], q[1] - p[1]) > 0.05) r.push(p);
  }
  if (r.length > 1 && Math.hypot(r[0][0] - r[r.length - 1][0], r[0][1] - r[r.length - 1][1]) < 0.05) r.pop();
  if (r.length < 3) return r;
  return signedArea(r) > 0 ? r.slice().reverse() : r;
}

export function ringEdges(ring: Vec2[]): RingEdge[] {
  const e: RingEdge[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1e-6;
    const tx = dx / len, tz = dz / len;
    e.push({ x0: a[0], z0: a[1], x1: b[0], z1: b[1], len, tx, tz, nx: -tz, nz: tx });
  }
  return e;
}

export function pickPlaster(rnd: () => number): RGB {
  let r = rnd() * PAL_TOTAL;
  for (const [c, w] of PALETTE) {
    r -= w;
    if (r <= 0) return c;
  }
  return PALETTE[0][0];
}

function insetRing(ring: Vec2[], edges: RingEdge[], d: number): Vec2[] {
  const out: Vec2[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = edges[(i + n - 1) % n], b = edges[i];
    let mx = a.nx + b.nx, mz = a.nz + b.nz;
    const k = 1 + a.nx * b.nx + a.nz * b.nz;
    if (k < 0.3) { mx = b.nx; mz = b.nz; } else { mx /= k; mz /= k; }
    out.push([ring[i][0] - mx * d, ring[i][1] - mz * d]);
  }
  return out;
}

function triangulate(mb: MeshBuilder, ring: Vec2[], y: number, col: RGB) {
  if (ring.length === 3 || ring.length === 4) {
    const P = (i: number): P3 => [ring[i][0], y, ring[i][1]];
    const up = (a: P3, b: P3, c: P3) => ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) >= 0 ? mb.tri(a, b, c, col) : mb.tri(a, c, b, col));
    up(P(0), P(1), P(2));
    if (ring.length === 4) up(P(0), P(2), P(3));
    return;
  }
  const tris = THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p[0], p[1])), []);
  for (const t of tris) {
    const a: P3 = [ring[t[0]][0], y, ring[t[0]][1]], b: P3 = [ring[t[1]][0], y, ring[t[1]][1]], c: P3 = [ring[t[2]][0], y, ring[t[2]][1]];
    if ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) >= 0) mb.tri(a, b, c, col);
    else mb.tri(a, c, b, col);
  }
}

export interface BuildingResult {
  idxStart: number;
  idxCount: number;
}

/** shopEdges: wall index -> known trades along that wall (empty list = shop frontage with unknown trades). */
export function addBuilding(mb: MeshBuilder, b: Building, ring: Vec2[], shopEdges: Map<number, ShopSpot[]>): BuildingResult {
  const idxStart = mb.idx.length;
  const rnd = mulberry32(b.seed);
  const edges = ringEdges(ring);
  const base = Math.max(0, b.minHeight || 0);
  const h = Math.max(b.height, base + 2.4);
  let rows = Math.max(1, b.levels || Math.round(h / 3.3));
  let fh = (h - base) / rows;
  if (fh > 4.6) { rows = Math.max(1, Math.round((h - base) / 3.6)); fh = (h - base) / rows; }
  else if (fh < 2.6) { rows = Math.max(1, Math.round((h - base) / 3.2)); fh = (h - base) / rows; }

  const own = b.colour ? parseColour(b.colour) : undefined;
  let wall = own ?? pickPlaster(rnd);
  const tweak = 0.94 + rnd() * 0.1;
  wall = scaleC(wall, tweak);
  const lip = mixC(wall, [1, 1, 1], 0.2);
  const roofCol = ROOFS[Math.floor(rnd() * ROOFS.length)];
  const litProb = 0.25 + rnd() * 0.55;
  const noWindows = h < 3.0;
  const office = h >= 22 || (OFFICE.has(b.kind) && rows >= 4);
  const styleSeed = rnd();
  const acChance = office ? 0.1 : 0.06 + rnd() * 0.08;

  let perim = 0;
  for (const e of edges) perim += e.len;
  const area = Math.abs(signedArea(ring));
  const parapet = area >= 24 && (2 * area) / perim > 1.5 && ring.length <= 24;
  const lipH = 0.55;

  // walls (one textured quad per wall; windows / shopfronts come from the facade atlas)
  const ledge = scaleC(lip, 0.95);
  edges.forEach((e, i) => {
    if (e.len < 0.05) return;
    const shop = shopEdges.has(i);
    const kind = noWindows || e.len < 1.2 ? K_PLAIN : shop ? K_SHOP : office ? K_OFFICE : K_RES;
    const cols = Math.max(1, Math.round(e.len / 3.1));
    // same style on every wall of a building, different bay pattern per wall
    const seed = (Math.floor(styleSeed * 4) + rnd() * 0.999) / 4;
    const v0 = base / fh, v1 = h / fh;
    if (kind === K_SHOP) {
      // ground floor: one quad per bay, each showing the trade of the nearest POI on this wall (or a seeded unknown front)
      const spots = shopEdges.get(i) ?? [];
      const bw = e.len / cols;
      for (let c = 0; c < cols; c++) {
        const uc = (c + 0.5) * bw;
        let tile = -1, best = Math.max(bw * 1.1, 2.6);
        for (const sp of spots) if (Math.abs(sp.u - uc) < best) { best = Math.abs(sp.u - uc); tile = sp.tile; }
        if (tile < 0) tile = unknownShop(rnd);
        mb.curAB = [seed, K_SHOP_BAY + tile, fh, litProb];
        const P = (u: number, y: number): P3 => [e.x0 + e.tx * u, y, e.z0 + e.tz * u];
        mb.quad(P(c * bw, base), P((c + 1) * bw, base), P((c + 1) * bw, base + fh), P(c * bw, base + fh), wall, [[c, v0], [c + 1, v0], [c + 1, v0 + 1], [c, v0 + 1]]);
      }
      if (rows > 1) {
        mb.curAB = [seed, office ? K_OFFICE : K_RES, fh, litProb];
        mb.quad([e.x0, base + fh, e.z0], [e.x1, base + fh, e.z1], [e.x1, h, e.z1], [e.x0, h, e.z0], wall, [[0, v0 + 1], [cols, v0 + 1], [cols, v1], [0, v1]]);
      }
    } else {
      mb.curAB = [seed, kind, fh, litProb];
      mb.quad([e.x0, base, e.z0], [e.x1, base, e.z1], [e.x1, h, e.z1], [e.x0, h, e.z0], wall, [[0, v0], [cols, v0], [cols, v1], [0, v1]]);
    }
    mb.curAB = [0, K_PLAIN, 1, 0];
    if (parapet) mb.quad([e.x0, h, e.z0], [e.x1, h, e.z1], [e.x1, h + lipH, e.z1], [e.x0, h + lipH, e.z0], lip);
    if (kind !== K_RES && kind !== K_SHOP) return;
    // chajja: concrete sunshade ledge over the windows of each floor
    const P = (u: number, out: number, y: number): P3 => [e.x0 + e.tx * u + e.nx * out, y, e.z0 + e.tz * u + e.nz * out];
    for (let r = shop ? 1 : 0; r < rows; r++) {
      const y = base + fh * (r + 0.76);
      if (y > h - 0.4) break;
      const d = 0.42, t = 0.08;
      mb.quadF(P(0, 0, y + t), P(e.len, 0, y + t), P(e.len, d, y + t), P(0, d, y + t), ledge, 0, 1, 0);
      mb.quadF(P(0, d, y), P(e.len, d, y), P(e.len, d, y + t), P(0, d, y + t), ledge, e.nx, 0, e.nz);
      mb.quadF(P(0, 0, y), P(e.len, 0, y), P(e.len, d, y), P(0, d, y), scaleC(ledge, 0.7), 0, -1, 0);
    }
    // split-AC outdoor units hung beside some windows
    if (e.len < 3) return;
    for (let r = shop ? 1 : 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (rnd() > acChance) continue;
        const u = ((c + (rnd() < 0.5 ? 0.12 : 0.88)) / cols) * e.len;
        const y = base + fh * r + 0.35;
        const aw = 0.8, ah = 0.55, ad = 0.28;
        const A = (du: number, out: number, dy: number) => P(u + du, out, y + dy);
        mb.curAB = [0, K_PLAIN, 1, 0];
        mb.quadF(A(-aw / 2, 0, ah), A(aw / 2, 0, ah), A(aw / 2, ad, ah), A(-aw / 2, ad, ah), AC_BODY, 0, 1, 0);
        mb.quadF(A(-aw / 2, 0, 0), A(-aw / 2, ad, 0), A(-aw / 2, ad, ah), A(-aw / 2, 0, ah), AC_BODY, -e.tx, 0, -e.tz);
        mb.quadF(A(aw / 2, 0, 0), A(aw / 2, ad, 0), A(aw / 2, ad, ah), A(aw / 2, 0, ah), AC_BODY, e.tx, 0, e.tz);
        mb.quadF(A(-aw / 2, 0, 0), A(aw / 2, 0, 0), A(aw / 2, ad, 0), A(-aw / 2, ad, 0), scaleC(AC_BODY, 0.6), 0, -1, 0);
        tileQuad(mb, A(-aw / 2, ad, 0), A(aw / 2, ad, 0), A(aw / 2, ad, ah), A(-aw / 2, ad, ah), T_AC, [1, 1, 1]);
        if (rnd() < 0.5) mb.quadF(A(-0.02, ad * 0.5, -0.9), A(0.02, ad * 0.5, -0.9), A(0.02, ad * 0.5, 0), A(-0.02, ad * 0.5, 0), rgb(0x2a2a2a), e.nx, 0, e.nz); // drain pipe
      }
    }
  });
  mb.curAB = [0, K_PLAIN, 1, 0];

  // roof + parapet
  let roofRing = ring;
  if (parapet) {
    const q = insetRing(ring, edges, 0.28);
    roofRing = q;
    edges.forEach((e, i) => {
      const j = (i + 1) % ring.length;
      mb.quadF([ring[i][0], h + lipH, ring[i][1]], [ring[j][0], h + lipH, ring[j][1]], [q[j][0], h + lipH, q[j][1]], [q[i][0], h + lipH, q[i][1]], lip, 0, 1, 0);
      mb.quadF([q[i][0], h, q[i][1]], [q[j][0], h, q[j][1]], [q[j][0], h + lipH, q[j][1]], [q[i][0], h + lipH, q[i][1]], scaleC(lip, 0.88), -e.nx, 0, -e.nz);
    });
  }
  triangulate(mb, roofRing, h, roofCol);

  // rooftop clutter
  if (area >= 40 && h < 45) {
    const clutterRing = parapet ? roofRing : insetRing(ring, edges, 0.3);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of ring) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minZ = Math.min(minZ, p[1]); maxZ = Math.max(maxZ, p[1]); }
    const spot = (clear: number): [number, number] | undefined => {
      for (let t = 0; t < 14; t++) {
        const x = minX + rnd() * (maxX - minX), z = minZ + rnd() * (maxZ - minZ);
        if (!pointInPoly(x, z, clutterRing)) continue;
        let ok = true;
        for (const e of edges) {
          const d = (x - e.x0) * e.nx + (z - e.z0) * e.nz;
          if (-d < clear) { // distance inside the wall line (outward normal -> inside is negative)
            const along = (x - e.x0) * e.tx + (z - e.z0) * e.tz;
            if (along > -clear && along < e.len + clear) { ok = false; break; }
          }
        }
        if (ok) return [x, z];
      }
      return undefined;
    };
    const nTanks = rnd() < 0.8 ? (area > 180 && rnd() < 0.5 ? 2 : 1) : 0;
    for (let k = 0; k < nTanks; k++) {
      const p = spot(1.1);
      if (!p) break;
      const r = 0.55 + rnd() * 0.2;
      mb.box(p[0], h, p[1], 1.2, 0.3, 1.2, STAND, 0);
      mb.prism(p[0], h + 0.3, p[1], r, r * 0.94, 1.15, 10, TANK, TANK, false);
      mb.prism(p[0], h + 1.45, p[1], r * 0.94, r * 0.4, 0.22, 10, TANK_LID, TANK_LID, true);
    }
    if (b.levels >= 2 && area > 55 && rnd() < 0.65) {
      const p = spot(1.8);
      if (p) {
        // staircase headroom with its door
        const rot = Math.atan2(edges[0].tz, edges[0].tx) * -1;
        const sc = mixC(wall, [0.8, 0.8, 0.8], 0.2);
        mb.box(p[0], h, p[1], 2.2, 2.4, 2.4, sc, rot, lip);
        const c = Math.cos(rot), s = Math.sin(rot);
        const L = (lx: number, lz: number, y: number): P3 => [p[0] + lx * c + lz * s, y, p[1] - lx * s + lz * c];
        tileQuad(mb, L(-0.55, 1.21, h), L(0.55, 1.21, h), L(0.55, 1.21, h + 2.1), L(-0.55, 1.21, h + 2.1), T_DOOR, sc);
        // flat slab overhang over the door
        mb.quadF(L(-0.8, 1.2, h + 2.4), L(0.8, 1.2, h + 2.4), L(0.8, 1.75, h + 2.4), L(-0.8, 1.75, h + 2.4), lip, 0, 1, 0);
        mb.quadF(L(-0.8, 1.2, h + 2.3), L(0.8, 1.2, h + 2.3), L(0.8, 1.75, h + 2.3), L(-0.8, 1.75, h + 2.3), scaleC(lip, 0.6), 0, -1, 0);
      }
    }
    if (rnd() < 0.25) {
      const p = spot(0.8);
      if (p) mb.box(p[0], h, p[1], 0.9, 0.6, 0.6, rgb(0xb8b6b0), rnd() * 3, rgb(0xcfcdc7)); // AC / box
    }
  }

  // awnings over shopfronts
  if (h >= 4.2) {
    shopEdges.forEach((_spots, i) => {
      const e = edges[i];
      if (!e || e.len < 3) return;
      let u = 0.35;
      while (u + 2.4 < e.len) {
        const bw = Math.min(e.len - u - 0.3, 2.8 + rnd() * 1.6);
        if (bw < 2.2) break;
        if (rnd() < 0.72) {
          const col = AWNING[Math.floor(rnd() * AWNING.length)];
          const P = (uu: number, out: number, y: number): P3 => [e.x0 + e.tx * uu + e.nx * out, y, e.z0 + e.tz * uu + e.nz * out];
          mb.quadF(P(u, 0.02, 3.2), P(u + bw, 0.02, 3.2), P(u + bw, 1.15, 2.75), P(u, 1.15, 2.75), col, e.nx * 0.45, 0.9, e.nz * 0.45);
          mb.quadF(P(u, 1.15, 2.75), P(u + bw, 1.15, 2.75), P(u + bw, 1.15, 2.45), P(u, 1.15, 2.45), scaleC(col, 0.85), e.nx, 0, e.nz);
          mb.quadF(P(u, 0.02, 3.2), P(u + bw, 0.02, 3.2), P(u + bw, 1.15, 2.75), P(u, 1.15, 2.75), scaleC(col, 0.4), 0, -1, 0);
        }
        u += bw + 0.3;
      }
    });
  }

  return { idxStart, idxCount: mb.idx.length - idxStart };
}
