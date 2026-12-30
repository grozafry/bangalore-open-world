// Ray tests for bullets: a person is a capsule (feet-to-head segment, radius), a vehicle a vertical capsule.
// Pure maths, unit tested.

export interface Ray { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }

/** A capsule: segment from a to b and radius r. `id` and `kind` are the caller's. */
export interface Capsule { id: number; kind: number; ax: number; ay: number; az: number; bx: number; by: number; bz: number; r: number }

/**
 * Distance along the ray (direction unit length) to the first point inside the capsule, or -1 if missed within maxT.
 * Closest-approach between the ray and the segment, then back off along the ray to the surface.
 */
export function rayCapsule(ray: Ray, c: Capsule, maxT: number): number {
  const ux = c.bx - c.ax, uy = c.by - c.ay, uz = c.bz - c.az;
  const wx = ray.ox - c.ax, wy = ray.oy - c.ay, wz = ray.oz - c.az;
  const a = ray.dx * ray.dx + ray.dy * ray.dy + ray.dz * ray.dz; // 1
  const b = ray.dx * ux + ray.dy * uy + ray.dz * uz;
  const cc = ux * ux + uy * uy + uz * uz;
  const d = ray.dx * wx + ray.dy * wy + ray.dz * wz;
  const e = ux * wx + uy * wy + uz * wz;
  const den = a * cc - b * b;
  let s: number, t: number;
  if (den < 1e-9) { s = 0; t = cc > 0 ? e / cc : 0; }
  else { s = (b * e - cc * d) / den; t = (a * e - b * d) / den; }
  t = Math.max(0, Math.min(1, t));
  // with the segment point fixed, best s along the ray
  const px = c.ax + ux * t, py = c.ay + uy * t, pz = c.az + uz * t;
  s = (px - ray.ox) * ray.dx + (py - ray.oy) * ray.dy + (pz - ray.oz) * ray.dz;
  if (s < 0) s = 0;
  const qx = ray.ox + ray.dx * s - px, qy = ray.oy + ray.dy * s - py, qz = ray.oz + ray.dz * s - pz;
  const d2 = qx * qx + qy * qy + qz * qz;
  if (d2 > c.r * c.r) return -1;
  const hit = s - Math.sqrt(c.r * c.r - d2);
  if (hit > maxT) return -1;
  return Math.max(0, hit);
}

/** The capsule the ray meets first (within maxT), or -1. `outT[0]` receives the distance. */
export function nearestHit(ray: Ray, caps: readonly Capsule[], n: number, maxT: number, outT: number[]): number {
  let best = -1, bt = maxT;
  for (let i = 0; i < n; i++) {
    const t = rayCapsule(ray, caps[i], bt);
    if (t >= 0 && t <= bt) { bt = t; best = i; }
  }
  outT[0] = bt;
  return best;
}

/** Distance along the ray to a vertical cylinder (centre x,z, radius r, from y0 to y1), or -1. */
export function rayCylinder(ray: Ray, x: number, z: number, r: number, y0: number, y1: number, maxT: number): number {
  const ox = ray.ox - x, oz = ray.oz - z;
  const a = ray.dx * ray.dx + ray.dz * ray.dz;
  if (a < 1e-9) return -1;
  const b = ox * ray.dx + oz * ray.dz, c = ox * ox + oz * oz - r * r;
  const disc = b * b - a * c;
  if (disc < 0) return -1;
  const sq = Math.sqrt(disc);
  for (const t of [(-b - sq) / a, (-b + sq) / a]) {
    if (t < 0 || t > maxT) continue;
    const y = ray.oy + ray.dy * t;
    if (y >= y0 && y <= y1) return t;
  }
  return -1;
}
