import type { Road, WorldManifest } from '../core/types';
import { distPointSeg, hashStr } from './util';

export const MAIN_NAMES = new Set([
  '100 Feet Road',
  '80 Feet Road',
  'Indiranagar Double Road',
  'HAL Old Airport Road',
  '12th Main Road',
  'Chinmaya Mission Hospital Road',
]);
const MEDIAN_NAMES = new Set(['100 Feet Road', 'HAL Old Airport Road']);
const WALK = new Set(['footway', 'path', 'steps', 'pedestrian']);
// any drivable way the importer raised above ground (bridge deck or embankment approach)
const DECK_MIN_Y = 0.05;

export interface RoadInfo {
  idx: number;
  r: Road;
  deck: boolean;
  walk: boolean;
  rw: number; // rendered carriageway width
  half: number;
  fw: number; // footpath width per side
  rank: number; // 0 footway .. 5 primary
  lit: boolean; // gets street lamps
  median: boolean; // dual carriageway with raised median on its right side
  cum: number[]; // cumulative length at each vertex
  len: number;
  /** y of each vertex (0 for ground roads) */
  ys: number[];
  seed: number;
  /** miter vectors at each vertex (unit normal * 1/cos), right-hand side; computed lazily */
  mx: Float32Array;
  mz: Float32Array;
}

export interface RoadNode {
  x: number;
  z: number;
  radius: number;
  arms: number;
  junction: boolean;
  roads: number[];
}

export interface SegHit {
  ri: number;
  seg: number;
  d: number;
  t: number;
  x: number;
  z: number;
}

export interface Sample {
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  /** right-hand unit normal (-tz, tx) */
  nx: number;
  nz: number;
  seg: number;
}

const BIN = 24;
const bk = (bx: number, bz: number) => bx * 100003 + bz;

function rankOf(r: Road): number {
  if (WALK.has(r.kind)) return 0;
  switch (r.kind) {
    case 'trunk':
    case 'primary': return 5;
    case 'secondary': return 4;
    case 'tertiary':
    case 'link': return 3;
    case 'residential':
    case 'unclassified':
    case 'living_street': return 2;
    default: return 1;
  }
}

export class RoadIndex {
  infos: RoadInfo[] = [];
  segG: number[] = []; // global segment id -> ri*1024+seg
  private bins = new Map<number, number[]>();
  private nodeBins = new Map<number, RoadNode[]>();
  cellSegs = new Map<string, number[]>(); // "cx_cz" -> global seg ids (midpoint in cell), ground + deck
  cellNodes = new Map<string, RoadNode[]>();
  cs: number;
  minC: [number, number];
  maxC: [number, number];

  constructor(roads: Road[], manifest: WorldManifest) {
    this.cs = manifest.cellSize;
    const b = manifest.bounds;
    this.minC = [Math.floor(b.minX / this.cs) - 1, Math.floor(b.minZ / this.cs) - 1];
    this.maxC = [Math.floor(b.maxX / this.cs) + 1, Math.floor(b.maxZ / this.cs) + 1];
    roads.forEach((r, i) => this.add(r, i));
    this.buildNodes();
  }

  inBounds(cx: number, cz: number) {
    return cx >= this.minC[0] && cx <= this.maxC[0] && cz >= this.minC[1] && cz <= this.maxC[1];
  }

  private add(r: Road, idx: number) {
    const pts = r.points;
    if (pts.length < 2) return;
    // keep only roads with at least one vertex inside the (margin) bounds
    let inside = false;
    for (const p of pts) {
      if (this.inBounds(Math.floor(p[0] / this.cs), Math.floor(p[2] / this.cs))) { inside = true; break; }
    }
    if (!inside) { this.infos[idx] = undefined as unknown as RoadInfo; return; }
    const walk = WALK.has(r.kind);
    const maxY = Math.max(...pts.map((p) => p[1]));
    const deck = !walk && r.drivable && maxY >= DECK_MIN_Y;
    const rank = rankOf(r);
    let rw = r.width;
    if (r.oneway && r.width >= 12 && r.lanes >= 2) rw = Math.min(r.width, r.lanes * 3.6);
    if (walk) rw = Math.min(Math.max(r.width, 1.6), 2.4);
    const name = r.name ?? '';
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]));
    const info: RoadInfo = {
      idx, r, deck, walk, rw, half: rw / 2,
      fw: walk || deck ? 0 : r.footpath,
      rank,
      lit: !deck && !walk && (rank >= 4 || MAIN_NAMES.has(name) || (rank === 3 && r.width >= 14)),
      median: !deck && !walk && r.oneway && rw >= 6.5 && MEDIAN_NAMES.has(name),
      cum, len: cum[cum.length - 1],
      ys: pts.map((p) => (deck ? p[1] : 0)),
      seed: hashStr(r.id),
      mx: new Float32Array(pts.length), mz: new Float32Array(pts.length),
    };
    this.computeMiter(info);
    this.infos[idx] = info;
    for (let s = 0; s < pts.length - 1; s++) {
      const g = this.segG.length;
      this.segG.push(idx * 1024 + s);
      const a = pts[s], b = pts[s + 1];
      const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), z0 = Math.min(a[2], b[2]), z1 = Math.max(a[2], b[2]);
      for (let bx = Math.floor(x0 / BIN); bx <= Math.floor(x1 / BIN); bx++)
        for (let bz = Math.floor(z0 / BIN); bz <= Math.floor(z1 / BIN); bz++) {
          const k = bk(bx, bz);
          const l = this.bins.get(k);
          if (l) l.push(g);
          else this.bins.set(k, [g]);
        }
      const mcx = Math.floor((a[0] + b[0]) / 2 / this.cs), mcz = Math.floor((a[2] + b[2]) / 2 / this.cs);
      const key = mcx + '_' + mcz;
      const cl = this.cellSegs.get(key);
      if (cl) cl.push(g);
      else this.cellSegs.set(key, [g]);
    }
  }

  private computeMiter(info: RoadInfo) {
    const pts = info.r.points;
    const n = pts.length;
    const segN: [number, number][] = [];
    for (let i = 0; i < n - 1; i++) {
      const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][2] - pts[i][2];
      const l = Math.hypot(dx, dz) || 1;
      segN.push([-dz / l, dx / l]);
    }
    for (let i = 0; i < n; i++) {
      const a = segN[Math.max(0, i - 1)], b = segN[Math.min(n - 2, i)];
      let mx = a[0] + b[0], mz = a[1] + b[1];
      const dot = a[0] * b[0] + a[1] * b[1];
      const k = 1 + dot;
      if (k < 0.35) { mx = b[0]; mz = b[1]; } else { mx /= k; mz /= k; }
      info.mx[i] = mx;
      info.mz[i] = mz;
    }
  }

  private buildNodes() {
    interface Acc { x: number; z: number; roads: Set<number>; dirs: number[]; half: number }
    const acc = new Map<string, Acc>();
    for (const info of this.infos) {
      if (!info || info.deck || info.walk) continue;
      const pts = info.r.points;
      for (let i = 0; i < pts.length; i++) {
        const k = Math.round(pts[i][0] * 4) + ',' + Math.round(pts[i][2] * 4);
        let a = acc.get(k);
        if (!a) acc.set(k, (a = { x: pts[i][0], z: pts[i][2], roads: new Set(), dirs: [], half: 0 }));
        a.roads.add(info.idx);
        a.half = Math.max(a.half, info.half);
        if (i > 0) a.dirs.push(Math.atan2(pts[i - 1][2] - pts[i][2], pts[i - 1][0] - pts[i][0]));
        if (i < pts.length - 1) a.dirs.push(Math.atan2(pts[i + 1][2] - pts[i][2], pts[i + 1][0] - pts[i][0]));
      }
    }
    for (const a of acc.values()) {
      if (a.roads.size < 2) continue;
      // distinct arm directions (merge within ~10 degrees)
      const arms: number[] = [];
      for (const d of a.dirs) if (!arms.some((e) => Math.abs(Math.atan2(Math.sin(d - e), Math.cos(d - e))) < 0.18)) arms.push(d);
      let junction = arms.length >= 3;
      let corner = false;
      if (arms.length === 2) {
        const diff = Math.abs(Math.atan2(Math.sin(arms[0] - arms[1]), Math.cos(arms[0] - arms[1])));
        corner = Math.PI - diff > 0.45;
      }
      if (!junction && !corner) continue;
      const node: RoadNode = { x: a.x, z: a.z, radius: a.half, arms: arms.length, junction, roads: [...a.roads] };
      const key = Math.floor(a.x / this.cs) + '_' + Math.floor(a.z / this.cs);
      const l = this.cellNodes.get(key);
      if (l) l.push(node);
      else this.cellNodes.set(key, [node]);
      const k2 = bk(Math.floor(a.x / BIN), Math.floor(a.z / BIN));
      const nl = this.nodeBins.get(k2);
      if (nl) nl.push(node);
      else this.nodeBins.set(k2, [node]);
    }
  }

  /** Nearest road segment within maxD. */
  nearest(x: number, z: number, maxD: number, opt: { exclude?: number; drivableOnly?: boolean; deck?: boolean; minRank?: number; named?: boolean } = {}): SegHit | undefined {
    let best: SegHit | undefined;
    for (let bx = Math.floor((x - maxD) / BIN); bx <= Math.floor((x + maxD) / BIN); bx++)
      for (let bz = Math.floor((z - maxD) / BIN); bz <= Math.floor((z + maxD) / BIN); bz++) {
        const l = this.bins.get(bk(bx, bz));
        if (!l) continue;
        for (const g of l) {
          const packed = this.segG[g];
          const ri = (packed / 1024) | 0;
          const info = this.infos[ri];
          if (ri === opt.exclude) continue;
          if (info.deck !== (opt.deck ?? false)) continue;
          if (opt.drivableOnly && info.walk) continue;
          if (opt.named && !info.r.name) continue;
          if (opt.minRank !== undefined && info.rank < opt.minRank) continue;
          const seg = packed - ri * 1024;
          const a = info.r.points[seg], b = info.r.points[seg + 1];
          const h = distPointSeg(x, z, a[0], a[2], b[0], b[2]);
          if (h.d < maxD && (!best || h.d < best.d)) best = { ri, seg, d: h.d, t: h.t, x: h.x, z: h.z };
        }
      }
    return best;
  }

  /** True if (x,z) lies on another drivable ground road's carriageway (+margin). */
  insideOther(x: number, z: number, exclude: number, margin: number, minRank = 1): boolean {
    for (let bx = Math.floor((x - 14) / BIN); bx <= Math.floor((x + 14) / BIN); bx++)
      for (let bz = Math.floor((z - 14) / BIN); bz <= Math.floor((z + 14) / BIN); bz++) {
        const l = this.bins.get(bk(bx, bz));
        if (!l) continue;
        for (const g of l) {
          const packed = this.segG[g];
          const ri = (packed / 1024) | 0;
          if (ri === exclude) continue;
          const info = this.infos[ri];
          if (info.deck || info.walk || info.rank < minRank) continue;
          const seg = packed - ri * 1024;
          const a = info.r.points[seg], b = info.r.points[seg + 1];
          if (distPointSeg(x, z, a[0], a[2], b[0], b[2]).d < info.half + margin) return true;
        }
      }
    return false;
  }

  /** Is the point within a junction/corner patch? */
  nearNode(x: number, z: number, margin: number, junctionOnly = false): RoadNode | undefined {
    for (let bx = Math.floor((x - 14) / BIN); bx <= Math.floor((x + 14) / BIN); bx++)
      for (let bz = Math.floor((z - 14) / BIN); bz <= Math.floor((z + 14) / BIN); bz++) {
        const l = this.nodeBins.get(bk(bx, bz));
        if (!l) continue;
        for (const n of l) {
          if (junctionOnly && !n.junction) continue;
          if (Math.hypot(n.x - x, n.z - z) < n.radius + margin) return n;
        }
      }
    return undefined;
  }

  /** Point on a road polyline at arc length s. */
  sample(info: RoadInfo, s: number): Sample {
    const pts = info.r.points;
    s = Math.max(0, Math.min(info.len, s));
    let i = 0;
    while (i < pts.length - 2 && info.cum[i + 1] < s) i++;
    const l = info.cum[i + 1] - info.cum[i] || 1;
    const t = (s - info.cum[i]) / l;
    const a = pts[i], b = pts[i + 1];
    const tx = (b[0] - a[0]) / l, tz = (b[2] - a[2]) / l;
    return {
      x: a[0] + (b[0] - a[0]) * t, y: info.ys[i] + (info.ys[i + 1] - info.ys[i]) * t, z: a[2] + (b[2] - a[2]) * t,
      tx, tz, nx: -tz, nz: tx, seg: i,
    };
  }
}
