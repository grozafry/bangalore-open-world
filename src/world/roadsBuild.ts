import type { Forecourt } from './forecourts';
import { SURF } from './materials';
import { addCable, LAMP_HEAD_Y, LANE_LAMP_Y, POLE_LOW_Y, POLE_TOP_Y, type PropTemplates } from './props';
import type { RoadIndex, RoadInfo } from './roadData';
import { hash2, MeshBuilder, mulberry32, rgb, scaleC, yawFor, type P3, type RGB } from './util';
import { boxSolid, circleSolid, clearance, fits, laneOffset, trunkMax, trunkRadius, type Solid } from './obstacles-colliders';
import { addHedge, addShrub, addTree, addVeg, pickSpecies, type BushModel, type TreeKind } from './vegetation';

export const ROAD_Y = 0.03;
export const FOOT_Y = 0.13;
export const MARK_Y = 0.048;

// Textured surfaces take a near-white tint (the ground atlas carries the colour); painted kerbs carry their paint.
export const COL = {
  asphalt: [1, 1, 1] as RGB,
  asphaltMinor: [1.1, 1.07, 1.02] as RGB,
  footway: [1.05, 1.02, 0.98] as RGB,
  fpTop: [[1, 1, 1], [1.07, 1.05, 1.02], [0.92, 0.91, 0.9]] as RGB[],
  fpSide: [0.82, 0.8, 0.78] as RGB,
  kerb: [1, 1, 1] as RGB,
  kerbBlack: rgb(0x222224),
  kerbYellow: scaleC(rgb(0xe8be2a), 1.25),
  medianTop: [1, 1, 1] as RGB,
  joint: rgb(0x5d5b56),
  reflector: scaleC(rgb(0xf2c21b), 1.3),
  white: rgb(0xe8e6dd),
  yellow: rgb(0xe3b92a),
};

export interface TreeSpot {
  x: number;
  z: number;
  procedural: boolean;
  kind: string;
  /** free radius around the trunk before walkers' line / carriageway (guards and platforms only where they fit) */
  room?: number;
  /** collider radius when bigger than the trunk (tree guard, raised platform) */
  solidR?: number;
}

export interface RoadOut {
  road: MeshBuilder;
  mark: MeshBuilder;
  /** asphalt repair patches: road texture, drawn over the road */
  patch: MeshBuilder;
  props: MeshBuilder;
  /** tree / bush instances (vegetation.ts addVeg) */
  veg: number[];
  /** each tree's scale, keyed by treeKey(x, z) */
  treeScale?: Map<number, number>;
  cables: number[];
  lamps: { x: number; y: number; z: number }[];
  /** footpath top quads: x0,z0,x1,z1,x2,z2,x3,z3 */
  foot: number[];
  /** start offsets in `foot` of the quads that are road medians (no footpath wear or drains there) */
  medianFoot?: number[];
  trees: TreeSpot[];
  /** electricity poles placed (for street detail: cable tangles, posters) */
  poles?: { x: number; z: number; yaw: number }[];
  /** solid street furniture (lamps, poles, shelters, bins, bollards, sign posts, stalls...), registered as colliders */
  solids?: Solid[];
  /** paved shop forecourts of this cell (street detail parks two-wheelers on them and keeps drains off them) */
  forecourts?: Forecourt[];
}

export interface RoadEnv {
  index: RoadIndex;
  tpl: PropTemplates;
  /** true if (x,z) is inside a loaded building footprint (expanded by margin) */
  blocked(x: number, z: number, margin: number): boolean;
}

const PIECE = 3;

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

/** Offset point on a segment: fraction t along segment i of the road, signed lateral offset (right positive). */
function at(info: RoadInfo, i: number, t: number, off: number): [number, number] {
  const a = info.r.points[i], b = info.r.points[i + 1];
  const mx = lerp(info.mx[i], info.mx[i + 1], t), mz = lerp(info.mz[i], info.mz[i + 1], t);
  return [lerp(a[0], b[0], t) + mx * off, lerp(a[2], b[2], t) + mz * off];
}

function ribbonQuad(mb: MeshBuilder, info: RoadInfo, i: number, t0: number, t1: number, oL: number, oR: number, y: number, col: RGB, surf?: number) {
  if (surf !== undefined) mb.curSurf = surf;
  const [lx0, lz0] = at(info, i, t0, oL), [rx0, rz0] = at(info, i, t0, oR);
  const [lx1, lz1] = at(info, i, t1, oL), [rx1, rz1] = at(info, i, t1, oR);
  mb.quad([lx0, y, lz0], [rx0, y, rz0], [rx1, y, rz1], [lx1, y, lz1], col);
}

function yawAlong(info: RoadInfo, i: number): [number, number] {
  const a = info.r.points[i], b = info.r.points[i + 1];
  const dx = b[0] - a[0], dz = b[2] - a[2];
  const l = Math.hypot(dx, dz) || 1;
  return [dx / l, dz / l];
}

function dashOn(s: number) {
  return Math.floor(s / 1.5) % 5 < 2;
}

export function* buildRoads(cellKey: string, env: RoadEnv, out: RoadOut): Generator<void> {
  const { index, tpl } = env;
  const segs = index.cellSegs.get(cellKey);
  let counter = 0;
  if (segs) {
    for (const g of segs) {
      const packed = index.segG[g];
      const ri = (packed / 1024) | 0;
      const seg = packed - ri * 1024;
      const info = index.infos[ri];
      if (info.deck) continue;
      buildSegment(info, seg, env, out);
      if (++counter % 5 === 0) yield;
    }
  }
  // junction / corner patches
  const nodes = index.cellNodes.get(cellKey);
  if (nodes) {
    for (const n of nodes) {
      const r = Math.max(n.radius, 1.2), K = 14;
      out.road.curSurf = n.roads.some((ri) => index.infos[ri].r.surface === 'concrete') ? SURF.whiteTop : SURF.asphalt;
      let prev: P3 = [n.x + r, ROAD_Y, n.z];
      for (let k = 1; k <= K; k++) {
        const a = (k / K) * Math.PI * 2;
        const p: P3 = [n.x + Math.cos(a) * r, ROAD_Y, n.z + Math.sin(a) * r];
        out.road.tri([n.x, ROAD_Y, n.z], p, prev, COL.asphalt);
        prev = p;
      }
    }
  }
  void tpl;
}

function buildSegment(info: RoadInfo, i: number, env: RoadEnv, out: RoadOut) {
  const { index } = env;
  const pts = info.r.points;
  const a = pts[i], b = pts[i + 1];
  const L = Math.hypot(b[0] - a[0], b[2] - a[2]);
  if (L < 0.05) return;
  const ri = info.idx;

  if (info.walk) {
    // footway / path: thin light strip
    ribbonQuad(out.road, info, i, 0, 1, -info.half, info.half, 0.036, COL.footway, SURF.pavers);
    return;
  }

  const conc = info.r.surface === 'concrete';
  ribbonQuad(out.road, info, i, 0, 1, -info.half, info.half, ROAD_Y, info.rank >= 3 || conc ? COL.asphalt : COL.asphaltMinor, conc ? SURF.whiteTop : SURF.asphalt);
  const main = info.lit || info.rank >= 3;
  const nPieces = Math.max(1, Math.round(L / PIECE));
  const [tx, tz] = yawAlong(info, i);
  const nx = -tz, nz = tx; // right-hand normal

  // ---------- concrete panel joints (white-topped roads carry no paint, only sawn joints) ----------
  if (conc) concreteJoints(info, i, L, env, out);

  // ---------- markings ----------
  if (!conc && info.rank >= 3 && info.rw >= 6.5) {
    const lanes = Math.max(1, info.r.lanes);
    const edge = info.half - 0.28;
    const markOk = (x: number, z: number) => !index.nearNode(x, z, 0.6, true) && !index.insideOther(x, z, ri, -0.1, info.rank);
    for (let k = 0; k < nPieces; k++) {
      const t0 = k / nPieces, t1 = (k + 1) / nPieces;
      const sMid = info.cum[i] + (k + 0.5) * (L / nPieces);
      const [mx, mz] = at(info, i, (t0 + t1) / 2, 0);
      if (!markOk(mx, mz)) continue;
      // edge lines
      for (const o of [-edge, edge]) ribbonQuad(out.mark, info, i, t0, t1, o - 0.06, o + 0.06, MARK_Y, COL.white);
      if (!info.r.oneway) {
        if (info.rank >= 4) {
          for (const o of [-0.14, 0.14]) ribbonQuad(out.mark, info, i, t0, t1, o - 0.05, o + 0.05, MARK_Y, COL.yellow);
        } else if (dashOn(sMid)) {
          ribbonQuad(out.mark, info, i, t0, t1, -0.06, 0.06, MARK_Y, COL.white);
        }
      } else if (lanes >= 2) {
        // dashed lane dividers (dash period handled at 1.5 m resolution via sub-quads)
        for (let j = 1; j < lanes; j++) {
          const o = -info.half + (info.rw / lanes) * j;
          for (let h = 0; h < 2; h++) {
            const u0 = lerp(t0, t1, h / 2), u1 = lerp(t0, t1, (h + 1) / 2);
            if (dashOn(info.cum[i] + lerp(t0, t1, (h + 0.5) / 2) * L)) ribbonQuad(out.mark, info, i, u0, u1, o - 0.06, o + 0.06, MARK_Y, COL.white);
          }
        }
      }
    }
  }

  // ---------- footpaths & medians ----------
  if (info.fw > 0) {
    const d0 = info.half, d1 = info.half + info.fw;
    for (const s of [-1, 1]) {
      const keep: boolean[] = [];
      const medianPiece: boolean[] = [];
      for (let k = 0; k < nPieces; k++) {
        const tm = (k + 0.5) / nPieces;
        const [cxp, czp] = at(info, i, tm, s * (d0 + info.fw / 2));
        let isMedian = false;
        if (info.median && s === 1) {
          const [qx, qz] = at(info, i, tm, d0 + 1.5);
          isMedian = index.insideOther(qx, qz, ri, 1.5, 3);
        }
        medianPiece.push(isMedian);
        let ok = !index.insideOther(cxp, czp, ri, 0.35) && !index.nearNode(cxp, czp, 0.6);
        if (ok && !isMedian && info.rank <= 3 && !info.lit && hash2(info.seed + i * 131 + k, s * 7) < 0.07) ok = false; // driveway cut
        if (ok && !isMedian && env.blocked(cxp, czp, 0.1)) ok = false;
        keep.push(ok);
      }
      for (let k = 0; k < nPieces; k++) {
        if (!keep[k]) continue;
        const t0 = k / nPieces, t1 = (k + 1) / nPieces;
        if (medianPiece[k]) {
          median(info, i, t0, t1, k, out);
          continue;
        }
        const oa = s > 0 ? d0 : -d1, ob = s > 0 ? d1 : -d0;
        const [ax0, az0] = at(info, i, t0, oa), [bx0, bz0] = at(info, i, t0, ob);
        const [ax1, az1] = at(info, i, t1, oa), [bx1, bz1] = at(info, i, t1, ob);
        const tone = COL.fpTop[Math.floor(hash2(info.seed + i, k * 3 + (s > 0 ? 1 : 0)) * 3) % 3];
        out.road.curSurf = info.lit ? SURF.pavers : SURF.slabs;
        out.road.quad([ax0, FOOT_Y, az0], [bx0, FOOT_Y, bz0], [bx1, FOOT_Y, bz1], [ax1, FOOT_Y, az1], tone);
        out.foot.push(ax0, az0, bx0, bz0, bx1, bz1, ax1, az1);
        // kerb face (toward the road)
        const [kx0, kz0] = at(info, i, t0, s * d0), [kx1, kz1] = at(info, i, t1, s * d0);
        const fnx = -s * nx, fnz = -s * nz;
        out.road.curSurf = SURF.concrete;
        if (main && !conc) {
          for (let q = 0; q < 3; q++) {
            const u0 = lerp(t0, t1, q / 3), u1 = lerp(t0, t1, (q + 1) / 3);
            const [px0, pz0] = at(info, i, u0, s * d0), [px1, pz1] = at(info, i, u1, s * d0);
            const c = (k + q) % 2 === 0 ? COL.kerbBlack : COL.kerbYellow;
            out.road.quadF([px0, ROAD_Y, pz0], [px1, ROAD_Y, pz1], [px1, FOOT_Y, pz1], [px0, FOOT_Y, pz0], c, fnx, 0, fnz);
          }
        } else {
          out.road.quadF([kx0, ROAD_Y, kz0], [kx1, ROAD_Y, kz1], [kx1, FOOT_Y, kz1], [kx0, FOOT_Y, kz0], COL.kerb, fnx, 0, fnz);
        }
        // outer face (toward buildings)
        const [ox0, oz0] = at(info, i, t0, s * d1), [ox1, oz1] = at(info, i, t1, s * d1);
        out.road.quadF([ox0, 0, oz0], [ox1, 0, oz1], [ox1, FOOT_Y, oz1], [ox0, FOOT_Y, oz0], COL.fpSide, s * nx, 0, s * nz);
        // end caps where the neighbour piece is missing
        const capCol = COL.fpSide;
        if (k > 0 && !keep[k - 1]) {
          out.road.quadF([kx0, ROAD_Y, kz0], [ox0, 0, oz0], [ox0, FOOT_Y, oz0], [kx0, FOOT_Y, kz0], capCol, -tx, 0, -tz);
        }
        if (k < nPieces - 1 && !keep[k + 1]) {
          out.road.quadF([kx1, ROAD_Y, kz1], [ox1, 0, oz1], [ox1, FOOT_Y, oz1], [kx1, FOOT_Y, kz1], capCol, tx, 0, tz);
        }
      }
    }
  }

  furniture(info, i, L, env, out);
}

/** Sawn joints of a white-topped road: along each lane line and across the road every 4.5 m. */
function concreteJoints(info: RoadInfo, i: number, L: number, env: RoadEnv, out: RoadOut) {
  const { index } = env;
  const ok = (t: number, o: number) => {
    const [x, z] = at(info, i, t, o);
    return !index.nearNode(x, z, 0.6, true) && !index.insideOther(x, z, info.idx, -0.1, info.rank);
  };
  const lanes = Math.max(1, Math.round(info.rw / 3.5));
  const nPieces = Math.max(1, Math.round(L / PIECE));
  for (let k = 0; k < nPieces; k++) {
    const t0 = k / nPieces, t1 = (k + 1) / nPieces;
    if (!ok((t0 + t1) / 2, 0)) continue;
    for (let j = 1; j < lanes; j++) {
      const o = -info.half + (info.rw / lanes) * j;
      ribbonQuad(out.mark, info, i, t0, t1, o - 0.012, o + 0.012, MARK_Y, COL.joint);
    }
  }
  const P = 4.5, dt = 0.012 / L;
  for (let s = Math.ceil(info.cum[i] / P) * P; s < info.cum[i] + L; s += P) {
    const t = (s - info.cum[i]) / L;
    if (!ok(t, 0)) continue;
    ribbonQuad(out.mark, info, i, t - dt, t + dt, -info.half, info.half, MARK_Y, COL.joint);
  }
}

/** Scale of the coconut pair on medians (about 6.5 m tall). */
const MEDIAN_PALM = 0.6;

function median(info: RoadInfo, i: number, t0: number, t1: number, k: number, out: RoadOut) {
  const d0 = info.half, d1 = info.half + 1.5;
  const conc = info.r.surface === 'concrete';
  ribbonQuad(out.road, info, i, t0, t1, d0, d1, FOOT_Y, COL.medianTop, conc ? SURF.concrete : SURF.dryGrass);
  out.road.curSurf = SURF.concrete;
  const [kx0, kz0] = at(info, i, t0, d0), [kx1, kz1] = at(info, i, t1, d0);
  const [ox0, oz0] = at(info, i, t0, d1), [ox1, oz1] = at(info, i, t1, d1);
  const [tx, tz] = yawAlong(info, i);
  const c = conc ? COL.kerb : k % 2 === 0 ? COL.kerbBlack : COL.kerbYellow;
  // small yellow reflector studs on the plain concrete divider, one per 3 m piece
  if (conc) ribbonQuad(out.mark, info, i, (t0 + t1) / 2 - 0.02, (t0 + t1) / 2 + 0.02, d0 + 0.02, d0 + 0.12, FOOT_Y + 0.012, COL.reflector);
  out.road.quadF([kx0, ROAD_Y, kz0], [kx1, ROAD_Y, kz1], [kx1, FOOT_Y, kz1], [kx0, FOOT_Y, kz0], c, tz, 0, -tx);
  out.road.quadF([ox0, ROAD_Y, oz0], [ox1, ROAD_Y, oz1], [ox1, FOOT_Y, oz1], [ox0, FOOT_Y, oz0], COL.fpSide, -tz, 0, tx);
  out.medianFoot?.push(out.foot.length);
  out.foot.push(kx0, kz0, ox0, oz0, ox1, oz1, kx1, kz1);
  if (k % 2 === 0) {
    const [cx, cz] = at(info, i, (t0 + t1) / 2, d0 + 0.75);
    const rnd = mulberry32(info.seed + i * 17 + k);
    if (rnd() < 0.12) {
      // young coconut pair on the divider
      addVeg(out, 'palm', cx, FOOT_Y, cz, rnd() * 6, MEDIAN_PALM);
      out.solids?.push(circleSolid(cx, cz, trunkRadius('palm', MEDIAN_PALM), 5));
    }
    else if (rnd() < 0.5) addHedge(out, cx, FOOT_Y, cz, yawFor(tx, tz), rnd, 0.9 + rnd() * 0.3);
    else addShrub(out, cx, FOOT_Y, cz, rnd, 0.8 + rnd() * 0.5);
  }
}

/** Main roads where some of the rain-tree spots hold an old banyan instead. */
const BANYAN_ROADS = new Set(['100 Feet Road', '80 Feet Road', 'Chinmaya Mission Hospital Road', 'HAL Old Airport Road']);

const BED: BushModel[] = ['bush_small_a', 'bush_small_b', 'bush_mid_a', 'bush_mid_b', 'bush_small_a', 'bush_mid_b'];

/**
 * Planted bed along the kerb of a white-topped (concrete) road, like 100 Feet Road's footpath edge: low bushes every
 * ~0.9 m between the kerb and the walkers' line, in runs of 5-9 m with 1.5-2 m gaps to step through, clear of tree
 * trunks, junctions and street furniture. Bushes are not solid.
 */
function shrubBed(info: RoadInfo, i: number, L: number, env: RoadEnv, out: RoadOut, free: (x: number, z: number, m?: number, r?: number) => boolean) {
  const { index } = env;
  if (info.fw < 2.2) return; // walkers keep to 0.65 of the footpath width (pedestrians/index.ts): the bed stays inside that
  const r = 0.4, d = info.half + 0.5;
  if (clearance(info, d) < r) return;
  const s0 = info.cum[i], s1 = s0 + L, step = 0.9;
  for (const side of info.median ? [-1] : [-1, 1]) {
    for (let s = Math.ceil(s0 / step) * step; s < s1; s += step) {
      // runs and gaps: a 9 m period, with a gap of 1.5-2 m where the hash says
      const run = Math.floor(s / 9), u = s - run * 9, gap = 1.5 + hash2(info.seed + 21 + side, run) * 0.5;
      if (u < gap) continue;
      const sm = index.sample(info, s);
      const lat = (hash2(info.seed + side, Math.round(s * 10)) - 0.5) * 0.16;
      const x = sm.x + sm.nx * (d + lat) * side, z = sm.z + sm.nz * (d + lat) * side;
      if (!free(x, z, 1.2, r)) continue;
      if (out.trees.some((t) => Math.abs(t.x - x) < 2 && Math.abs(t.z - z) < 2 && Math.hypot(t.x - x, t.z - z) < 1.6)) continue;
      const h = hash2(info.seed + 7 * side, Math.round(s * 10));
      addVeg(out, BED[Math.floor(h * BED.length) % BED.length], x, FOOT_Y, z, h * 40, 0.85 + hash2(info.seed + 3, Math.round(s * 10)) * 0.35);
    }
  }
}

/** Street furniture: lamps, poles + cables, trees, bus stops, bins, bollards along one segment. */
function furniture(info: RoadInfo, i: number, L: number, env: RoadEnv, out: RoadOut) {
  const { index, tpl } = env;
  const ri = info.idx;
  const s0 = info.cum[i], s1 = s0 + L;
  const edgeD = (extra: number) => info.half + (info.fw > 0 ? Math.max(0.5, info.fw - extra) : 0.8);
  const solids = out.solids ?? [];
  const nSolids0 = solids.length;
  /** not on another road, a junction, a building, or a solid already placed on this segment */
  const free = (x: number, z: number, m = 0.5, r = 0.3) => {
    if (index.insideOther(x, z, ri, 0.4) || index.nearNode(x, z, m) || env.blocked(x, z, 0.3)) return false;
    for (let k = nSolids0; k < solids.length; k++) {
      const p = solids[k].poly;
      let cx = 0, cz = 0;
      for (const q of p) { cx += q[0]; cz += q[1]; }
      cx /= p.length; cz /= p.length;
      if (Math.hypot(cx - x, cz - z) < r + Math.hypot(p[0][0] - cx, p[0][1] - cz) + 0.15) return false;
    }
    return true;
  };
  /** first lateral offset (from the centre line) where a solid of radius r clears the carriageway and walkers' line */
  const pick = (r: number, ...ds: number[]) => ds.find((d) => clearance(info, d) >= r);

  // street lamps
  if (info.lit) {
    const sp = 35;
    for (const side of info.median ? [-1] : [-1, 1]) {
      const off = ((info.seed >>> 3) % sp) + (side > 0 ? sp / 2 : 0);
      for (let s = s0 + ((off - s0) % sp + sp) % sp; s < s1; s += sp) {
        const sm = index.sample(info, s);
        // lamp plinth (0.55 m square) on the footpath, at the kerb when the walkers' line would hit it
        const dl = pick(0.4, edgeD(0.45), info.fw > 0 ? info.half + 0.45 : info.half + 0.8);
        if (dl === undefined) continue;
        const d = dl * side;
        const x = sm.x + sm.nx * d, z = sm.z + sm.nz * d;
        if (!free(x, z, 0.8, 0.4)) continue;
        const dx = -side * sm.nx, dz = -side * sm.nz;
        out.props.append(tpl.lamp, x, 0, z, yawFor(dx, dz));
        out.lamps.push({ x: x + dx * 1.5, y: LAMP_HEAD_Y, z: z + dz * 1.5 });
        solids.push(boxSolid(x, z, 0.6, 0.6, yawFor(dx, dz), 7));
      }
    }
  }

  // electric poles with sagging cables on small streets
  if (!info.lit && info.rank >= 1 && info.rank <= 3 && info.r.kind !== 'link') {
    const sp = 30;
    const side = info.seed & 1 ? 1 : -1;
    const off = (info.seed >>> 5) % sp;
    // one offset per road so the cables run pole to pole: footpath back edge, else the kerb, whichever clears the walkers
    const dp = info.fw > 0 ? pick(0.18, info.half + info.fw - 0.3, info.half + 0.3) ?? info.half + 0.3 : info.half + 0.7;
    for (let s = s0 + ((off - s0) % sp + sp) % sp; s < s1; s += sp) {
      const sm = index.sample(info, s);
      const d = dp * side;
      const x = sm.x + sm.nx * d, z = sm.z + sm.nz * d;
      if (!free(x, z, 0.8, 0.2)) continue;
      solids.push(circleSolid(x, z, 0.18, 8));
      const k = Math.round(s / sp);
      const yaw = yawFor(sm.tx, sm.tz);
      out.props.append(hash2(info.seed, k) < 0.14 ? tpl.poleTransformer : tpl.pole, x, 0, z, yaw);
      out.poles?.push({ x, z, yaw });
      // every second pole carries a small LED lane lamp facing the road
      if ((k & 1) === 0) {
        const dx = -side * sm.nx, dz = -side * sm.nz;
        out.props.append(tpl.laneLamp, x, 0, z, yawFor(dx, dz));
        out.lamps.push({ x: x + dx * 1.18, y: LANE_LAMP_Y, z: z + dz * 1.18 });
      }
      const next = s + sp;
      if (next <= info.len) {
        const sn = index.sample(info, next);
        const x2 = sn.x + sn.nx * d, z2 = sn.z + sn.nz * d;
        for (const o of [-0.7, 0, 0.7]) {
          addCable(out.cables, x + sm.nx * o, POLE_TOP_Y - 0.05, z + sm.nz * o, x2 + sn.nx * o, POLE_TOP_Y - 0.05, z2 + sn.nz * o, 0.35 + hash2(k, 3) * 0.2);
        }
        for (const o of [-0.4, 0.4]) {
          addCable(out.cables, x + sm.nx * o, POLE_LOW_Y, z + sm.nz * o, x2 + sn.nx * o, POLE_LOW_Y, z2 + sn.nz * o, 0.55 + hash2(k, 5) * 0.3);
        }
      }
    }
  }

  // street trees (procedural) on both footpaths
  if (info.rank >= 2 && info.fw > 0) {
    const sp = info.rank >= 4 ? 13 : 15;
    for (const side of [-1, 1]) {
      if (info.median && side === 1) continue;
      const off = ((info.seed >>> 7) % sp) + (side > 0 ? sp / 2 : 0);
      for (let s = s0 + ((off - s0) % sp + sp) % sp; s < s1; s += sp) {
        const k = Math.round(s / sp) * 2 + (side > 0 ? 1 : 0);
        if (hash2(info.seed + 77, k) > (info.rank >= 4 ? 0.85 : 0.7)) continue;
        const sm = index.sample(info, s);
        const jitter = (hash2(info.seed, k + 9) - 0.5) * 1.2;
        // trunk just inside the kerb, clear of the walkers' line; where the footpath is too narrow for a wide trunk it
        // stands just behind the footpath (compound walls step back for it), else a slimmer species takes the kerb
        let want = pickSpecies(hash2(info.seed + 5, k));
        if (want === 'rain' && BANYAN_ROADS.has(info.r.name ?? '') && hash2(info.seed + 13, k) < 0.35) want = 'banyan';
        const R = trunkMax(want);
        const spotAt = (dd: number): [number, number] => [sm.x + sm.nx * dd * side + sm.tx * jitter, sm.z + sm.nz * dd * side + sm.tz * jitter];
        let kind: TreeKind | undefined, dt = 0;
        const back = info.half + info.fw + R + 0.12;
        if (fits(info, info.half + R + 0.08, R)) { kind = want; dt = info.half + R + 0.08; }
        else if (fits(info, back, R) && !env.blocked(...spotAt(back), R + 0.3)) { kind = want; dt = back; }
        else for (const kd of [...(want === 'banyan' ? ['rain'] : []), 'neem', 'ashoka'] as TreeKind[]) {
          if (trunkMax(kd) > R) continue;
          dt = info.half + trunkMax(kd) + 0.08;
          if (fits(info, dt, trunkMax(kd))) { kind = kd; break; }
        }
        if (!kind) continue;
        const [x, z] = spotAt(dt);
        if (!free(x, z, 2.2, trunkMax(kind))) continue;
        addTree(out, kind, x, z, mulberry32(info.seed * 31 + k), info.rank >= 4 ? 1 : info.rank === 3 ? 0.85 : 0.7);
        out.trees.push({ x, z, procedural: true, kind, room: clearance(info, dt) });
      }
    }
  }

  // manhole covers along the carriageway
  if (info.rank >= 2 && info.rw >= 5) {
    const sp = 38;
    const off = (info.seed >>> 2) % sp;
    for (let s = s0 + ((off - s0) % sp + sp) % sp; s < s1; s += sp) {
      const sm = index.sample(info, s);
      const lat = (hash2(info.seed + 11, Math.round(s)) - 0.5) * info.rw * 0.5;
      const x = sm.x + sm.nx * lat, z = sm.z + sm.nz * lat;
      if (index.nearNode(x, z, 0.5, true)) continue;
      out.props.append(tpl.manhole, x, ROAD_Y, z, yawFor(sm.tx, sm.tz));
    }
  }

  // storm-drain inlets in the kerb of main roads
  if (info.fw > 0 && (info.lit || info.rank >= 3)) {
    const sp = 21;
    for (const side of info.median ? [-1] : [-1, 1]) {
      const off = ((info.seed >>> 6) % sp) + (side > 0 ? 7 : 0);
      for (let s = s0 + ((off - s0) % sp + sp) % sp; s < s1; s += sp) {
        const sm = index.sample(info, s);
        const d = (info.half + 0.24) * side;
        const x = sm.x + sm.nx * d, z = sm.z + sm.nz * d;
        if (!free(x, z, 0.8)) continue;
        out.props.append(tpl.drain, x, FOOT_Y, z, yawFor(-side * sm.nz, side * sm.nx));
      }
    }
  }

  // traffic signs (no parking / speed limit / crossing) facing oncoming traffic
  if (info.rank >= 3 && info.fw > 0) {
    const sp = 170;
    const off = 40 + ((info.seed >>> 8) % 90);
    for (let s = s0 + ((off - s0) % sp + sp) % sp; s < s1; s += sp) {
      const sm = index.sample(info, s);
      const d = -(info.half + 0.45);
      const x = sm.x + sm.nx * d, z = sm.z + sm.nz * d;
      if (!free(x, z, 1)) continue;
      const t = tpl.roadSigns[Math.floor(hash2(info.seed, Math.round(s)) * tpl.roadSigns.length) % tpl.roadSigns.length];
      out.props.append(t, x, FOOT_Y, z, yawFor(-sm.tz, sm.tx));
      solids.push(circleSolid(x, z, 0.06, 2.9));
    }
  }

  // bus stops on main roads
  if (info.rank >= 4 && info.fw >= 2.4 && !info.deck) {
    const sp = 420;
    const off = 120 + ((info.seed >>> 4) % 200);
    for (let s = s0 + ((off - s0) % sp + sp) % sp; s < s1; s += sp) {
      const sm = index.sample(info, s);
      // walkers pass under the roof between the bench (front edge 0.05 m behind the centre) and the front posts (0.7 m ahead)
      const d = -(laneOffset(info.r) + 0.3);
      const x = sm.x + sm.nx * d, z = sm.z + sm.nz * d;
      if (!free(x, z, 3, 1.9)) continue;
      const yaw = yawFor(sm.tx, sm.tz);
      out.props.append(tpl.busStop, x, FOOT_Y, z, yaw);
      solids.push(boxSolid(x, z, 3.3, 0.72, yaw, 2.6, 0, -0.41)); // back panel + bench
      for (const px of [-1.6, 1.6]) solids.push(boxSolid(x, z, 0.1, 0.1, yaw, 2.5, px, 0.7)); // front posts
      solids.push(boxSolid(x, z, 0.1, 0.1, yaw, 2.9, 2.1, 0.75)); // stop board pole
    }
  }

  // dustbins + bollards
  if (info.rank >= 2 && info.fw > 0) {
    const sp = 55;
    const off = (info.seed >>> 9) % sp;
    for (let s = s0 + ((off - s0) % sp + sp) % sp; s < s1; s += sp) {
      if (hash2(info.seed + 3, Math.round(s)) > 0.55) continue;
      const sm = index.sample(info, s);
      const side = hash2(info.seed, Math.round(s)) < 0.5 ? -1 : 1;
      if (info.median && side === 1) continue;
      const db = pick(0.3, info.half + info.fw - 0.3, info.half + 0.4);
      if (db === undefined) continue;
      const d = db * side;
      const x = sm.x + sm.nx * d, z = sm.z + sm.nz * d;
      if (!free(x, z, 1, 0.3)) continue;
      out.props.append(tpl.bin, x, FOOT_Y, z, 0);
      solids.push(circleSolid(x, z, 0.3, 0.95));
    }
  }
  if (info.lit && info.fw >= 2.5) {
    const sp = 75;
    const off = (info.seed >>> 11) % sp;
    for (let s = s0 + ((off - s0) % sp + sp) % sp; s < s1; s += sp) {
      const sm = index.sample(info, s);
      const side = -1;
      for (let q = -1; q <= 1; q++) {
        const d = (info.half + 0.4) * side;
        const x = sm.x + sm.nx * d + sm.tx * q * 1.3, z = sm.z + sm.nz * d + sm.tz * q * 1.3;
        if (!free(x, z, 1, 0.12) || clearance(info, info.half + 0.4) < 0.12) continue;
        out.props.append(tpl.bollard, x, FOOT_Y, z, 0);
        solids.push(circleSolid(x, z, 0.12, 0.8));
      }
    }
  }

  // planted bed along the kerb (after the furniture, so it keeps clear of it)
  if (info.r.surface === 'concrete') shrubBed(info, i, L, env, out, free);
}
