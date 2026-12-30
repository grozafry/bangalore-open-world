// Walking grid for NPCs inside one floor of a venue: pure, venue-local metres. Built once, A* on demand.
import type { Vec2 } from '../core/types';
import { floorWalkable, type LocalCollider } from './layout';
import type { VenueDef } from './schema';

export const NAV_CELL = 0.4;
export const NAV_RADIUS = 0.3;

export interface Nav { cs: number; minX: number; minZ: number; nx: number; nz: number; free: Uint8Array }

interface Box { x0: number; x1: number; z0: number; z1: number; c: LocalCollider }

function distToPoly(px: number, pz: number, poly: Vec2[]): number {
  let inside = false, best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, az] = poly[j], [bx, bz] = poly[i];
    if (az > pz !== bz > pz && px < ((ax - bx) * (pz - bz)) / (az - bz) + bx) inside = !inside;
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
    best = Math.min(best, Math.hypot(px - ax - dx * t, pz - az - dz * t));
  }
  return inside ? 0 : best;
}

export function buildNav(def: VenueDef, floorIdx: number, colliders: LocalCollider[], radius = NAV_RADIUS, cs = NAV_CELL): Nav | undefined {
  const fl = def.floors[floorIdx];
  if (!fl) return undefined;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const poly of fl.walkable) for (const [x, z] of poly) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  if (!isFinite(minX)) return undefined;
  const boxes: Box[] = [];
  for (const c of colliders) {
    if (c.minY > fl.elevation + 1.7 || c.maxY < fl.elevation + 0.05) continue;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of c.polygon) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    boxes.push({ x0: x0 - radius, x1: x1 + radius, z0: z0 - radius, z1: z1 + radius, c });
  }
  const nx = Math.ceil((maxX - minX) / cs) + 1, nz = Math.ceil((maxZ - minZ) / cs) + 1;
  const free = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = minX + i * cs, z = minZ + j * cs;
    if (!floorWalkable(def, fl, [x, z])) continue;
    let ok = true;
    for (const b of boxes) {
      if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
      if (distToPoly(x, z, b.c.polygon) < radius) { ok = false; break; }
    }
    if (ok) free[j * nx + i] = 1;
  }
  return { cs, minX, minZ, nx, nz, free };
}

const cellOf = (n: Nav, p: Vec2): [number, number] => [Math.round((p[0] - n.minX) / n.cs), Math.round((p[1] - n.minZ) / n.cs)];
const isFree = (n: Nav, i: number, j: number) => i >= 0 && j >= 0 && i < n.nx && j < n.nz && n.free[j * n.nx + i] === 1;

/** Nearest free cell centre to p (within ~2 m), or undefined. */
export function nearestFree(n: Nav, p: Vec2, maxR = 5): Vec2 | undefined {
  const [ci, cj] = cellOf(n, p);
  for (let r = 0; r <= maxR; r++)
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
      if (isFree(n, ci + di, cj + dj)) return [n.minX + (ci + di) * n.cs, n.minZ + (cj + dj) * n.cs];
    }
  return undefined;
}

function lineClear(n: Nav, a: Vec2, b: Vec2): boolean {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const steps = Math.ceil(len / (n.cs * 0.5));
  for (let k = 1; k < steps; k++) {
    const t = k / steps;
    const [i, j] = cellOf(n, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    if (!isFree(n, i, j)) return false;
  }
  return true;
}

/** A* from a to b (8-neighbour), string-pulled. Returns waypoints after `a`, ending at the snapped target; undefined if unreachable. */
export function findPath(n: Nav, from: Vec2, to: Vec2): Vec2[] | undefined {
  const s = nearestFree(n, from, 2), g = nearestFree(n, to, 3);
  if (!s || !g) return undefined;
  const [si, sj] = cellOf(n, s), [gi, gj] = cellOf(n, g);
  const N = n.nx * n.nz;
  const gs = new Float32Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const open: [number, number][] = []; // binary heap of [f, idx]
  const push = (f: number, idx: number) => { open.push([f, idx]); let c = open.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (open[p][0] <= open[c][0]) break; [open[p], open[c]] = [open[c], open[p]]; c = p; } };
  const pop = () => { const top = open[0], last = open.pop()!; if (open.length) { open[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < open.length && open[l][0] < open[m][0]) m = l; if (r < open.length && open[r][0] < open[m][0]) m = r; if (m === c) break; [open[m], open[c]] = [open[c], open[m]]; c = m; } } return top; };
  const h = (i: number, j: number) => { const dx = Math.abs(i - gi), dz = Math.abs(j - gj); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); };
  const start = sj * n.nx + si;
  gs[start] = 0; push(h(si, sj), start);
  let found = false;
  while (open.length) {
    const [, cur] = pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    const ci = cur % n.nx, cj = (cur / n.nx) | 0;
    if (ci === gi && cj === gj) { found = true; break; }
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue;
      const ni = ci + di, nj = cj + dj;
      if (!isFree(n, ni, nj)) continue;
      if (di && dj && (!isFree(n, ci + di, cj) || !isFree(n, ci, cj + dj))) continue; // no corner cutting
      const ni_ = nj * n.nx + ni;
      const cost = gs[cur] + (di && dj ? 1.414 : 1);
      if (cost < gs[ni_]) { gs[ni_] = cost; prev[ni_] = cur; push(cost + h(ni, nj), ni_); }
    }
  }
  if (!found) return undefined;
  const cells: Vec2[] = [];
  for (let c = gj * n.nx + gi; c !== -1; c = prev[c]) cells.push([n.minX + (c % n.nx) * n.cs, n.minZ + ((c / n.nx) | 0) * n.cs]);
  cells.reverse();
  const out: Vec2[] = [];
  let anchor = cells[0], k = 0;
  while (k < cells.length - 1) {
    let far = k + 1;
    for (let m = cells.length - 1; m > k + 1; m--) if (lineClear(n, anchor, cells[m])) { far = m; break; }
    out.push(cells[far]);
    anchor = cells[far]; k = far;
  }
  return out;
}
