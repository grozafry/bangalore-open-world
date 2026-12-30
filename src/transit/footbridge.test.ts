import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CollisionWorld } from '../core/collision';
import type { Road } from '../core/types';
import type { TransitData } from './data';
import { FOB, footbridgeColliders, footbridgeHeight, planFootbridge } from './footbridgePlan';

const transit: TransitData = JSON.parse(readFileSync('data/generated/transit/transit.json', 'utf8'));
const roads: Road[] = JSON.parse(readFileSync('data/generated/world/roads.json', 'utf8'));

describe('footbridge ground', () => {
  const fb = transit.footbridges.find((f) => f.osmId === 346556958)!; // Domlur skywalk over 100 Feet Road
  const p = planFootbridge(fb, roads);

  it('deck height on the deck, ramps down the stairs to the street', () => {
    const [A, B] = p.ends;
    expect(footbridgeHeight(p, (A[0] + B[0]) / 2, (A[1] + B[1]) / 2)).toBe(FOB.deckY);
    for (const st of p.stairs) {
      const at = (s: number) => footbridgeHeight(p, st.tx + st.dx * s, st.tz + st.dz * s)!;
      expect(at(0.01)).toBeCloseTo(FOB.deckY, 1);
      expect(at(st.run1 + st.mid / 2)).toBeCloseTo(FOB.deckY / 2, 5);
      expect(at(st.run1 / 2)).toBeCloseTo(FOB.deckY * 0.75, 5);
      expect(at(st.total - 0.01)).toBeLessThan(0.05);
    }
    // beside the stair (off its side) there is no footbridge surface
    const st = p.stairs[0];
    expect(footbridgeHeight(p, st.tx + st.dx * 3 - st.dz * 3, st.tz + st.dz * 3 + st.dx * 3)).toBeUndefined();
  });

  it('a walker climbs the stairs, crosses the deck and comes down the other side', () => {
    const cw = new CollisionWorld();
    cw.addGround({ id: p.id, heightAt: (x, z) => footbridgeHeight(p, x, z) });
    footbridgeColliders(p).forEach((c) => cw.add(c));
    const s0 = p.stairs[0], s1 = p.stairs[1];
    // route: bottom of stair 0 -> top -> landing 0 -> landing 1 -> top of stair 1 -> bottom
    const pts: [number, number][] = [
      [s0.tx + s0.dx * (s0.total - 0.3), s0.tz + s0.dz * (s0.total - 0.3)], [s0.tx + s0.dx * 0.2, s0.tz + s0.dz * 0.2],
      p.ends[0], p.ends[1],
      [s1.tx + s1.dx * 0.2, s1.tz + s1.dz * 0.2], [s1.tx + s1.dx * (s1.total + 0.5), s1.tz + s1.dz * (s1.total + 0.5)],
    ];
    let x = pts[0][0], z = pts[0][1], y = 0, maxY = 0;
    for (let k = 1; k < pts.length; k++) {
      for (let i = 0; i < 3000; i++) {
        const dx = pts[k][0] - x, dz = pts[k][1] - z, d = Math.hypot(dx, dz);
        if (d < 0.1) break;
        const step = Math.min(d, 0.06);
        const r = cw.resolveCircle(x + (dx / d) * step, z + (dz / d) * step, 0.3, y, 1.7);
        x = r.x; z = r.z;
        y = cw.groundAt(x, z, y);
        maxY = Math.max(maxY, y);
      }
      expect(Math.hypot(pts[k][0] - x, pts[k][1] - z)).toBeLessThan(0.3);
    }
    expect(maxY).toBeCloseTo(FOB.deckY, 1);
    expect(y).toBeLessThan(0.05);
  });

  it('every mapped footbridge clears the carriageways it crosses', () => {
    expect(transit.footbridges.length).toBeGreaterThanOrEqual(5);
    for (const f of transit.footbridges) {
      const q = planFootbridge(f, roads);
      const a = f.points[0], b = f.points[f.points.length - 1];
      expect(q.length).toBeGreaterThanOrEqual(Math.hypot(b[0] - a[0], b[1] - a[1]) - 0.01);
    }
    expect(p.crosses).toContain('100 Feet Road');
  });
});
