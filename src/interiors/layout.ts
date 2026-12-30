// Pure venue geometry shared by the validator, tests and the runtime (no three.js).
// Everything here is in the venue-local frame (see schema.ts).
import { pointInPoly } from '../core/collision';
import type { Vec2 } from '../core/types';
import { MOBILE_ROLES, type ConnectorDef, type EdgeName, type FloorDef, type FurnitureDef, type FurnitureFamily, type VenueDef } from './schema';

export const PLAYER_RADIUS = 0.3;
export const PLAYER_HEIGHT = 1.8;
export const ENVELOPE_T = 0.3;

export const FAMILY_COLLISION: Record<FurnitureFamily, { circle?: number; box?: [number, number]; solid: boolean }> = {
  bar_counter: { box: [4, 0.8], solid: true },
  back_bar_shelf: { box: [3, 0.35], solid: true },
  table_high: { circle: 0.42, solid: true },
  table_square: { box: [0.9, 0.9], solid: true },
  booth_bench: { box: [2.8, 0.6], solid: true },
  bench: { box: [3, 0.5], solid: true },
  tv: { solid: false },
  lamp_pendant: { solid: false },
  plant: { circle: 0.3, solid: true },
  planter: { box: [0.8, 0.8], solid: true },
  pole: { solid: false },
  bar_stool: { circle: 0.22, solid: true },
  chair: { circle: 0.24, solid: true },
  shelf_unit: { box: [1.8, 0.5], solid: true },
  clothes_rack: { box: [1.2, 0.6], solid: true },
  display_case: { box: [1.4, 0.6], solid: true },
  ceiling_fan: { solid: false },
  wall_fan: { solid: false },
  globe_post: { solid: false },
  wood_panel: { box: [1.2, 0.3], solid: true },
  awning: { solid: false },
  tree_pit: { circle: 1.6, solid: true },
  desk: { box: [1.4, 0.75], solid: true },
  reception_desk: { box: [3, 0.8], solid: true },
  whiteboard: { solid: false },
  access_gate: { box: [0.25, 1.2], solid: true },
  sofa: { box: [2, 0.9], solid: true },
  bed: { box: [1.5, 2.0], solid: true },
  wardrobe: { box: [1.2, 0.6], solid: true },
  kitchen_counter: { box: [2.4, 0.6], solid: true },
  fridge: { box: [0.7, 0.7], solid: true },
  storage_cabinet: { box: [0.9, 0.5], solid: true },
};

export interface LocalCollider {
  id: string;
  polygon: Vec2[];
  minY: number;
  maxY: number;
}

export function pointInAnyPoly(p: Vec2, polys: Vec2[][]): boolean {
  return polys.some((poly) => pointInPoly(p[0], p[1], poly));
}

/** Rotation used everywhere: same as three.js rotation.y = h (world heading convention). */
export function rotate(p: Vec2, h: number): Vec2 {
  const c = Math.cos(h), s = Math.sin(h);
  return [p[0] * c + p[1] * s, -p[0] * s + p[1] * c];
}

export function boxPolygon(c: Vec2, w: number, d: number, h: number): Vec2[] {
  const hw = w / 2, hd = d / 2;
  return ([[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]] as Vec2[]).map((q) => {
    const r = rotate(q, h);
    return [c[0] + r[0], c[1] + r[1]] as Vec2;
  });
}

export function circlePolygon(c: Vec2, r: number, n = 8): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.PI / n;
    out.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
  }
  return out;
}

export function segmentPolygon(a: Vec2, b: Vec2, thickness: number, extend = 0): Vec2[] {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len = Math.hypot(dx, dz) || 1e-9;
  const ux = dx / len, uz = dz / len;
  const nx = -uz * thickness / 2, nz = ux * thickness / 2;
  const a0: Vec2 = [a[0] - ux * extend, a[1] - uz * extend];
  const b0: Vec2 = [b[0] + ux * extend, b[1] + uz * extend];
  return [[a0[0] + nx, a0[1] + nz], [b0[0] + nx, b0[1] + nz], [b0[0] - nx, b0[1] - nz], [a0[0] - nx, a0[1] - nz]];
}

export function floorIndexOf(v: VenueDef, floorId: string): number {
  return v.floors.findIndex((f) => f.id === floorId);
}

// ---------- connectors ----------

export interface ConnectorAxis { len: number; ux: number; uz: number; nx: number; nz: number }
export function connectorAxis(c: ConnectorDef): ConnectorAxis {
  const dx = c.top[0] - c.bottom[0], dz = c.top[1] - c.bottom[1];
  const len = Math.hypot(dx, dz) || 1e-9;
  return { len, ux: dx / len, uz: dz / len, nx: -dz / len, nz: dx / len };
}

/** Plan rectangle of the connector from t0 to t1 (0 = bottom, 1 = top), full width plus `grow` each side. */
export function connectorRect(c: ConnectorDef, t0 = 0, t1 = 1, grow = 0): Vec2[] {
  const ax = connectorAxis(c);
  const hw = c.width / 2 + grow;
  const p0: Vec2 = [c.bottom[0] + ax.ux * ax.len * t0, c.bottom[1] + ax.uz * ax.len * t0];
  const p1: Vec2 = [c.bottom[0] + ax.ux * ax.len * t1, c.bottom[1] + ax.uz * ax.len * t1];
  return [
    [p0[0] + ax.nx * hw, p0[1] + ax.nz * hw], [p1[0] + ax.nx * hw, p1[1] + ax.nz * hw],
    [p1[0] - ax.nx * hw, p1[1] - ax.nz * hw], [p0[0] - ax.nx * hw, p0[1] - ax.nz * hw],
  ];
}

export function connectorHole(c: ConnectorDef): Vec2[] {
  return connectorRect(c);
}

export function floorHoles(v: VenueDef, floor: FloorDef): Vec2[][] {
  return v.connectors.filter((c) => c.toFloor === floor.id).map(connectorHole);
}

export function floorWalkable(v: VenueDef, floor: FloorDef, p: Vec2): boolean {
  if (!pointInAnyPoly(p, floor.walkable)) return false;
  return !pointInAnyPoly(p, floorHoles(v, floor));
}

/** Position along a connector, if (x,z) is on its ramp: elevation of the walking surface there. */
export function connectorHeight(v: VenueDef, c: ConnectorDef, p: Vec2): number | undefined {
  const ax = connectorAxis(c);
  const rx = p[0] - c.bottom[0], rz = p[1] - c.bottom[1];
  const t = (rx * ax.ux + rz * ax.uz) / ax.len;
  if (t < 0 || t > 1) return undefined;
  if (Math.abs(rx * ax.nx + rz * ax.nz) > c.width / 2) return undefined;
  const from = v.floors[floorIndexOf(v, c.fromFloor)].elevation;
  const to = v.floors[floorIndexOf(v, c.toFloor)].elevation;
  return from + (to - from) * t;
}

/** Walking surface for an actor at height y: highest floor/ramp surface that is at most `reach` above y. */
export function groundHeightLocal(v: VenueDef, p: Vec2, y: number, reach = 0.65): number | undefined {
  let best: number | undefined;
  for (const f of v.floors) {
    if (f.elevation > y + reach) continue;
    if (floorWalkable(v, f, p) && (best === undefined || f.elevation > best)) best = f.elevation;
  }
  for (const c of v.connectors) {
    const h = connectorHeight(v, c, p);
    if (h !== undefined && h <= y + reach && (best === undefined || h > best)) best = h;
  }
  return best;
}

// ---------- building envelope ----------

export interface EdgeInfo {
  name: EdgeName;
  a: Vec2; // along the footprint ring
  b: Vec2;
  normal: Vec2; // outward
  primary: boolean; // the edge openings of this name are attached to
}

export function classifyEdges(fp: Vec2[]): EdgeInfo[] {
  const edges: EdgeInfo[] = [];
  const n = fp.length;
  for (let i = 0; i < n; i++) {
    const a = fp[i], b = fp[(i + 1) % n];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1e-9;
    let nx = dz / len, nz = -dx / len;
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (nx * mid[0] + nz * mid[1] < 0) { nx = -nx; nz = -nz; } // centroid is the origin, so outward points away from it
    const name: EdgeName = Math.abs(nz) >= Math.abs(nx) ? (nz > 0 ? 'front' : 'back') : nx > 0 ? 'right' : 'left';
    edges.push({ name, a, b, normal: [nx, nz], primary: false });
  }
  for (const nm of ['front', 'back', 'left', 'right'] as EdgeName[]) {
    let best: EdgeInfo | undefined, bl = 0;
    // An edge exactly facing the axis (the frontage edge of a frame-aligned footprint) beats a slightly longer slanted one;
    // among those the outermost wins (an L-shaped building's inner wall faces the same way but stands back from the street).
    const exact = (e: EdgeInfo) => (nm === 'front' ? e.normal[1] > 0.9999 : false);
    for (const e of edges) if (e.name === nm) {
      const l = exact(e) ? 1e6 + (e.a[1] + e.b[1]) * 1e3 : Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]);
      if (best === undefined || l > bl) { bl = l; best = e; }
    }
    if (best) best.primary = true;
  }
  return edges;
}

export interface WallPiece { a: Vec2; b: Vec2; y0: number; y1: number }
export interface EnvelopePieces {
  /** Visible solid wall pieces (y relative to the floor). */
  solid: WallPiece[];
  /** Window panes (y relative to the floor). */
  glass: WallPiece[];
  /** Full-height blocking spans: everything except door openings. */
  blocking: { a: Vec2; b: Vec2 }[];
}

/** Wall pieces for one floor of the building envelope, offset inward so the outer face is on the real footprint. */
export function envelopePieces(v: VenueDef, fp: Vec2[], floor: FloorDef): EnvelopePieces {
  const out: EnvelopePieces = { solid: [], glass: [], blocking: [] };
  const H = floor.height;
  for (const e of classifyEdges(fp)) {
    const horizontalAxis = e.name === 'front' || e.name === 'back';
    const ai = horizontalAxis ? 0 : 1;
    const L = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]);
    const span = e.b[ai] - e.a[ai];
    const toS = (along: number) => ((along - e.a[ai]) / (span || 1e-9)) * L;
    const off = ENVELOPE_T / 2;
    const at = (s: number): Vec2 => {
      const t = (s <= 0 ? -off : s >= L ? L + off : s) / L; // wall ends overlap at the corners
      return [e.a[0] + (e.b[0] - e.a[0]) * t - e.normal[0] * off, e.a[1] + (e.b[1] - e.a[1]) * t - e.normal[1] * off];
    };
    const spans = (e.primary ? v.openings.filter((o) => o.edge === e.name && o.floor === floor.id) : [])
      .map((o) => { const c = toS(o.along); return { o, s0: Math.max(0, c - o.width / 2), s1: Math.min(L, c + o.width / 2) }; })
      .sort((p, q) => p.s0 - q.s0);
    const push = (s0: number, s1: number, y0: number, y1: number, list: WallPiece[]) => {
      if (s1 - s0 < 0.02 || y1 - y0 < 0.02) return;
      list.push({ a: at(s0), b: at(s1), y0, y1 });
    };
    let cursor = 0;
    for (const sp of spans) {
      push(cursor, sp.s0, 0, H, out.solid);
      out.blocking.push({ a: at(cursor), b: at(sp.s0) });
      if (sp.o.kind === 'door') {
        push(sp.s0, sp.s1, sp.o.head, H, out.solid);
      } else {
        push(sp.s0, sp.s1, 0, sp.o.sill, out.solid);
        push(sp.s0, sp.s1, sp.o.head, H, out.solid);
        push(sp.s0, sp.s1, sp.o.sill, sp.o.head, out.glass);
        out.blocking.push({ a: at(sp.s0), b: at(sp.s1) });
      }
      cursor = sp.s1;
    }
    push(cursor, L, 0, H, out.solid);
    out.blocking.push({ a: at(cursor), b: at(L) });
  }
  out.blocking = out.blocking.filter((b) => Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]) > 0.02);
  return out;
}

// ---------- colliders ----------

export function furniturePolygon(f: FurnitureDef): Vec2[] | undefined {
  const rule = FAMILY_COLLISION[f.family];
  if (f.collide === false || (!rule.solid && f.collide !== true)) return undefined;
  if (rule.circle !== undefined) return circlePolygon(f.position, rule.circle);
  const size = f.size ?? rule.box;
  if (!size) return undefined;
  return boxPolygon(f.position, size[0], size[1], f.heading);
}

const EPS_Y = 0.05;

/** Every blocking shape of the venue with its vertical range (so one floor never blocks another). */
export function allColliders(v: VenueDef, fp?: Vec2[]): LocalCollider[] {
  const out: LocalCollider[] = [];
  const range = (f: FloorDef): [number, number] => [f.elevation + EPS_Y, f.elevation + f.height - EPS_Y];
  for (const f of v.floors) {
    const [y0, y1] = range(f);
    if (fp) {
      envelopePieces(v, fp, f).blocking.forEach((b, i) =>
        out.push({ id: `env:${f.id}:${i}`, polygon: segmentPolygon(b.a, b.b, ENVELOPE_T), minY: y0, maxY: y1 }));
    }
    for (const w of f.walls) out.push({ id: `wall:${w.id}`, polygon: segmentPolygon(w.a, w.b, w.thickness), minY: y0, maxY: f.elevation + (w.kind === 'railing' ? 1.1 : w.height) - EPS_Y });
  }
  for (const fu of v.furniture) {
    const poly = furniturePolygon(fu);
    const fl = v.floors[floorIndexOf(v, fu.floor)];
    if (!poly || !fl) continue;
    const top = fu.family === 'bar_counter' || fu.family === 'back_bar_shelf' ? 1.2 : 1.1;
    out.push({ id: `fn:${fu.id}`, polygon: poly, minY: fl.elevation + EPS_Y, maxY: fl.elevation + top });
  }
  for (const p of v.patrons) {
    if (p.pose !== 'standing' || (p.role && MOBILE_ROLES.has(p.role))) continue;
    const fl = v.floors[floorIndexOf(v, p.floor)];
    if (fl) out.push({ id: `npc:${p.id}`, polygon: circlePolygon(p.position, 0.3), minY: fl.elevation + EPS_Y, maxY: fl.elevation + 1.7 });
  }
  for (const c of v.connectors) {
    const lo = v.floors[floorIndexOf(v, c.fromFloor)].elevation;
    const hi = v.floors[floorIndexOf(v, c.toFloor)].elevation;
    const ax = connectorAxis(c);
    const side = 0.1;
    for (const s of [1, -1]) {
      const ox = ax.nx * (c.width / 2 + side / 2) * s, oz = ax.nz * (c.width / 2 + side / 2) * s;
      out.push({ id: `stair:${c.id}:side${s}`, polygon: segmentPolygon([c.bottom[0] + ox, c.bottom[1] + oz], [c.top[0] + ox, c.top[1] + oz], side), minY: lo + EPS_Y, maxY: hi + 1.1 });
    }
    // Blocks walking under the raised part of the stair from its high end.
    out.push({ id: `stair:${c.id}:under`, polygon: connectorRect(c, 0.45, 1, 0), minY: lo + EPS_Y, maxY: lo + (hi - lo) * 0.45 });
    // Guard rail across the low end of the opening on the upper floor, so nobody walks off the slab edge.
    const end = segmentPolygon(
      [c.bottom[0] - ax.nx * (c.width / 2 + side), c.bottom[1] - ax.nz * (c.width / 2 + side)],
      [c.bottom[0] + ax.nx * (c.width / 2 + side), c.bottom[1] + ax.nz * (c.width / 2 + side)], side);
    out.push({ id: `stair:${c.id}:guard`, polygon: end, minY: hi + EPS_Y, maxY: hi + 1.1 });
  }
  return out;
}

export function distToPolygon(p: Vec2, poly: Vec2[]): number {
  if (pointInPoly(p[0], p[1], poly)) return 0;
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, az] = poly[j], [bx, bz] = poly[i];
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - az) * dz) / l2));
    best = Math.min(best, Math.hypot(p[0] - (ax + dx * t), p[1] - (az + dz * t)));
  }
  return best;
}

export function circleBlocked(colliders: LocalCollider[], p: Vec2, r: number, y: number, height = PLAYER_HEIGHT): boolean {
  for (const c of colliders) {
    if (y + height < c.minY || y > c.maxY) continue;
    if (distToPolygon(p, c.polygon) < r) return true;
  }
  return false;
}

// ---------- reachability (never trap the player) ----------

export interface Reachability { unreachable: string[]; cells: number }

export function reachabilityReport(v: VenueDef, fp?: Vec2[], cs = 0.2): Reachability {
  const colliders = allColliders(v, fp);
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const f of v.floors) for (const poly of f.walkable) for (const [x, z] of poly) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  minX -= 0.5; minZ -= 0.5; maxX += 0.5; maxZ += 0.5;
  const W = Math.ceil((maxX - minX) / cs), D = Math.ceil((maxZ - minZ) / cs);
  const cell = (p: Vec2): [number, number] => [Math.floor((p[0] - minX) / cs), Math.floor((p[1] - minZ) / cs)];
  const centre = (i: number, j: number): Vec2 => [minX + (i + 0.5) * cs, minZ + (j + 0.5) * cs];
  const r = PLAYER_RADIUS - 0.02;

  const blocked: Uint8Array[] = v.floors.map((f) => {
    const g = new Uint8Array(W * D);
    for (let j = 0; j < D; j++) for (let i = 0; i < W; i++) if (!floorWalkable(v, f, centre(i, j))) g[j * W + i] = 1;
    for (const c of colliders) {
      if (f.elevation + PLAYER_HEIGHT < c.minY || f.elevation > c.maxY) continue;
      let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
      for (const [x, z] of c.polygon) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); bz0 = Math.min(bz0, z); bz1 = Math.max(bz1, z); }
      const i0 = Math.max(0, Math.floor((bx0 - r - minX) / cs)), i1 = Math.min(W - 1, Math.floor((bx1 + r - minX) / cs));
      const j0 = Math.max(0, Math.floor((bz0 - r - minZ) / cs)), j1 = Math.min(D - 1, Math.floor((bz1 + r - minZ) / cs));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (distToPolygon(centre(i, j), c.polygon) < r) g[j * W + i] = 1;
    }
    return g;
  });

  const key = (fi: number, i: number, j: number) => (fi * D + j) * W + i;
  const links = new Map<number, number[]>();
  const addLink = (a: number, b: number) => { (links.get(a) ?? links.set(a, []).get(a)!).push(b); };
  const landing = (fi: number, p: Vec2) => { const [i, j] = cell(p); return key(fi, i, j); };
  for (const c of v.connectors) {
    const ax = connectorAxis(c);
    const fa = floorIndexOf(v, c.fromFloor), fb = floorIndexOf(v, c.toFloor);
    const lo = landing(fa, [c.bottom[0] - ax.ux * 0.5, c.bottom[1] - ax.uz * 0.5]);
    const hi = landing(fb, [c.top[0] + ax.ux * 0.5, c.top[1] + ax.uz * 0.5]);
    addLink(lo, hi); addLink(hi, lo);
  }

  const seen = new Uint8Array(v.floors.length * W * D);
  const queue: number[] = [];
  if (v.portals.length === 0) return { unreachable: ['no portal'], cells: 0 };
  const unreachable: string[] = [];
  // every doorway must be passable and every inside point is a starting point (units behind a corridor are reached through the first)
  for (const portal of v.portals) {
    const pf = floorIndexOf(v, portal.floor);
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const p: Vec2 = [portal.outside[0] + (portal.inside[0] - portal.outside[0]) * t, portal.outside[1] + (portal.inside[1] - portal.outside[1]) * t];
      if (circleBlocked(colliders, p, r, v.floors[pf].elevation)) { unreachable.push(`entrance ${portal.id} is blocked near ${p.map((n) => n.toFixed(2))}`); break; }
    }
    const [si, sj] = cell(portal.inside);
    if (blocked[pf][sj * W + si]) unreachable.push(`entrance inside point ${portal.inside} is blocked`);
    else if (!portal.interior && !seen[key(pf, si, sj)]) { seen[key(pf, si, sj)] = 1; queue.push(key(pf, si, sj)); }
  }
  let count = 0;
  while (queue.length) {
    const k = queue.pop()!;
    count++;
    const i = k % W, j = Math.floor(k / W) % D, fi = Math.floor(k / (W * D));
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= W || nj >= D) continue;
      const nk = key(fi, ni, nj);
      if (seen[nk] || blocked[fi][nj * W + ni]) continue;
      seen[nk] = 1; queue.push(nk);
    }
    for (const l of links.get(k) ?? []) {
      const lf = Math.floor(l / (W * D)), li = l % W, lj = Math.floor(l / W) % D;
      if (!seen[l] && !blocked[lf][lj * W + li]) { seen[l] = 1; queue.push(l); }
    }
  }
  const reach = (fi: number, p: Vec2) => { const [i, j] = cell(p); return !!seen[key(fi, i, j)]; };
  for (const p of v.portals) if (p.interior && !reach(floorIndexOf(v, p.floor), p.inside)) unreachable.push(`interior door ${p.id} is not reachable from the street`);
  for (const f of v.floors) if (!reach(floorIndexOf(v, f.id), f.safePoint)) unreachable.push(`safe point of ${f.id}`);
  for (const s of v.seats) {
    const fi = floorIndexOf(v, s.floor);
    if (!s.approach.some((a) => reach(fi, a))) unreachable.push(`approach points of seat ${s.id}`);
  }
  return { unreachable, cells: count };
}
