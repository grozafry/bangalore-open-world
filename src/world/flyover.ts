import * as THREE from 'three';
import type { Collider, GroundProvider, Vec2 } from '../core/types';
import { SURF, worldTex, type WorldMaterials } from './materials';
import { propsBuilder } from './props';
import { DETAIL } from './textures';
import type { RoadIndex, RoadInfo } from './roadData';
import { Bins, MeshBuilder, rgb, yawFor, type P3 } from './util';

// textured surfaces: near-white tints over the ground atlas
const CONC_SIDE: [number, number, number] = [1.0, 0.98, 0.95];
const CONC_UNDER: [number, number, number] = [0.5, 0.49, 0.47];
const CONC_TOP: [number, number, number] = [1.08, 1.07, 1.04];
const CONC_IN: [number, number, number] = [0.92, 0.91, 0.89];
const ASPHALT: [number, number, number] = [0.92, 0.92, 0.94];
const WHITE = rgb(0xe8e6dd);
const SLAB = 1.0;
const STEP = 6;
const PARAPET = 0.45;

interface Sample {
  x: number; z: number; y: number;
  mx: number; mz: number; // miter vector (right)
  tx: number; tz: number;
  s: number;
}

interface DeckSeg {
  x0: number; z0: number; x1: number; z1: number;
  y0: number; y1: number; half: number; len: number; ri: number;
}

export interface Flyover {
  group: THREE.Group;
  colliders: Collider[];
  ground: GroundProvider;
  dispose(): void;
}

/**
 * Underside of the deck. Embankment approaches (OSM embankment=yes, not a bridge) are earth-filled right down to the ground;
 * bridge=yes spans are a slab on piers that is only closed to the ground where it is lower than 4 m.
 */
function bottomOf(y: number, filled: boolean): number {
  return filled ? 0 : Math.max(0, Math.min(y - SLAB, 2.5 * (y - 4)));
}

function sampleDeck(info: RoadInfo): Sample[] {
  const pts = info.r.points;
  const out: Sample[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const L = Math.hypot(b[0] - a[0], b[2] - a[2]);
    if (L < 0.01) continue;
    const n = Math.max(1, Math.ceil(L / STEP));
    const tx = (b[0] - a[0]) / L, tz = (b[2] - a[2]) / L;
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({
        x: a[0] + (b[0] - a[0]) * t, z: a[2] + (b[2] - a[2]) * t, y: a[1] + (b[1] - a[1]) * t,
        mx: info.mx[i] + (info.mx[i + 1] - info.mx[i]) * t, mz: info.mz[i] + (info.mz[i + 1] - info.mz[i]) * t,
        tx, tz, s: info.cum[i] + L * t,
      });
    }
  }
  const last = pts[pts.length - 1], pl = pts[pts.length - 2];
  const L = Math.hypot(last[0] - pl[0], last[2] - pl[2]) || 1;
  out.push({
    x: last[0], z: last[2], y: last[1], mx: info.mx[pts.length - 1], mz: info.mz[pts.length - 1],
    tx: (last[0] - pl[0]) / L, tz: (last[2] - pl[2]) / L, s: info.len,
  });
  return out;
}

/**
 * Deck height at (x,z) if it lies within the segment's carriageway. The nearest point is clamped to the segment, so the
 * joint between two segments (and the outside of a bend) is covered by a round cap instead of leaving a wedge-shaped hole.
 */
function surfaceOf(s: DeckSeg, x: number, z: number): number | undefined {
  const dx = s.x1 - s.x0, dz = s.z1 - s.z0;
  const t = Math.max(0, Math.min(1, ((x - s.x0) * dx + (z - s.z0) * dz) / (s.len * s.len || 1)));
  if (Math.hypot(x - (s.x0 + dx * t), z - (s.z0 + dz * t)) > s.half) return undefined;
  return s.y0 + (s.y1 - s.y0) * t;
}

export function buildFlyover(index: RoadIndex, mats: WorldMaterials): Flyover {
  const deck = new MeshBuilder({ surf: true });
  const mark = new MeshBuilder();
  const rail = propsBuilder();
  const galv = worldTex(DETAIL.galv);
  const colliders: Collider[] = [];
  const segs: DeckSeg[] = [];
  const bins = new Bins<DeckSeg>(8);
  let cid = 0;

  // pass 1: sample every deck road and register its walkable surface (before any mesh, so overlaps can be detected)
  const plans: { info: RoadInfo; S: Sample[] }[] = [];
  for (const info of index.infos) {
    if (!info || !info.deck) continue;
    const S = sampleDeck(info);
    if (S.length < 2) continue;
    plans.push({ info, S });
    for (let i = 0; i < S.length - 1; i++) {
      const A = S[i], B = S[i + 1];
      if (Math.max(A.y, B.y) < 0.02) continue;
      const seg: DeckSeg = { x0: A.x, z0: A.z, x1: B.x, z1: B.z, y0: A.y, y1: B.y, half: info.half + 0.1, len: Math.hypot(B.x - A.x, B.z - A.z), ri: info.idx };
      segs.push(seg);
      const pad = info.half + 1;
      bins.add(Math.min(A.x, B.x) - pad, Math.min(A.z, B.z) - pad, Math.max(A.x, B.x) + pad, Math.max(A.z, B.z) + pad, seg);
    }
  }
  /** True if (x,z,y) lies on the carriageway of another deck road at about the same height (merge / diverge areas). */
  const onOther = (x: number, z: number, y: number, except: number) => {
    const l = bins.at(x, z);
    if (!l) return false;
    for (const sg of l) {
      if (sg.ri === except) continue;
      const h = surfaceOf(sg, x, z);
      if (h !== undefined && Math.abs(h - y) < 2.5) return true;
    }
    return false;
  };

  /** Parapet edge A-B on `side` of road `idx` lies (partly) on another carriageway: leave it open there (branch / merge gore). */
  const sideOpen = (A: Sample, B: Sample, side: number, half: number, idx: number) => {
    for (const t of [0.25, 0.5, 0.75]) for (const o of [half + 0.3]) {
      const mo = side * o;
      if (onOther(A.x + (B.x - A.x) * t + (A.mx + (B.mx - A.mx) * t) * mo, A.z + (B.z - A.z) * t + (A.mz + (B.mz - A.mz) * t) * mo, A.y + (B.y - A.y) * t, idx)) return true;
    }
    return false;
  };

  for (const { info, S } of plans) {
    const half = info.half;
    const filled = !info.r.bridge;
    const off = (s: Sample, o: number, dy: number): P3 => [s.x + s.mx * o, s.y + dy, s.z + s.mz * o];

    for (let i = 0; i < S.length - 1; i++) {
      const A = S[i], B = S[i + 1];
      const yA = A.y, yB = B.y;
      const bA = bottomOf(yA, filled), bB = bottomOf(yB, filled);
      if (Math.max(yA, yB) < 0.02) continue;
      // asphalt surface
      deck.curSurf = SURF.asphalt;
      deck.quad(off(A, -half, 0.03), off(A, half, 0.03), off(B, half, 0.03), off(B, -half, 0.03), ASPHALT);
      // concrete shoulders under parapets
      const phA = Math.min(1, Math.max(0, yA - 0.15)), phB = Math.min(1, Math.max(0, yB - 0.15));
      for (const side of [-1, 1]) {
        // where another carriageway runs through this edge (branch / merge) there is no parapet
        if (sideOpen(A, B, side, half, info.idx)) continue;
        const o0 = side * half, o1 = side * (half + PARAPET);
        const f = side; // outward lateral sign
        const nA = (s: Sample) => [-s.tz * f, s.tx * f] as const;
        const [nxA, nzA] = nA(A);
        // top of shoulder + parapet
        const cap = (s: Sample, ph: number, o: number): P3 => off(s, o, ph);
        deck.curSurf = SURF.concrete;
        deck.quadF(cap(A, phA, o0), cap(A, phA, o1), cap(B, phB, o1), cap(B, phB, o0), CONC_TOP, 0, 1, 0);
        // inner face (towards road)
        deck.quadF(off(A, o0, 0.03), off(B, o0, 0.03), off(B, o0, phB), off(A, o0, phA), CONC_IN, -nxA, 0, -nzA);
        // outer face down to the underside
        deck.quadF(off(A, o1, -(yA - bA)), off(B, o1, -(yB - bB)), off(B, o1, phB), off(A, o1, phA), CONC_SIDE, nxA, 0, nzA);
        // galvanised railing on the parapet (posts every ~2 m, two rails)
        if (Math.min(phA, phB) > 0.6) {
          const oc = side * (half + PARAPET * 0.5);
          rail.curProp = [0, 0, galv];
          for (let k = 0; k < 3; k++) {
            const t = k / 3;
            const px = A.x + (B.x - A.x) * t + (A.mx + (B.mx - A.mx) * t) * oc, pz = A.z + (B.z - A.z) * t + (A.mz + (B.mz - A.mz) * t) * oc;
            const py = A.y + (B.y - A.y) * t + 1.0;
            rail.box(px, py, pz, 0.07, 0.62, 0.07, [1, 1, 1], yawFor(A.tx, A.tz));
          }
          for (const ry of [1.3, 1.58]) {
            for (const fs of [1, -1]) {
              const a0 = off(A, oc - fs * 0.03, ry), b0 = off(B, oc - fs * 0.03, ry);
              const a1: P3 = [a0[0], a0[1] + 0.08, a0[2]], b1: P3 = [b0[0], b0[1] + 0.08, b0[2]];
              rail.quadF(a0, b0, b1, a1, [1, 1, 1], nxA * fs * side, 0, nzA * fs * side);
            }
            const t0 = off(A, oc - 0.03, ry + 0.08), t1 = off(B, oc - 0.03, ry + 0.08), t2 = off(B, oc + 0.03, ry + 0.08), t3 = off(A, oc + 0.03, ry + 0.08);
            rail.quadF(t0, t1, t2, t3, [1, 1, 1], 0, 1, 0);
          }
          rail.curProp = [0, 0, 0];
        }
      }
      // underside (visible from below on viaduct spans)
      if (bA > 0.2 || bB > 0.2) {
        const w = half + PARAPET;
        deck.quadF(off(A, -w, -(yA - bA)), off(A, w, -(yA - bA)), off(B, w, -(yB - bB)), off(B, -w, -(yB - bB)), CONC_UNDER, 0, -1, 0);
      }
      // markings
      const lanes = Math.max(1, info.r.lanes);
      const my = 0.05;
      const strip = (o: number, w: number, u0: number, u1: number) => {
        const a = (u: number, side: number): P3 => {
          const sx = A.x + (B.x - A.x) * u, sz = A.z + (B.z - A.z) * u;
          const mx = A.mx + (B.mx - A.mx) * u, mz = A.mz + (B.mz - A.mz) * u;
          return [sx + mx * (o + side * w), A.y + (B.y - A.y) * u + my, sz + mz * (o + side * w)];
        };
        mark.quad(a(u0, -1), a(u0, 1), a(u1, 1), a(u1, -1), WHITE);
      };
      strip(-(half - 0.28), 0.06, 0, 1);
      strip(half - 0.28, 0.06, 0, 1);
      if (lanes >= 2 && info.r.oneway) {
        for (let j = 1; j < lanes; j++) {
          const o = -half + (info.rw / lanes) * j;
          if (Math.floor(A.s / 1.5) % 5 < 2) strip(o, 0.06, 0, 0.5);
          if (Math.floor((A.s + 3) / 1.5) % 5 < 2) strip(o, 0.06, 0.5, 1);
        }
      }
    }

    // closed ends: the cut face of the slab / earth fill where a deck way starts or ends above its underside
    for (const [E, dir] of [[S[0], -1], [S[S.length - 1], 1]] as const) {
      const b = bottomOf(E.y, filled);
      if (E.y - b < 0.05) continue;
      const w = half + PARAPET;
      deck.curSurf = SURF.concrete;
      deck.quadF(off(E, -w, -(E.y - b)), off(E, w, -(E.y - b)), off(E, w, 0), off(E, -w, 0), CONC_SIDE, E.tx * dir, 0, E.tz * dir);
    }

    // parapet / earth-fill wall colliders: ~2 m pieces so a merging carriageway only opens the part it actually touches
    const lerp = (A: Sample, B: Sample, t: number): Sample => ({
      x: A.x + (B.x - A.x) * t, z: A.z + (B.z - A.z) * t, y: A.y + (B.y - A.y) * t,
      mx: A.mx + (B.mx - A.mx) * t, mz: A.mz + (B.mz - A.mz) * t, tx: A.tx, tz: A.tz, s: A.s + (B.s - A.s) * t,
    });
    for (let i = 0; i < S.length - 1; i++) {
      for (let q = 0; q < 3; q++) {
        const A = lerp(S[i], S[i + 1], q / 3), B = lerp(S[i], S[i + 1], (q + 1) / 3);
        const yMax = Math.max(A.y, B.y);
        if (yMax < 0.55 || Math.min(A.y, B.y) < 0.3) continue;
        const bMin = Math.min(bottomOf(A.y, filled), bottomOf(B.y, filled));
        for (const side of [-1, 1]) {
          if (sideOpen(A, B, side, half, info.idx)) continue;
          const o0 = side * (half - 0.05), o1 = side * (half + PARAPET + 0.1);
          const poly: Vec2[] = [
            [A.x + A.mx * o0, A.z + A.mz * o0], [B.x + B.mx * o0, B.z + B.mz * o0],
            [B.x + B.mx * o1, B.z + B.mz * o1], [A.x + A.mx * o1, A.z + A.mz * o1],
          ];
          colliders.push({ id: `flyover_par_${info.idx}_${cid++}`, polygon: poly, minY: Math.max(0, bMin - 0.2), maxY: yMax + 1.3, enabled: true });
        }
      }
    }

    // piers
    const SP = 30;
    for (let s = SP / 2 + (info.seed % 10); info.r.bridge && s < info.len; s += SP) {
      const sm = index.sample(info, s);
      if (sm.y < 4.5) continue;
      const bottom = sm.y - SLAB;
      const yaw = yawFor(sm.tx, sm.tz);
      // pier: plinth, round column, flared capital, pier-head beam with bearings
      deck.curSurf = SURF.concrete;
      deck.box(sm.x, 0, sm.z, 2.4, 0.35, 2.4, CONC_SIDE, yaw, CONC_TOP);
      deck.prism(sm.x, 0.35, sm.z, 0.9, 0.85, Math.max(0.5, bottom - 3.0), 14, CONC_SIDE, CONC_SIDE, false);
      deck.prism(sm.x, Math.max(0.85, bottom - 2.65), sm.z, 0.85, 1.25, Math.min(1.25, bottom - 1.4), 14, CONC_SIDE, CONC_SIDE, false);
      deck.box(sm.x, bottom - 1.4, sm.z, 2.2, 1.15, info.rw + 1.6, CONC_SIDE, yaw, CONC_TOP);
      for (const o of [-info.rw / 3, 0, info.rw / 3]) deck.box(sm.x + sm.nx * o, bottom - 0.25, sm.z + sm.nz * o, 0.7, 0.25, 0.7, CONC_UNDER, yaw);
      const poly: Vec2[] = [];
      for (let k = 0; k < 8; k++) poly.push([sm.x + Math.cos((k / 8) * Math.PI * 2) * 0.95, sm.z + Math.sin((k / 8) * Math.PI * 2) * 0.95]);
      colliders.push({ id: `flyover_pier_${info.idx}_${cid++}`, polygon: poly, minY: 0, maxY: bottom, enabled: true });
    }
  }

  const group = new THREE.Group();
  group.name = 'flyover';
  const geos: THREE.BufferGeometry[] = [];
  if (deck.vertexCount) {
    const g = deck.toGeometry();
    geos.push(g);
    const m = new THREE.Mesh(g, mats.road);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
  }
  if (rail.vertexCount) {
    const g = rail.toGeometry();
    geos.push(g);
    const m = new THREE.Mesh(g, mats.props);
    m.castShadow = true;
    group.add(m);
  }
  if (mark.vertexCount) {
    const g = mark.toGeometry();
    geos.push(g);
    const m = new THREE.Mesh(g, mats.mark);
    group.add(m);
  }

  const ground: GroundProvider = {
    id: 'world-flyover',
    heightAt(x, z, y) {
      const l = bins.at(x, z);
      if (!l) return undefined;
      let best: number | undefined;
      for (const sg of l) {
        const h = surfaceOf(sg, x, z);
        if (h === undefined || Math.abs(y - h) > 2.5) continue;
        if (best === undefined || Math.abs(y - h) < Math.abs(y - best)) best = h;
      }
      return best;
    },
  };

  return {
    group, colliders, ground,
    dispose() {
      geos.forEach((g) => g.dispose());
    },
  };
}
