import { pointInPoly } from '../core/collision';
import type { CellEntry, WorldEnv } from './cell';
import { SURF, streetUvTex, streetWorldTex, worldTex } from './materials';
import { addCable, propsBuilder } from './props';
import { FOOT_Y, ROAD_Y, type RoadOut } from './roadsBuild';
import { DETAIL, STREET } from './textures';
import { hash2, hashStr, mixC, mulberry32, rgb, scaleC, signedArea, yawFor, type P3, type RGB, type Template, MeshBuilder } from './util';
import { treeKey, TRUNK_R, type TreeKind } from './vegetation';
import { onForecourt } from './forecourts';
import { boxSolid, circleSolid, roomAt } from './obstacles-colliders';

/**
 * Bengaluru street life and wear, generated per cell from a seed: broken footpaths, slab drains, potholes and
 * patches, speed breakers, roadwork, cable tangles, posters, stalls and carts, parked two-wheelers, garbage
 * corners with cows and dogs, painted tree trunks, shrines, kolam at gates, rooftop clothes lines.
 * Everything here is STYLISED PROCEDURAL DETAIL: none of it is mapped or surveyed (see DetailSpot labels,
 * shown in the debug inspector). Geometry is merged into the cell's existing props / markings / foliage meshes.
 */

export interface DetailSpot { x: number; z: number; r: number; y0: number; y1: number; label: string }

/** A compound-wall run built in cell.ts (outer face toward the road along +n). */
export interface WallRun {
  x0: number; z0: number; x1: number; z1: number;
  tx: number; tz: number; nx: number; nz: number;
  len: number; gateU: number; gateW: number; half: number; seed: number;
}

type Rnd = () => number;
const W: RGB = [1, 1, 1];
const CONC = worldTex(DETAIL.concrete);
const PAINT = worldTex(DETAIL.paint);
const GALV = worldTex(DETAIL.galv);

// ------------------------------------------------------------------ geometry helpers

function withCode<T>(mb: MeshBuilder, code: number, f: () => T, sway = 0, glow = 0): T {
  const prev = mb.curProp;
  mb.curProp = [sway, glow, code];
  const r = f();
  mb.curProp = prev;
  return r;
}

/** Upward-facing polygon decal (fan from the first point: n-2 triangles), any winding. */
function decal(mb: MeshBuilder, pts: [number, number][], y: number, col: RGB) {
  for (let i = 1; i < pts.length - 1; i++) {
    const a: P3 = [pts[0][0], y, pts[0][1]], b: P3 = [pts[i][0], y, pts[i][1]], c: P3 = [pts[i + 1][0], y, pts[i + 1][1]];
    if ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) >= 0) mb.tri(a, b, c, col);
    else mb.tri(a, c, b, col);
  }
}

function blobPts(cx: number, cz: number, r: number, n: number, rnd: Rnd, sx = 1, sz = 1, yaw = 0): [number, number][] {
  const out: [number, number][] = [];
  const c = Math.cos(yaw), s = Math.sin(yaw);
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    const rr = r * (0.65 + rnd() * 0.5);
    const lx = Math.cos(a) * rr * sx, lz = Math.sin(a) * rr * sz;
    out.push([cx + lx * c + lz * s, cz - lx * s + lz * c]);
  }
  return out;
}

/** Oriented rectangle decal: centre, along-direction (tx,tz), length, width. */
function rectDecal(mb: MeshBuilder, cx: number, cz: number, tx: number, tz: number, len: number, wid: number, y: number, col: RGB) {
  const nx = -tz, nz = tx;
  const P = (a: number, b: number): [number, number] => [cx + tx * a + nx * b, cz + tz * a + nz * b];
  decal(mb, [P(-len / 2, -wid / 2), P(len / 2, -wid / 2), P(len / 2, wid / 2), P(-len / 2, wid / 2)], y, col);
}

/** Oriented rectangle (as rectDecal) with uneven, hand-cut edges: 3 points per side, each moved up to 6 cm. */
function raggedRect(cx: number, cz: number, tx: number, tz: number, len: number, wid: number, rnd: Rnd): [number, number][] {
  const nx = -tz, nz = tx, j = () => (rnd() - 0.5) * 0.12;
  const pts: [number, number][] = [];
  const side = (a0: number, b0: number, a1: number, b1: number) => {
    for (let k = 0; k < 3; k++) {
      const t = k / 3, a = a0 + (a1 - a0) * t + j(), b = b0 + (b1 - b0) * t + j();
      pts.push([cx + tx * a + nx * b, cz + tz * a + nz * b]);
    }
  };
  const l = len / 2, w = wid / 2;
  side(-l, -w, l, -w); side(l, -w, l, w); side(l, w, -l, w); side(-l, w, -l, -w);
  return pts;
}

/** Box rotated by yaw then pitched about its local x axis (tilted slab). */
function tiltedBox(mb: MeshBuilder, cx: number, cy: number, cz: number, w: number, t: number, d: number, yaw: number, pitch: number, col: RGB) {
  const c = Math.cos(yaw), s = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const P = (lx: number, ly: number, lz: number): P3 => {
    const y = ly * cp - lz * sp, z = ly * sp + lz * cp;
    return [cx + lx * c + z * s, cy + y, cz - lx * s + z * c];
  };
  const ctr = P(0, t / 2, 0);
  const f = (a: P3, b: P3, cc: P3, dd: P3) => {
    const fx = (a[0] + cc[0]) / 2 - ctr[0], fy = (a[1] + cc[1]) / 2 - ctr[1], fz = (a[2] + cc[2]) / 2 - ctr[2];
    mb.quadF(a, b, cc, dd, fy > 0.01 ? col : scaleC(col, 0.8), fx, fy, fz);
  };
  const hw = w / 2, hd = d / 2;
  const v = [P(-hw, 0, -hd), P(hw, 0, -hd), P(hw, 0, hd), P(-hw, 0, hd), P(-hw, t, -hd), P(hw, t, -hd), P(hw, t, hd), P(-hw, t, hd)];
  f(v[4], v[5], v[6], v[7]);
  f(v[0], v[1], v[5], v[4]);
  f(v[1], v[2], v[6], v[5]);
  f(v[2], v[3], v[7], v[6]);
  f(v[3], v[0], v[4], v[7]);
}

/** Two-sided disc (wheel, dish) with normal (ax,ay,az). */
function disc(mb: MeshBuilder, cx: number, cy: number, cz: number, ax: number, ay: number, az: number, r: number, seg: number, col: RGB, back?: RGB) {
  // basis u, v with u x v = axis
  let ux = -az, uy = 0, uz = ax;
  if (Math.hypot(ux, uz) < 0.1) { ux = 1; uy = 0; uz = 0; }
  const ul = Math.hypot(ux, uy, uz);
  ux /= ul; uy /= ul; uz /= ul;
  const vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux;
  const pts: P3[] = [];
  for (let k = 0; k < seg; k++) {
    const a = (k / seg) * Math.PI * 2, ca = Math.cos(a) * r, sa = Math.sin(a) * r;
    pts.push([cx + ux * ca + vx * sa, cy + uy * ca + vy * sa, cz + uz * ca + vz * sa]);
  }
  const c: P3 = [cx, cy, cz];
  for (let k = 0; k < seg; k++) {
    const p = pts[k], q = pts[(k + 1) % seg];
    mb.tri(c, p, q, col);
    mb.tri(c, q, p, back ?? col);
  }
}

/** Two-sided vertical card (cloth, poster backing). */
function card(mb: MeshBuilder, a: P3, b: P3, h: number, col: RGB) {
  const a1: P3 = [a[0], a[1] - h, a[2]], b1: P3 = [b[0], b[1] - h, b[2]];
  mb.quad(a1, b1, b, a, col);
  mb.quad(b1, a1, a, b, scaleC(col, 0.85));
}

/** uv-mapped street-atlas face (one-sided) facing (fx,fz). */
function poster(mb: MeshBuilder, x: number, y: number, z: number, fx: number, fz: number, w: number, h: number, tile: number) {
  const rx = fz, rz = -fx, hw = w / 2, hh = h / 2;
  withCode(mb, streetUvTex(tile), () =>
    mb.quad([x - rx * hw, y - hh, z - rz * hw], [x + rx * hw, y - hh, z + rz * hw], [x + rx * hw, y + hh, z + rz * hw], [x - rx * hw, y + hh, z - rz * hw], W,
      [[0, 0], [1, 0], [1, 1], [0, 1]]));
}

// ------------------------------------------------------------------ templates (built once)

interface Templates { scooter: Template; bike: Template; cow: Template; cowGrazing: Template; dog: Template; dogLying: Template }
let TPL: Templates | undefined;

function templates(): Templates {
  if (TPL) return TPL;
  const tyre = rgb(0x1a1a1c), seat = rgb(0x202022), chrome = rgb(0x9a9ea4), dark = rgb(0x2a2c30);
  const scooter = (() => {
    const mb = propsBuilder();
    for (const x of [-0.6, 0.62]) disc(mb, x, 0.25, 0, 0, 0, 1, 0.25, 8, tyre);
    mb.box(0.05, 0.2, 0, 0.9, 0.12, 0.34, W); // floorboard (tinted body colour)
    mb.box(0.52, 0.26, 0, 0.2, 0.74, 0.46, W); // apron
    mb.box(-0.38, 0.35, 0, 0.72, 0.42, 0.42, W); // rear body
    mb.box(-0.3, 0.77, 0, 0.66, 0.1, 0.32, seat);
    mb.box(0.62, 1.0, 0, 0.12, 0.12, 0.62, dark); // handlebar
    mb.box(0.68, 0.86, 0, 0.1, 0.16, 0.2, rgb(0xf4f0dc)); // headlamp
    for (const z of [-0.26, 0.26]) mb.box(0.6, 1.12, z, 0.03, 0.18, 0.03, dark);
    return mb.toTemplate();
  })();
  const bike = (() => {
    const mb = propsBuilder();
    for (const x of [-0.68, 0.7]) disc(mb, x, 0.3, 0, 0, 0, 1, 0.3, 8, tyre);
    mb.box(0.0, 0.32, 0, 0.5, 0.32, 0.24, dark); // engine
    mb.box(0.15, 0.68, 0, 0.5, 0.22, 0.3, W); // tank
    mb.box(-0.35, 0.72, 0, 0.6, 0.1, 0.28, seat);
    mb.box(-0.6, 0.55, 0, 0.35, 0.12, 0.2, W); // tail
    mb.box(0.62, 0.42, 0, 0.06, 0.55, 0.06, chrome); // fork
    mb.box(0.6, 0.98, 0, 0.1, 0.06, 0.7, dark);
    mb.box(0.72, 0.85, 0, 0.12, 0.16, 0.18, rgb(0xf4f0dc));
    mb.box(-0.2, 0.26, 0.16, 0.7, 0.07, 0.07, chrome); // exhaust
    return mb.toTemplate();
  })();
  const cowT = (grazing: boolean) => {
    const mb = propsBuilder();
    for (const [x, z] of [[0.55, 0.18], [0.55, -0.18], [-0.55, 0.18], [-0.55, -0.18]]) mb.box(x, 0, z, 0.13, 0.78, 0.13, W);
    mb.box(0, 0.72, 0, 1.55, 0.7, 0.58, W); // body
    mb.box(0.42, 1.38, 0, 0.32, 0.26, 0.36, W); // hump
    mb.box(-0.05, 0.62, 0, 0.6, 0.2, 0.42, scaleC(W, 0.85)); // belly
    const hy = grazing ? 0.35 : 1.05, hx = grazing ? 1.0 : 0.98;
    mb.box(hx - 0.15, hy + 0.15, 0, 0.42, 0.34, 0.26, W); // neck
    mb.box(hx + 0.12, hy, 0, 0.36, 0.3, 0.24, W); // head
    mb.box(hx + 0.32, hy - 0.02, 0, 0.1, 0.16, 0.18, rgb(0x2a2422)); // muzzle
    for (const z of [-0.1, 0.1]) mb.prism(hx + 0.05, hy + 0.3, z, 0.035, 0.015, 0.22, 5, rgb(0xd8c8a8), rgb(0xd8c8a8), true, [-0.06, z * 0.6]);
    mb.box(-0.8, 0.5, 0, 0.05, 0.8, 0.05, W); // tail
    return mb.toTemplate();
  };
  const dogT = (lying: boolean) => {
    const mb = propsBuilder();
    if (lying) {
      mb.box(0, 0, 0, 0.7, 0.22, 0.3, W);
      mb.box(0.42, 0.02, 0.05, 0.24, 0.16, 0.18, W);
      mb.box(0.38, 0, -0.15, 0.4, 0.06, 0.08, W);
    } else {
      for (const [x, z] of [[0.24, 0.09], [0.24, -0.09], [-0.24, 0.09], [-0.24, -0.09]]) mb.box(x, 0, z, 0.07, 0.38, 0.07, W);
      mb.box(0, 0.34, 0, 0.66, 0.22, 0.22, W);
      mb.box(0.38, 0.5, 0, 0.22, 0.2, 0.17, W);
      mb.box(0.52, 0.52, 0, 0.12, 0.09, 0.1, W);
      for (const z of [-0.05, 0.05]) mb.box(0.34, 0.68, z, 0.05, 0.09, 0.04, W);
      mb.prism(-0.34, 0.5, 0, 0.03, 0.02, 0.28, 4, W, W, true, [-0.15, 0]);
    }
    return mb.toTemplate();
  };
  TPL = { scooter, bike, cow: cowT(false), cowGrazing: cowT(true), dog: dogT(false), dogLying: dogT(true) };
  return TPL;
}

const BODY_COLS: RGB[] = [rgb(0xe8e6e0), rgb(0x2a2c30), rgb(0xb8232a), rgb(0x2a4a8a), rgb(0x8a8e94), rgb(0xd8c8a8), rgb(0x3a6a4a), rgb(0x6a2a5a)];
const COW_COLS: RGB[] = [rgb(0xebe6da), rgb(0xd8d2c4), rgb(0xa8a296), rgb(0x8a6448), rgb(0xe2dccc)];
const DOG_COLS: RGB[] = [rgb(0xb98a58), rgb(0xc8a070), rgb(0x3a3230), rgb(0x9a7048), rgb(0xd8c8a8)];

// ------------------------------------------------------------------ entry point

export function addStreetDetail(entry: CellEntry, env: WorldEnv, out: RoadOut, walls: WallRun[], treeScale: Map<number, number>): void {
  const seed = hashStr('detail_' + entry.key);
  const spot = (x: number, z: number, r: number, y1: number, label: string, y0 = -1) => entry.spots.add(x - r, z - r, x + r, z + r, { x, z, r, y0, y1, label });
  const ctx: Ctx = { entry, env, out, spot, taken: [] };
  roadSurface(ctx, seed);
  footpaths(ctx, seed);
  poles(ctx, seed);
  treesDetail(ctx, treeScale);
  stalls(ctx, seed);
  twoWheelers(ctx);
  corners(ctx, seed);
  wallDetail(ctx, walls);
  rooftops(ctx);
}

interface Ctx {
  entry: CellEntry; env: WorldEnv; out: RoadOut;
  spot: (x: number, z: number, r: number, y1: number, label: string, y0?: number) => void;
  /** placed stalls / clusters (keep them apart) */
  taken: [number, number, number][];
}

function free(c: Ctx, x: number, z: number, r: number): boolean {
  for (const [tx, tz, tr] of c.taken) if (Math.hypot(tx - x, tz - z) < r + tr) return false;
  return true;
}

function onCarriageway(c: Ctx, x: number, z: number, margin: number): boolean {
  const h = c.env.index.nearest(x, z, 20, { drivableOnly: true });
  return !!h && h.d < c.env.index.infos[h.ri].half + margin;
}

// ------------------------------------------------------------------ roads: potholes, patches, breakers, roadwork

function roadSurface(c: Ctx, seed: number) {
  const { index } = c.env, { mark, patch, props } = c.out;
  const segs = index.cellSegs.get(c.entry.key);
  if (!segs) return;
  let trench = false;
  const yHole = ROAD_Y + 0.016, yRim = ROAD_Y + 0.012, yPatch = ROAD_Y + 0.008;
  for (const g of segs) {
    const packed = index.segG[g];
    const ri = (packed / 1024) | 0, i = packed - ri * 1024;
    const info = index.infos[ri];
    if (info.deck || info.walk) continue;
    const a = info.r.points[i], b = info.r.points[i + 1];
    const L = Math.hypot(b[0] - a[0], b[2] - a[2]);
    if (L < 2) continue;
    const tx = (b[0] - a[0]) / L, tz = (b[2] - a[2]) / L, nx = -tz, nz = tx;
    const rnd = mulberry32(info.seed * 977 + i * 131 + seed);
    const badP = info.rank <= 2 ? 0.5 : info.rank === 3 ? 0.32 : 0.18;
    const bad = rnd() < badP;
    const P = (s: number, lat: number): [number, number] => [a[0] + tx * s + nx * lat, a[2] + tz * s + nz * lat];
    const pieces = Math.floor(L / 6);
    for (let k = 0; k < pieces; k++) {
      const r = rnd();
      const s = k * 6 + 3 + (rnd() - 0.5) * 3;
      const lat = (rnd() - 0.5) * info.rw * 0.7;
      const [x, z] = P(s, lat);
      if (index.nearNode(x, z, 0.3, true)) continue;
      if (bad && r < 0.3) {
        const rr = 0.25 + rnd() * 0.45;
        decal(mark, blobPts(x, z, rr * 1.3, 9, rnd), yRim, rgb(0x3a3936));
        decal(mark, blobPts(x, z, rr, 9, rnd), yHole, rgb(0x141312));
        c.spot(x, z, rr * 1.4, 0.3, 'Pothole');
      } else if (r < (bad ? 0.55 : 0.12)) {
        // fresh tar is near black, an older patch a little darker than the road round it
        const fresh = rnd() < 0.35, k = fresh ? 0.55 : 0.8;
        const len = 1.2 + rnd() * 3, wid = 0.8 + rnd() * 1.8;
        // edges from their own sequence, so the street's other details stay where they were
        const edge = mulberry32(hash2(Math.round(x * 10), Math.round(z * 10)) * 4294967296);
        if (info.r.surface === 'concrete' && edge() < 0.8) {
          // white-topped road: a saw-cut piece recast in concrete, a shade greyer (older) or paler (newer) than the slab
          const g = edge() < 0.5 ? 0.84 + edge() * 0.06 : 1.0 + edge() * 0.06;
          patch.curSurf = SURF.whiteTop;
          rectDecal(patch, x, z, tx, tz, len, wid, yPatch, [g, g * 0.99, g * 0.97]);
          c.spot(x, z, 1.5, 0.3, 'Concrete patch repair');
        } else {
          // on a white-topped road, a smaller utility-cut filled with tar that has weathered grey
          const conc = info.r.surface === 'concrete', kk = conc ? 1.25 : k, sz = conc ? 0.6 : 1;
          patch.curSurf = SURF.asphalt;
          decal(patch, raggedRect(x, z, tx, tz, len * sz, wid * sz, edge), yPatch, [kk, kk, kk * 1.02]);
          c.spot(x, z, 1.5, 0.3, 'Asphalt patch repair');
        }
      }
    }
    // speed breaker near a junction on smaller roads
    if (info.rank >= 2 && info.rank <= 3 && L > 18 && rnd() < 0.4 && index.nearNode(a[0], a[2], 1.5, true)) {
      const s = 9 + rnd() * 4;
      const [x, z] = P(s, 0);
      speedBreaker(props, x, z, tx, tz, info.rw, rnd);
      c.spot(x, z, info.half, 0.3, 'Speed breaker');
    }
    // sand / gravel piles from building work at the road edge
    if (info.rank >= 2 && info.rank <= 3 && rnd() < 0.06) {
      const side = rnd() < 0.5 ? -1 : 1;
      const [x, z] = P(L * (0.3 + rnd() * 0.4), side * (info.half - 0.9));
      materialPile(props, x, z, rnd);
      c.spot(x, z, 1.6, 1, 'Sand / gravel pile');
    }
    // dug-up trench with barricades and a board (at most one per cell)
    if (!trench && info.rank >= 2 && info.rank <= 4 && L > 14 && rnd() < 0.05) {
      trench = true;
      const side = rnd() < 0.5 ? -1 : 1;
      const len = Math.min(9, L * 0.55), s0 = (L - len) / 2;
      const lat = side * (info.half - 1.1);
      roadwork(c, P, s0, len, lat, side, tx, tz, nx, nz, rnd);
    }
  }
}

function speedBreaker(mb: MeshBuilder, x: number, z: number, tx: number, tz: number, width: number, rnd: Rnd) {
  const nx = -tz, nz = tx;
  const prof: [number, number][] = [[-0.75, 0], [-0.38, 0.06], [0, 0.085], [0.38, 0.06], [0.75, 0]];
  const stripes = Math.max(2, Math.round(width / 0.5));
  const fade = 0.45 + rnd() * 0.4;
  const yellow = mixC(rgb(0xd8b028), rgb(0x55534e), fade), black = mixC(rgb(0x1e1e20), rgb(0x55534e), fade * 0.6);
  for (let j = 0; j < stripes; j++) {
    const l0 = -width / 2 + (j * width) / stripes, l1 = l0 + width / stripes;
    const col = j % 2 ? yellow : black;
    for (let p = 0; p < prof.length - 1; p++) {
      const [s0, y0] = prof[p], [s1, y1] = prof[p + 1];
      const A = (s: number, l: number, y: number): P3 => [x + tx * s + nx * l, ROAD_Y + y, z + tz * s + nz * l];
      mb.quadF(A(s0, l0, y0), A(s1, l0, y1), A(s1, l1, y1), A(s0, l1, y0), col, 0, 1, 0);
    }
  }
}

function materialPile(mb: MeshBuilder, x: number, z: number, rnd: Rnd) {
  withCode(mb, CONC, () => {
    mb.prism(x, ROAD_Y, z, 1.2 + rnd() * 0.4, 0.15, 0.55 + rnd() * 0.3, 9, rgb(0xd6b47a), rgb(0xe2c48a), true);
    if (rnd() < 0.6) mb.prism(x + 1.6, ROAD_Y, z + 0.4, 0.8, 0.1, 0.45, 8, rgb(0x8a8680), rgb(0x9a9690), true);
  });
  if (rnd() < 0.5) for (let k = 0; k < 3 + Math.floor(rnd() * 4); k++) mb.box(x - 1.3 + k * 0.05, ROAD_Y + (k % 3) * 0.14, z - 1.0 + (k % 2) * 0.5, 0.65, 0.14, 0.42, rgb(0xd8d4c8), rnd() * 0.4);
}

function roadwork(c: Ctx, P: (s: number, lat: number) => [number, number], s0: number, len: number, lat: number, side: number, tx: number, tz: number, nx: number, nz: number, rnd: Rnd) {
  const { mark, props } = c.out;
  const [cx, cz] = P(s0 + len / 2, lat);
  rectDecal(mark, cx, cz, tx, tz, len, 0.9, ROAD_Y + 0.012, rgb(0x2a1d14));
  rectDecal(mark, cx, cz, tx, tz, len - 0.3, 0.6, ROAD_Y + 0.016, rgb(0x120d0a));
  // excavated red soil heaped along the inner side
  for (let s = s0 + 0.4; s < s0 + len - 0.3; s += 0.7) {
    const [x, z] = P(s, lat - side * 0.95);
    withCode(props, CONC, () => props.prism(x, ROAD_Y, z, 0.55 + rnd() * 0.15, 0.12, 0.35 + rnd() * 0.2, 7, rgb(0x9a5a38), rgb(0xa8683f), true));
  }
  // striped barricades around it
  const barricade = (s: number, l: number, yaw: number) => {
    const [x, z] = P(s, l);
    for (const o of [-0.5, 0.5]) props.box(x + Math.cos(yaw) * o, ROAD_Y, z - Math.sin(yaw) * o, 0.06, 0.95, 0.35, rgb(0x2a2a2a), yaw);
    for (let k = 0; k < 4; k++) {
      const o = -0.45 + k * 0.3;
      props.box(x + Math.cos(yaw) * o, ROAD_Y + 0.55, z - Math.sin(yaw) * o, 0.3, 0.3, 0.06, k % 2 ? rgb(0xe8e6e0) : rgb(0xc0281e), yaw);
    }
  };
  const along = yawFor(tx, tz), across = yawFor(nx, nz);
  for (let s = s0; s <= s0 + len + 0.01; s += Math.max(1.2, len / 4)) barricade(s, lat - side * 1.9, along);
  barricade(s0 - 0.8, lat, across);
  barricade(s0 + len + 0.8, lat, across);
  // board facing oncoming traffic
  const [bx, bz] = P(s0 - 1.6, lat);
  withCode(props, GALV, () => { for (const o of [-0.45, 0.45]) props.prism(bx + nx * o, ROAD_Y, bz + nz * o, 0.03, 0.03, 1.9, 5, W, W, true); });
  poster(props, bx - tx * 0.04, 1.45, bz - tz * 0.04, -tx, -tz, 1.0, 1.0, STREET.workBoard);
  poster(props, bx - tx * 0.03, 1.45, bz - tz * 0.03, tx, tz, 1.0, 1.0, STREET.workBoard);
  c.spot(cx, cz, len / 2 + 1.5, 2.5, 'Roadwork trench with barricades');
}

// ------------------------------------------------------------------ footpaths: broken slabs + drains

function footpaths(c: Ctx, seed: number) {
  const f = c.out.foot, { mark, props } = c.out;
  const y = FOOT_Y + 0.008;
  const median = new Set(c.out.medianFoot);
  for (let i = 0; i < f.length; i += 8) {
    if (median.has(i)) continue;
    const ax0 = f[i], az0 = f[i + 1], bx0 = f[i + 2], bz0 = f[i + 3], bx1 = f[i + 4], bz1 = f[i + 5], ax1 = f[i + 6], az1 = f[i + 7];
    const mx = (ax0 + bx0 + bx1 + ax1) / 4, mz = (az0 + bz0 + bz1 + az1) / 4;
    let tx = ax1 - ax0, tz = az1 - az0;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len; tz /= len;
    let nx = bx0 - ax0, nz = bz0 - az0;
    const wid = Math.hypot(nx, nz) || 1;
    nx /= wid; nz /= wid;
    // condition is shared by ~25 m stretches so some stretches are in good repair
    const q = hash2(Math.floor(mx / 25) + seed, Math.floor(mz / 25));
    const rnd = mulberry32(seed + i * 7919);
    const bad = q < 0.2, worn = q < 0.5 && rnd() < 0.6;
    if (worn) {
      const u = (rnd() - 0.5) * len * 0.6, v = (rnd() - 0.5) * wid * 0.5;
      const px = mx + tx * u + nx * v, pz = mz + tz * u + nz * v;
      const r = rnd();
      if (r < (bad ? 0.35 : 0.12)) {
        // missing slabs: soil and rubble
        rectDecal(mark, px, pz, tx, tz, 0.6 + rnd() * 0.7, Math.min(wid * 0.8, 0.6 + rnd() * 0.4), y, rgb(0x4a3424));
        for (let k = 0; k < 3; k++) {
          const s = 0.06 + rnd() * 0.12;
          props.box(px + (rnd() - 0.5) * 0.6, FOOT_Y - 0.05, pz + (rnd() - 0.5) * 0.5, s, s * 0.8, s * 1.2, rnd() < 0.5 ? rgb(0x8a877f) : rgb(0x9a4a32), rnd() * 3);
        }
        c.spot(px, pz, 0.8, 0.5, 'Broken footpath (missing slabs)');
      } else if (r < (bad ? 0.55 : 0.22)) {
        // a slab lifted and tilted
        rectDecal(mark, px, pz, tx, tz, 0.62, 0.62, y, rgb(0x3a2a1e));
        withCode(props, CONC, () => tiltedBox(props, px, FOOT_Y - 0.02, pz, 0.6, 0.06, 0.6, yawFor(tx, tz), (rnd() < 0.5 ? 1 : -1) * (0.15 + rnd() * 0.15), [1, 0.98, 0.95]));
        c.spot(px, pz, 0.6, 0.6, 'Tilted footpath slab');
      } else if (r < 0.75) {
        decal(mark, blobPts(px, pz, 0.5 + rnd() * 0.4, 8, rnd, 1.3, 0.8, yawFor(tx, tz)), y, rgb(0x8c887e));
        c.spot(px, pz, 0.8, 0.4, 'Patched concrete');
      }
      // cracks
      for (let k = 0; k < (bad ? 2 : 1); k++) {
        let cx = mx + tx * (rnd() - 0.5) * len, cz = mz + tz * (rnd() - 0.5) * len;
        let dir = rnd() * Math.PI * 2;
        for (let s = 0; s < 3; s++) {
          const ex = cx + Math.cos(dir) * 0.3, ez = cz + Math.sin(dir) * 0.3;
          rectDecal(mark, (cx + ex) / 2, (cz + ez) / 2, Math.cos(dir), Math.sin(dir), 0.32, 0.025, y + 0.001, rgb(0x262422));
          cx = ex; cz = ez; dir += (rnd() - 0.5) * 1.2;
        }
      }
      // chipped kerb edge
      if (bad && rnd() < 0.5) rectDecal(mark, ax0 + tx * len * rnd() + nx * 0.07, az0 + tz * len * rnd() + nz * 0.07, tx, tz, 0.25, 0.12, y, rgb(0x4a4844));
    }
    drainPiece(c, props, ax0, az0, bx0, bz0, bx1, bz1, tx, tz, nx, nz, len, seed);
  }
}

/** Slab-covered drain just outside the footpath's outer edge; open stretches with water and debris. */
function drainPiece(c: Ctx, props: MeshBuilder, _ax0: number, _az0: number, bx0: number, bz0: number, bx1: number, bz1: number, tx: number, tz: number, nx: number, nz: number, len: number, seed: number) {
  const off = 0.42;
  const cx = (bx0 + bx1) / 2 + nx * off, cz = (bz0 + bz1) / 2 + nz * off;
  if (c.env.blocked(cx, cz, 0.35) || onCarriageway(c, cx, cz, 0.6) || onForecourt(c.out.forecourts ?? [], cx, cz)) return;
  if (c.entry.treeBins.near(cx, cz, 2).some((t) => Math.hypot(t.x - cx, t.z - cz) < len / 2 + 0.6)) return; // a trunk stands there
  const yaw = yawFor(tx, tz);
  const open = hash2(Math.floor(cx / 18) + seed * 3, Math.floor(cz / 18)) < 0.13;
  const rnd = mulberry32(Math.round(cx * 13) * 31 + Math.round(cz * 7));
  // channel floor (dark water)
  props.quadF([bx0 + nx * 0.1, 0.02, bz0 + nz * 0.1], [bx1 + nx * 0.1, 0.02, bz1 + nz * 0.1], [bx1 + nx * 0.74, 0.02, bz1 + nz * 0.74], [bx0 + nx * 0.74, 0.02, bz0 + nz * 0.74], open ? rgb(0x1c2418) : rgb(0x0c0c0b), 0, 1, 0);
  withCode(props, CONC, () => {
    // outer drain wall face
    const o0: P3 = [bx0 + nx * 0.76, 0, bz0 + nz * 0.76], o1: P3 = [bx1 + nx * 0.76, 0, bz1 + nz * 0.76];
    props.quadF(o0, o1, [o1[0], 0.11, o1[2]], [o0[0], 0.11, o0[2]], scaleC(W, 0.85), nx, 0, nz);
    if (!open) {
      // cover slabs (top faces) with dark gaps between them
      for (let s = -len / 2; s < len / 2 - 0.2; s += 1.5) {
        if (rnd() < 0.06) continue; // a missing slab
        const s1 = Math.min(len / 2, s + 1.44);
        const A = (u: number, v: number): P3 => [cx + tx * u + nx * v, 0.11, cz + tz * u + nz * v];
        props.quadF(A(s, -0.36), A(s1, -0.36), A(s1, 0.36), A(s, 0.36), [0.95 + rnd() * 0.1, 0.95, 0.93], 0, 1, 0);
      }
    } else {
      if (rnd() < 0.4) tiltedBox(props, cx + tx * (rnd() - 0.5) * len * 0.6, 0.02, cz + tz * (rnd() - 0.5) * len * 0.6, 1.2, 0.08, 0.68, yaw, 0.35 + rnd() * 0.2, [0.9, 0.88, 0.85]);
    }
  });
  if (open) {
    const deb = [rgb(0x2a6ac8), rgb(0xe8e8e0), rgb(0xd04a8a), rgb(0x3a9a4a), rgb(0x6a4a2a)];
    for (let k = 0; k < 3 + Math.floor(rnd() * 4); k++) props.box(cx + tx * (rnd() - 0.5) * len, 0.02, cz + nx * 0 + tz * (rnd() - 0.5) * len + nz * (rnd() - 0.5) * 0.4, 0.1 + rnd() * 0.15, 0.04, 0.06 + rnd() * 0.08, deb[Math.floor(rnd() * deb.length)], rnd() * 3);
    c.spot(cx, cz, len / 2, 0.4, 'Open storm-water drain');
  }
}

// ------------------------------------------------------------------ poles: cable tangles, boxes, posters

function poles(c: Ctx, seed: number) {
  const list = c.out.poles ?? [];
  const { props, cables } = c.out;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const rnd = mulberry32(seed + Math.round(p.x * 10) * 7 + Math.round(p.z * 10));
    const s = Math.sin(p.yaw), co = Math.cos(p.yaw);
    // coils of spare cable hanging on the pole
    const loops = 1 + Math.floor(rnd() * 3);
    for (let k = 0; k < loops; k++) {
      const r = 0.2 + rnd() * 0.15, y0 = 5.2 + rnd() * 0.6, ph = rnd() * 6;
      let px = 0, py = 0, pz = 0;
      for (let j = 0; j <= 10; j++) {
        const a = (j / 10) * Math.PI * 2;
        const x = p.x + s * (0.15 + Math.cos(a + ph) * r * 0.25) + co * Math.cos(a) * r * 0.3, yy = y0 - r + Math.sin(a) * r, z = p.z + co * 0.15 - s * Math.cos(a) * r * 0.3;
        if (j) cables.push(px, py, pz, x, yy, z);
        px = x; py = yy; pz = z;
      }
    }
    if (rnd() < 0.45) props.box(p.x + s * 0.2, 4.7 + rnd() * 0.5, p.z + co * 0.2, 0.26, 0.36, 0.14, rgb(0x34373c), p.yaw);
    if (rnd() < 0.25) props.box(p.x - s * 0.18, 5.4, p.z - co * 0.18, 0.2, 0.22, 0.1, rgb(0xe2e0da), p.yaw);
    if (rnd() < 0.35) {
      const tiles = [STREET.tuition, STREET.toLet, STREET.yoga];
      const side = rnd() < 0.5 ? 1 : -1;
      poster(props, p.x + s * 0.15 * side, 2.1, p.z + co * 0.15 * side, s * side, co * side, 0.32, 0.45, tiles[Math.floor(rnd() * 3)]);
    }
    // extra droopy cable-TV / fibre bundle to the next pole
    const q = list[i + 1];
    if (q) {
      const d = Math.hypot(q.x - p.x, q.z - p.z);
      if (d > 15 && d < 38) {
        for (let k = 0; k < 3 + Math.floor(rnd() * 3); k++) {
          const o = (rnd() - 0.5) * 0.3, h = 5.0 + rnd() * 0.8;
          addCable(cables, p.x + s * o, h, p.z + co * o, q.x + s * o, h + (rnd() - 0.5) * 0.3, q.z + co * o, 0.9 + rnd() * 0.9);
        }
      }
      if (rnd() < 0.12) addCable(cables, p.x, 5.4, p.z, p.x + s * 1.2 + co * 0.8, 3.0, p.z + co * 1.2 - s * 0.8, 0.3, 4); // loose dangling cable
    }
  }
}

// ------------------------------------------------------------------ trees: painted trunks, guards, platforms, shrines

function treesDetail(c: Ctx, treeScale: Map<number, number>) {
  const { props, mark } = c.out;
  for (const t of c.out.trees) {
    const kind = t.kind as TreeKind;
    const r0 = TRUNK_R[kind];
    if (r0 === undefined) continue;
    const street = onCarriageway(c, t.x, t.z, 6);
    if (!street) continue;
    const rnd = mulberry32(Math.round(t.x * 31) * 17 + Math.round(t.z * 29));
    const sc = treeScale.get(treeKey(t.x, t.z)) ?? 1;
    const rb = r0 * sc * 1.07 + 0.012;
    const roll = rnd();
    const room = t.room ?? 0; // guards, platforms and shrines only where walkers and traffic still get past
    if (roll < 0.32 && kind !== 'palm') {
      const white = rgb(0xeeece4), red = rgb(0xb8261e);
      if (rnd() < 0.5) {
        props.prism(t.x, 0.15, t.z, rb, rb * 0.97, 0.85, 8, white, white, false);
        props.prism(t.x, 1.0, t.z, rb * 0.97, rb * 0.96, 0.2, 8, red, red, false);
      } else {
        for (let k = 0; k < 3; k++) props.prism(t.x, 0.2 + k * 0.32, t.z, rb * (1 - k * 0.02), rb * (1 - k * 0.02 - 0.01), 0.32, 8, k % 2 ? white : red, W, false);
      }
      c.spot(t.x, t.z, rb + 0.3, 1.5, 'Painted tree trunk (red / white bands)');
    } else if (roll < 0.44 && (kind === 'ashoka' || kind === 'neem' || kind === 'gulmohar') && room >= 0.62) {
      const col = rnd() < 0.5 ? rgb(0x2f5a3a) : rgb(0x9a9ea4);
      const R = 0.55;
      withCode(props, PAINT, () => {
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          props.prism(t.x + Math.cos(a) * R, FOOT_Y, t.z + Math.sin(a) * R, 0.018, 0.018, 1.35, 4, col, col, true);
        }
        for (const y of [0.35, 1.3]) props.prism(t.x, y, t.z, R + 0.02, R + 0.02, 0.05, 8, col, col, false);
      });
      c.spot(t.x, t.z, 0.8, 1.6, 'Tree guard');
      t.solidR = 0.6;
    } else if (roll < 0.5 && kind === 'rain' && room >= 1.55) {
      // katte: raised platform around a big tree
      withCode(props, CONC, () => props.prism(t.x, 0, t.z, 1.5, 1.5, 0.45, 10, rgb(0xd8d2c4), rgb(0xe8e2d4), true));
      c.spot(t.x, t.z, 1.6, 0.6, 'Raised tree platform (katte)');
      t.solidR = 1.52;
    } else if (roll < 0.535 && (kind === 'rain' || kind === 'neem') && room >= rb + 1.0) {
      const [sx, sz, yaw] = shrine(props, mark, t.x, t.z, rb, rnd);
      c.out.solids?.push(boxSolid(sx, sz, 0.9, 0.7, yaw, 0.85));
      c.spot(t.x, t.z, 1.4, 1.2, 'Roadside shrine under a tree (stylised)');
    }
  }
}

function shrine(props: MeshBuilder, mark: MeshBuilder, x: number, z: number, rb: number, rnd: Rnd): [number, number, number] {
  const a = rnd() * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
  const sx = x + dx * (rb + 0.5), sz = z + dz * (rb + 0.5);
  const yaw = yawFor(dx, dz);
  withCode(props, CONC, () => props.box(sx, 0, sz, 0.9, 0.45, 0.7, rgb(0xf0ece2), yaw, rgb(0xf6f2ea)));
  props.prism(sx, 0.45, sz, 0.12, 0.07, 0.38, 7, rgb(0x34302c), rgb(0xc83a1a), true); // stone smeared with vermilion
  for (let k = 0; k < 10; k++) {
    const b = (k / 10) * Math.PI * 2;
    props.box(sx + Math.cos(b) * 0.16, 0.47, sz + Math.sin(b) * 0.16, 0.05, 0.05, 0.05, k % 2 ? rgb(0xf29a1a) : rgb(0xf2c81a));
  }
  withCode(props, 0, () => props.prism(sx + dx * 0.28, 0.45, sz + dz * 0.28, 0.035, 0.03, 0.03, 6, rgb(0xb86a3a), rgb(0xffd27a), true), 0, 1); // diya
  decal(mark, blobPts(sx + dx * 0.55, sz + dz * 0.55, 0.3, 7, rnd), 0.012, rgb(0xb8381e)); // kumkum / flowers at the base
  return [sx, sz, yaw];
}

// ------------------------------------------------------------------ stalls and carts on main-road footpaths

function stalls(c: Ctx, seed: number) {
  const f = c.out.foot, { props } = c.out;
  for (let i = 0; i < f.length; i += 8) {
    const ax0 = f[i], az0 = f[i + 1], bx0 = f[i + 2], bz0 = f[i + 3], ax1 = f[i + 6], az1 = f[i + 7];
    let tx = ax1 - ax0, tz = az1 - az0;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len; tz /= len;
    let nx = bx0 - ax0, nz = bz0 - az0;
    const wid = Math.hypot(nx, nz) || 1;
    nx /= wid; nz /= wid;
    if (wid < 2.2) continue;
    const r = hash2(seed + i, 77);
    if (r > 0.07) continue;
    // kerb side of this footpath piece: toward the nearest carriageway
    const mx = (ax0 + ax1 + f[i + 2] + f[i + 4]) / 4, mz = (az0 + az1 + f[i + 3] + f[i + 5]) / 4;
    const h = c.env.index.nearest(mx, mz, 30, { drivableOnly: true });
    if (!h) continue;
    const ks = (h.x - mx) * nx + (h.z - mz) * nz > 0 ? 1 : -1, kx = nx * ks, kz = nz * ks;
    // stall against the kerb, its back clear of the walkers' line
    const kind = r < 0.025 ? 0 : r < 0.045 ? 1 : 2;
    const depth = [1.0, 1.2, 1.05][kind];
    const x = mx + kx * (wid / 2 - 0.15 - depth / 2), z = mz + kz * (wid / 2 - 0.15 - depth / 2);
    if (!free(c, x, z, 12) || c.env.index.nearNode(x, z, 3) || c.env.blocked(x, z, 1) || roomAt(c.env.index, x, z) < depth / 2) continue;
    const rnd = mulberry32(seed + i * 101);
    const yaw = yawFor(tx, tz);
    // front faces the road
    if (kind === 0) { teaStall(props, x, z, tx, tz, kx, kz, rnd); c.spot(x, z, 1.5, 2.6, 'Tea stall (stylised)'); c.out.solids?.push(boxSolid(x, z, 1.75, 1.05, yaw, 2.1)); }
    else if (kind === 1) { coconutStall(props, x, z, yaw, rnd); c.spot(x, z, 1.6, 2.4, 'Tender-coconut seller (stylised)'); c.out.solids?.push(boxSolid(x, z, 2.2, 1.2, yaw, 1.0)); }
    else { pushcart(props, x, z, yaw, rnd); c.spot(x, z, 1.3, 2.4, 'Fruit / vegetable pushcart (stylised)'); c.out.solids?.push(boxSolid(x, z, 2.45, 1.05, yaw, 1.1, 0.25, 0)); }
    c.taken.push([x, z, 3]);
  }
}

function umbrella(mb: MeshBuilder, x: number, z: number, r: number, h: number, col: RGB) {
  withCode(mb, GALV, () => mb.prism(x, 0, z, 0.025, 0.025, h, 5, W, W, false));
  mb.prism(x, h - 0.05, z, r, 0.05, 0.45, 8, col, scaleC(col, 1.1), true);
  mb.prism(x, h - 0.08, z, r, r, 0.03, 8, scaleC(col, 0.8), col, false);
}

function pushcart(mb: MeshBuilder, x: number, z: number, yaw: number, rnd: Rnd) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const L = (lx: number, lz: number): [number, number] => [x + lx * c + lz * s, z - lx * s + lz * c];
  const wood = rgb(0x7a5432);
  mb.box(x, 0.72, z, 1.8, 0.1, 0.95, wood, yaw);
  for (const lz of [-0.48, 0.48]) { const [px, pz] = L(0, lz); mb.box(px, 0.82, pz, 1.8, 0.08, 0.04, wood, yaw); }
  for (const lz of [-0.5, 0.5]) { const [px, pz] = L(0.2, lz); disc(mb, px, 0.36, pz, s, 0, c, 0.36, 10, rgb(0x2a2420)); }
  for (const lx of [-0.8]) for (const lz of [-0.4, 0.4]) { const [px, pz] = L(lx, lz); mb.box(px, 0, pz, 0.05, 0.72, 0.05, wood, yaw); }
  for (const lz of [-0.35, 0.35]) { const [px, pz] = L(1.15, lz); mb.box(px, 0.78, pz, 0.6, 0.04, 0.04, wood, yaw); }
  const fruit = rnd() < 0.55;
  const cols = fruit ? [rgb(0xf08a1a), rgb(0xf2d21a), rgb(0xc0201a), rgb(0x6aa02a), rgb(0xe8c040)] : [rgb(0x3a8a2a), rgb(0xd8281a), rgb(0x6a2a6a), rgb(0xe8e0d0), rgb(0x8ac03a)];
  for (let k = 0; k < 34; k++) {
    const lx = (rnd() - 0.5) * 1.6, lz = (rnd() - 0.5) * 0.8;
    const h = 0.12 + (1 - Math.abs(lx) / 0.8) * 0.15 * rnd();
    const [px, pz] = L(lx, lz);
    const col = cols[Math.floor(rnd() * cols.length)];
    mb.box(px, 0.77 + h * 0.5, pz, 0.14, 0.12, 0.14, col, rnd() * 3);
  }
  if (rnd() < 0.6) umbrella(mb, ...L(-0.7, 0), 1.0, 2.1, [rgb(0x2a5ab8), rgb(0xc8281e), rgb(0xe8e4d8)][Math.floor(rnd() * 3)]);
}

function coconutStall(mb: MeshBuilder, x: number, z: number, yaw: number, rnd: Rnd) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  for (let layer = 0; layer < 3; layer++) {
    const n = 12 - layer * 4;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + layer, rr = 0.55 - layer * 0.18;
      const lx = Math.cos(a) * rr, lz = Math.sin(a) * rr;
      mb.prism(x + lx * c + lz * s, layer * 0.2, z - lx * s + lz * c, 0.13, 0.11, 0.24, 6, rgb(0x5a8a2a), rgb(0x7aa83a), true);
    }
  }
  for (let k = 0; k < 4; k++) mb.prism(x + 0.9 * c + (k - 1.5) * 0.25 * s, 0, z - 0.9 * s + (k - 1.5) * 0.25 * c, 0.12, 0.1, 0.2, 6, rgb(0x8a6a3a), rgb(0xf0ead8), true); // husks / cut ones
  mb.prism(x - 0.9 * c, 0, z + 0.9 * s, 0.17, 0.17, 0.42, 6, rgb(0x3a6ac8), rgb(0x4a7ad8), true); // stool
  umbrella(mb, x - 0.4 * c, z + 0.4 * s, 1.3, 2.3, rnd() < 0.5 ? rgb(0x2a7a4a) : rgb(0xd8a020));
}

function teaStall(mb: MeshBuilder, x: number, z: number, tx: number, tz: number, fx: number, fz: number, rnd: Rnd) {
  const yaw = yawFor(tx, tz);
  const body = [rgb(0x2a6a9a), rgb(0x3a7a4a), rgb(0x9a3a2a)][Math.floor(rnd() * 3)];
  withCode(mb, PAINT, () => mb.box(x, 0, z, 1.7, 1.15, 1.0, body, yaw));
  withCode(mb, GALV, () => {
    for (const o of [-0.8, 0.8]) mb.box(x + tx * o, 1.15, z + tz * o, 0.05, 0.85, 0.05, W, yaw);
    mb.box(x + fx * 0.15, 2.0, z + fz * 0.15, 1.9, 0.06, 1.4, W, yaw);
  });
  mb.box(x, 1.15, z, 1.75, 0.04, 1.05, rgb(0x6a4a2a), yaw); // counter
  poster(mb, x + fx * 0.86, 2.3, z + fz * 0.86, fx, fz, 1.3, 0.55, STREET.teaBoard);
  withCode(mb, GALV, () => {
    mb.prism(x - tx * 0.4 + fx * 0.25, 1.19, z - tz * 0.4 + fz * 0.25, 0.16, 0.11, 0.24, 8, W, W, true); // kettle
    mb.box(x - tx * 0.4 + fx * 0.25 + tx * 0.18, 1.32, z - tz * 0.4 + fz * 0.25 + tz * 0.18, 0.14, 0.03, 0.03, W, yaw);
  });
  mb.box(x - tx * 0.4 + fx * 0.25, 1.15, z - tz * 0.4 + fz * 0.25, 0.36, 0.04, 0.36, rgb(0x2a2a2a), yaw);
  for (let k = 0; k < 6; k++) mb.prism(x + tx * (0.1 + k * 0.1) + fx * 0.4, 1.19, z + tz * (0.1 + k * 0.1) + fz * 0.4, 0.025, 0.03, 0.08, 6, rgb(0xd8d4c4), rgb(0xa86a2a), true);
  for (const o of [-0.5, 0.5]) mb.prism(x + tx * o + fx * 1.1, 0, z + tz * o + fz * 1.1, 0.17, 0.15, 0.45, 8, rnd() < 0.5 ? rgb(0xc8281e) : rgb(0x2a5ab8), W, true);
}

// ------------------------------------------------------------------ parked two-wheelers at shopfronts

function twoWheelers(c: Ctx) {
  const { index } = c.env, props = c.out.props;
  const T = templates();
  // parked on the shop's paved forecourt (off the footpath, so walkers keep their line), backed in, beside the door
  for (const s of c.entry.signs) {
    if (s.freeStanding || !s.buildingId || s.edgeIndex === undefined) continue;
    const rnd = mulberry32(hashStr(s.poi.id) ^ 0x2b2b);
    if (rnd() > 0.55) continue;
    const f = (c.out.forecourts ?? []).find((q) => q.buildingId === s.buildingId && q.edge === s.edgeIndex);
    if (!f || Math.min(f.depth0, f.depth1) < 2.6) continue;
    const us = (s.x - f.x0) * f.tx + (s.z - f.z0) * f.tz;
    let n = 2 + Math.floor(rnd() * 5), start = 0;
    for (; n >= 2; n--) {
      const span = n * 0.82;
      if (us + 1.2 + span <= f.u1 - 0.3) { start = us + 1.2; break; }
      if (us - 1.2 - span >= f.u0 + 0.3) { start = us - 1.2 - span; break; }
    }
    if (n < 2) continue;
    const v = 1.3;
    const cu = start + (n * 0.82) / 2, kx = f.x0 + f.tx * cu + f.nx * v, kz = f.z0 + f.tz * cu + f.nz * v;
    if (!free(c, kx, kz, 1.5)) continue;
    let placed = 0;
    for (let k = 0; k < n; k++) {
      const u = start + 0.41 + k * 0.82;
      const x = f.x0 + f.tx * u + f.nx * v, z = f.z0 + f.tz * u + f.nz * v;
      if (c.env.blocked(x, z, 0.6) || roomAt(index, x, z) < 0.9) continue; // not across a mapped sidewalk's walkers' line
      const yaw = yawFor(f.nx, f.nz) + (rnd() - 0.5) * 0.3;
      const tpl = rnd() < 0.65 ? T.scooter : T.bike;
      props.append(tpl, x, FOOT_Y, z, yaw, 1, 1, 1, BODY_COLS[Math.floor(rnd() * BODY_COLS.length)]);
      c.out.solids?.push(boxSolid(x, z, 1.75, 0.55, yaw, 1.1));
      placed++;
    }
    if (placed) {
      c.taken.push([kx, kz, n * 0.45]);
      c.spot(kx, kz, n * 0.45 + 0.5, 1.3, 'Parked two-wheelers (stylised, not real vehicles)');
    }
  }
  // auto-rickshaw stand sign on lit main roads
  const segs = index.cellSegs.get(c.entry.key) ?? [];
  for (const g of segs) {
    const packed = index.segG[g];
    const ri = (packed / 1024) | 0, i = packed - ri * 1024;
    const info = index.infos[ri];
    if (!info.lit || info.deck || info.fw < 2 || hash2(info.seed + 5, i) > 0.08) continue;
    const a = info.r.points[i], b = info.r.points[i + 1];
    const L = Math.hypot(b[0] - a[0], b[2] - a[2]);
    if (L < 8) continue;
    const tx = (b[0] - a[0]) / L, tz = (b[2] - a[2]) / L;
    const side = info.median ? -1 : hash2(info.seed, i) < 0.5 ? -1 : 1;
    const lat = side * (info.half + 0.45);
    const x = a[0] + tx * L * 0.5 - tz * lat, z = a[2] + tz * L * 0.5 + tx * lat;
    if (!free(c, x, z, 3) || c.env.blocked(x, z, 0.5)) continue;
    withCode(props, GALV, () => props.prism(x, FOOT_Y, z, 0.04, 0.04, 2.9, 6, W, W, true));
    c.out.solids?.push(circleSolid(x, z, 0.06, 3));
    poster(props, x + tx * 0.05, FOOT_Y + 2.45, z + tz * 0.05, tx, tz, 0.75, 0.75, STREET.autoStand);
    poster(props, x - tx * 0.05, FOOT_Y + 2.45, z - tz * 0.05, -tx, -tz, 0.75, 0.75, STREET.autoStand);
    c.taken.push([x, z, 2]);
    c.spot(x, z, 0.6, 3, 'Auto stand sign (stylised)');
  }
}

// ------------------------------------------------------------------ street corners: garbage, cows, dogs

function corners(c: Ctx, seed: number) {
  const { index } = c.env, { props, mark } = c.out;
  const T = templates();
  for (const n of index.cellNodes.get(c.entry.key) ?? []) {
    if (!n.junction || n.arms < 3) continue;
    const rnd = mulberry32(seed + Math.round(n.x * 7) * 13 + Math.round(n.z * 11));
    if (rnd() > 0.3) continue;
    for (let tries = 0; tries < 5; tries++) {
      const a = rnd() * Math.PI * 2;
      const x = n.x + Math.cos(a) * (n.radius + 4), z = n.z + Math.sin(a) * (n.radius + 4);
      if (onCarriageway(c, x, z, 0.8) || c.env.blocked(x, z, 1.2) || !free(c, x, z, 3)) continue;
      decal(mark, blobPts(x, z, 1.7, 9, rnd), 0.012, rgb(0x2e2a22));
      const cols = [rgb(0x1c1c1e), rgb(0x1c1c1e), rgb(0xdedcd4), rgb(0xa07a4a), rgb(0x2a6ac8), rgb(0xd84a8a), rgb(0x3a8a3a)];
      for (let k = 0; k < 14; k++) {
        const px = x + (rnd() - 0.5) * 2.2, pz = z + (rnd() - 0.5) * 2.2;
        const col = cols[Math.floor(rnd() * cols.length)];
        if (rnd() < 0.55) props.prism(px, 0, pz, 0.2 + rnd() * 0.15, 0.12, 0.3 + rnd() * 0.25, 6, col, scaleC(col, 1.15), true);
        else props.box(px, 0, pz, 0.2 + rnd() * 0.3, 0.06 + rnd() * 0.2, 0.15 + rnd() * 0.3, col, rnd() * 3);
      }
      c.spot(x, z, 1.8, 1, 'Garbage pile at a corner (stylised)');
      const b = a + (rnd() < 0.5 ? 1 : -1) * 0.7;
      const ax = n.x + Math.cos(b) * (n.radius + 4.5), az = n.z + Math.sin(b) * (n.radius + 4.5);
      if (!onCarriageway(c, ax, az, 0.5) && !c.env.blocked(ax, az, 1.2)) {
        if (rnd() < 0.5) {
          props.append(rnd() < 0.5 ? T.cowGrazing : T.cow, ax, 0, az, Math.atan2(-(z - az), x - ax) + (rnd() - 0.5), 1, 1, 1, COW_COLS[Math.floor(rnd() * COW_COLS.length)]);
          c.spot(ax, az, 1.2, 1.6, 'Cow (stylised)');
        } else {
          for (let k = 0; k < 1 + Math.floor(rnd() * 3); k++) {
            const dx = ax + (rnd() - 0.5) * 2, dz = az + (rnd() - 0.5) * 2;
            props.append(rnd() < 0.5 ? T.dogLying : T.dog, dx, 0, dz, rnd() * 6.28, 1, 1, 1, DOG_COLS[Math.floor(rnd() * DOG_COLS.length)]);
          }
          c.spot(ax, az, 1.5, 0.8, 'Stray dogs (stylised)');
        }
      }
      c.taken.push([x, z, 3]);
      break;
    }
  }
}

// ------------------------------------------------------------------ compound walls: posters, painted ads, kolam

function wallDetail(c: Ctx, walls: WallRun[]) {
  const { props, mark } = c.out;
  for (const w of walls) {
    const rnd = mulberry32(w.seed ^ 0x77aa);
    const face = w.half + 0.012;
    const at = (u: number): [number, number] => [w.x0 + w.tx * u + w.nx * face, w.z0 + w.tz * u + w.nz * face];
    const clear = (u: number, half: number) => u - half > 0.3 && u + half < w.len - 0.3 && (u + half < w.gateU - 0.4 || u - half > w.gateU + w.gateW + 0.4);
    if (w.len >= 5 && rnd() < 0.22) {
      const u = 1.4 + rnd() * (w.len - 2.8);
      if (clear(u, 1.25)) {
        const [x, z] = at(u);
        poster(props, x, 0.78, z, w.nx, w.nz, 2.4, 1.0, rnd() < 0.5 ? STREET.wallAdA : STREET.wallAdB);
        c.spot(x, z, 1.3, 1.5, 'Painted wall advert (invented text)');
      }
    }
    for (let k = 0; k < 3; k++) {
      if (rnd() > 0.3) continue;
      const u = 0.5 + rnd() * (w.len - 1);
      if (!clear(u, 0.35)) continue;
      const [x, z] = at(u);
      const tiles = [STREET.tuition, STREET.toLet, STREET.yoga];
      poster(props, x + w.nx * 0.002 * k, 0.95 + rnd() * 0.15, z + w.nz * 0.002 * k, w.nx, w.nz, 0.5, 0.68, tiles[Math.floor(rnd() * 3)]);
      c.spot(x, z, 0.4, 1.4, 'Poster (invented text)');
    }
    if (rnd() < 0.55) {
      const u = w.gateU + w.gateW / 2;
      const x = w.x0 + w.tx * u + w.nx * (w.half + 0.55), z = w.z0 + w.tz * u + w.nz * (w.half + 0.55);
      kolam(mark, x, z, rnd);
      c.spot(x, z, 0.5, 0.2, 'Kolam at the gate (stylised)');
    }
  }
}

function kolam(mb: MeshBuilder, x: number, z: number, rnd: Rnd) {
  const y = 0.014;
  const white = rgb(0xaeaaa0);
  const n = 4, sp = 0.13;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const px = x + (i - (n - 1) / 2) * sp, pz = z + (j - (n - 1) / 2) * sp;
    decal(mb, [[px - 0.016, pz - 0.016], [px + 0.016, pz - 0.016], [px + 0.016, pz + 0.016], [px - 0.016, pz + 0.016]], y, white);
  }
  const ring = (r: number, w: number, col: RGB, seg: number, wob: number) => {
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2;
      const r0 = r * (1 + wob * Math.cos(a0 * 4)), r1 = r * (1 + wob * Math.cos(a1 * 4));
      decal(mb, [[x + Math.cos(a0) * r0, z + Math.sin(a0) * r0], [x + Math.cos(a1) * r1, z + Math.sin(a1) * r1], [x + Math.cos(a1) * (r1 + w), z + Math.sin(a1) * (r1 + w)], [x + Math.cos(a0) * (r0 + w), z + Math.sin(a0) * (r0 + w)]], y, col);
    }
  };
  ring(0.33, 0.022, white, 20, 0.12);
  ring(0.4, 0.02, white, 20, 0);
  if (rnd() < 0.55) {
    const cols = [rgb(0xc83a7a), rgb(0xd8a820), rgb(0x2a8a4a), rgb(0xd8601a)];
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2, col = cols[k % cols.length];
      decal(mb, [[x, z], [x + Math.cos(a - 0.3) * 0.2, z + Math.sin(a - 0.3) * 0.2], [x + Math.cos(a) * 0.3, z + Math.sin(a) * 0.3], [x + Math.cos(a + 0.3) * 0.2, z + Math.sin(a + 0.3) * 0.2]], y + 0.001, col);
    }
  }
}

// ------------------------------------------------------------------ rooftops: clothes lines, flowerpots, dish antennas; shade nets

function rooftops(c: Ctx) {
  const { props, cables } = c.out;
  for (const rec of c.entry.buildings.values()) {
    const b = rec.b, ring = rec.ring;
    if (b.height > 26 || ring.length < 3) continue;
    const rnd = mulberry32(b.seed ^ 0x51f15e);
    const base = Math.max(0, b.minHeight || 0);
    const h = Math.max(b.height, base + 2.4);
    let perim = 0;
    for (const e of rec.edges) perim += e.len;
    const area = Math.abs(signedArea(ring));
    const parapet = area >= 24 && (2 * area) / perim > 1.5 && ring.length <= 24;
    let cx = 0, cz = 0;
    for (const p of ring) { cx += p[0]; cz += p[1]; }
    cx /= ring.length; cz /= ring.length;
    const e0 = rec.edges.reduce((a, e) => (e.len > a.len ? e : a), rec.edges[0]);

    // clothes drying on a line
    if (area >= 40 && rnd() < 0.3 && pointInPoly(cx, cz, ring)) {
      const half = Math.min(1.8, e0.len * 0.3);
      const ax = cx - e0.tx * half, az = cz - e0.tz * half, bx = cx + e0.tx * half, bz = cz + e0.tz * half;
      if (pointInPoly(ax, az, ring) && pointInPoly(bx, bz, ring)) {
        withCode(props, GALV, () => { props.prism(ax, h, az, 0.03, 0.03, 1.7, 5, W, W, true); props.prism(bx, h, bz, 0.03, 0.03, 1.7, 5, W, W, true); });
        addCable(cables, ax, h + 1.65, az, bx, h + 1.65, bz, 0.08, 4);
        const cols = [rgb(0xc8281e), rgb(0x2a5ab8), rgb(0xf2d21a), rgb(0xe8e4da), rgb(0xd84a8a), rgb(0x3a8a4a), rgb(0xe07a2a)];
        let u = 0.2;
        props.curProp = [0.5, 0, 0];
        while (u < half * 2 - 0.3) {
          const wdt = 0.35 + rnd() * 0.45, hh = 0.45 + rnd() * 0.6;
          const t = u / (half * 2), sag = 0.08 * 4 * t * (1 - t);
          const p0: P3 = [ax + e0.tx * u, h + 1.63 - sag, az + e0.tz * u], p1: P3 = [ax + e0.tx * (u + wdt), h + 1.63 - sag, az + e0.tz * (u + wdt)];
          card(props, p0, p1, hh, cols[Math.floor(rnd() * cols.length)]);
          u += wdt + 0.06 + rnd() * 0.15;
        }
        props.curProp = [0, 0, 0];
        c.spot(cx, cz, half, h + 2, 'Clothes drying on the roof (stylised)', h);
      }
    }
    // flowerpots along the parapet
    if (parapet && rnd() < 0.15) {
      const inx = -e0.nx * 0.14, inz = -e0.nz * 0.14;
      const n = Math.min(5, Math.floor(e0.len / 0.8));
      for (let k = 0; k < n; k++) {
        const u = (k + 0.5) * (e0.len / n);
        const x = e0.x0 + e0.tx * u + inx, z = e0.z0 + e0.tz * u + inz;
        props.prism(x, h + 0.55, z, 0.11, 0.14, 0.2, 5, rgb(0xa8522e), rgb(0xb8623a), false);
        const g = mixC(rgb(0x2f6a24), rgb(0x6a9a3a), rnd());
        props.prism(x, h + 0.74, z, 0.13, 0.03, 0.3, 5, scaleC(g, 0.8), scaleC(g, 1.15), false, [(rnd() - 0.5) * 0.06, (rnd() - 0.5) * 0.06]);
        if (rnd() < 0.4) props.box(x, h + 0.97, z, 0.06, 0.06, 0.06, [rgb(0xe83a5a), rgb(0xf2c81a), rgb(0xf08a1a)][k % 3]); // flowers
      }
    }
    // DTH dish
    if (b.levels >= 1 && rnd() < 0.22) {
      const e = rec.edges[Math.floor(rnd() * rec.edges.length)];
      const u = e.len * (0.2 + rnd() * 0.6);
      const x = e.x0 + e.tx * u - e.nx * 0.6, z = e.z0 + e.tz * u - e.nz * 0.6;
      if (pointInPoly(x, z, ring)) {
        withCode(props, GALV, () => props.prism(x, h, z, 0.03, 0.03, 0.7, 5, W, W, true));
        disc(props, x + e.nx * 0.05, h + 0.85, z + e.nz * 0.05, e.nx * 0.8, 0.6, e.nz * 0.8, 0.3, 12, rgb(0xdedcd6), rgb(0xb8b6b0));
        props.box(x + e.nx * 0.3, h + 0.95, z + e.nz * 0.3, 0.06, 0.06, 0.06, rgb(0x3a3a3a));
      }
    }
    // building under construction / repair: green shade net on bamboo scaffolding
    if (b.seed % 41 === 0 && b.height >= 6 && !rec.pois.length) {
      const top = h + 1.2;
      for (const e of rec.edges) {
        if (e.len < 1) continue;
        const o = 0.7;
        const A = (u: number, y: number): P3 => [e.x0 + e.tx * u + e.nx * o, y, e.z0 + e.tz * u + e.nz * o];
        withCode(props, streetWorldTex(STREET.shadeNet), () => {
          props.quad(A(-o, 0.2), A(e.len + o, 0.2), A(e.len + o, top), A(-o, top), W);
          props.quad(A(e.len + o, 0.2), A(-o, 0.2), A(-o, top), A(e.len + o, top), scaleC(W, 0.7));
        });
        for (let u = 0; u <= e.len; u += 2.5) {
          const [x, , z] = A(u, 0);
          props.prism(x - e.nx * 0.2, 0, z - e.nz * 0.2, 0.05, 0.04, top + 0.3, 5, rgb(0xa8885a), rgb(0xa8885a), true);
        }
      }
      c.spot(cx, cz, Math.sqrt(area) * 0.7 + 1, top, 'Building under repair: shade net and scaffolding (stylised)');
    }
  }
}
