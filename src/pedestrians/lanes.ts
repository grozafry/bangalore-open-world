/** Footpath lanes: offset polylines along roads, with arc-length sampling. Pure (unit-tested). */
export interface Lane {
  road: number;
  side: number; // +1 left of point order, -1 right, 0 centre line
  x: Float32Array;
  z: Float32Array;
  cum: Float32Array;
  total: number;
  /** Unit normal pointing away from the road (towards buildings) for each vertex; 0,0 for footways. */
  ox: Float32Array;
  oz: Float32Array;
}

export function buildLane(points: [number, number, number][], offset: number, side: number, road: number): Lane {
  const n = points.length;
  const x = new Float32Array(n), z = new Float32Array(n), ox = new Float32Array(n), oz = new Float32Array(n), cum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)];
    let tx = b[0] - a[0], tz = b[2] - a[2];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    // left of travel = (tz, -tx)
    const lx = tz, lz = -tx;
    let k = 1;
    if (i > 0 && i < n - 1) {
      const p = points[i - 1], q = points[i + 1];
      const ux = points[i][0] - p[0], uz = points[i][2] - p[2], vx = q[0] - points[i][0], vz = q[2] - points[i][2];
      const ul = Math.hypot(ux, uz) || 1, vl = Math.hypot(vx, vz) || 1;
      const c = (ux * vx + uz * vz) / (ul * vl);
      k = 1 / Math.max(0.6, Math.sqrt((1 + c) / 2));
    }
    x[i] = points[i][0] + lx * offset * side * k;
    z[i] = points[i][2] + lz * offset * side * k;
    ox[i] = side === 0 ? 0 : lx * side;
    oz[i] = side === 0 ? 0 : lz * side;
    if (i > 0) cum[i] = cum[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
  }
  return { road, side, x, z, cum, total: cum[n - 1], ox, oz };
}

/** Writes position and unit tangent (in direction of increasing s) of the lane at arc length s into out. */
export function sampleLane(l: Lane, s: number, out: { x: number; z: number; tx: number; tz: number; ox: number; oz: number }, hint = 0): number {
  const n = l.x.length;
  s = Math.max(0, Math.min(l.total, s));
  let i = Math.max(0, Math.min(n - 2, hint));
  while (i > 0 && l.cum[i] > s) i--;
  while (i < n - 2 && l.cum[i + 1] < s) i++;
  const seg = l.cum[i + 1] - l.cum[i] || 1e-6;
  const t = (s - l.cum[i]) / seg;
  out.x = l.x[i] + (l.x[i + 1] - l.x[i]) * t;
  out.z = l.z[i] + (l.z[i + 1] - l.z[i]) * t;
  const dx = l.x[i + 1] - l.x[i], dz = l.z[i + 1] - l.z[i];
  const dl = Math.hypot(dx, dz) || 1;
  out.tx = dx / dl; out.tz = dz / dl;
  out.ox = l.ox[i]; out.oz = l.oz[i];
  return i;
}

/** Index of the vertex nearest to (x,z) and its distance. */
/** Nearest point on the lane to (x,z): arc length s, distance d and the segment's first vertex i. */
export function nearestPoint(l: Lane, x: number, z: number): { s: number; d: number; i: number } {
  let bs = 0, bd = Infinity, bi = 0;
  for (let i = 0; i + 1 < l.x.length; i++) {
    const ax = l.x[i], az = l.z[i], dx = l.x[i + 1] - ax, dz = l.z[i + 1] - az;
    const L2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2));
    const d = Math.hypot(x - ax - t * dx, z - az - t * dz);
    if (d < bd) { bd = d; bi = i; bs = l.cum[i] + t * (l.cum[i + 1] - l.cum[i]); }
  }
  return { s: bs, d: bd, i: bi };
}

export function nearestVertex(l: Lane, x: number, z: number): { i: number; d: number } {
  let best = 0, bd = Infinity;
  for (let i = 0; i < l.x.length; i++) {
    const d = Math.hypot(l.x[i] - x, l.z[i] - z);
    if (d < bd) { bd = d; best = i; }
  }
  return { i: best, d: bd };
}
