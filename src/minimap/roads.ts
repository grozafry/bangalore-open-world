import type { RoadGraph } from '../core/types';

// Shortest drivable paths on the road graph (A*), used by the corner map to draw a route to a destination.

export interface RoutePoint { x: number; y: number; z: number }

const dist = (p: RoutePoint, x: number, z: number) => Math.hypot(p.x - x, p.z - z);

/** Drop leading points already reached (within `near`) or passed (we are nearer the next point than they are). */
export function trimPassed(path: RoutePoint[], x: number, z: number, near = 6) {
  while (path.length > 1 && (dist(path[0], x, z) < near || dist(path[1], x, z) < dist(path[1], path[0].x, path[0].z))) path.shift();
  return path;
}

export class Roads {
  private adj: { to: number; len: number }[][] = [];

  constructor(private g: RoadGraph) {
    const n = g.nodes.length;
    for (let i = 0; i < n; i++) this.adj.push([]);
    const seen = new Set<number>();
    for (const [f, t] of g.edges) {
      const k = f < t ? f * n + t : t * n + f;
      if (seen.has(k)) continue;
      seen.add(k);
      const a = g.nodes[f], b = g.nodes[t];
      const len = Math.hypot(a[0] - b[0], a[2] - b[2]);
      this.adj[f].push({ to: t, len });
      this.adj[t].push({ to: f, len });
    }
  }

  nearest(x: number, z: number): number {
    let best = -1, bd = Infinity;
    const ns = this.g.nodes;
    for (let i = 0; i < ns.length; i++) {
      if (!this.adj[i].length) continue;
      const d = (ns[i][0] - x) ** 2 + (ns[i][2] - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  point(i: number): RoutePoint { const p = this.g.nodes[i]; return { x: p[0], y: p[1], z: p[2] }; }

  /**
   * A* from node a to node b. `cost(i)` adds a penalty for passing node i (e.g. near a rival); undefined if unreachable
   * within `maxNodes` expansions.
   */
  path(a: number, b: number, cost?: (i: number) => number, maxNodes = 20000): number[] | undefined {
    const ns = this.g.nodes;
    const h = (i: number) => Math.hypot(ns[i][0] - ns[b][0], ns[i][2] - ns[b][2]);
    const gS = new Map<number, number>([[a, 0]]);
    const from = new Map<number, number>();
    const open: [number, number][] = [[h(a), a]];
    const closed = new Set<number>();
    while (open.length && closed.size < maxNodes) {
      // small open sets: a sorted insert is fast enough for story routes (a few hundred nodes)
      const [, cur] = open.shift()!;
      if (cur === b) {
        const out = [b];
        let c = b;
        while (from.has(c)) { c = from.get(c)!; out.push(c); }
        return out.reverse();
      }
      if (closed.has(cur)) continue;
      closed.add(cur);
      const gc = gS.get(cur)!;
      for (const e of this.adj[cur]) {
        if (closed.has(e.to)) continue;
        const ng = gc + e.len + (cost ? cost(e.to) : 0);
        if (ng < (gS.get(e.to) ?? Infinity)) {
          gS.set(e.to, ng);
          from.set(e.to, cur);
          const f = ng + h(e.to);
          let lo = 0, hi = open.length;
          while (lo < hi) { const mid = (lo + hi) >> 1; if (open[mid][0] < f) lo = mid + 1; else hi = mid; }
          open.splice(lo, 0, [f, e.to]);
        }
      }
    }
    return undefined;
  }

  /** Path as points, thinned so consecutive points are at least `step` metres apart; corners and the last point are always kept. */
  route(x0: number, z0: number, x1: number, z1: number, step = 0, cost?: (i: number) => number): RoutePoint[] | undefined {
    const ids = this.path(this.nearest(x0, z0), this.nearest(x1, z1), cost);
    if (!ids) return undefined;
    const pts = ids.map((i) => this.point(i));
    if (step <= 0) return pts;
    const out: RoutePoint[] = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const l = out[out.length - 1];
      const n = pts[i + 1];
      const corner = !!n && Math.abs(Math.atan2(Math.sin(Math.atan2(n.z - pts[i].z, n.x - pts[i].x) - Math.atan2(pts[i].z - l.z, pts[i].x - l.x)), Math.cos(Math.atan2(n.z - pts[i].z, n.x - pts[i].x) - Math.atan2(pts[i].z - l.z, pts[i].x - l.x)))) > 0.5;
      if (!n || corner || Math.hypot(pts[i].x - l.x, pts[i].z - l.z) >= step) out.push(pts[i]);
    }
    return out;
  }
}
