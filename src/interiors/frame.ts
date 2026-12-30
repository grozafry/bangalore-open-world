// Building-local frame: origin = footprint centroid, local +Z = outward normal of the frontage edge
// (the wall with the place's shop sign, else the footprint edge facing the nearest drivable road). Maps venue-local <-> world.
import type { Road, Vec2 } from '../core/types';
import { normalizeRing, ringEdges } from '../world/buildings';
import { pickSignEdge } from '../world/signs';
import { distPointSeg } from '../world/util';

export interface VenueFrame {
  origin: Vec2; // world [x, z]
  theta: number; // rotation about +Y (same sense as three.js rotation.y)
  footprintLocal: Vec2[];
  frontageRoad?: string;
  frontageDistance: number;
  toWorld(p: Vec2): Vec2;
  toLocal(p: Vec2): Vec2;
  headingToWorld(h: number): number;
}

export function polygonCentroid(fp: Vec2[]): Vec2 {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0; i < fp.length; i++) {
    const [x0, z0] = fp[i], [x1, z1] = fp[(i + 1) % fp.length];
    const c = x0 * z1 - x1 * z0;
    a += c; cx += (x0 + x1) * c; cz += (z0 + z1) * c;
  }
  a /= 2;
  if (Math.abs(a) < 1e-6) {
    const n = fp.length;
    return [fp.reduce((s, p) => s + p[0], 0) / n, fp.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (6 * a), cz / (6 * a)];
}

function distPointSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

/** A way people walk or drive on (steps and indoor paths excluded). */
const WALKABLE_WAY = new Set(['footway', 'path', 'pedestrian', 'living_street', 'service', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary', 'trunk', 'link']);
/** Only prefer another wall when the named / drivable road is at least this far (a lawn or setback) ... */
const SETBACK_M = 6;
/** ... and the wall facing a way is at least this much closer. */
const CLOSER_BY_M = 3;

function nearestEdge(footprint: Vec2[], pool: Road[]): { edge: number; d: number; road?: string } {
  let bestEdge = 0, bestD = Infinity, bestRoad: string | undefined;
  for (let i = 0; i < footprint.length; i++) {
    const a = footprint[i], b = footprint[(i + 1) % footprint.length];
    const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
    for (const r of pool)
      for (let k = 0; k + 1 < r.points.length; k++) {
        const p = r.points[k], q = r.points[k + 1];
        const d = distPointSegment(mx, mz, p[0], p[2], q[0], q[2]);
        if (d < bestD) { bestD = d; bestEdge = i; bestRoad = r.name; }
      }
  }
  return { edge: bestEdge, d: bestD, road: bestRoad };
}

/**
 * Footprint edge whose midpoint is closest to a drivable road (preferring the named frontage road). When that road is
 * across a setback or lawn and another wall faces a footway or street much closer, that wall is the front instead,
 * so the street door is on the side people actually walk on.
 */
/** Footprint edge under the place's shop sign (same rule as the world's sign placement), or undefined. */
function signEdge(footprint: Vec2[], roads: Road[], at: { x: number; z: number }): number | undefined {
  let road: { x: number; z: number } | undefined, rd = 60;
  for (const r of roads) {
    if (!r.drivable) continue;
    for (let k = 0; k + 1 < r.points.length; k++) {
      const p = r.points[k], q = r.points[k + 1];
      const h = distPointSeg(at.x, at.z, p[0], p[2], q[0], q[2]);
      if (h.d < rd) { rd = h.d; road = { x: h.x, z: h.z }; }
    }
  }
  const edges = ringEdges(normalizeRing(footprint));
  const pick = pickSignEdge(at.x, at.z, edges, road);
  if (!pick) return undefined;
  const e = edges[pick.edge];
  const ex = (e.x0 + e.x1) / 2, ez = (e.z0 + e.z1) / 2;
  let best = 0, bd = Infinity;
  for (let i = 0; i < footprint.length; i++) {
    const a = footprint[i], b = footprint[(i + 1) % footprint.length];
    const d = Math.hypot((a[0] + b[0]) / 2 - ex, (a[1] + b[1]) / 2 - ez);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

/** Nearest named way to a footprint edge's middle (what the exit prompt calls the street). */
function streetName(footprint: Vec2[], edge: number, roads: Road[]): string | undefined {
  const a = footprint[edge], b = footprint[(edge + 1) % footprint.length];
  const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
  let nd = 40, name: string | undefined;
  for (const r of roads) {
    if (!r.name || !WALKABLE_WAY.has(r.kind)) continue;
    for (let k = 0; k + 1 < r.points.length; k++) {
      const d = distPointSegment(mx, mz, r.points[k][0], r.points[k][2], r.points[k + 1][0], r.points[k + 1][2]);
      if (d < nd) { nd = d; name = r.name; }
    }
  }
  return name;
}

/** `signAt`: the place's map point; when given, the street door goes on the wall that carries its shop sign. */
export function buildFrame(footprint: Vec2[], roads: Road[], frontageRoad?: string, signAt?: { x: number; z: number }): VenueFrame {
  const origin = polygonCentroid(footprint);
  const drivable = roads.filter((r) => r.drivable);
  const named = frontageRoad ? drivable.filter((r) => r.name === frontageRoad) : [];
  const pool = named.length > 0 ? named : drivable;
  let { edge: bestEdge, d: bestD, road: bestRoad } = nearestEdge(footprint, pool);
  if (bestD > SETBACK_M) {
    const ways = nearestEdge(footprint, roads.filter((r) => WALKABLE_WAY.has(r.kind)));
    if (ways.d < bestD - CLOSER_BY_M) {
      bestEdge = ways.edge; bestD = ways.d;
      // name the street this wall faces: the nearest named road to its middle
      const a = footprint[bestEdge], b = footprint[(bestEdge + 1) % footprint.length];
      const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
      let nd = 40; bestRoad = undefined;
      for (const r of roads) {
        if (!r.name || !WALKABLE_WAY.has(r.kind)) continue;
        for (let k = 0; k + 1 < r.points.length; k++) {
          const d = distPointSegment(mx, mz, r.points[k][0], r.points[k][2], r.points[k + 1][0], r.points[k + 1][2]);
          if (d < nd) { nd = d; bestRoad = r.name; }
        }
      }
    }
  }
  const sEdge = signAt ? signEdge(footprint, roads, signAt) : undefined;
  if (sEdge !== undefined && sEdge !== bestEdge) { bestEdge = sEdge; bestRoad = streetName(footprint, sEdge, roads); }
  const a = footprint[bestEdge], b = footprint[(bestEdge + 1) % footprint.length];
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len = Math.hypot(dx, dz) || 1e-9;
  let nx = dz / len, nz = -dx / len;
  if (nx * ((a[0] + b[0]) / 2 - origin[0]) + nz * ((a[1] + b[1]) / 2 - origin[1]) < 0) { nx = -nx; nz = -nz; }
  const theta = Math.atan2(nx, nz); // local +Z -> (sin theta, cos theta) = outward normal
  const c = Math.cos(theta), s = Math.sin(theta);
  const toWorld = (p: Vec2): Vec2 => [origin[0] + p[0] * c + p[1] * s, origin[1] - p[0] * s + p[1] * c];
  const toLocal = (p: Vec2): Vec2 => {
    const x = p[0] - origin[0], z = p[1] - origin[1];
    return [x * c - z * s, x * s + z * c];
  };
  return {
    origin, theta,
    footprintLocal: footprint.map(toLocal),
    frontageRoad: bestRoad,
    frontageDistance: bestD,
    toWorld, toLocal,
    headingToWorld: (h) => h + theta,
  };
}
