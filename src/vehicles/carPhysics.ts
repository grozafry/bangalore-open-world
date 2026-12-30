import { clamp } from '../player/math';

// Arcade car kinematics (no collisions, no ground): pure so it can be unit tested.
// Heading 0 = facing -Z, increasing = turning left. forward = (-sin h, -cos h), right = (cos h, -sin h).

/** Per vehicle type numbers. Same equations for every type; only these differ. */
export interface CarParams {
  maxSpeed: number; // m/s
  maxReverse: number;
  accel: number;
  reverseAccel: number;
  brakeDecel: number;
  handbrakeDecel: number;
  coastDecel: number;
  wheelBase: number;
  grip: number; // lateral velocity damping rate, 1/s
  slideGrip: number;
  gripAccel: number; // m/s^2 max lateral acceleration
  steer: number; // max wheel angle at standstill, rad
  steerRef: number; // speed (m/s) at which the wheel angle has halved-ish
  halfWidth: number;
  halfLength: number;
  mass: number; // kg
  lean: number; // 1 = two-wheeler: leans into turns instead of body roll
}

export const CAR: CarParams = {
  maxSpeed: 25, // m/s = 90 km/h
  maxReverse: 7,
  accel: 6.5,
  reverseAccel: 4.5,
  brakeDecel: 14,
  handbrakeDecel: 6,
  coastDecel: 1.3,
  wheelBase: 2.44,
  grip: 10,
  slideGrip: 1.4,
  gripAccel: 14,
  steer: 0.58,
  steerRef: 14,
  halfWidth: 0.85,
  halfLength: 1.9,
  mass: 1000,
  lean: 0,
};

const mk = (o: Partial<CarParams>): CarParams => ({ ...CAR, ...o });

/** Keyed by traffic model id. */
export const VEHICLE_PARAMS: Record<string, CarParams> = {
  hatch: CAR,
  sedan: mk({ mass: 1200, halfLength: 2.2, halfWidth: 0.86, accel: 6, wheelBase: 2.7 }),
  suv: mk({ mass: 1700, halfLength: 2.1, halfWidth: 0.91, accel: 5.5, grip: 9, gripAccel: 12.5, steer: 0.55, wheelBase: 2.6 }),
  van: mk({ mass: 2100, halfLength: 2.45, halfWidth: 0.95, accel: 4.5, maxSpeed: 22, grip: 8, gripAccel: 11, steer: 0.5, steerRef: 12, wheelBase: 3.1 }),
  truck: mk({ mass: 2400, halfLength: 1.9, halfWidth: 0.92, accel: 4, maxSpeed: 20, grip: 8, gripAccel: 11, steer: 0.55, steerRef: 12, wheelBase: 2.1 }),
  bus: mk({ mass: 9000, halfLength: 5.25, halfWidth: 1.25, accel: 2.6, maxSpeed: 19, brakeDecel: 8, handbrakeDecel: 4, coastDecel: 0.9, grip: 6, gripAccel: 5.5, steer: 0.36, steerRef: 8, wheelBase: 5.6 }),
  auto: mk({ mass: 450, halfLength: 1.4, halfWidth: 0.72, accel: 4.5, maxSpeed: 14, maxReverse: 4, brakeDecel: 9, grip: 8, slideGrip: 1.8, gripAccel: 11, steer: 0.75, steerRef: 11, wheelBase: 2.0 }),
  scooter: mk({ mass: 190, halfLength: 0.95, halfWidth: 0.3, accel: 5.2, maxSpeed: 20, maxReverse: 2.5, brakeDecel: 10, grip: 12, gripAccel: 14, steer: 0.7, steerRef: 12, wheelBase: 1.2, lean: 1 }),
  bike: mk({ mass: 230, halfLength: 1.05, halfWidth: 0.3, accel: 6.2, maxSpeed: 22, maxReverse: 2.5, brakeDecel: 11, grip: 12, gripAccel: 15, steer: 0.62, steerRef: 13, wheelBase: 1.35, lean: 1 }),
};

export interface CarState {
  x: number; z: number; y: number;
  heading: number;
  vx: number; vz: number;
  steerAngle: number; // rad, +right
  yawRate: number; // rad/s (heading rate)
}

export interface CarInput { throttle: number; brake: number; steer: number; handbrake: boolean }

export interface CarStepInfo {
  vf: number; // forward speed after step
  braking: boolean; // brake lights
  reversing: boolean;
  longAccel: number;
  slip: number; // lateral speed magnitude
}

export function newCar(x: number, z: number, heading: number, y = 0): CarState {
  return { x, y, z, heading, vx: 0, vz: 0, steerAngle: 0, yawRate: 0 };
}

export function maxSteerAngle(speed: number, p: CarParams = CAR): number {
  const r = Math.abs(speed) / p.steerRef;
  return p.steer / (1 + r * r) + 0.04;
}

/** Advance velocity, steering and heading. Does NOT move x/z (caller integrates with collisions). */
export function stepCar(s: CarState, inp: CarInput, dt: number, slopeAccel = 0, P: CarParams = CAR): CarStepInfo {
  let h = s.heading;
  let fx = -Math.sin(h), fz = -Math.cos(h);
  let rx = Math.cos(h), rz = -Math.sin(h);
  let vf = s.vx * fx + s.vz * fz;
    const vf0 = vf;

  const want = inp.throttle - inp.brake;
  let a = 0;
  let braking = false;
  let coasting = false;
  // How hard the wheel is turned (0..1 of the lock allowed at this speed): above walking pace, throttle is eased and the tyres
  // scrub a little speed, so holding gas through a corner tightens the line instead of spiralling it wide (arcade feel).
  const lock = Math.abs(s.steerAngle) / maxSteerAngle(vf, P);
  const corner = clamp(lock, 0, 1) * clamp((Math.abs(vf) - 4) / 6, 0, 1);
  if (want > 0.02) {
    if (vf < -0.5) { a = P.brakeDecel * want; braking = true; }
    else { const r = clamp(vf / P.maxSpeed, 0, 1); a = P.accel * want * (1 - r * r) * (1 - 0.6 * corner); }
  } else if (want < -0.02) {
    if (vf > 0.5) { a = -P.brakeDecel * -want; braking = true; }
    else { const r = clamp(-vf / P.maxReverse, 0, 1); a = -P.reverseAccel * -want * (1 - r * r); }
  } else coasting = true;
  if (inp.handbrake) { a -= Math.sign(vf) * P.handbrakeDecel; braking = true; }
  a += slopeAccel - Math.sign(vf) * 1.5 * corner;

  if (coasting || inp.handbrake) {
    // Friction can stop the car but never reverse it.
    const drag = (coasting ? P.coastDecel : 0) + 0.0008 * vf * vf;
    const dv = (-Math.sign(vf) * drag + a) * dt;
    vf = Math.abs(dv) > Math.abs(vf) && Math.sign(dv) !== Math.sign(vf) ? 0 : vf + dv;
  } else {
    vf += (a - Math.sign(vf) * 0.0008 * vf * vf) * dt;
  }
  vf = clamp(vf, -P.maxReverse, P.maxSpeed);

  // Steering: speed-sensitive angle, smoothed; bicycle-model yaw rate capped by grip.
  const target = clamp(inp.steer, -1, 1) * maxSteerAngle(vf, P);
  // Quick to turn in, quicker to centre (rad/s of wheel angle).
  const rate = Math.abs(target) < Math.abs(s.steerAngle) || target * s.steerAngle < 0 ? 9 : 6;
  const d = target - s.steerAngle;
  s.steerAngle += clamp(d, -rate * dt, rate * dt);
  const sliding = inp.handbrake && Math.abs(vf) > 3;
  let yaw = -(vf * Math.tan(s.steerAngle)) / P.wheelBase;
  const cap = (P.gripAccel * (sliding ? 0.7 : 1)) / Math.max(Math.abs(vf), 3);
  yaw = clamp(yaw, -cap, cap) * (sliding ? 1.5 : 1);
  s.yawRate = yaw;
  h += yaw * dt;
  s.heading = h;

  // Keep world velocity (inertia, plus this frame's pedal change along the old forward axis),
  // then let grip pull it toward the new heading.
  const wvx = s.vx + fx * (vf - vf0), wvz = s.vz + fz * (vf - vf0);
  fx = -Math.sin(h); fz = -Math.cos(h); rx = Math.cos(h); rz = -Math.sin(h);
  const nvf = wvx * fx + wvz * fz;
  let nvr = wvx * rx + wvz * rz;
  const grip = sliding ? P.slideGrip : P.grip;
  nvr *= Math.exp(-grip * dt);
  s.vx = fx * nvf + rx * nvr;
  s.vz = fz * nvf + rz * nvr;

  return { vf: nvf, braking, reversing: nvf < -0.3, longAccel: (vf - vf0) / Math.max(dt, 1e-4), slip: Math.abs(nvr) };
}
