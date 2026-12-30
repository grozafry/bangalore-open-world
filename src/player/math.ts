// Pure helpers (no three, no DOM) so they can be unit tested.
// Heading convention: 0 = facing -Z, increasing = turning left. forward = (-sin h, -cos h).

export const TAU = Math.PI * 2;

export function clamp(v: number, lo: number, hi: number) { return v < lo ? lo : v > hi ? hi : v; }
export function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
export function smoothstep(a: number, b: number, v: number) { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

/** Shortest signed angle from a to b, in (-PI, PI]. */
export function angleDiff(a: number, b: number): number {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d <= -Math.PI) d += TAU;
  return d;
}

/** Move cur toward target by at most maxDelta. */
export function approach(cur: number, target: number, maxDelta: number): number {
  return Math.abs(target - cur) <= maxDelta ? target : cur + Math.sign(target - cur) * maxDelta;
}

/** Frame-rate independent exponential smoothing. */
export function damp(cur: number, target: number, rate: number, dt: number): number {
  return target + (cur - target) * Math.exp(-rate * dt);
}

export function dampAngle(cur: number, target: number, rate: number, dt: number): number {
  return cur + angleDiff(cur, target) * (1 - Math.exp(-rate * dt));
}

export const FOOT = { walk: 1.5, run: 4.5, sprint: 7, accel: 26, sprintAccel: 11, decel: 34, radius: 0.35, jumpSpeed: 7, gravity: 22 };

/** Pick the target ground speed from input. */
export function footTargetSpeed(mag: number, sprint: boolean, walk: boolean): number {
  const base = walk ? FOOT.walk : sprint ? FOOT.sprint : FOOT.run;
  return base * Math.min(1, mag);
}

/** Accelerate a horizontal velocity toward a desired velocity with separate accel / decel limits. */
export function accelerateVelocity(vx: number, vz: number, tx: number, tz: number, dt: number): [number, number] {
  const dx = tx - vx, dz = tz - vz;
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-6) return [tx, tz];
  const tSpeed = Math.hypot(tx, tz);
  const speed = Math.hypot(vx, vz);
  let rate: number;
  if (tSpeed < speed - 0.05) rate = FOOT.decel;
  else rate = speed > FOOT.run + 0.3 ? FOOT.sprintAccel : FOOT.accel;
  const step = Math.min(dist, rate * dt);
  return [vx + (dx / dist) * step, vz + (dz / dist) * step];
}

/** Camera-relative move vector (x right, y forward) -> world direction, given camera yaw. */
export function cameraRelative(mx: number, my: number, camYaw: number): [number, number] {
  const fx = -Math.sin(camYaw), fz = -Math.cos(camYaw);
  const rx = Math.cos(camYaw), rz = -Math.sin(camYaw);
  return [fx * my + rx * mx, fz * my + rz * mx];
}

export function headingOf(dx: number, dz: number): number { return Math.atan2(-dx, -dz); }

/**
 * Auto-recentre helper: how far and how strongly the camera should swing toward the travel heading.
 * Moving away from the camera => full strength; sideways => reduced; toward the camera => none (avoids spinning).
 */
export function cameraRelativeYawToward(camYaw: number, moveHeading: number): { diff: number; weight: number } {
  const diff = angleDiff(camYaw, moveHeading);
  const weight = clamp(1 - Math.abs(diff) / (Math.PI * 0.62), 0, 1);
  return { diff, weight };
}
