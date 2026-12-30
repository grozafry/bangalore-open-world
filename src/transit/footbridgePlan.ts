// Pure layout of a pedestrian overbridge (no three.js): deck, end landings, straight stairs with a half landing,
// the walkable height function and the solid parts. Unit-tested in footbridge.test.ts.
import type { Collider, Road } from '../core/types';
import type { FootbridgeData, XZ } from './data';

export const FOB = {
  deckY: 6.0, // walking surface (≈5.3 m clear under the truss over the carriageway)
  deckW: 2.6,
  stairW: 2.0,
  landing: 2.4, // end landing square side
  slope: 0.58, // rise / run of a flight (165 mm risers, 285 mm treads)
  midLanding: 1.4,
  railH: 1.15,
};

export interface StairPlan {
  /** Top edge centre (at deck height) and the unit downhill direction. */
  tx: number; tz: number; dx: number; dz: number;
  run1: number; run2: number; mid: number; total: number;
  width: number; rise: number;
}

export interface FootbridgePlan {
  id: string;
  deckY: number;
  /** Landing centres at both ends; the deck runs between them. */
  ends: XZ[];
  ux: number; uz: number; length: number;
  stairs: StairPlan[];
  /** Which side of each landing the stair leaves from: unit normal. */
  covered: boolean; lit: boolean;
  /** Roads the deck crosses (names, for debug). */
  crosses: string[];
}

/** Height of a stair at distance s from its top edge (undefined outside). */
export function stairHeight(st: StairPlan, s: number): number {
  if (s <= st.run1) return st.rise - s * (st.rise / 2 / st.run1);
  if (s <= st.run1 + st.mid) return st.rise / 2;
  return Math.max(0, st.rise / 2 - (s - st.run1 - st.mid) * (st.rise / 2 / st.run2));
}

/**
 * Lay out a footbridge from its mapped line. The deck is lengthened when needed so both landings sit clear of every
 * carriageway it crosses, and stairs at an end next to a road run along that road (on the footpath), in the direction
 * of the mapped steps when there are any.
 */
export function planFootbridge(fb: FootbridgeData, roads: Road[]): FootbridgePlan {
  const a = fb.points[0], b = fb.points[fb.points.length - 1];
  const L0 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const ux = (b[0] - a[0]) / L0, uz = (b[1] - a[1]) / L0;
  let lo = 0, hi = L0;
  const crosses = new Set<string>();
  const loDir: { dx: number; dz: number; t: number }[] = [], hiDir: { dx: number; dz: number; t: number }[] = [];
  for (const r of roads) {
    if (!r.drivable || r.bridge) continue;
    const p = r.points;
    for (let i = 1; i < p.length; i++) {
      if (p[i][1] > 1 || p[i - 1][1] > 1) continue;
      const sx = p[i][0] - p[i - 1][0], sz = p[i][2] - p[i - 1][2];
      const sl = Math.hypot(sx, sz);
      if (sl < 0.01) continue;
      const den = ux * sz - uz * sx; // cross(u, s)
      if (Math.abs(den) < 1e-6) continue;
      const qx = p[i - 1][0] - a[0], qz = p[i - 1][2] - a[1];
      const t = (qx * sz - qz * sx) / den; // along the deck axis
      const w = (qx * uz - qz * ux) / den; // 0..1 along the road segment
      if (w < 0 || w > 1 || t < -2 || t > L0 + 2) continue; // roads the mapped deck really crosses
      const sin = Math.abs(den) / sl;
      const hs = r.width / 2 / Math.max(0.35, sin);
      crosses.add(r.name ?? r.kind);
      const e0 = t - hs, e1 = t + hs;
      const dir = { dx: sx / sl, dz: sz / sl, t };
      if (e0 < lo + 4) loDir.push(dir);
      if (e1 > hi - 4) hiDir.push(dir);
      lo = Math.min(lo, e0 - 0.45 - FOB.landing / 2);
      hi = Math.max(hi, e1 + 0.45 + FOB.landing / 2);
    }
  }
  const ends: XZ[] = [[a[0] + ux * lo, a[1] + uz * lo], [a[0] + ux * hi, a[1] + uz * hi]];
  const stairs: StairPlan[] = [];
  const run = FOB.deckY / 2 / FOB.slope;
  ends.forEach(([ex, ez], k) => {
    const out = k === 0 ? [-ux, -uz] : [ux, uz];
    const mapped = fb.ends[k]?.stairs ?? out;
    let d: XZ = [mapped[0], mapped[1]];
    const near = (k === 0 ? loDir : hiDir).sort((p, q) => (k === 0 ? p.t - q.t : q.t - p.t))[0];
    if (near) {
      // along the road, on the footpath; mapped steps choose which way
      const s = Math.sign(near.dx * mapped[0] + near.dz * mapped[1]) || 1;
      d = [near.dx * s, near.dz * s];
    } else if (d[0] * out[0] + d[1] * out[1] < -0.3) d = [out[0], out[1]];
    const dl = Math.hypot(d[0], d[1]) || 1;
    const dx = d[0] / dl, dz = d[1] / dl;
    stairs.push({
      tx: ex + dx * FOB.landing / 2, tz: ez + dz * FOB.landing / 2, dx, dz,
      run1: run, run2: run, mid: FOB.midLanding, total: run * 2 + FOB.midLanding, width: FOB.stairW, rise: FOB.deckY,
    });
  });
  return { id: fb.id, deckY: FOB.deckY, ends, ux, uz, length: hi - lo, stairs, covered: true, lit: fb.lit, crosses: [...crosses].sort() };
}

/** Walkable surface of the footbridge at (x,z): deck / landings / stairs, else undefined. */
export function footbridgeHeight(p: FootbridgePlan, x: number, z: number): number | undefined {
  const [A, B] = p.ends;
  const half = FOB.landing / 2;
  // deck + landings (the landings are squares around the ends, aligned with the deck)
  const t = (x - A[0]) * p.ux + (z - A[1]) * p.uz;
  const w = -(x - A[0]) * p.uz + (z - A[1]) * p.ux;
  if (t >= -half && t <= p.length + half && Math.abs(w) <= Math.max(FOB.deckW, FOB.landing) / 2) {
    if (Math.abs(w) <= FOB.deckW / 2 || t <= half || t >= p.length - half) return p.deckY;
  }
  void B;
  for (const st of p.stairs) {
    const s = (x - st.tx) * st.dx + (z - st.tz) * st.dz;
    const l = -(x - st.tx) * st.dz + (z - st.tz) * st.dx;
    if (s >= -0.05 && s <= st.total && Math.abs(l) <= st.width / 2) return stairHeight(st, Math.max(0, s));
  }
  return undefined;
}

const rect = (cx: number, cz: number, ux: number, uz: number, L: number, W: number): XZ[] => {
  const vx = -uz, vz = ux;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [cx + ux * a * L / 2 + vx * b * W / 2, cz + uz * a * L / 2 + vz * b * W / 2] as XZ);
};

/** Solid parts: railings on the deck and landing edges (open where the deck and stairs join), stair sides, the low end of the stair underside, columns. */
export function footbridgeColliders(p: FootbridgePlan): Collider[] {
  const out: Collider[] = [];
  const top = p.deckY + FOB.railH;
  const add = (poly: XZ[], minY: number, maxY: number) => out.push({ id: `${p.id}_c${out.length}`, polygon: poly, minY, maxY, enabled: true });
  const [A, B] = p.ends;
  const half = FOB.landing / 2;
  const vx = -p.uz, vz = p.ux;
  // deck side rails between the landings
  const mx = (A[0] + B[0]) / 2, mz = (A[1] + B[1]) / 2;
  for (const s of [-1, 1]) add(rect(mx + vx * s * (FOB.deckW / 2 + 0.05), mz + vz * s * (FOB.deckW / 2 + 0.05), p.ux, p.uz, p.length - FOB.landing + 0.2, 0.1), p.deckY, top);
  // landing edges: 3 outer sides, minus the one the stair leaves from
  p.ends.forEach(([ex, ez], k) => {
    const st = p.stairs[k];
    const sides: XZ[] = [[vx, vz], [-vx, -vz], k === 0 ? [-p.ux, -p.uz] : [p.ux, p.uz]];
    for (const [nx, nz] of sides) {
      if (nx * st.dx + nz * st.dz > 0.7) continue;
      const cx = ex + nx * (half + 0.05), cz = ez + nz * (half + 0.05);
      // the deck side gets only the part of the edge outside the deck
      const along: XZ = [-nz, nx];
      if (Math.abs(nx * p.ux + nz * p.uz) < 0.3) {
        const off = (half + FOB.deckW / 2) / 2;
        const seg = half - FOB.deckW / 2;
        const inward = k === 0 ? 1 : -1;
        const sgn = Math.sign(along[0] * p.ux + along[1] * p.uz) * -inward || 1;
        if (seg > 0.05) add(rect(cx + along[0] * sgn * off, cz + along[1] * sgn * off, along[0], along[1], seg, 0.1), p.deckY, top);
        add(rect(cx - along[0] * sgn * half * 0.5, cz - along[1] * sgn * half * 0.5, along[0], along[1], half, 0.1), p.deckY, top);
      } else add(rect(cx, cz, along[0], along[1], FOB.landing, 0.1), p.deckY, top);
    }
    // landing columns
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) add(rect(ex + (p.ux * a + vx * b) * (half - 0.25), ez + (p.uz * a + vz * b) * (half - 0.25), 1, 0, 0.36, 0.36), 0, p.deckY);
  });
  for (const st of p.stairs) {
    const px = -st.dz, pz = st.dx;
    const cx = st.tx + st.dx * st.total / 2, cz = st.tz + st.dz * st.total / 2;
    // side rails / stringers: block walking off the side and walking into the side from the ground
    for (const s of [-1, 1]) add(rect(cx + px * s * (st.width / 2 + 0.05), cz + pz * s * (st.width / 2 + 0.05), st.dx, st.dz, st.total, 0.1), 0, st.rise + FOB.railH);
    // underside near the foot (where it is lower than head height): 1 m slices, each solid up to its low end
    for (let s = 0; s < st.total; s += 1) {
      const h = stairHeight(st, Math.min(st.total, s + 1));
      if (h < 0.5 || h > 2.4) continue;
      const sc = s + 0.5;
      add(rect(st.tx + st.dx * sc, st.tz + st.dz * sc, st.dx, st.dz, 1, st.width), 0, h);
    }
  }
  return out;
}
