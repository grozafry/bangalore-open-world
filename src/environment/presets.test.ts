import { describe, expect, it } from 'vitest';
import { lerpParams, PRESETS, srgbHex, targetParams } from './presets';

describe('environment presets', () => {
  it('converts sRGB hex to linear', () => {
    expect(srgbHex(0xffffff)).toEqual([1, 1, 1]);
    expect(srgbHex(0x000000)).toEqual([0, 0, 0]);
    expect(srgbHex(0x808080)[0]).toBeCloseTo(0.2158, 3);
  });

  it('night is dark, glowing and lamp-lit; day is not', () => {
    expect(PRESETS.night.night).toBe(1);
    expect(PRESETS.night.lamps).toBe(1);
    expect(PRESETS.day.night).toBe(0);
    expect(PRESETS.day.lamps).toBe(0);
  });

  it('rain overcasts the sky, thickens fog and starts the lamps', () => {
    const dry = targetParams('day', false);
    const wet = targetParams('day', true);
    expect(wet.rain).toBe(1);
    expect(wet.sun).toBe(0);
    expect(wet.fogDensity).toBeGreaterThan(dry.fogDensity * 2);
    expect(wet.sunIntensity).toBeLessThan(dry.sunIntensity);
    expect(wet.lamps).toBeGreaterThan(0);
    expect(wet.birds).toBe(0);
    expect(wet.rainVol).toBe(1);
  });

  it('lerp hits both endpoints and keeps directions unit length', () => {
    const a = targetParams('day', false), b = targetParams('night', false);
    expect(lerpParams(a, b, 0).night).toBe(0);
    expect(lerpParams(a, b, 1).night).toBe(1);
    const mid = lerpParams(a, b, 0.5);
    expect(mid.night).toBeCloseTo(0.5, 5);
    expect(Math.hypot(...mid.lightDir)).toBeCloseTo(1, 5);
    expect(a.night).toBe(0); // inputs untouched
  });
});
