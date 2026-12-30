// Bus behaviour for the traffic system: buses follow mapped BMTC routes where they can, pull in to the kerb at mapped
// stops and wait there with their doors open. Traffic calls this through a few hooks (see src/traffic/index.ts);
// the look of the bus stays with the traffic model 'bus'.
import type { Road } from '../core/types';
import type { BusRouteData, BusStopData } from './data';

/** Minimal view of the traffic network (src/traffic/net.ts) this needs. */
export interface BusNet {
  edgeCount: number;
  from: Int32Array; to: Int32Array; road: Int32Array;
  nx: Float32Array; ny: Float32Array; nz: Float32Array;
  len: Float32Array; dx: Float32Array; dz: Float32Array; lx: Float32Array; lz: Float32Array;
  width: Float32Array; oneway: Uint8Array; lanes: Uint8Array;
  cellEdges(x: number, z: number): number[] | undefined;
}
/** Minimal view of a traffic agent. */
export interface BusAgent { active: boolean; free: boolean; x: number; y: number; z: number; heading: number; pitch: number; v: number; hw: number; mdl: { id: string; halfLen: number; halfWid: number } }

export const BUS_MODEL = 'bus';
export const DWELL = 10;

/** Set by the transit system once its data is loaded (before traffic starts). */
export const transitBusData: { stops: BusStopData[]; routes: BusRouteData[] } = { stops: [], routes: [] };

interface Slot { edge: number; s: number; stop: number }
interface BusState { route: number; dest: number; dwell: number; served: number; stopping: number }

/** Destination boards: route number + destination, from the mapped route relations, plus a few common ones. */
export const shortDest = (s: string) => s.replace(/Kempegowda Bus Station/i, 'Kempegowda Bus Stn').replace(/Shivajinagara?( Bus Station)?/i, 'Shivajinagar').replace(/ Bus Station| Bus Stand/i, '')
    .replace(/Kempegowda International Airport Limited/i, 'KIA Airport').replace(/Sir M Visvesvaraya Terminal/i, 'SMVT Baiyappanahalli').replace(/Banashankri TTMC/i, 'Banashankari');

export function destinations(routes: BusRouteData[]): { ref: string; to: string }[] {
  const seen = new Set<string>();
  const out: { ref: string; to: string }[] = [];
  for (const r of routes) {
    if (!r.ref || !r.to) continue;
    const d = { ref: r.ref, to: shortDest(r.to) };
    const k = d.ref + d.to;
    if (!seen.has(k)) { seen.add(k); out.push(d); }
  }
  for (const d of [{ ref: '201', to: 'Domlur' }, { ref: '500D', to: 'ITPL' }, { ref: '333E', to: 'Shivajinagar' }, { ref: '335E', to: 'Kempegowda Bus Stn' }])
    if (!seen.has(d.ref + d.to)) { seen.add(d.ref + d.to); out.push(d); }
  return out;
}

export class BusService {
  private slots = new Map<number, Slot[]>();
  private state = new Map<BusAgent, BusState>();
  private routeRoads: Set<number>[] = [];
  private anyRoute = new Set<number>();
  private routeDest: number[] = [];
  readonly dests: { ref: string; to: string }[];
  private stopAt = new Map<number, number>(); // stop index -> slot edge (debug)

  constructor(private net: BusNet, roads: Road[], data = transitBusData) {
    this.dests = destinations(data.routes);
    const byOsm = new Map<number, number>();
    roads.forEach((r, i) => byOsm.set(r.osmId, i));
    for (const r of data.routes) {
      const set = new Set<number>();
      for (const w of r.ways) { const i = byOsm.get(w); if (i !== undefined) { set.add(i); this.anyRoute.add(i); } }
      this.routeRoads.push(set);
      this.routeDest.push(this.dests.findIndex((d) => d.ref === r.ref && r.to !== null && d.to === shortDest(r.to)));
    }
    data.stops.forEach((st, k) => this.snap(st, k));
  }

  /** Attach a stop to the nearest kerb-side lane: the edge whose left side (we drive on the left) it is on. */
  private snap(st: BusStopData, k: number) {
    const n = this.net;
    let best = -1, bestD = Infinity, bestT = 0;
    for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) {
      for (const e of n.cellEdges(st.x + gx * 64, st.z + gz * 64) ?? []) {
        if (n.width[e] < 6 || n.ny[n.from[e]] > 1 || n.ny[n.to[e]] > 1) continue;
        const f = n.from[e];
        const t = (st.x - n.nx[f]) * n.dx[e] + (st.z - n.nz[f]) * n.dz[e];
        if (t < -2 || t > n.len[e] + 2) continue;
        const px = n.nx[f] + n.dx[e] * t, pz = n.nz[f] + n.dz[e] * t;
        const lat = (st.x - px) * n.lx[e] + (st.z - pz) * n.lz[e];
        const d = Math.hypot(st.x - px, st.z - pz);
        if (lat <= 0 || d > n.width[e] / 2 + 10) continue;
        if (d < bestD) { bestD = d; best = e; bestT = t; }
      }
    }
    if (best < 0) return;
    const s = Math.max(1, Math.min(this.net.len[best] - 0.3, bestT));
    let l = this.slots.get(best);
    if (!l) this.slots.set(best, (l = []));
    l.push({ edge: best, s, stop: k });
    l.sort((a, b) => a.s - b.s);
    this.stopAt.set(k, best);
  }

  /** Number of stops attached to the road network. */
  get snappedStops(): number { return this.stopAt.size; }
  /** First stop slot (edge, s) for a stop index, for tests / debug. */
  slotOf(stop: number): { edge: number; s: number } | undefined {
    const e = this.stopAt.get(stop);
    const sl = e === undefined ? undefined : this.slots.get(e)?.find((q) => q.stop === stop);
    return sl && { edge: sl.edge, s: sl.s };
  }

  /** Model to spawn on edge e: more buses on bus-route roads. */
  pickModel(e: number, picked: number, models: { id: string; minRoad: number }[], r: number): number {
    const bi = models.findIndex((m) => m.id === BUS_MODEL);
    if (bi < 0 || this.net.width[e] < models[bi].minRoad) return picked;
    return this.anyRoute.has(this.net.road[e]) && r < 0.18 ? bi : picked;
  }

  /** A vehicle entered traffic on edge e: buses get a route through that road (if any) and a destination. */
  onSpawn(a: BusAgent, e: number, r: number) {
    if (a.mdl.id !== BUS_MODEL) { this.state.delete(a); return; }
    const on = this.routeRoads.map((s, i) => (s.has(this.net.road[e]) ? i : -1)).filter((i) => i >= 0);
    const route = on.length ? on[Math.floor(r * on.length)] : -1;
    const dest = route >= 0 && this.routeDest[route] >= 0 ? this.routeDest[route] : Math.floor(r * this.dests.length);
    this.state.set(a, { route, dest: Math.max(0, Math.min(this.dests.length - 1, dest)), dwell: 0, served: -1, stopping: -1 });
  }

  /** Turn choice weight multiplier for the next edge `o`: stay on the bus's route. */
  turnWeight(a: BusAgent, o: number): number {
    const st = this.state.get(a);
    if (!st) return 1;
    const road = this.net.road[o];
    if (st.route >= 0) return this.routeRoads[st.route].has(road) ? 8 : 1;
    return this.anyRoute.has(road) ? 3 : 1;
  }

  /**
   * Per frame for a bus on edge `e` at distance `s` (next edge `next`): `gap` to the stop line (treat as a stopped
   * leader), `lat` kerb-side lane offset while pulling in, `hold` = standing at the stop with the doors open.
   */
  control(a: BusAgent, e: number, s: number, next: number, v: number, dt: number): { gap: number; lat?: number; hold: boolean } {
    const st = this.state.get(a);
    if (!st) return { gap: Infinity, hold: false };
    if (st.dwell > 0) {
      st.dwell -= dt;
      if (st.dwell <= 0) { st.served = st.stopping; st.stopping = -1; }
      return { gap: Infinity, hold: st.dwell > 0, lat: this.kerb(e, a.hw) };
    }
    let d = Infinity;
    for (const sl of this.slots.get(e) ?? []) if (sl.stop !== st.served && sl.s > s - 1.5) { d = sl.s - s; st.stopping = sl.stop; break; }
    if (d === Infinity && next >= 0) {
      const rest = this.net.len[e] - s;
      for (const sl of this.slots.get(next) ?? []) if (sl.stop !== st.served && rest + sl.s < 60) { d = rest + sl.s; st.stopping = sl.stop; break; }
    }
    if (d === Infinity || d > 70) return { gap: Infinity, hold: false };
    if (d < 1.2 && v < 0.8) { st.dwell = DWELL; return { gap: Infinity, hold: true, lat: this.kerb(e, a.hw) }; }
    // IDM keeps a 2 m jam gap to a leader: add it back so the bus halts right at the stop
    return { gap: Math.max(0, d) + 2, hold: false, lat: d < 45 ? this.kerb(e, a.hw) : undefined };
  }

  /** Lane offset (+ = left of travel) that puts the bus beside the kerb on edge e. */
  kerb(e: number, hw: number): number {
    const half = this.net.width[e] / 2;
    return Math.max(hw + 0.1, half - 0.55 - hw);
  }

  /** Buses in traffic right now with what their boards show and whether their doors are open. */
  fleet(): { a: BusAgent; dest: number; doorsOpen: boolean }[] {
    const out: { a: BusAgent; dest: number; doorsOpen: boolean }[] = [];
    for (const [a, st] of this.state) {
      if (!a.active || a.mdl.id !== BUS_MODEL) { if (!a.active) this.state.delete(a); continue; }
      out.push({ a, dest: st.dest, doorsOpen: st.dwell > 0 });
    }
    return out;
  }
}

/** The live service, published by traffic so the transit system can draw destination boards / door state. */
export const busFleetRef: { service?: BusService } = {};
