import * as THREE from 'three';
import type { Collider } from '../core/types';
import { MeshBuilder, type RGB } from './mesh';
import { beam, boardGeometry, canvasTexture, fitText, KANNADA_FONT, LATIN_FONT, obox, signMaterial, structureMaterial, sweep, TILE, type P3, type PathPt } from './gfx';
import { METRO, sampleAt, type CPt, type MetroPlan, type RoadClearance, type StationPlan } from './metroPlan';

const R = METRO.rail;
const C = METRO.concourse;
const CONC: RGB = [0.72, 0.71, 0.68];
const CONC_D: RGB = [0.6, 0.59, 0.57];
const RAIL_C: RGB = [0.5, 0.47, 0.44];
const STEEL: RGB = [0.55, 0.57, 0.6];
const CLAD: RGB = [0.86, 0.86, 0.84];
const GLASS: RGB = [0.32, 0.38, 0.44];
const ROOF: RGB = [0.78, 0.79, 0.8];
const FLOOR: RGB = [0.7, 0.68, 0.64];
const YELLOW: RGB = [0.9, 0.72, 0.08];
const PURPLE: RGB = [0.4, 0.17, 0.52];
const WARM: RGB = [1.4, 1.25, 0.95];

// Box-girder viaduct section (u = metres left of the centreline, v = height): webs, wings, parapets.
const VIADUCT: [number, number][] = [
  [-1.7, R - 2.55], [1.7, R - 2.55], [2.7, R - 0.75], [4.1, R - 0.55], [4.55, R - 0.5], [4.55, R + 1.0], [4.35, R + 1.05], [4.25, R - 0.3],
  [-4.25, R - 0.3], [-4.35, R + 1.05], [-4.55, R + 1.0], [-4.55, R - 0.5], [-4.1, R - 0.55], [-2.7, R - 0.75],
];
const STATION_SLAB: [number, number][] = [[-9.4, R - 1.2], [9.4, R - 1.2], [9.4, R - 0.3], [-9.4, R - 0.3]];
const STATION_GIRDER: [number, number][] = [[-2.4, R - 2.7], [2.4, R - 2.7], [2.4, R - 1.2], [-2.4, R - 1.2]];
const rectProfile = (u0: number, u1: number, v0: number, v1: number): [number, number][] => [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];

const toPath = (pts: CPt[], off = 0): PathPt[] => pts.map((p) => ({ x: p.x + p.lx * off, y: 0, z: p.z + p.lz * off, lx: p.lx, lz: p.lz }));
/** Centreline points between s0 and s1 (with exact end samples). */
function slice(path: CPt[], s0: number, s1: number): CPt[] {
  const out: CPt[] = [sampleAt(path, s0)];
  for (const p of path) if (p.s > s0 + 0.2 && p.s < s1 - 0.2) out.push(p);
  out.push(sampleAt(path, s1));
  return out;
}

/** Track bed for one run of the line: plinths, running rails, covered third rail. */
function trackBed(b: MeshBuilder, pts: CPt[]) {
  const path = toPath(pts);
  for (const side of [-1, 1]) {
    const c = side * METRO.track;
    for (const r of [-1, 1]) {
      const u = c + r * METRO.gauge / 2;
      sweep(b, rectProfile(u - 0.32, u + 0.32, R - 0.31, R - 0.15), path, CONC_D, TILE.ballast);
      sweep(b, rectProfile(u - 0.036, u + 0.036, R - 0.15, R), path, RAIL_C, TILE.steel);
    }
    const tr = c + side * 1.5;
    sweep(b, rectProfile(tr - 0.06, tr + 0.06, R - 0.15, R + 0.12), path, [0.25, 0.25, 0.26]);
    sweep(b, rectProfile(tr - 0.12, tr + 0.12, R + 0.12, R + 0.17), path, [0.78, 0.66, 0.3]); // cover board
  }
}

export interface MetroBuild { chunks: THREE.Group[]; piers: THREE.InstancedMesh; colliders: Collider[]; boards: THREE.Mesh[] }

export function buildMetro(plan: MetroPlan, clr: RoadClearance): MetroBuild {
  const mat = structureMaterial();
  const chunks: THREE.Group[] = [];
  const colliders: Collider[] = [];
  const boards: THREE.Mesh[] = [];
  const stationAt = (s: number) => plan.stations.find((st) => s >= st.s0 && s <= st.s1);
  const CH = 120;
  for (let c0 = 0; c0 < plan.length - 0.5; c0 += CH) {
    const c1 = Math.min(plan.length, c0 + CH);
    const b = new MeshBuilder();
    // split the chunk at station boundaries
    const cuts = [c0, c1];
    for (const st of plan.stations) for (const e of [st.s0, st.s1]) if (e > c0 && e < c1) cuts.push(e);
    cuts.sort((x, y) => x - y);
    for (let k = 0; k + 1 < cuts.length; k++) {
      const a = cuts[k], z = cuts[k + 1];
      if (z - a < 0.05) continue;
      const pts = slice(plan.path, a, z);
      const path = toPath(pts);
      if (stationAt((a + z) / 2)) {
        sweep(b, STATION_SLAB, path, CONC, TILE.concrete);
        sweep(b, STATION_GIRDER, path, CONC, TILE.concrete);
      } else {
        sweep(b, VIADUCT, path, CONC, TILE.concrete);
        // cable troughs inside the parapets
        for (const s of [-1, 1]) sweep(b, rectProfile(s > 0 ? 3.55 : -4.2, s > 0 ? 4.2 : -3.55, R - 0.3, R - 0.05), path, CONC_D, TILE.concrete);
      }
      trackBed(b, pts);
    }
    // parapet lamp posts every 32 m, alternating sides (not in stations)
    for (let s = Math.ceil(c0 / 32) * 32 + 16; s < c1; s += 32) {
      if (stationAt(s)) continue;
      const p = sampleAt(plan.path, s), side = Math.round(s / 32) % 2 ? 1 : -1;
      const bx = p.x + p.lx * side * 4.45, bz = p.z + p.lz * side * 4.45;
      b.limb([bx, R + 1.05, bz], [bx, R + 4.6, bz], 0.07, 0.05, 6, STEEL, TILE.steel, undefined, false, true);
      const hx = bx - p.lx * side * 1.0, hz = bz - p.lz * side * 1.0;
      beam(b, [bx, R + 4.55, bz], [hx, R + 4.6, hz], 0.06, 0.06, STEEL, TILE.steel);
      obox(b, hx, R + 4.52, hz, p.tx, p.tz, 0.5, 0.22, 0.1, [0.85, 0.85, 0.8], 0, WARM);
    }
    // portal frames where a single column has no room
    for (const pr of plan.piers) {
      if (!pr.portal) continue;
      const proj = plan.path.reduce((best, q) => (Math.hypot(q.x - pr.x, q.z - pr.z) < Math.hypot(best.x - pr.x, best.z - pr.z) ? q : best), plan.path[0]);
      if (proj.s < c0 || proj.s >= c1) continue;
      const lx = -pr.tz, lz = pr.tx;
      const [ua, ub] = pr.portal;
      const top = R - 2.55;
      for (const u of [ua, ub]) {
        const cx = pr.x + lx * u, cz = pr.z + lz * u;
        obox(b, cx, (top - 1.5) / 2, cz, pr.tx, pr.tz, 1.6, 1.3, top - 1.5, CONC, TILE.concrete);
        colliders.push({ id: `metro_portal_${colliders.length}`, polygon: rectPoly(cx, cz, pr.tx, pr.tz, 1.6, 1.3), minY: 0, maxY: top, enabled: true });
      }
      beam(b, [pr.x + lx * (ua + 0.6), top - 0.75, pr.z + lz * (ua + 0.6)], [pr.x + lx * (ub - 0.6), top - 0.75, pr.z + lz * (ub - 0.6)], 1.9, 1.5, CONC, TILE.concrete);
    }
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(b.build(), mat);
    mesh.castShadow = mesh.receiveShadow = true;
    g.add(mesh);
    const mid = sampleAt(plan.path, (c0 + c1) / 2);
    g.userData.cx = mid.x; g.userData.cz = mid.z;
    chunks.push(g);
  }
  for (const st of plan.stations) {
    const g = buildStation(plan, st, colliders, boards, clr);
    chunks.push(g);
  }

  // piers (instanced): single columns with hammerhead caps; station piers carry the concourse
  const single = plan.piers.filter((p) => !p.portal);
  const pierGeo = pierGeometry(false), stnGeo = pierGeometry(true);
  const linePiersN = single.filter((p) => !p.station).length;
  const piers = new THREE.InstancedMesh(pierGeo, mat, Math.max(1, linePiersN));
  const stnPiers = single.filter((p) => p.station), linePiers = single.filter((p) => !p.station);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
  linePiers.forEach((p, i) => {
    q.setFromAxisAngle(up, Math.atan2(p.tx, p.tz));
    piers.setMatrixAt(i, m.compose(new THREE.Vector3(p.x, 0, p.z), q, one));
  });
  piers.count = linePiers.length;
  piers.castShadow = piers.receiveShadow = true;
  piers.computeBoundingSphere();
  const sp = new THREE.InstancedMesh(stnGeo, mat, Math.max(1, stnPiers.length));
  stnPiers.forEach((p, i) => { q.setFromAxisAngle(up, Math.atan2(p.tx, p.tz)); sp.setMatrixAt(i, m.compose(new THREE.Vector3(p.x, 0, p.z), q, one)); });
  sp.count = stnPiers.length;
  sp.castShadow = sp.receiveShadow = true;
  sp.computeBoundingSphere();
  piers.add(sp);
  for (const p of single) colliders.push({ id: `metro_pier_${colliders.length}`, polygon: rectPoly(p.x, p.z, p.tx, p.tz, 2.2, 1.6), minY: 0, maxY: R - 2.5, enabled: true });
  return { chunks, piers, colliders, boards };
}

/** Rectangle polygon around (cx,cz): length L along (tx,tz), width W across. */
export function rectPoly(cx: number, cz: number, tx: number, tz: number, L: number, W: number): [number, number][] {
  const lx = -tz, lz = tx;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [cx + tx * a * L / 2 + lx * b * W / 2, cz + tz * a * L / 2 + lz * b * W / 2] as [number, number]);
}

/** Pier in its local frame: +Z along the line, X across. */
function pierGeometry(station: boolean): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const capTop = station ? C - 0.6 : R - 2.55 - 0.2;
  const capH = station ? 1.3 : 2.1;
  const colTop = capTop - capH;
  // column: chamfered rectangle (octagonal) 1.6 across x 2.2 along, slight flare at the top
  const oct = (w: number, l: number, ch: number): number[][] => [[-w / 2 + ch, -l / 2], [w / 2 - ch, -l / 2], [w / 2, -l / 2 + ch], [w / 2, l / 2 - ch], [w / 2 - ch, l / 2], [-w / 2 + ch, l / 2], [-w / 2, l / 2 - ch], [-w / 2, -l / 2 + ch]];
  const ring0 = oct(1.6, 2.2, 0.35), ring1 = oct(1.75, 2.3, 0.38);
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8;
    const a = ring0[i], c = ring0[j], a1 = ring1[i], c1 = ring1[j];
    const nx = (a[1] - c[1]), nz = -(a[0] - c[0]); // outward for clockwise-from-above ring
    b.quad([a[0], 0, a[1]], [c[0], 0, c[1]], [c1[0], colTop, c1[1]], [a1[0], colTop, a1[1]], CONC, TILE.concrete, undefined, [-nx, 0, -nz]);
  }
  obox(b, 0, 0.12, 0, 0, 1, 2.8, 2.2, 0.24, CONC_D, TILE.concrete); // pile cap edge showing at the footpath
  if (!station) {
    // hammerhead cap flaring out to the bearing seats
    b.taper(colTop, capTop, 0, 0, 1.75, 2.3, 0, 0, 5.2, 2.4, CONC, TILE.concrete);
    for (const s of [-1, 1]) obox(b, s * 1.25, capTop + 0.1, 0, 0, 1, 0.8, 0.6, 0.2, [0.25, 0.25, 0.26]);
  } else {
    // concourse cross-arm and the two posts carrying the platform level
    b.taper(colTop, capTop, 0, 0, 1.75, 2.3, 0, 0, 23.5, 1.6, CONC, TILE.concrete);
    for (const s of [-1, 1]) obox(b, s * 3.2, (C + 4.4 + R - 2.7) / 2, 0, 0, 1, 1.2, 0.9, R - 2.7 - (C + 4.4), CONC, TILE.concrete);
  }
  return b.build();
}

// ---------------------------------------------------------------- stations

function nameBoardTexture(st: StationPlan['st'], variant: 'platform' | 'facade' | 'entry', ref?: string): THREE.Texture {
  const W = 1024, H = variant === 'platform' ? 200 : 240;
  return canvasTexture(W, H, (c) => {
    c.fillStyle = variant === 'facade' ? '#4a2563' : '#f3f1ec';
    c.fillRect(0, 0, W, H);
    c.fillStyle = '#6a2d8c';
    if (variant !== 'facade') c.fillRect(0, 0, W, 26);
    c.fillStyle = variant === 'facade' ? '#ffffff' : '#1b1b1f';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const kn = st.nameKn ?? '';
    if (variant === 'entry') {
      fitText(c, `${kn}  ${st.name.toUpperCase()}`, W / 2, H * 0.42, W - 60, 74, `${KANNADA_FONT}`);
      c.fillStyle = '#6a2d8c';
      fitText(c, `METRO STATION · ENTRY ${ref ?? ''}`.trim(), W / 2, H * 0.8, W - 80, 46, LATIN_FONT, '600');
      return;
    }
    if (kn) fitText(c, kn, W / 2, H * (variant === 'platform' ? 0.42 : 0.33), W - 60, variant === 'platform' ? 70 : 84, KANNADA_FONT);
    fitText(c, st.name.toUpperCase(), W / 2, H * (variant === 'platform' ? 0.78 : 0.74), W - 60, variant === 'platform' ? 62 : 80, LATIN_FONT, '800');
  });
}

function buildStation(plan: MetroPlan, sp: StationPlan, colliders: Collider[], boards: THREE.Mesh[], clr: RoadClearance): THREE.Group {
  const b = new MeshBuilder();
  const g = new THREE.Group();
  const half = Math.max(sp.st.platformLength, 135) / 2;
  const pf0 = sp.s - half, pf1 = sp.s + half;
  const pts = slice(plan.path, pf0, pf1);
  const path = toPath(pts);
  const roofPts = toPath(slice(plan.path, sp.s0 + 3, sp.s1 - 3));
  const PT = R + 0.95; // platform top
  for (const s of [-1, 1]) {
    const u = (a: number, c: number) => (s > 0 ? [a, c] : [-c, -a]) as [number, number];
    const [p0, p1] = u(3.75, 8.7);
    sweep(b, rectProfile(p0, p1, R - 0.3, PT), path, CONC, TILE.concrete);
    sweep(b, rectProfile(p0, p1, PT, PT + 0.01), path, FLOOR, TILE.floor);
    const [e0, e1] = u(3.76, 4.2);
    sweep(b, rectProfile(e0, e1, PT + 0.01, PT + 0.018), path, YELLOW);
    const [t0, t1] = u(4.25, 4.85);
    sweep(b, rectProfile(t0, t1, PT + 0.01, PT + 0.02), path, [0.8, 0.66, 0.2], TILE.rubber);
    // outer wall: solid lower part, glazed louvres up to the roof
    const [w0, w1] = u(8.7, 8.95);
    sweep(b, rectProfile(w0, w1, R - 1.2, PT + 1.1), roofPts, CLAD, TILE.panel);
    sweep(b, rectProfile(w0 + 0.05, w1 - 0.05, PT + 1.1, PT + 4.6), path, GLASS, TILE.glazing);
    // roof columns, benches
    for (let q = pf0 + 4; q <= pf1 - 3; q += 9) {
      const p = sampleAt(plan.path, q);
      const x = p.x + p.lx * s * 8.4, z = p.z + p.lz * s * 8.4;
      b.limb([x, PT, z], [x, R + 6.1, z], 0.16, 0.16, 8, STEEL, TILE.steel, undefined, false, false);
      if (Math.round(q / 9) % 2) {
        const bx = p.x + p.lx * s * 7.3, bz = p.z + p.lz * s * 7.3;
        obox(b, bx, PT + 0.45, bz, p.tx, p.tz, 2.0, 0.45, 0.06, STEEL, TILE.steel);
        for (const k of [-0.8, 0.8]) obox(b, bx + p.tx * k, PT + 0.22, bz + p.tz * k, p.tx, p.tz, 0.06, 0.4, 0.44, [0.3, 0.3, 0.32]);
      }
    }
  }
  // roof: curved shell over both platforms with light strips underneath
  const arc: [number, number][] = [];
  const N = 10, RW = 10.6;
  for (let i = 0; i <= N; i++) { const u = -RW + (2 * RW * i) / N; arc.push([u, R + 6.0 + 2.1 * (1 - (u / RW) ** 2)]); }
  const shell = [...arc, ...arc.slice().reverse().map(([u, v]) => [u, v - 0.3] as [number, number])];
  sweep(b, shell, roofPts, ROOF, TILE.roof);
  for (let q = sp.s0 + 6; q < sp.s1 - 6; q += 6) {
    const p = sampleAt(plan.path, q);
    for (const s of [-1, 1]) obox(b, p.x + p.lx * s * 5.5, R + 7.0, p.z + p.lz * s * 5.5, p.tx, p.tz, 2.4, 0.18, 0.06, [0.95, 0.95, 0.9], 0, WARM);
  }
  // concourse box under the tracks, glazed band all round, lit inside at night
  const cPts = toPath(slice(plan.path, sp.s - half * 0.75, sp.s + half * 0.75));
  sweep(b, rectProfile(-12, 12, C - 0.6, C + 4.4), cPts, CLAD, TILE.panel);
  for (const s of [-1, 1]) sweep(b, rectProfile(s > 0 ? 12 : -12.05, s > 0 ? 12.05 : -12, C + 1.0, C + 3.4), cPts, GLASS, TILE.glazing, false, [0.55, 0.5, 0.38]);
  capEnds(b, cPts, -12, 12, C - 0.6, C + 4.4);
  capEnds(b, roofPts.length ? toPath(slice(plan.path, sp.s0, sp.s1)) : [], -9.4, 9.4, R - 1.2, R - 0.3);

  // entrances: covered stair + escalator towers on the footpath, linked to the concourse by a glazed bridge
  const entryBoards: { c: P3; nx: number; nz: number; w: number; h: number; ref?: string }[] = [];
  for (const e of sp.entrances) {
    const side = e.lat >= 0 ? 1 : -1;
    const lat = side * Math.max(Math.abs(e.lat), 14);
    const run = C / 0.58;
    // climb towards the station centre unless that tower would stand on a carriageway
    const topFor = (d: number) => Math.max(sp.s - half * 0.7, Math.min(sp.s + half * 0.7, e.s + d * (run + 1.5)));
    const room = (d: number) => {
      let m = Infinity;
      for (let k = 0; k <= 6; k++) { const q = sampleAt(plan.path, topFor(d) - d * (run + 1.5) * k / 6); m = Math.min(m, clr.at(q.x + q.lx * lat, q.z + q.lz * lat)); }
      return m;
    };
    const pref = e.s <= sp.s ? 1 : -1;
    const dir = room(pref) >= 2.4 || room(pref) >= room(-pref) ? pref : -pref;
    const sTop = topFor(dir);
    const sBot = sTop - dir * (run + 1.5);
    const bot = sampleAt(plan.path, sBot), top = sampleAt(plan.path, sTop);
    const tx = top.tx * dir, tz = top.tz * dir; // uphill
    const bx = bot.x + bot.lx * lat, bz = bot.z + bot.lz * lat;
    const W = 4.4;
    const mid: P3 = [bx + tx * (run / 2 + 0.75), 0, bz + tz * (run / 2 + 0.75)];
    // steps (left half) and escalator (right half)
    const px = -tz, pz = tx;
    const nSteps = Math.round(C / 0.17);
    for (let i = 0; i < nSteps; i++) {
      const y = (i + 1) * (C / nSteps);
      const d = (i + 0.5) * (run / nSteps);
      obox(b, bx + tx * d + px * 1.1, y - C / nSteps / 2, bz + tz * d + pz * 1.1, tx, tz, run / nSteps + 0.01, 2.0, C / nSteps, CONC, TILE.concrete);
    }
    beam(b, [bx - px * 1.05, 0.5, bz - pz * 1.05], [bx + tx * run - px * 1.05, C + 0.5, bz + tz * run - pz * 1.05], 1.2, 1.0, [0.2, 0.2, 0.22]); // escalator truss
    beam(b, [bx - px * 1.05, 1.05, bz - pz * 1.05], [bx + tx * run - px * 1.05, C + 1.05, bz + tz * run - pz * 1.05], 1.0, 0.04, [0.12, 0.12, 0.13], TILE.rubber); // treads
    for (const s of [-0.45, -1.65]) beam(b, [bx + px * s, 1.4, bz + pz * s], [bx + tx * run + px * s, C + 1.4, bz + tz * run + pz * s], 0.08, 0.9, [0.75, 0.77, 0.8]); // balustrades
    // side walls, top landing, roof
    for (const s of [-1, 1]) beam(b, [bx + px * s * (W / 2) - tx * 0.5, 0.6, bz + pz * s * (W / 2) - tz * 0.5], [bx + tx * (run + 1.5) + px * s * (W / 2), C + 1.1, bz + tz * (run + 1.5) + pz * s * (W / 2)], 0.2, 1.2, CLAD, TILE.panel);
    const tl: P3 = [bx + tx * (run + 0.75), C - 0.2, bz + tz * (run + 0.75)];
    obox(b, tl[0], tl[1], tl[2], tx, tz, 1.5, W, 0.4, CONC, TILE.concrete);
    for (const s of [-1, 1]) for (const d of [-0.3, run + 1.3]) {
      const cx = bx + tx * d + px * s * (W / 2 - 0.15), cz = bz + tz * d + pz * s * (W / 2 - 0.15);
      b.limb([cx, 0, cz], [cx, C + 3.3 + (d / run) * 0.2, cz], 0.12, 0.12, 6, STEEL, TILE.steel, undefined, false, false);
    }
    beam(b, [bx - tx * 1.2, 3.6, bz - tz * 1.2], [bx + tx * (run + 1.6), C + 3.4, bz + tz * (run + 1.6)], W + 0.8, 0.15, ROOF, TILE.roof);
    // link bridge from the tower top across to the concourse face
    const lx0 = tl[0], lz0 = tl[2];
    const ex = top.x + top.lx * side * 12, ez = top.z + top.lz * side * 12;
    const L = Math.hypot(ex - lx0, ez - lz0);
    if (L > 0.5) {
      const ux = (ex - lx0) / L, uz = (ez - lz0) / L;
      const cx = (ex + lx0) / 2, cz = (ez + lz0) / 2;
      obox(b, cx, C - 0.25, cz, ux, uz, L, 3.2, 0.5, CONC, TILE.concrete);
      for (const s of [-1, 1]) obox(b, cx - uz * s * 1.55, C + 1.4, cz + ux * s * 1.55, ux, uz, L, 0.08, 2.8, GLASS, TILE.glazing, [0.4, 0.36, 0.28]);
      obox(b, cx, C + 2.9, cz, ux, uz, L, 3.6, 0.25, CLAD, TILE.panel);
    }
    entryBoards.push({ c: [bx - tx * 1.25, 3.0, bz - tz * 1.25], nx: -tx, nz: -tz, w: W, h: 1.0, ref: e.ref });
    colliders.push({ id: `metro_entry_${sp.st.id}_${colliders.length}`, polygon: rectPoly(mid[0], mid[2], tx, tz, run + 2.2, W + 0.2), minY: 0, maxY: C + 3, enabled: true });
  }

  const geo = b.build();
  const mesh = new THREE.Mesh(geo, structureMaterial());
  mesh.castShadow = mesh.receiveShadow = true;
  g.add(mesh);

  // name boards: hanging over both platforms, on both outer walls, over each entry
  const pb: { c: P3; nx: number; nz: number; w: number; h: number; back?: boolean }[] = [];
  for (let q = pf0 + 15; q < pf1 - 10; q += 30) {
    const p = sampleAt(plan.path, q);
    for (const s of [-1, 1]) pb.push({ c: [p.x + p.lx * s * 6.2, R + 4.4, p.z + p.lz * s * 6.2], nx: -p.lx * s, nz: -p.lz * s, w: 4.2, h: 0.82, back: true });
  }
  const fb: typeof pb = [];
  const pc = sampleAt(plan.path, sp.s);
  for (const s of [-1, 1]) fb.push({ c: [pc.x + pc.lx * s * 12.1, C + 3.9, pc.z + pc.lz * s * 12.1], nx: pc.lx * s, nz: pc.lz * s, w: 13, h: 3.05 });
  const add = (items: typeof pb, tex: THREE.Texture) => { const m = new THREE.Mesh(boardGeometry(items), signMaterial(tex)); g.add(m); boards.push(m); };
  add(pb, nameBoardTexture(sp.st, 'platform'));
  add(fb, nameBoardTexture(sp.st, 'facade'));
  for (const e of entryBoards) add([e], nameBoardTexture(sp.st, 'entry', e.ref));
  // board frames
  const fbld = new MeshBuilder();
  for (const it of [...pb, ...fb]) obox(fbld, it.c[0], it.c[1], it.c[2], -it.nz, it.nx, it.w + 0.12, 0.06, it.h + 0.12, PURPLE);
  for (const it of pb) for (const k of [-1, 1]) {
    const ax = -it.nz, az = it.nx;
    beam(fbld, [it.c[0] + ax * k * it.w * 0.4, it.c[1] + it.h / 2, it.c[2] + az * k * it.w * 0.4], [it.c[0] + ax * k * it.w * 0.4, R + 6.6, it.c[2] + az * k * it.w * 0.4], 0.03, 0.03, STEEL);
  }
  g.add(new THREE.Mesh(fbld.build(), structureMaterial()));
  g.userData.cx = pc.x; g.userData.cz = pc.z;
  return g;
}

/** Close the two ends of a swept rectangle (u0..u1, v0..v1). */
function capEnds(b: MeshBuilder, path: PathPt[], u0: number, u1: number, v0: number, v1: number) {
  if (path.length < 2) return;
  for (const [p, q, sgn] of [[path[0], path[1], -1], [path[path.length - 1], path[path.length - 2], -1]] as [PathPt, PathPt, number][]) {
    const P = (u: number, v: number): P3 => [p.x + p.lx * u, v, p.z + p.lz * u];
    const ox = (p.x - q.x) * -sgn, oz = (p.z - q.z) * -sgn;
    b.quad(P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1), CLAD, TILE.panel, undefined, [ox, 0, oz]);
  }
}
