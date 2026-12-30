import { describe, expect, it } from 'vitest';
import { VEHICLE_PARAMS, newCar, stepCar, type CarParams } from './carPhysics';

/** Full right lock at a held speed until the heading has turned 90°: forward (-Z) and sideways (+X) distance, and seconds taken. */
function rightTurn(p: CarParams, kmh: number, handbrake = false) {
  const v = kmh / 3.6, dt = 1 / 60;
  const s = newCar(0, 0, 0);
  s.vz = -v;
  let t = 0, fwd = 0, side = 0;
  while (s.heading > -Math.PI / 2 && t < 10) {
    const vf = -Math.sin(s.heading) * s.vx - Math.cos(s.heading) * s.vz;
    stepCar(s, { throttle: vf < v ? 1 : 0, brake: 0, steer: 1, handbrake }, dt, 0, p);
    s.x += s.vx * dt; s.z += s.vz * dt; t += dt;
    fwd = Math.max(fwd, -s.z); side = Math.max(side, s.x);
  }
  return { fwd, side, t, done: s.heading <= -Math.PI / 2 };
}

describe('steering', () => {
  it('a car at 20 km/h on full right lock turns 90° within 10 m forward and 10 m sideways', () => {
    for (const id of ['hatch', 'sedan', 'suv']) {
      const r = rightTurn(VEHICLE_PARAMS[id], 20);
      expect(r.done).toBe(true);
      expect(r.fwd).toBeLessThan(6); // was 5.5-6.1 m
      expect(r.side).toBeLessThan(5);
    }
  });
  it('auto and two-wheelers turn tighter than a car', () => {
    const auto = rightTurn(VEHICLE_PARAMS.auto, 20), sc = rightTurn(VEHICLE_PARAMS.scooter, 20), bike = rightTurn(VEHICLE_PARAMS.bike, 20);
    expect(auto.fwd).toBeLessThan(4.2); expect(auto.side).toBeLessThan(3);
    for (const r of [sc, bike]) { expect(r.fwd).toBeLessThan(3.2); expect(r.side).toBeLessThan(2.5); }
  });
  it('no understeer wall at 30-40 km/h: a car still makes a junction-sized turn', () => {
    expect(rightTurn(VEHICLE_PARAMS.hatch, 30).fwd).toBeLessThan(7); // was 8.0 m
    const r = rightTurn(VEHICLE_PARAMS.hatch, 40); // was 13.6 x 11.7 m
    expect(r.fwd).toBeLessThan(10.5); expect(r.side).toBeLessThan(8);
    expect(rightTurn(VEHICLE_PARAMS.auto, 40).fwd).toBeLessThan(11.5); // was 18.2 m
  });
  it('turns the same both ways, and the handbrake still swings the tail at speed', () => {
    const p = VEHICLE_PARAMS.hatch;
    const right = rightTurn(p, 40), hb = rightTurn(p, 40, true);
    expect(hb.done).toBe(true);
    expect(hb.t).toBeLessThan(right.t * 1.2);
    const s = newCar(0, 0, 0); s.vz = -30 / 3.6;
    for (let i = 0; i < 60; i++) stepCar(s, { throttle: 1, brake: 0, steer: -1, handbrake: false }, 1 / 60, 0, p);
    const r2 = newCar(0, 0, 0); r2.vz = -30 / 3.6;
    for (let i = 0; i < 60; i++) stepCar(r2, { throttle: 1, brake: 0, steer: 1, handbrake: false }, 1 / 60, 0, p);
    expect(s.heading).toBeCloseTo(-r2.heading, 5);
  });
});
