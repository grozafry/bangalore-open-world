import { describe, expect, it } from 'vitest';
import { collide2D, yawKick } from './impact';

describe('collide2D', () => {
  it('conserves momentum and exchanges it by mass (car hits parked scooter)', () => {
    const r = collide2D(1000, 0, -10, 200, 0, 0, 0, 1, 0.3);
    expect(1000 * r.v1z + 200 * r.v2z).toBeCloseTo(1000 * -10, 6);
    expect(r.v2z).toBeLessThan(-10); // light one is thrown faster than the car was going
    expect(r.v1z).toBeGreaterThan(-10); // car slows a little
  });
  it('a bus barely slows when it hits a car; the car takes the speed', () => {
    const r = collide2D(9000, 0, -8, 1000, 0, 0, 0, 1, 0.3);
    expect(r.v1z).toBeLessThan(-6);
    expect(r.v2z).toBeLessThan(-8);
  });
  it('equal masses, e = 1 swap velocities', () => {
    const r = collide2D(1000, 0, -5, 1000, 0, 0, 0, 1, 1);
    expect(r.v1z).toBeCloseTo(0, 6);
    expect(r.v2z).toBeCloseTo(-5, 6);
  });
  it('does nothing when already separating', () => {
    const r = collide2D(1000, 0, 5, 1000, 0, 0, 0, 1, 0.3);
    expect(r.j).toBe(0);
    expect(r.v1z).toBe(5);
  });
});

describe('yawKick', () => {
  it('a push to the right on the nose swings the nose right (heading decreases)', () => {
    // heading 0: forward = -Z, right = +X. Nose at z = -1.9.
    expect(yawKick(0, -1.9, 3, 0, 0, 1.9, 0.85)).toBeLessThan(0);
  });
  it('a push on the centre does not spin the car', () => {
    expect(yawKick(0, 0, 3, 0, 0, 1.9, 0.85)).toBeCloseTo(0, 9);
  });
});
