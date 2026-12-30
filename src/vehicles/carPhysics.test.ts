import { describe, expect, it } from 'vitest';
import { CAR, newCar, stepCar, type CarInput } from './carPhysics';
import { cumulative, pointAlong, slotAt } from './parking';
import type { Road } from '../core/types';

function drive(inp: CarInput, secs: number, start = newCar(0, 0, 0)) {
  const s = start;
  let info = stepCar(s, inp, 1 / 60);
  for (let i = 0; i < secs * 60; i++) { info = stepCar(s, inp, 1 / 60); s.x += s.vx / 60; s.z += s.vz / 60; }
  return { s, info };
}
const gas: CarInput = { throttle: 1, brake: 0, steer: 0, handbrake: false };

describe('car physics', () => {
  it('accelerates forward (-Z) and approaches but never exceeds top speed', () => {
    const { s } = drive(gas, 4);
    expect(s.vz).toBeLessThan(-8);
    const top = drive(gas, 40).s;
    const speed = Math.hypot(top.vx, top.vz);
    expect(speed).toBeLessThanOrEqual(CAR.maxSpeed + 0.01);
    expect(speed).toBeGreaterThan(CAR.maxSpeed * 0.9);
  });

  it('brakes to a stop, then reverses', () => {
    const run = drive(gas, 5).s;
    const stopped = drive({ throttle: 0, brake: 1, steer: 0, handbrake: false }, 2.2, run);
    expect(stopped.info.vf).toBeLessThan(0.5);
    const rev = drive({ throttle: 0, brake: 1, steer: 0, handbrake: false }, 4, newCar(0, 0, 0));
    expect(rev.info.vf).toBeLessThan(-2);
    expect(rev.info.vf).toBeGreaterThanOrEqual(-CAR.maxReverse - 0.01);
  });

  it('steering right turns the heading clockwise (heading decreases), left increases it', () => {
    const a = drive({ ...gas, steer: 1 }, 2).s;
    expect(a.heading).toBeLessThan(-0.2);
    const b = drive({ ...gas, steer: -1 }, 2).s;
    expect(b.heading).toBeGreaterThan(0.2);
  });

  it('does not rotate in place when stationary', () => {
    const { s } = drive({ throttle: 0, brake: 0, steer: 1, handbrake: false }, 2);
    expect(s.heading).toBeCloseTo(0);
  });

  it('coasting never reverses the car', () => {
    const run = drive(gas, 3).s;
    const coast = drive({ throttle: 0, brake: 0, steer: 0, handbrake: false }, 30, run);
    expect(coast.info.vf).toBeGreaterThanOrEqual(0);
    expect(Math.hypot(coast.s.vx, coast.s.vz)).toBeLessThan(0.1);
  });

  it('handbrake keeps sideways slip while turning (drift)', () => {
    const run = drive(gas, 4).s;
    const grip = drive({ ...gas, steer: 1 }, 1, { ...run });
    const slide = drive({ ...gas, steer: 1, handbrake: true }, 1, { ...run });
    expect(slide.info.slip).toBeGreaterThan(grip.info.slip);
  });
});

describe('parking slots', () => {
  const road: Road = {
    id: 'r', osmId: 1, kind: 'primary', width: 12, footpath: 3, lanes: 2, oneway: false, bridge: false, layer: 0,
    points: [[0, 0, 0], [0, 0, -100]], drivable: true, verification: { status: 'unverified', confidence: 0 },
  };
  it('parks on the left edge of the direction of travel, facing it', () => {
    // road runs north (-Z); left of north is west (-X)
    const cum = cumulative(road.points);
    const p = pointAlong(road.points, cum, 10);
    expect(p.z).toBeCloseTo(-10);
    const slot = slotAt(road, cum, 10, 'left');
    expect(slot.x).toBeLessThan(-3);
    expect(Math.cos(slot.heading)).toBeCloseTo(1); // heading 0 = facing north
    const r = slotAt(road, cum, 10, 'right');
    expect(r.x).toBeGreaterThan(3);
    expect(Math.abs(Math.sin(r.heading))).toBeLessThan(1e-6); // facing south
    expect(Math.cos(r.heading)).toBeCloseTo(-1);
  });
});
