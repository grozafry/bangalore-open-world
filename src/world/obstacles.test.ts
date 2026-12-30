import { describe, expect, it } from 'vitest';
import { CollisionWorld } from '../core/collision';
import type { Building, Poi, Road, WorldManifest } from '../core/types';
import { normalizeRing, ringEdges } from './buildings';
import { forecourtsFor, onForecourt } from './forecourts';
import { trunkCollider, trunkRadius } from './obstacles-colliders';
import { RoadIndex } from './roadData';

describe('street solids', () => {
  it('a tree trunk collider stops a walking circle at the visible bark', () => {
    const col = new CollisionWorld();
    col.add(trunkCollider('t', 10, 10, 'rain', 1.2));
    const r = col.resolveCircle(10.3, 10, 0.35, 0.13, 1.7);
    expect(r.hit).toBe(true);
    expect(Math.hypot(r.x - 10, r.z - 10)).toBeGreaterThanOrEqual(trunkRadius('rain', 1.2) + 0.35 - 1e-6);
  });
});

describe('shop forecourts', () => {
  // 100 Feet Road along x at z = 0 (7.2 m carriageway, 3 m footpaths); buildings 12 m back on the south side
  const road = { id: 'r', osmId: 1, name: '100 Feet Road', kind: 'primary', width: 7.2, footpath: 3, lanes: 2, oneway: false, bridge: false, layer: 0, points: [[-60, 0, 0], [60, 0, 0]], drivable: true } as unknown as Road;
  const manifest = { cellSize: 128, bounds: { minX: -64, minZ: -64, maxX: 64, maxZ: 64 } } as unknown as WorldManifest;
  const index = new RoadIndex([road], manifest);
  const building = (id: string, kind: string, frontage?: string): Building =>
    ({ id, osmId: 1, footprint: [[-5, 12], [5, 12], [5, 22], [-5, 22]], height: 7, levels: 2, minHeight: 0, kind, seed: 1, frontage } as unknown as Building);
  const rec = (b: Building, pois: Poi[]) => { const ring = normalizeRing(b.footprint); return { b, edges: ringEdges(ring), pois }; };
  const shop = { id: 'p', category: 'clothes' } as Poi;

  it('a shop setback is paved from the shop line to the footpath', () => {
    const list = forecourtsFor(rec(building('b1', 'yes'), [shop]), index, () => false, () => false);
    expect(list.length).toBe(1);
    expect(onForecourt(list, 0, 9)).toBe(true); // between the footpath (ends at z 6.6) and the wall (z 12)
    expect(onForecourt(list, 0, 5)).toBe(false); // the footpath itself
  });
});
