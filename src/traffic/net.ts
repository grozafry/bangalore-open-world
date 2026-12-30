import type { Road, RoadGraph } from '../core/types';
import { roadRank } from './logic';

/** Flattened, typed-array view of the drivable graph for fast agent updates. */
export class Net {
  readonly nodeCount: number;
  readonly edgeCount: number;
  nx: Float32Array; ny: Float32Array; nz: Float32Array;
  from: Int32Array; to: Int32Array; road: Int32Array;
  lanes: Uint8Array;
  speed: Float32Array; // m/s
  len: Float32Array;
  dx: Float32Array; dz: Float32Array; // unit forward
  lx: Float32Array; lz: Float32Array; // unit left (left of travel)
  width: Float32Array;
  oneway: Uint8Array;
  rank: Uint8Array;
  reverse: Int32Array;
  outStart: Int32Array; outList: Int32Array;
  junction: Uint8Array;
  /** Largest half carriageway width at a node, and the best from a road different to the largest one. */
  half1: Float32Array; road1: Int32Array; half2: Float32Array;
  roads: Road[];
  private cells = new Map<number, number[]>();
  static CELL = 64;

  constructor(graph: RoadGraph, roads: Road[]) {
    this.roads = roads;
    const N = graph.nodes.length, E = graph.edges.length;
    this.nodeCount = N; this.edgeCount = E;
    this.nx = new Float32Array(N); this.ny = new Float32Array(N); this.nz = new Float32Array(N);
    for (let i = 0; i < N; i++) { this.nx[i] = graph.nodes[i][0]; this.ny[i] = graph.nodes[i][1]; this.nz[i] = graph.nodes[i][2]; }
    this.from = new Int32Array(E); this.to = new Int32Array(E); this.road = new Int32Array(E);
    this.lanes = new Uint8Array(E); this.speed = new Float32Array(E); this.len = new Float32Array(E);
    this.dx = new Float32Array(E); this.dz = new Float32Array(E); this.lx = new Float32Array(E); this.lz = new Float32Array(E);
    this.width = new Float32Array(E); this.oneway = new Uint8Array(E); this.rank = new Uint8Array(E);
    this.reverse = new Int32Array(E).fill(-1);
    const outCount = new Int32Array(N + 1);
    const pair = new Map<number, number>();
    for (let i = 0; i < E; i++) {
      const [f, t, r, ln, kmh] = graph.edges[i];
      this.from[i] = f; this.to[i] = t; this.road[i] = r; this.lanes[i] = ln; this.speed[i] = kmh / 3.6;
      const ddx = this.nx[t] - this.nx[f], ddz = this.nz[t] - this.nz[f];
      const l = Math.hypot(ddx, ddz) || 0.01;
      this.len[i] = l; this.dx[i] = ddx / l; this.dz[i] = ddz / l;
      this.lx[i] = this.dz[i]; this.lz[i] = -this.dx[i];
      const rd = roads[r];
      this.width[i] = rd?.width ?? 6; this.oneway[i] = rd?.oneway ? 1 : 0; this.rank[i] = roadRank(rd?.kind ?? 'service');
      outCount[f + 1]++;
      pair.set(f * N + t, i);
    }
    for (let i = 0; i < E; i++) { const rv = pair.get(this.to[i] * N + this.from[i]); if (rv !== undefined) this.reverse[i] = rv; }
    this.outStart = new Int32Array(N + 1);
    for (let i = 0; i < N; i++) this.outStart[i + 1] = this.outStart[i] + outCount[i + 1];
    this.outList = new Int32Array(E);
    const fill = this.outStart.slice(0, N);
    for (let i = 0; i < E; i++) this.outList[fill[this.from[i]]++] = i;
    // junction = node touching >= 3 distinct neighbour nodes
    this.junction = new Uint8Array(N);
    const nb: Set<number>[] = [];
    for (let i = 0; i < E; i++) {
      (nb[this.from[i]] ??= new Set()).add(this.to[i]);
      (nb[this.to[i]] ??= new Set()).add(this.from[i]);
    }
    for (let i = 0; i < N; i++) if ((nb[i]?.size ?? 0) >= 3) this.junction[i] = 1;
    this.half1 = new Float32Array(N); this.half2 = new Float32Array(N); this.road1 = new Int32Array(N).fill(-1);
    for (let i = 0; i < E; i++) {
      const h = Math.min(this.width[i] / 2, 9);
      for (const n of [this.from[i], this.to[i]]) {
        if (h > this.half1[n]) {
          if (this.road[i] !== this.road1[n]) this.half2[n] = this.half1[n];
          this.half1[n] = h; this.road1[n] = this.road[i];
        } else if (this.road[i] !== this.road1[n] && h > this.half2[n]) this.half2[n] = h;
      }
    }
    // spatial index by edge midpoint
    for (let i = 0; i < E; i++) {
      const mx = (this.nx[this.from[i]] + this.nx[this.to[i]]) / 2, mz = (this.nz[this.from[i]] + this.nz[this.to[i]]) / 2;
      const k = this.key(mx, mz);
      let a = this.cells.get(k);
      if (!a) this.cells.set(k, (a = []));
      a.push(i);
    }
  }

  private key(x: number, z: number) {
    return (Math.floor(x / Net.CELL) + 2000) * 4096 + (Math.floor(z / Net.CELL) + 2000);
  }

  cellEdges(x: number, z: number): number[] | undefined {
    return this.cells.get(this.key(x, z));
  }

  /** Half-width of the widest OTHER road crossing this node, as seen from an agent on `road`. */
  crossHalf(node: number, road: number): number {
    return this.road1[node] !== road ? this.half1[node] : this.half2[node];
  }

  outCount(node: number) { return this.outStart[node + 1] - this.outStart[node]; }
}
