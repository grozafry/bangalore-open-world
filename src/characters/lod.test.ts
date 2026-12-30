import { describe, expect, it } from 'vitest';
import { farFrame, selectNear } from './lod';

describe('selectNear', () => {
  it('takes the nearest inside the enter radius, nearest first, capped', () => {
    const d2 = [400, 25, Infinity, 100, 900, 1];
    expect(selectNear(d2, new Set(), 3, 25, 30)).toEqual([5, 1, 3]);
  });
  it('keeps current members until the leave radius (hysteresis)', () => {
    const d2 = [27 * 27, 26 * 26];
    expect(selectNear(d2, new Set([0]), 4, 25, 30)).toEqual([0]); // 0 stays at 27 m, 1 may not enter at 26 m
    expect(selectNear([31 * 31], new Set([0]), 4, 25, 30)).toEqual([]);
  });
  it('a current member is not displaced by someone only slightly nearer at the cap', () => {
    expect(selectNear([110, 100], new Set([0]), 1, 25, 30)).toEqual([0]);
    expect(selectNear([200, 100], new Set([0]), 1, 25, 30)).toEqual([1]);
  });
  it('ignores inactive (infinite / NaN) people', () => {
    expect(selectNear([NaN, Infinity, 4], new Set([0, 1]), 5, 25, 30)).toEqual([2]);
  });
});

describe('farFrame', () => {
  it('maps the locomotion phase to the 8 walk frames and standing to the idle frame', () => {
    expect(farFrame(0.5, true)).toBe(4);
    expect(farFrame(1.25, true)).toBe(2);
    expect(farFrame(0.3, false)).toBe(-1);
  });
});
