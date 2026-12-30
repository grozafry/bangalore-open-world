import { describe, expect, it } from 'vitest';
import { angleDiff, cornerSpeed, hash01, idmAccel, laneOffset } from './logic';
import { Net } from './net';

describe('idmAccel', () => {
  it('accelerates on a free road and brakes when close to a stopped leader', () => {
    expect(idmAccel(0, 10, Infinity, 0, 2, 3, 1.2)).toBeCloseTo(2);
    expect(idmAccel(10, 10, Infinity, 0, 2, 3, 1.2)).toBeCloseTo(0);
    expect(idmAccel(8, 10, 5, 8, 2, 3, 1.2)).toBeLessThan(-3);
  });
});

describe('laneOffset', () => {
  it('keeps cars left of centre on two-way roads and inside the kerb margin', () => {
    const o = laneOffset(6.6, false, 1, 0, 0.85, false, 0.5);
    expect(o).toBeGreaterThan(0.9);
    expect(o).toBeLessThan(3.3);
  });
  it('puts two-wheelers nearer the kerb than cars', () => {
    expect(laneOffset(8, false, 2, 0, 0.3, true, 0)).toBeGreaterThan(laneOffset(8, false, 2, 0, 0.85, false, 0));
  });
  it('spreads one-way lanes across the full width', () => {
    const a = laneOffset(9, true, 3, 0, 0.85, false, 0), c = laneOffset(9, true, 3, 2, 0.85, false, 0);
    expect(a).toBeGreaterThan(0);
    expect(c).toBeLessThan(0);
  });
});

describe('misc', () => {
  it('limits corner speed', () => {
    expect(cornerSpeed(0.1)).toBeGreaterThan(50);
    expect(cornerSpeed(1.57)).toBeLessThan(4);
  });
  it('wraps angles', () => {
    expect(angleDiff(3, -3)).toBeCloseTo(2 * Math.PI - 6);
  });
  it('hash is deterministic and in range', () => {
    expect(hash01(5, 2)).toBe(hash01(5, 2));
    const h = hash01(123, 4);
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThan(1);
  });
});

describe('Net', () => {
  it('derives left vectors and junctions', () => {
    const graph = {
      nodes: [[0, 0, 0], [0, 0, -10], [10, 0, -10], [-10, 0, -10]] as [number, number, number][],
      edges: [[0, 1, 0, 1, 30], [1, 0, 0, 1, 30], [1, 2, 1, 1, 30], [2, 1, 1, 1, 30], [1, 3, 1, 1, 30], [3, 1, 1, 1, 30]] as [number, number, number, number, number][],
    };
    const roads = [{ width: 6, oneway: false, kind: 'tertiary' }, { width: 6, oneway: false, kind: 'residential' }] as never;
    const n = new Net(graph, roads);
    expect(n.lx[0]).toBeCloseTo(-1);
    expect(n.reverse[0]).toBe(1);
    expect(n.junction[1]).toBe(1);
    expect(n.junction[0]).toBe(0);
  });
});
