// Pure helpers for traffic (unit-tested).

/** Intelligent Driver Model acceleration. gap = bumper gap to leader (Infinity = free road), dv = v - vLeader. */
export function idmAccel(v: number, v0: number, gap: number, dv: number, aMax: number, bComf: number, headway: number, s0 = 2): number {
  const free = 1 - Math.pow(v / Math.max(v0, 0.1), 4);
  if (!isFinite(gap)) return aMax * free;
  const sStar = s0 + Math.max(0, v * headway + (v * dv) / (2 * Math.sqrt(aMax * bComf)));
  const g = Math.max(gap, 0.1);
  return aMax * (free - (sStar / g) * (sStar / g));
}

/**
 * Lateral offset (metres, positive = to the LEFT of travel) of a lane centre.
 * Two-way roads: each direction owns half the carriageway, lane 0 is next to the centreline.
 * One-way roads: lanes span the full width, lane 0 is the leftmost.
 * `r` in 0..1 places two-wheelers across the usable width (biased by caller towards the kerb).
 */
export function laneOffset(width: number, oneway: boolean, lanes: number, lane: number, halfWid: number, twoWheeler: boolean, r: number): number {
  const n = Math.max(1, lanes);
  const half = width / 2;
  if (oneway) {
    const hi = half - 0.8 - halfWid;
    if (twoWheeler) return hi - r * Math.min(width * 0.35, 3);
    const lw = width / n;
    return Math.max(-hi, Math.min(hi, half - (lane + 0.5) * lw));
  }
  const hi = half - 0.8 - halfWid;
  const lo = halfWid + 0.1;
  if (twoWheeler) return Math.max(lo, hi - r * Math.min(half * 0.5, 1.6));
  const lw = half / n;
  return Math.max(Math.min((lane + 0.5) * lw, Math.max(hi, lo)), lo);
}

/** Speed cap for a corner of turning angle `theta` radians (0 = straight). */
export function cornerSpeed(theta: number): number {
  if (theta < 0.3) return 99;
  return Math.max(2.5, 9 / (1 + 2.5 * theta));
}

export function angleDiff(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Deterministic hash -> 0..1. */
export function hash01(a: number, b = 0): number {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul((b | 0) + 0x165667b1, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** Priority rank of a road kind for yielding (higher wins). */
export function roadRank(kind: string): number {
  switch (kind) {
    case 'trunk': case 'primary': return 5;
    case 'secondary': return 4;
    case 'tertiary': return 3;
    case 'link': return 3;
    case 'unclassified': return 2;
    case 'residential': return 2;
    default: return 1;
  }
}

/** Relative chance of spawning on a road kind. */
export function spawnWeight(kind: string): number {
  switch (kind) {
    case 'trunk': case 'primary': case 'secondary': return 1;
    case 'tertiary': return 0.9;
    case 'link': return 0.6;
    case 'residential': case 'unclassified': return 0.5;
    case 'living_street': return 0.3;
    default: return 0.2;
  }
}
