// Pure layout of the elevated metro line: centreline from the two mapped tracks, station extents along it,
// pier positions nudged off the carriageways (into medians / footpaths). No three.js.
import type { Road } from '../core/types';
import type { MetroStation, XZ } from './data';

export const METRO = {
  rail: 12.5, // top of rail above the street (estimate; the line is tagged viaduct, layer 2)
  track: 2.1, // half the distance between the two track centres
  gauge: 1.435,
  span: 28, // typical pier spacing
  stationSpan: 16,
  concourse: 5.6, // concourse floor level under the platforms
  pierHalf: 0.8, // column half width across the line (1.6 m x 2.2 m section)
};

export interface CPt { x: number; z: number; s: number; tx: number; tz: number; lx: number; lz: number }

export interface StationPlan {
  st: MetroStation;
  s: number; // centre along the line
  s0: number; s1: number; // extent of the station box
  /** Entrances as (s, lateral) on the line frame. */
  entrances: { s: number; lat: number; ref?: string }[];
}

export interface PierPlan {
  x: number; z: number; tx: number; tz: number; station: boolean; clearance: number;
  /** No room for a single column: a portal frame with two columns at these lateral offsets (+ = left). */
  portal?: [number, number];
}

export interface MetroPlan {
  path: CPt[];
  length: number;
  /** Lateral side (+1 left of increasing s, -1 right) of the track used by trains running towards increasing s. */
  upSide: number;
  stations: StationPlan[];
  piers: PierPlan[];
}

function nearestOn(poly: XZ[], x: number, z: number): { x: number; z: number; d: number } {
  let best = { x: poly[0][0], z: poly[0][1], d: Infinity };
  for (let i = 1; i < poly.length; i++) {
    const [ax, az] = poly[i - 1], [bx, bz] = poly[i];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    const px = ax + dx * t, pz = az + dz * t, d = Math.hypot(x - px, z - pz);
    if (d < best.d) best = { x: px, z: pz, d };
  }
  return best;
}

function resample(poly: XZ[], step: number): XZ[] {
  const out: XZ[] = [poly[0]];
  let carry = 0;
  for (let i = 1; i < poly.length; i++) {
    const [ax, az] = poly[i - 1], [bx, bz] = poly[i];
    const L = Math.hypot(bx - ax, bz - az);
    let t = step - carry;
    while (t <= L) { out.push([ax + ((bx - ax) * t) / L, az + ((bz - az) * t) / L]); t += step; }
    carry = L - (t - step);
  }
  const last = poly[poly.length - 1];
  if (Math.hypot(last[0] - out[out.length - 1][0], last[1] - out[out.length - 1][1]) > step * 0.3) out.push(last);
  return out;
}

/** Point and frame at distance s along the centreline (clamped). */
export function sampleAt(path: CPt[], s: number): CPt {
  if (s <= 0) return path[0];
  const n = path.length;
  if (s >= path[n - 1].s) return path[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path[m].s <= s) lo = m; else hi = m; }
  const a = path[lo], b = path[hi], t = (s - a.s) / (b.s - a.s || 1);
  const tx = a.tx + (b.tx - a.tx) * t, tz = a.tz + (b.tz - a.tz) * t, tl = Math.hypot(tx, tz) || 1;
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, s, tx: tx / tl, tz: tz / tl, lx: tz / tl, lz: -tx / tl };
}

/** Distance along the line and signed lateral offset (+ = left of increasing s) of a point. */
export function project(path: CPt[], x: number, z: number): { s: number; lat: number; d: number } {
  let best = { s: 0, lat: 0, d: Infinity };
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2));
    const px = a.x + dx * t, pz = a.z + dz * t, d = Math.hypot(x - px, z - pz);
    if (d < best.d) {
      const L = Math.sqrt(l2);
      best = { s: a.s + t * L, lat: ((x - px) * dz - (z - pz) * dx) / L, d };
    }
  }
  return best;
}

/** Ground carriageways as segments in a coarse grid, for clearance queries. */
export class RoadClearance {
  private grid = new Map<string, number[]>();
  private seg: number[] = []; // ax, az, bx, bz, halfWidth
  constructor(roads: Road[]) {
    for (const r of roads) {
      if (!r.drivable || r.bridge) continue;
      for (let i = 1; i < r.points.length; i++) {
        const a = r.points[i - 1], b = r.points[i];
        if (a[1] > 1 || b[1] > 1) continue;
        const k = this.seg.length / 5;
        this.seg.push(a[0], a[2], b[0], b[2], r.width / 2);
        for (let gx = Math.floor((Math.min(a[0], b[0]) - 12) / 32); gx <= Math.floor((Math.max(a[0], b[0]) + 12) / 32); gx++)
          for (let gz = Math.floor((Math.min(a[2], b[2]) - 12) / 32); gz <= Math.floor((Math.max(a[2], b[2]) + 12) / 32); gz++) {
            const key = gx + ',' + gz;
            let l = this.grid.get(key);
            if (!l) this.grid.set(key, (l = []));
            l.push(k);
          }
      }
    }
  }
  /** Distance from (x,z) to the nearest carriageway edge (negative = on the carriageway). */
  at(x: number, z: number): number {
    const l = this.grid.get(Math.floor(x / 32) + ',' + Math.floor(z / 32));
    if (!l) return 99;
    let best = 99;
    for (const k of l) {
      const ax = this.seg[k * 5], az = this.seg[k * 5 + 1], bx = this.seg[k * 5 + 2], bz = this.seg[k * 5 + 3];
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t) - this.seg[k * 5 + 4]);
    }
    return best;
  }
}

/**
 * Where a support can stand near the nominal point: try small lateral then along-line shifts until the column
 * (half size METRO.pierHalf) keeps `need` metres off every carriageway edge.
 */
function placeSupport(path: CPt[], clr: RoadClearance, s: number, maxLat: number, maxAlong: number, need: number): PierPlan & { s: number } {
  let best: (PierPlan & { s: number }) | undefined;
  let bestScore = -Infinity;
  for (let da = 0; da <= maxAlong; da += 1) for (const sa of da === 0 ? [0] : [-da, da]) for (let dl = 0; dl <= maxLat; dl += 0.25) for (const sl of dl === 0 ? [0] : [-dl, dl]) {
    const p = sampleAt(path, s + sa);
    const x = p.x + p.lx * sl, z = p.z + p.lz * sl;
    const c = clr.at(x, z) - METRO.pierHalf;
    if (c >= need) return { x, z, tx: p.tx, tz: p.tz, station: false, clearance: c, s: s + sa };
    const score = c - 0.05 * (Math.abs(sa) + Math.abs(sl));
    if (score > bestScore) { bestScore = score; best = { x, z, tx: p.tx, tz: p.tz, station: false, clearance: c, s: s + sa }; }
  }
  return best!;
}

export function planMetro(tracks: XZ[][], stations: MetroStation[], roads: Road[]): MetroPlan {
  const [A, B] = tracks;
  const mids = resample(A, 4).map(([x, z]) => { const q = nearestOn(B, x, z); return q.d < 12 ? [(x + q.x) / 2, (z + q.z) / 2] as XZ : [x, z] as XZ; });
  // smooth (moving average over 5) and resample evenly
  const sm = mids.map((_, i) => {
    let sx = 0, sz = 0, n = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(mids.length - 1, i + 2); k++) { sx += mids[k][0]; sz += mids[k][1]; n++; }
    return [sx / n, sz / n] as XZ;
  });
  sm[0] = mids[0]; sm[sm.length - 1] = mids[mids.length - 1];
  const pts = resample(sm, 4);
  const path: CPt[] = [];
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const dl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const tx = (b[0] - a[0]) / dl, tz = (b[1] - a[1]) / dl;
    path.push({ x: pts[i][0], z: pts[i][1], s, tx, tz, lx: tz, lz: -tx });
  }
  // left-hand running: trains heading towards increasing s use the track on their left
  const upSide = 1;
  void A; void B;

  const stationPlans: StationPlan[] = stations.map((st) => {
    const c = project(path, st.x, st.z);
    const half = st.platformLength / 2 + 8;
    return {
      st, s: c.s, s0: c.s - half, s1: c.s + half,
      entrances: st.entrances.map((e) => { const q = project(path, e.x, e.z); return { s: q.s, lat: q.lat, ref: e.ref }; }),
    };
  }).filter((p) => p.s > 20 && p.s < s - 20);

  const clr = new RoadClearance(roads);
  const piers: PierPlan[] = [];
  const inStation = (q: number) => stationPlans.find((p) => q > p.s0 - 4 && q < p.s1 + 4);
  let q = 6;
  while (q < s - 6) {
    const stn = inStation(q);
    if (stn && q < stn.s0) q = stn.s0;
    const station = !!inStation(q);
    const pl = placeSupport(path, clr, q, station ? 4 : 2.5, station ? 5 : 8, -0.6); // traffic keeps 0.8 m off a carriageway edge, so a column may stand 0.6 m into that strip
    const pier: PierPlan = { x: pl.x, z: pl.z, tx: pl.tx, tz: pl.tz, station, clearance: Math.round(pl.clearance * 100) / 100 };
    if (pl.clearance < -0.6) {
      // portal frame straddling the road: first clear spot on each side
      const p = sampleAt(path, pl.s);
      pier.x = p.x; pier.z = p.z;
      const side = (sg: number) => { for (let l = 4; l <= 16; l += 0.5) if (clr.at(p.x + p.lx * l * sg, p.z + p.lz * l * sg) - METRO.pierHalf >= 0) return l * sg; return undefined; };
      const a = side(1), b = side(-1);
      if (a !== undefined && b !== undefined) pier.portal = [a, b];
    }
    piers.push(pier);
    q = Math.max(pl.s, q - 4) + (station ? METRO.stationSpan : METRO.span);
  }
  return { path, length: s, upSide, stations: stationPlans, piers };
}
