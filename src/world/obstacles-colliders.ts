import type { Collider, Vec2 } from '../core/types';
import type { CellEntry, WorldEnv } from './cell';
import type { RoadIndex, RoadInfo } from './roadData';
import type { RoadOut, TreeSpot } from './roadsBuild';
import { treeKey, TRUNK_R, type TreeKind } from './vegetation';

/** A solid street object as a ground polygon with a height (registered as a static collider with its cell). */
export interface Solid { poly: Vec2[]; h: number }

/** Walker body radius used for clearance (pedestrians collide as 0.3 m circles). */
export const WALKER = 0.35;

/** 8-sided polygon that fully contains a circle of radius r (corners at r / cos(22.5 deg)). */
export function ring8(x: number, z: number, r: number): Vec2[] {
  const R = r / Math.cos(Math.PI / 8);
  const out: Vec2[] = [];
  for (let i = 0; i < 8; i++) out.push([x + Math.cos(((i + 0.5) * Math.PI) / 4) * R, z + Math.sin(((i + 0.5) * Math.PI) / 4) * R]);
  return out;
}

export const circleSolid = (x: number, z: number, r: number, h: number): Solid => ({ poly: ring8(x, z, r), h });

/** Box of w (local x) by d (local z) turned by yaw the way MeshBuilder.append turns templates. */
export function boxSolid(x: number, z: number, w: number, d: number, yaw: number, h: number, lx = 0, lz = 0): Solid {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const P = (px: number, pz: number): Vec2 => [x + px * c + pz * s, z - px * s + pz * c];
  return { poly: [P(lx - w / 2, lz - d / 2), P(lx + w / 2, lz - d / 2), P(lx + w / 2, lz + d / 2), P(lx - w / 2, lz + d / 2)], h };
}

/** Largest visible trunk radius of a species (scale up to 1.25, painted bands add 7 %). */
export const trunkMax = (kind: TreeKind) => TRUNK_R[kind] * 1.25 * 1.07 + 0.015;

/** Visible trunk radius of one placed tree. */
export const trunkRadius = (kind: TreeKind, scale: number) => TRUNK_R[kind] * scale * 1.07 + 0.015;

/** Collider for one tree trunk. */
export function trunkCollider(id: string, x: number, z: number, kind: TreeKind, scale: number): Collider {
  return { id, polygon: ring8(x, z, trunkRadius(kind, scale)), minY: 0, maxY: 6, enabled: true };
}

/** Lateral offset of the walkers' line from the road centre (same rule as src/pedestrians getLane). */
export function laneOffset(r: RoadInfo['r']): number {
  return r.kind === 'footway' || r.kind === 'path' || r.kind === 'pedestrian' ? 0 : r.width / 2 + r.footpath * 0.65;
}

/** Room for a solid centred at lateral offset d from this road: clear of the carriageway and of the walkers' line. */
export function clearance(info: RoadInfo, d: number): number {
  let room = Math.abs(Math.abs(d) - laneOffset(info.r)) - WALKER;
  if (!info.walk) room = Math.min(room, Math.abs(d) - info.half);
  return room;
}

/** Room at a point, against the nearest ground road (15 m: farther away nothing walks or drives). */
export function roomAt(index: RoadIndex, x: number, z: number): number {
  const h = index.nearest(x, z, 15);
  if (!h) return 15;
  let room = clearance(index.infos[h.ri], h.d);
  if (index.insideOther(x, z, h.ri, 0)) room = Math.min(room, 0);
  return room;
}

/**
 * Can a trunk of radius r stand at lateral offset d? Never over the carriageway; on the walkers' line only when a
 * walker brushes past it in under a metre of contact (src/pedestrians turns a walker round after 1.2 s pressed on a solid).
 */
export function fits(info: RoadInfo, d: number, r: number): boolean {
  d = Math.abs(d);
  if (!info.walk && d - info.half < r) return false;
  const e = Math.abs(d - laneOffset(info.r)), rc = r + WALKER - 0.05;
  return e >= r + WALKER || 2 * Math.sqrt(Math.max(0, rc * rc - e * e)) <= 1.0;
}

/** fits() against the nearest ground road, and off every other carriageway. */
export function fitsAt(index: RoadIndex, x: number, z: number, r: number): boolean {
  const h = index.nearest(x, z, 15);
  if (!h) return true;
  return !index.insideOther(x, z, h.ri, r) && fits(index.infos[h.ri], h.d, r);
}

/**
 * Nearest spot (along the road normal, up to 1.5 m away) where a trunk of radius r fits, or undefined.
 * OSM-mapped trees are moved at most this far.
 */
export function clearSpot(index: RoadIndex, x: number, z: number, r: number, blocked: (x: number, z: number, m: number) => boolean): Vec2 | undefined {
  if (fitsAt(index, x, z, r) && !blocked(x, z, r)) return [x, z];
  const h = index.nearest(x, z, 15);
  if (!h) return undefined;
  let nx = x - h.x, nz = z - h.z;
  const l = Math.hypot(nx, nz);
  if (l < 1e-3) return undefined;
  nx /= l; nz /= l;
  for (let k = 1; k <= 6; k++)
    for (const s of [1, -1]) {
      const px = x + nx * s * k * 0.25, pz = z + nz * s * k * 0.25;
      if (fitsAt(index, px, pz, r) && !blocked(px, pz, r)) return [px, pz];
    }
  return undefined;
}

/**
 * Solid trunks and street furniture for one cell, so cars stop on them and people walk round them.
 * Tree trunks use the species' trunk radius at the tree's own scale (plus guard / platform when it has one);
 * everything else was recorded as a Solid where it was placed.
 * Collider ids go into entry.colliderIds so the streamer removes them with the cell.
 */
export function registerObstacleColliders(env: WorldEnv, entry: CellEntry, out: RoadOut, treeScale: Map<number, number>): void {
  const col = env.ctx.collision;
  out.trees.forEach((t: TreeSpot, i) => {
    const kind = t.kind as TreeKind;
    if (TRUNK_R[kind] === undefined) return;
    const c = trunkCollider(`tree_${entry.key}_${i}`, t.x, t.z, kind, treeScale.get(treeKey(t.x, t.z)) ?? 1);
    if (t.solidR) c.polygon = ring8(t.x, t.z, t.solidR);
    col.add(c);
    entry.colliderIds.push(c.id);
  });
  (out.solids ?? []).forEach((s, i) => {
    const id = `solid_${entry.key}_${i}`;
    col.add({ id, polygon: s.poly, minY: 0, maxY: s.h, enabled: true });
    entry.colliderIds.push(id);
  });
}
