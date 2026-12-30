import * as THREE from 'three';
import { MeshBuilder, type RGB } from './mesh';
import { beam, obox, TILE } from './gfx';
import { FOB, type FootbridgePlan } from './footbridgePlan';

const STEEL: RGB = [0.42, 0.52, 0.6];
const STEEL_DARK: RGB = [0.24, 0.27, 0.3];
const FLOOR: RGB = [0.55, 0.55, 0.53];
const ROOF: RGB = [0.66, 0.68, 0.7];
const CONC: RGB = [0.66, 0.65, 0.62];
const RAIL: RGB = [0.78, 0.8, 0.82];
const MESH_P: RGB = [0.2, 0.22, 0.24];
const LAMP: RGB = [1.6, 1.5, 1.2];

/** Steel truss overbridge with roof sheet, end landings on columns, two-flight stairs with a half landing. */
export function buildFootbridgeGeometry(p: FootbridgePlan): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const Y = p.deckY;
  const [A, B] = p.ends;
  const ux = p.ux, uz = p.uz, vx = -uz, vz = ux;
  const half = FOB.landing / 2;
  const mx = (A[0] + B[0]) / 2, mz = (A[1] + B[1]) / 2;
  const span = p.length;
  const at = (t: number, w: number, y: number): [number, number, number] => [A[0] + ux * t + vx * w, y, A[1] + uz * t + vz * w];

  // deck slab and chequer floor
  obox(b, mx, Y - 0.2, mz, ux, uz, span, FOB.deckW + 0.3, 0.4, STEEL_DARK, TILE.steel);
  obox(b, mx, Y - 0.01, mz, ux, uz, span, FOB.deckW, 0.02, FLOOR, TILE.rubber);
  // side trusses (Warren): chords, verticals, diagonals; mesh infill and handrail inside
  const bays = Math.max(2, Math.round(span / 2.5));
  const bay = span / bays;
  const hw = FOB.deckW / 2 + 0.1, topY = Y + 1.45, roofY = Y + 2.8;
  for (const s of [-1, 1]) {
    beam(b, at(0, s * hw, Y - 0.25), at(span, s * hw, Y - 0.25), 0.2, 0.3, STEEL, TILE.steel);
    beam(b, at(0, s * hw, topY), at(span, s * hw, topY), 0.16, 0.16, STEEL, TILE.steel);
    for (let i = 0; i <= bays; i++) {
      beam(b, at(i * bay, s * hw, Y - 0.1), at(i * bay, s * hw, topY), 0.12, 0.12, STEEL, TILE.steel);
      if (i < bays) beam(b, at(i * bay, s * hw, i % 2 ? topY : Y - 0.1), at((i + 1) * bay, s * hw, i % 2 ? Y - 0.1 : topY), 0.08, 0.08, STEEL, TILE.steel);
      // roof posts
      beam(b, at(i * bay, s * hw, topY), at(i * bay, s * hw * 0.98, roofY - 0.05), 0.08, 0.08, STEEL, TILE.steel);
    }
    beam(b, at(0, s * (hw - 0.06), Y + 0.55), at(span, s * (hw - 0.06), Y + 0.55), 0.02, 1.1, MESH_P);
    beam(b, at(0, s * (hw - 0.15), Y + 1.0), at(span, s * (hw - 0.15), Y + 1.0), 0.06, 0.06, RAIL);
    // fascia board along the roof edge
    beam(b, at(-half, s * (hw + 0.35), roofY - 0.05), at(span + half, s * (hw + 0.35), roofY - 0.05), 0.05, 0.3, STEEL, TILE.steel);
  }
  // roof sheet: shallow gable over deck and landings
  for (const s of [-1, 1]) {
    const r0 = at(-half - 0.3, 0, roofY + 0.25), r1 = at(span + half + 0.3, 0, roofY + 0.25);
    const e0 = at(-half - 0.3, s * (hw + 0.4), roofY), e1 = at(span + half + 0.3, s * (hw + 0.4), roofY);
    b.quad(r0, r1, e1, e0, ROOF, TILE.roof, undefined, [0, 1, 0]);
    b.quad(r0, e0, e1, r1, ROOF, TILE.roof, undefined, [0, -1, 0]);
  }
  if (p.lit) for (let t = 2; t < span; t += 5) { const q = at(t, 0, roofY + 0.12); obox(b, q[0], q[1], q[2], ux, uz, 1.2, 0.12, 0.05, [0.9, 0.9, 0.85], 0, LAMP); }

  // landings: slab, columns, rails on the open sides
  p.ends.forEach(([ex, ez], k) => {
    obox(b, ex, Y - 0.2, ez, ux, uz, FOB.landing, FOB.landing, 0.4, STEEL_DARK, TILE.steel);
    obox(b, ex, Y - 0.01, ez, ux, uz, FOB.landing, FOB.landing, 0.02, FLOOR, TILE.rubber);
    for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const cx = ex + (ux * a + vx * c) * (half - 0.25), cz = ez + (uz * a + vz * c) * (half - 0.25);
      b.limb([cx, 0, cz], [cx, Y - 0.4, cz], 0.18, 0.18, 10, STEEL, TILE.steel, undefined, false, false);
      obox(b, cx, 0.15, cz, 1, 0, 0.7, 0.7, 0.3, CONC, TILE.concrete); // footing
      b.limb([cx, Y - 0.2, cz], [cx, roofY, cz], 0.07, 0.07, 6, STEEL, TILE.steel, undefined, false, false);
    }
    const st = p.stairs[k];
    const out = k === 0 ? [-ux, -uz] : [ux, uz];
    for (const [nx, nz] of [[vx, vz], [-vx, -vz], out]) {
      if (nx * st.dx + nz * st.dz > 0.7) continue;
      const ax = -nz, az = nx;
      const cx = ex + nx * (half - 0.05), cz = ez + nz * (half - 0.05);
      const open = Math.abs(nx * ux + nz * uz) < 0.3; // deck side: rail only outside the deck
      const segs: [number, number][] = open ? [[-half, -FOB.deckW / 2 - 0.1], [FOB.deckW / 2 + 0.1, half]] : [[-half, half]];
      for (const [s0, s1] of segs) {
        // which part of that side lies off the deck depends on the end
        const pa: [number, number, number] = [cx + ax * s0, Y + 1.0, cz + az * s0], pb: [number, number, number] = [cx + ax * s1, Y + 1.0, cz + az * s1];
        if (open) {
          const midT = ((pa[0] + pb[0]) / 2 - A[0]) * ux + ((pa[2] + pb[2]) / 2 - A[1]) * uz;
          if (midT > 0 && midT < span) continue; // over the deck: no rail
        }
        beam(b, pa, pb, 0.06, 0.06, RAIL);
        beam(b, [pa[0], Y + 0.5, pa[2]], [pb[0], Y + 0.5, pb[2]], 0.02, 1.0, MESH_P);
      }
    }
  });

  // stairs
  for (const st of p.stairs) {
    const px = -st.dz, pz = st.dx;
    const P = (s: number, l: number, y: number): [number, number, number] => [st.tx + st.dx * s + px * l, y, st.tz + st.dz * s + pz * l];
    const rise = st.rise / 2;
    const n = Math.round(rise / 0.165);
    const tread = st.run1 / n;
    for (const [s0, y0] of [[0, st.rise], [st.run1 + st.mid, rise]] as [number, number][]) {
      for (let i = 0; i < n; i++) {
        const y = y0 - (i + 1) * (rise / n);
        const c = P(s0 + (i + 0.5) * tread, 0, y + rise / n / 2 - 0.04);
        obox(b, c[0], c[1], c[2], st.dx, st.dz, tread + 0.01, st.width, 0.08, CONC, TILE.concrete);
        const e = P(s0 + (i + 0.95) * tread, 0, y + rise / n / 2 - 0.04);
        obox(b, e[0], e[1] + 0.045, e[2], st.dx, st.dz, 0.05, st.width - 0.1, 0.012, [0.85, 0.65, 0.1]); // nosing strip
      }
      for (const s of [-1, 1]) {
        const l = s * (st.width / 2 + 0.06);
        beam(b, P(s0, l, y0 - 0.25), P(s0 + st.run1, l, y0 - rise - 0.25), 0.12, 0.45, STEEL, TILE.steel); // stringer
        beam(b, P(s0, l, y0 + 0.95), P(s0 + st.run1, l, y0 - rise + 0.95), 0.06, 0.06, RAIL); // handrail
        beam(b, P(s0, l, y0 + 0.45), P(s0 + st.run1, l, y0 - rise + 0.45), 0.02, 0.95, MESH_P); // infill
      }
    }
    // half landing on two columns, rails on its sides and outer end
    const mid = P(st.run1 + st.mid / 2, 0, rise - 0.15);
    obox(b, mid[0], mid[1], mid[2], st.dx, st.dz, st.mid, st.width + 0.2, 0.3, CONC, TILE.concrete);
    for (const s of [-1, 1]) {
      const c = P(st.run1 + st.mid / 2, s * (st.width / 2 - 0.1), 0);
      b.limb(c, [c[0], rise - 0.3, c[2]], 0.15, 0.15, 8, STEEL, TILE.steel, undefined, false, false);
      beam(b, P(st.run1, s * (st.width / 2 + 0.06), rise + 0.95), P(st.run1 + st.mid, s * (st.width / 2 + 0.06), rise + 0.95), 0.06, 0.06, RAIL);
      beam(b, P(st.run1, s * (st.width / 2 + 0.06), rise + 0.45), P(st.run1 + st.mid, s * (st.width / 2 + 0.06), rise + 0.45), 0.02, 0.95, MESH_P);
    }
    // foot: small plinth
    const f = P(st.total + 0.3, 0, 0.06);
    obox(b, f[0], f[1], f[2], st.dx, st.dz, 0.6, st.width + 0.3, 0.12, CONC, TILE.concrete);
  }
  return b.build();
}
