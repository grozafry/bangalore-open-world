import { describe, expect, it } from 'vitest';
import { FOOT, accelerateVelocity, angleDiff, approach, cameraRelative, cameraRelativeYawToward, footTargetSpeed, headingOf } from './math';

describe('player math', () => {
  it('angleDiff takes the short way round', () => {
    expect(angleDiff(0.1, -0.1)).toBeCloseTo(-0.2);
    expect(angleDiff(3.0, -3.0)).toBeCloseTo(2 * Math.PI - 6.0);
    expect(Math.abs(angleDiff(0, Math.PI))).toBeCloseTo(Math.PI);
  });

  it('approach never overshoots', () => {
    expect(approach(0, 1, 0.3)).toBeCloseTo(0.3);
    expect(approach(0.9, 1, 0.3)).toBe(1);
    expect(approach(0, -1, 0.3)).toBeCloseTo(-0.3);
  });

  it('camera-relative movement: forward goes where the camera looks', () => {
    // yaw 0 => camera looks -Z (north)
    let [dx, dz] = cameraRelative(0, 1, 0);
    expect(dx).toBeCloseTo(0); expect(dz).toBeCloseTo(-1);
    // right stick at yaw 0 => +X (east)
    [dx, dz] = cameraRelative(1, 0, 0);
    expect(dx).toBeCloseTo(1); expect(dz).toBeCloseTo(0);
    // camera turned left 90 degrees (yaw PI/2) looks -X (west): forward is west
    [dx, dz] = cameraRelative(0, 1, Math.PI / 2);
    expect(dx).toBeCloseTo(-1); expect(dz).toBeCloseTo(0);
  });

  it('headingOf inverts the forward vector', () => {
    for (const h of [0, 0.7, -2.1, 3]) {
      const dx = -Math.sin(h), dz = -Math.cos(h);
      expect(Math.cos(headingOf(dx, dz) - h)).toBeCloseTo(1);
    }
  });

  it('walk/run/sprint speeds', () => {
    expect(footTargetSpeed(1, false, false)).toBe(FOOT.run);
    expect(footTargetSpeed(1, true, false)).toBe(FOOT.sprint);
    expect(footTargetSpeed(1, true, true)).toBe(FOOT.walk);
    expect(footTargetSpeed(0.5, false, false)).toBeCloseTo(FOOT.run / 2);
  });

  it('accelerates in ~0.2 s to run speed and stops faster than it starts', () => {
    let v: [number, number] = [0, 0];
    let t = 0;
    while (Math.hypot(...v) < FOOT.run - 0.01 && t < 2) { v = accelerateVelocity(v[0], v[1], 0, -FOOT.run, 1 / 60); t += 1 / 60; }
    expect(t).toBeGreaterThan(0.12); expect(t).toBeLessThan(0.35);
    let t2 = 0;
    while (Math.hypot(...v) > 0.01 && t2 < 2) { v = accelerateVelocity(v[0], v[1], 0, 0, 1 / 60); t2 += 1 / 60; }
    expect(t2).toBeLessThan(t + 0.05);
  });

  it('camera auto-recentre: strongest moving away, none moving toward the camera', () => {
    expect(cameraRelativeYawToward(0, 0).weight).toBeCloseTo(1);
    expect(cameraRelativeYawToward(0, Math.PI).weight).toBe(0);
    const side = cameraRelativeYawToward(0, Math.PI / 2).weight;
    expect(side).toBeGreaterThan(0); expect(side).toBeLessThan(0.5);
  });
});
