import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CollisionWorld, pointInPoly } from '../core/collision';
import type { Road, WorldManifest } from '../core/types';
import { buildFlyover } from './flyover';
import { createMaterials } from './materials';
import { RoadIndex, type RoadInfo } from './roadData';
import { createWorldTextures } from './textures';

const dir = 'data/generated/world/';
const read = <T,>(f: string): T => JSON.parse(readFileSync(dir + f, 'utf8'));
const manifest = read<WorldManifest>('manifest.json');
const roads = read<Road[]>('roads.json');
const index = new RoadIndex(roads, manifest);
const fly = buildFlyover(index, createMaterials(createWorldTextures()));
const col = new CollisionWorld();
for (const c of fly.colliders) col.add(c);
col.addGround(fly.ground);

const decks = index.infos.filter((i): i is RoadInfo => !!i && i.deck);

/** Expected surface height on the road polyline at arc length s. */
function expected(info: RoadInfo, s: number) {
  const sm = index.sample(info, s);
  const pts = info.r.points;
  const a = pts[sm.seg], b = pts[sm.seg + 1];
  const l = info.cum[sm.seg + 1] - info.cum[sm.seg] || 1;
  const t = (Math.min(info.len, Math.max(0, s)) - info.cum[sm.seg]) / l;
  return { ...sm, y: a[1] + (b[1] - a[1]) * t };
}

function walk(info: RoadInfo, lateral: number, stepUp: number, reverse: boolean) {
  const bad: string[] = [];
  let y = 0;
  let prevExp = -1;
  for (let k = 0; k <= Math.ceil(info.len); k++) {
    const s = reverse ? info.len - Math.min(k, info.len) : Math.min(k, info.len);
    const e = expected(info, s);
    const x = e.x + e.nx * lateral, z = e.z + e.nz * lateral;
    if (prevExp < 0) y = e.y; // start where the road starts
    prevExp = e.y;
    const g = col.groundAt(x, z, y + 0.05, stepUp);
    // overlapping neighbour slabs at merges can sit up to ~0.8 m off the road's own profile; never a step up beyond stepUp or a drop > 1 m
    if (Math.abs(g - e.y) > 1.0 || g - y > stepUp + 0.01 || y - g > 1.1) bad.push(`${info.r.id} s=${s.toFixed(0)} (${x.toFixed(1)},${z.toFixed(1)}) expected ${e.y.toFixed(2)} got ${g.toFixed(2)}`);
    y = g;
    const r = col.resolveCircle(x, z, stepUp > 0.6 ? 1.0 : 0.35, y, stepUp > 0.6 ? 1.5 : 1.8);
    if (r.hit && e.y > 0.6) bad.push(`${info.r.id} s=${s.toFixed(0)} blocked by collider at y=${e.y.toFixed(2)}`);
  }
  return bad;
}

describe('flyover geometry from OSM data', () => {
  it('has deck roads', () => expect(decks.length).toBeGreaterThan(5));

  it('deck is walkable on top and open to traffic underneath', () => {
    expect(col.groundAt(302.5, 950, 7.5)).toBeGreaterThan(6);
    expect(col.groundAt(302.5, 950, 0)).toBe(0);
  });

  it('deck grade never exceeds 6.5% and never steps', () => {
    const bad: string[] = [];
    for (const d of decks) {
      const p = d.r.points;
      for (let i = 0; i + 1 < p.length; i++) {
        const L = Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][2] - p[i][2]);
        const dy = Math.abs(p[i + 1][1] - p[i][1]);
        if (L > 0.5 && dy / L > 0.065) bad.push(`${d.r.id} seg ${i} grade ${(dy / L * 100).toFixed(1)}%`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('every elevated road meets the ground at its free ends', () => {
    const bad: string[] = [];
    for (const d of decks) for (const p of [d.r.points[0], d.r.points[d.r.points.length - 1]])
      if (p[1] > 0.05 && !decks.some((o) => o !== d && o.r.points.some((q) => Math.hypot(q[0] - p[0], q[2] - p[2]) < 0.5 && Math.abs(q[1] - p[1]) < 0.05))) bad.push(`${d.r.id} free end at y=${p[1]}`);
    expect(bad).toEqual([]);
  });

  it('a walker (stepUp 0.6) follows the deck on the centreline, both directions', () => {
    const bad: string[] = [];
    for (const d of decks) for (const rev of [false, true]) bad.push(...walk(d, 0, 0.6, rev));
    expect(bad.slice(0, 15)).toEqual([]);
  });

  it('a car (stepUp 1.2) follows the deck on both lane centres', () => {
    const bad: string[] = [];
    for (const d of decks) for (const lat of [-d.half / 2, d.half / 2]) bad.push(...walk(d, lat, 1.2, false));
    expect(bad.slice(0, 15)).toEqual([]);
  });

  it('cannot walk off the sides: railings block at deck height but not below', () => {
    const bad: string[] = [];
    for (const d of decks) {
      for (let s = 20; s < d.len - 20; s += 7) {
        const e = expected(d, s);
        if (e.y < 3) continue;
        for (const side of [-1, 1]) {
          const o = side * (d.half + 0.3);
          const px = e.x + e.nx * o, pz = e.z + e.nz * o;
          const hit = col.resolveCircle(px, pz, 0.3, e.y, 1.8);
          const continues = col.groundAt(px, pz, e.y, 0.6) > e.y - 0.7; // another carriageway / slab carries on here (merge)
          if (!hit.hit && !continues) bad.push(`${d.r.id} s=${s} side ${side} open at y=${e.y.toFixed(1)}`);
          // railings of a bridge span must not reach down to where traffic passes underneath (piers are separate)
          if (e.y > 5.6 && d.r.bridge && fly.colliders.some((c) => c.id.startsWith('flyover_par_') && c.minY < 1.8 && pointInPoly(px, pz, c.polygon))) bad.push(`${d.r.id} s=${s} side ${side} traffic below blocked`);
        }
      }
    }
    expect(bad.slice(0, 15)).toEqual([]);
  });
});
