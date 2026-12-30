import type { Building, Poi, Vec2 } from '../core/types';
import type { RingEdge } from './buildings';
import { SURF } from './materials';
import { MAIN_NAMES, type RoadIndex } from './roadData';
import { FOOT_Y } from './roadsBuild';
import type { MeshBuilder, P3, RGB } from './util';

/**
 * Paved shop forecourts: the strip between a shop's road-facing wall and the footpath is cast concrete
 * (not lawn) on commercial frontages, as on 100 Feet Road, CMH Road, 12th Main, Old Airport Road, Double Road, 80 Feet Road.
 * Decided from OSM data only: shop / amenity places on the building, building=retail|commercial|office|hotel,
 * a commercial landuse around it, or a non-house building whose frontage is one of the main commercial streets.
 */

/** Places that sit in compounds (walls, gardens) rather than open shop fronts. */
const NOT_SHOPS = new Set([
  'place_of_worship', 'school', 'college', 'kindergarten', 'university', 'hospital', 'nursing_home', 'library', 'police',
  'community_centre', 'social_facility', 'grave_yard', 'monastery', 'research_institute', 'public_building', 'childcare',
  'animal_shelter', 'post_box', 'toilets', 'vacant', 'fixme',
]);
const SHOP_KINDS = new Set(['retail', 'commercial', 'shop', 'supermarket', 'kiosk', 'mall', 'shopping_centre', 'office', 'hotel']);
const HOMES = new Set(['house', 'residential', 'apartments', 'detached', 'semidetached_house', 'bungalow', 'terrace']);

/** Step up at the shop line: granite edge, 0.4 m deep, low enough that the door step of an entrance sits on it. */
export const STEP_H = 0.06;
const STEP_D = 0.4;
const MAX_DEPTH = 15;

export function isCommercial(b: Building, pois: Poi[]): boolean {
  if (pois.some((p) => !NOT_SHOPS.has(p.category))) return true;
  if (SHOP_KINDS.has(b.kind)) return true;
  const landuse = (b as Building & { landuse?: string }).landuse;
  if (landuse === 'commercial' || landuse === 'retail') return true;
  return !!b.frontage && MAIN_NAMES.has(b.frontage) && !HOMES.has(b.kind) && !pois.length;
}

/** One paved strip in front of a wall: u along the wall from (x0,z0), v outward; depth0 / depth1 at u0 / u1. */
export interface Forecourt {
  buildingId: string;
  edge: number;
  x0: number; z0: number; tx: number; tz: number; nx: number; nz: number;
  len: number; // wall length (the step runs 0..len)
  u0: number; u1: number; // paved span (may run past the wall ends to close gaps between shops)
  depth0: number; depth1: number;
}

export interface ForecourtBuilding { b: Building; edges: RingEdge[]; pois: Poi[] }

/**
 * Forecourt strips of one building. `blocked(x, z)` is true inside any building (so a strip never runs into a
 * neighbour); `green(x, z)` is true on OSM-mapped grass, which stays grass.
 */
export function forecourtsFor(rec: ForecourtBuilding, index: RoadIndex, blocked: (x: number, z: number) => boolean, green: (x: number, z: number) => boolean): Forecourt[] {
  if (!isCommercial(rec.b, rec.pois)) return [];
  const out: Forecourt[] = [];
  rec.edges.forEach((e, i) => {
    if (e.len < 2) return;
    const mx = (e.x0 + e.x1) / 2, mz = (e.z0 + e.z1) / 2;
    const h = index.nearest(mx, mz, 30, { drivableOnly: true });
    if (!h) return;
    const dx = h.x - mx, dz = h.z - mz, l = Math.hypot(dx, dz) || 1;
    const cos = (e.nx * dx + e.nz * dz) / l;
    if (cos < 0.6) return;
    // outward distance from the wall to the footpath's back edge (or the carriageway edge where there is no footpath)
    const depthAt = (x: number, z: number) => {
      const g = index.nearest(x, z, 40, { drivableOnly: true });
      if (!g) return 0;
      const info = index.infos[g.ri];
      return Math.min(MAX_DEPTH, Math.max(0, (g.d - info.half - info.fw) / cos));
    };
    const P = (u: number, v: number): Vec2 => [e.x0 + e.tx * u + e.nx * v, e.z0 + e.tz * u + e.nz * v];
    let d0 = depthAt(e.x0, e.z0), d1 = depthAt(e.x1, e.z1);
    if (Math.max(d0, d1) < 0.6) return;
    // shrink until the outer edge is clear of other buildings
    const clear = (u0: number, u1: number, a: number, b: number) =>
      [[u0, a], [(u0 + u1) / 2, (a + b) / 2], [u1, b], [u0, a * 0.5], [u1, b * 0.5]].every(([u, v]) => !blocked(...P(u, Math.max(v, 0.2))));
    let k = 0;
    while (!clear(0, e.len, d0, d1) && k++ < 4) { d0 *= 0.5; d1 *= 0.5; }
    if (k > 4 || Math.max(d0, d1) < 0.6) return;
    if (green(...P(e.len / 2, (d0 + d1) / 2))) return;
    // run up to 1.5 m past each wall end where nothing is built, so neighbouring shop fronts join up
    let u0 = 0, u1 = e.len;
    for (const ext of [1.5, 0.75]) if (u0 === 0 && clear(-ext, 0, d0, d0) && !blocked(...P(-ext, 0.1))) u0 = -ext;
    for (const ext of [1.5, 0.75]) if (u1 === e.len && clear(e.len, e.len + ext, d1, d1) && !blocked(...P(e.len + ext, 0.1))) u1 = e.len + ext;
    const dAt = (u: number) => d0 + ((d1 - d0) * Math.min(1, Math.max(0, u / e.len)));
    out.push({ buildingId: rec.b.id, edge: i, x0: e.x0, z0: e.z0, tx: e.tx, tz: e.tz, nx: e.nx, nz: e.nz, len: e.len, u0, u1, depth0: dAt(u0), depth1: dAt(u1) });
  });
  return out;
}

/** Ground corners of a forecourt strip (wall side first). */
export function forecourtQuad(f: Forecourt): Vec2[] {
  const P = (u: number, v: number): Vec2 => [f.x0 + f.tx * u + f.nx * v, f.z0 + f.tz * u + f.nz * v];
  return [P(f.u0, 0), P(f.u1, 0), P(f.u1, f.depth1), P(f.u0, f.depth0)];
}

/** Is (x,z) on a forecourt strip? */
export function onForecourt(list: Forecourt[], x: number, z: number): boolean {
  for (const f of list) {
    const u = (x - f.x0) * f.tx + (z - f.z0) * f.tz, v = (x - f.x0) * f.nx + (z - f.z0) * f.nz;
    if (u < f.u0 || u > f.u1 || v < 0) continue;
    const d = f.depth0 + ((f.depth1 - f.depth0) * (u - f.u0)) / (f.u1 - f.u0 || 1);
    if (v <= d) return true;
  }
  return false;
}

const W: RGB = [1, 1, 1];

/**
 * Forecourt geometry into the cell's ground mesh (its polygon offset lets the footpath win where they meet) and
 * walkable quads (x0,z0..x3,z3) with their surface heights into foot / footY.
 */
export function buildForecourts(mb: MeshBuilder, list: Forecourt[], foot: number[], footY: number[]): void {
  for (const f of list) {
    const P = (u: number, v: number, y: number): P3 => [f.x0 + f.tx * u + f.nx * v, y, f.z0 + f.tz * u + f.nz * v];
    const dAt = (u: number) => f.depth0 + ((f.depth1 - f.depth0) * (u - f.u0)) / (f.u1 - f.u0 || 1);
    const Y = FOOT_Y, S = FOOT_Y + STEP_H;
    // slab surface
    mb.curSurf = SURF.forecourt;
    mb.quadF(P(f.u0, 0, Y), P(f.u1, 0, Y), P(f.u1, f.depth1, Y), P(f.u0, f.depth0, Y), W, 0, 1, 0);
    const q = [P(f.u0, 0, Y), P(f.u1, 0, Y), P(f.u1, f.depth1, Y), P(f.u0, f.depth0, Y)];
    foot.push(q[0][0], q[0][2], q[1][0], q[1][2], q[2][0], q[2][2], q[3][0], q[3][2]);
    footY.push(Y);
    // edge faces down to the ground where the strip does not meet the footpath
    mb.curSurf = SURF.concrete;
    const side = [0.86, 0.85, 0.83] as RGB;
    mb.quadF(P(f.u0, f.depth0, 0), P(f.u1, f.depth1, 0), P(f.u1, f.depth1, Y), P(f.u0, f.depth0, Y), side, f.nx, 0, f.nz);
    mb.quadF(P(f.u0, 0, 0), P(f.u0, f.depth0, 0), P(f.u0, f.depth0, Y), P(f.u0, 0, Y), side, -f.tx, 0, -f.tz);
    mb.quadF(P(f.u1, 0, 0), P(f.u1, f.depth1, 0), P(f.u1, f.depth1, Y), P(f.u1, 0, Y), side, f.tx, 0, f.tz);
    // granite-edged step along the shop line
    const sd = Math.min(STEP_D, Math.min(dAt(0), dAt(f.len)) * 0.5);
    if (sd < 0.2) continue;
    mb.curSurf = SURF.granite;
    mb.quadF(P(0, 0, S), P(f.len, 0, S), P(f.len, sd, S), P(0, sd, S), W, 0, 1, 0);
    mb.quadF(P(0, sd, Y), P(f.len, sd, Y), P(f.len, sd, S), P(0, sd, S), W, f.nx, 0, f.nz);
    mb.quadF(P(0, 0, Y), P(0, sd, Y), P(0, sd, S), P(0, 0, S), W, -f.tx, 0, -f.tz);
    mb.quadF(P(f.len, 0, Y), P(f.len, sd, Y), P(f.len, sd, S), P(f.len, 0, S), W, f.tx, 0, f.tz);
    const s = [P(0, 0, S), P(f.len, 0, S), P(f.len, sd, S), P(0, sd, S)];
    foot.push(s[0][0], s[0][2], s[1][0], s[1][2], s[2][0], s[2][2], s[3][0], s[3][2]);
    footY.push(S);
  }
}
