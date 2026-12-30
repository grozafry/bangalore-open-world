import type { Road } from '../core/types';
import { headingOf } from '../player/math';

// Kerb-side parking slots from the road network. India drives on the left, so cars park on the
// left edge facing the direction of travel (right edge facing against it on two-way roads).

export interface Slot { x: number; y: number; z: number; heading: number }

export function cumulative(points: [number, number, number][]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]));
  return out;
}

/** Position, direction and elevation at arc length s along a polyline (clamped to its ends). */
export function pointAlong(points: [number, number, number][], cum: number[], s: number) {
  const total = cum[cum.length - 1];
  const t = Math.max(0, Math.min(total, s));
  let i = 1;
  while (i < points.length - 1 && cum[i] < t) i++;
  const a = points[i - 1], b = points[i];
  const seg = cum[i] - cum[i - 1] || 1;
  const u = (t - cum[i - 1]) / seg;
  const dx = b[0] - a[0], dz = b[2] - a[2];
  const dl = Math.hypot(dx, dz) || 1;
  return { x: a[0] + dx * u, z: a[2] + dz * u, y: a[1] + (b[1] - a[1]) * u, dx: dx / dl, dz: dz / dl };
}

export function nearestOnRoad(road: Road, cum: number[], px: number, pz: number) {
  let best = { s: 0, dist: Infinity, x: 0, z: 0 };
  const p = road.points;
  for (let i = 1; i < p.length; i++) {
    const ax = p[i - 1][0], az = p[i - 1][2], bx = p[i][0], bz = p[i][2];
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
    const x = ax + dx * t, z = az + dz * t;
    const d = Math.hypot(px - x, pz - z);
    if (d < best.dist) best = { s: cum[i - 1] + t * Math.sqrt(l2), dist: d, x, z };
  }
  return best;
}

/** Offset from the road centre line to the middle of a parked car. */
export function kerbOffset(road: Road): number {
  const half = Math.min(road.width / 2, 5.5);
  return Math.max(0, half - 1.1);
}

export function slotAt(road: Road, cum: number[], s: number, side: 'left' | 'right'): Slot {
  const q = pointAlong(road.points, cum, s);
  const off = kerbOffset(road);
  // left of travel direction d=(dx,dz) is (dz,-dx)
  const lx = q.dz, lz = -q.dx;
  const sgn = side === 'left' ? 1 : -1;
  const face = side === 'left' ? 1 : -1;
  return { x: q.x + lx * off * sgn, z: q.z + lz * off * sgn, y: q.y, heading: headingOf(q.dx * face, q.dz * face) };
}

const SPACING = 6.5;

function usable(r: Road) { return r.drivable && !r.bridge && r.width >= 5 && r.points.length >= 2 && r.kind !== 'footway' && r.kind !== 'path' && r.kind !== 'steps' && r.kind !== 'pedestrian'; }

export function nearSpawnSlots(roads: Road[], sx: number, sz: number, count: number, isFree: (s: Slot) => boolean): Slot[] {
  let best: { road: Road; cum: number[]; n: ReturnType<typeof nearestOnRoad> } | undefined;
  for (const road of roads) {
    if (!usable(road) || Math.abs(road.points[0][1]) > 1) continue;
    const cum = cumulative(road.points);
    const n = nearestOnRoad(road, cum, sx, sz);
    if (!best || n.dist < best.n.dist) best = { road, cum, n };
  }
  if (!best) return [];
  const { road, cum, n } = best;
  const q = pointAlong(road.points, cum, n.s);
  const lateral = (sx - n.x) * q.dz + (sz - n.z) * -q.dx;
  const side: 'left' | 'right' = lateral >= 0 || road.oneway ? 'left' : 'right';
  const total = cum[cum.length - 1];
  const out: Slot[] = [];
  const offsets = [4, 10.5, 17, -4, -10.5, -17, 23.5, -23.5, 30, -30];
  for (const o of offsets) {
    if (out.length >= count) break;
    const s = n.s + o;
    if (s < 1 || s > total - 1) continue;
    const slot = slotAt(road, cum, s, side);
    if (out.every((e) => Math.hypot(e.x - slot.x, e.z - slot.z) >= SPACING - 0.5) && isFree(slot)) out.push(slot);
  }
  return out;
}

/** Slots on a named road at roughly the requested distances from the spawn point. */
export function namedRoadSlots(roads: Road[], namePart: string, sx: number, sz: number, minDists: number[], taken: Slot[], isFree: (s: Slot) => boolean): Slot[] {
  const cands: { slot: Slot; d: number }[] = [];
  for (const road of roads) {
    if (!usable(road) || !(road.name ?? '').toLowerCase().includes(namePart) || Math.abs(road.points[0][1]) > 1) continue;
    const cum = cumulative(road.points);
    for (let s = 3; s < cum[cum.length - 1] - 3; s += 8) {
      const slot = slotAt(road, cum, s, 'left');
      cands.push({ slot, d: Math.hypot(slot.x - sx, slot.z - sz) });
    }
  }
  const out: Slot[] = [];
  for (const min of minDists) {
    const c = cands
      .filter((k) => k.d >= min && k.d <= min * 2 + 80 && [...taken, ...out].every((e) => Math.hypot(e.x - k.slot.x, e.z - k.slot.z) > 25) && isFree(k.slot))
      .sort((a, b) => a.d - b.d)[0];
    if (c) out.push(c.slot);
  }
  return out;
}
