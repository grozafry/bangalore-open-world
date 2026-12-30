import { describe, expect, it } from 'vitest';
import { buildLane, nearestVertex, sampleLane } from './lanes';

describe('lanes', () => {
  const pts: [number, number, number][] = [[0, 0, 0], [0, 0, -10], [0, 0, -20]]; // heading north
  it('offsets left of travel to -x and right to +x', () => {
    expect(buildLane(pts, 4, 1, 0).x[1]).toBeCloseTo(-4);
    expect(buildLane(pts, 4, -1, 0).x[1]).toBeCloseTo(4);
  });
  it('points the outward normal away from the road', () => {
    const l = buildLane(pts, 4, 1, 0);
    expect(l.ox[1]).toBeCloseTo(-1);
  });
  it('samples by arc length', () => {
    const l = buildLane(pts, 0, 1, 0);
    const o = { x: 0, z: 0, tx: 0, tz: 0, ox: 0, oz: 0 };
    sampleLane(l, 15, o);
    expect(o.z).toBeCloseTo(-15);
    expect(o.tz).toBeCloseTo(-1);
    expect(nearestVertex(l, 0, -9).i).toBe(1);
  });
});
