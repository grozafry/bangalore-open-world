import type { GameContext } from '../core/context';
import type { Road } from '../core/types';
import { hash01 } from './logic';
import type { VehicleModel } from './models';
import type { VehicleRenderer } from './render';

interface Seg { road: number; i: number }

const KEEP_R = 175;
/** Parked two-wheelers are drawn up to this distance (they are small and park in long rows). */
const TWO_R = 90;
const DENSE = /100 Feet|12th Main|80 Feet|Indiranagar Double|Church Street|CMH|Chinmaya/i;

/** Static parked scooters / cars, generated deterministically per map cell from road geometry. */
export class ParkedManager {
  private segs = new Map<string, Seg[]>();
  private cache = new Map<string, Float32Array>(); // rows of [model, x, y, z, heading]
  /** Auto stands: rows [model, x, y, z, heading, mode] per cell; mode 0 = driver sitting in it (drawn with the driver), 1 = driver leaning beside it (a pedestrian is spawned for him). */
  private stands = new Map<string, Float32Array>();
  /** Model indexes per vehicle type. */
  private byType: Record<string, number[]> = {};
  /** What to draw: rows [model, x, y, z, heading, driver, colour r, g, b] of the active cells. */
  private draw = new Float32Array(0);
  private activeKey = '';
  private dirty = false;
  /** Instances the player took ('cell:row'); stay hidden when the cell is rebuilt. */
  private taken = new Set<string>();
  private cs: number;

  constructor(private ctx: GameContext, private models: VehicleModel[]) {
    this.cs = ctx.manifest.cellSize;
    models.forEach((m, i) => (this.byType[m.id] ??= []).push(i));
    ctx.roads.forEach((r, ri) => this.indexRoad(r, ri));
  }

  /** A model of the given type for this spot (fixed per spot). */
  private pick(type: string, x: number, z: number): number | undefined {
    const l = this.byType[type];
    return l?.[Math.floor(hash01(x * 3.1, z * 5.3) * l.length)];
  }

  private indexRoad(r: Road, ri: number) {
    if (!r.drivable || r.bridge || r.layer > 0 || r.kind === 'footway' || r.kind === 'steps' || r.kind === 'path' || r.kind === 'pedestrian') return;
    for (let i = 0; i + 1 < r.points.length; i++) {
      const a = r.points[i], b = r.points[i + 1];
      if (a[1] > 0.4 || b[1] > 0.4) continue;
      const k = this.cellKey((a[0] + b[0]) / 2, (a[2] + b[2]) / 2);
      let l = this.segs.get(k);
      if (!l) this.segs.set(k, (l = []));
      l.push({ road: ri, i });
    }
  }

  private cellKey(x: number, z: number) {
    return Math.floor(x / this.cs) + '_' + Math.floor(z / this.cs);
  }

  private generate(cx: number, cz: number): Float32Array {
    const out: number[] = [];
    const standOut: number[] = [];
    const list = this.segs.get(cx + '_' + cz) ?? [];
    const col = this.ctx.collision;
    const place = (m: string, x: number, z: number, h: number) => {
      const mi = this.pick(m, x, z);
      if (mi === undefined || col.resolveCircle(x, z, m === 'scooter' || m === 'bike' ? 0.45 : 1.0, 0, 1.2).hit) return;
      out.push(mi, x, 0, z, h);
    };
    for (const sg of list) {
      const r = this.ctx.roads[sg.road];
      const a = r.points[sg.i], b = r.points[sg.i + 1];
      const L = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (L < 16) continue;
      const fx = (b[0] - a[0]) / L, fz = (b[2] - a[2]) / L;
      const hRoad = Math.atan2(-fx, -fz);
      const main = r.kind === 'primary' || r.kind === 'secondary' || r.kind === 'tertiary';
      const dense = !!r.name && DENSE.test(r.name);
      const pS = dense ? 0.85 : main ? 0.5 : r.kind === 'service' ? 0.12 : 0.22;
      const pC = r.width < 6 ? 0 : dense ? 0.55 : main ? 0.4 : 0.16;
      const halfW = r.width / 2;
      for (const side of [1, -1]) {
        const seed = r.osmId * 7 + sg.i * 3 + (side > 0 ? 1 : 2);
        const lx = fz * side, lz = -fx * side; // outward normal on this side
        const hasPath = r.footpath >= 1.2;
        // scooter row
        if (hash01(seed, 1) < pS) {
          const n = dense ? 4 + Math.floor(hash01(seed, 2) * 10) : 2 + Math.floor(hash01(seed, 2) * 5);
          const angled = hasPath;
          const sp = angled ? 0.62 : 0.85;
          const room = L - 16;
          const t0 = 8 + hash01(seed, 3) * Math.max(0, room - n * sp);
          const ang = angled ? (side > 0 ? 1 : -1) * (Math.PI / 2 - 0.55 - hash01(seed, 4) * 0.3) : 0.04;
          const off = angled ? halfW + 0.75 : halfW - 0.4;
          for (let k = 0; k < n; k++) {
            const t = t0 + k * sp;
            if (t > L - 8) break;
            const j = (hash01(seed, 10 + k) - 0.5) * 0.12;
            const x = a[0] + fx * t + lx * (off + j), z = a[2] + fz * t + lz * (off + j);
            const model = hash01(seed, 30 + k) < 0.65 ? 'scooter' : 'bike';
            place(model, x, z, hRoad + ang + (hash01(seed, 50 + k) - 0.5) * 0.25 + (angled && hash01(seed, 70) < 0.3 ? Math.PI : 0));
          }
        }
        // auto stand: 2-4 autos in a row at the kerb of a main road, drivers sitting in them or leaning beside
        if (main && L > 34 && hasPath && hash01(seed, 200) < 0.14 && this.byType['auto']) {
          const n = 2 + Math.floor(hash01(seed, 201) * 3);
          const t0 = 10 + hash01(seed, 202) * Math.max(0, L - 20 - n * 3.2);
          for (let k = 0; k < n; k++) {
            const t = t0 + k * 3.2;
            if (t > L - 8) break;
            const x = a[0] + fx * t + lx * (halfW + 0.5), z = a[2] + fz * t + lz * (halfW + 0.5);
            if (col.resolveCircle(x, z, 1.0, 0, 1.2).hit) continue;
            standOut.push(this.pick('auto', x, z)!, x, 0, z, hRoad + (side > 0 ? 0 : Math.PI), hash01(seed, 210 + k) < 0.55 ? 0 : 1);
          }
        }
        // cars
        if (pC > 0 && hasPath && hash01(seed, 5) < pC && L > 22) {
          const n = 1 + Math.floor(hash01(seed, 6) * Math.min(3, (L - 16) / 6.5));
          const t0 = 9 + hash01(seed, 7) * Math.max(0, L - 18 - n * 6.2);
          for (let k = 0; k < n; k++) {
            const t = t0 + k * 6.2;
            if (t > L - 9) break;
            const pick = hash01(seed, 80 + k);
            const model = pick < 0.4 ? 'hatch' : pick < 0.62 ? 'sedan' : pick < 0.82 ? 'suv' : pick < 0.94 ? 'auto' : 'truck';
            const off = halfW + (model === 'auto' ? 0.4 : 0.5);
            place(model, a[0] + fx * t + lx * off, a[2] + fz * t + lz * off, hRoad + (side > 0 ? 0 : Math.PI) + (hash01(seed, 90 + k) - 0.5) * 0.06);
          }
        }
      }
    }
    this.stands.set(cx + '_' + cz, new Float32Array(standOut));
    return new Float32Array(out);
  }

  update() {
    const p = this.ctx.player.position;
    const cs = this.cs;
    const r = Math.ceil((KEEP_R + cs * 0.7) / cs);
    const pcx = Math.floor(p.x / cs), pcz = Math.floor(p.z / cs);
    const keys: string[] = [];
    let generated = false;
    for (let dx = -r; dx <= r; dx++)
      for (let dz = -r; dz <= r; dz++) {
        const cx = pcx + dx, cz = pcz + dz;
        // nearest point of the cell to the player must be inside KEEP_R
        const nx = Math.max(cx * cs, Math.min(p.x, (cx + 1) * cs)), nz = Math.max(cz * cs, Math.min(p.z, (cz + 1) * cs));
        if (Math.hypot(nx - p.x, nz - p.z) > KEEP_R) continue;
        const k = cx + '_' + cz;
        if (!this.cache.has(k)) {
          if (generated || Math.hypot(nx - p.x, nz - p.z) > KEEP_R - 40) continue; // 1 cell per frame; only once world colliders are likely loaded
          this.cache.set(k, this.generate(cx, cz));
          generated = true;
          this.dirty = true;
        }
        keys.push(k);
      }
    keys.sort();
    const ak = keys.join('|');
    if (ak !== this.activeKey || this.dirty) {
      this.activeKey = ak;
      this.dirty = false;
      this.rebuild(keys);
      for (const k of this.cache.keys()) {
        const [cx, cz] = k.split('_').map(Number);
        if (Math.hypot((cx + 0.5) * cs - p.x, (cz + 0.5) * cs - p.z) > 900) this.cache.delete(k);
      }
    }
  }

  colourOf(mi: number, x: number, z: number): [number, number, number] {
    const pal = this.models[mi].palette;
    return pal[Math.floor(hash01(x * 13.7, z * 9.1) * pal.length)] as [number, number, number];
  }

  /** Parked vehicles whose centre is within r of (x,z). */
  near(x: number, z: number, r: number): { key: string; model: number; x: number; y: number; z: number; h: number; stand?: 0 | 1 }[] {
    const out: { key: string; model: number; x: number; y: number; z: number; h: number; stand?: 0 | 1 }[] = [];
    const cx = Math.floor(x / this.cs), cz = Math.floor(z / this.cs);
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const k = cx + dx + '_' + (cz + dz);
        const arr = this.cache.get(k);
        if (!arr) continue;
        for (let i = 0; i < arr.length; i += 5) {
          if (Math.abs(arr[i + 1] - x) > r || Math.abs(arr[i + 3] - z) > r) continue;
          if (this.taken.has(k + ':' + i)) continue;
          out.push({ key: k + ':' + i, model: arr[i], x: arr[i + 1], y: arr[i + 2], z: arr[i + 3], h: arr[i + 4] });
        }
        const st = this.stands.get(k);
        if (!st) continue;
        for (let i = 0; i < st.length; i += 6) {
          if (Math.abs(st[i + 1] - x) > r || Math.abs(st[i + 3] - z) > r || this.taken.has('S' + k + ':' + i)) continue;
          out.push({ key: 'S' + k + ':' + i, model: st[i], x: st[i + 1], y: st[i + 2], z: st[i + 3], h: st[i + 4], stand: st[i + 5] as 0 | 1 });
        }
      }
    return out;
  }

  /** Auto stands within r of (x,z): where the drivers are. */
  standSpots(x: number, z: number, r: number): { key: string; x: number; z: number; h: number; lean: boolean }[] {
    return this.near(x, z, r).filter((q) => q.stand !== undefined).map((q) => ({ key: q.key, x: q.x, z: q.z, h: q.h, lean: q.stand === 1 }));
  }

  /** Hide one parked instance (the player now has a real vehicle in its place). */
  take(key: string) {
    this.taken.add(key);
    this.dirty = true;
  }

  private rebuild(keys: string[]) {
    const out: number[] = [];
    for (const k of keys) {
      const arr = this.cache.get(k);
      if (arr) for (let i = 0; i < arr.length; i += 5) {
        if (this.taken.size && this.taken.has(k + ':' + i)) continue;
        out.push(arr[i], arr[i + 1], arr[i + 2], arr[i + 3], arr[i + 4], 0, ...this.colourOf(arr[i], arr[i + 1], arr[i + 3]));
      }
      const st = this.stands.get(k);
      if (st) for (let i = 0; i < st.length; i += 6) {
        if (this.taken.has('S' + k + ':' + i)) continue;
        out.push(st[i], st[i + 1], st[i + 2], st[i + 3], st[i + 4], st[i + 5] === 0 ? 1 : 0, ...this.colourOf(st[i], st[i + 1], st[i + 3]));
      }
    }
    this.draw = new Float32Array(out);
  }

  /** Adds the parked vehicles in view to the renderer (two-wheelers only up to TWO_R from the camera). */
  render(r: VehicleRenderer, camX: number, camZ: number, drawR: number) {
    const d = this.draw;
    for (let i = 0; i < d.length; i += 9) {
      const mi = d[i], dx = d[i + 1] - camX, dz = d[i + 3] - camZ, lim = this.models[mi].twoWheeler ? TWO_R : drawR;
      if (dx * dx + dz * dz > lim * lim) continue;
      r.add(this.models[mi].variant, d[i + 1], d[i + 2], d[i + 3], d[i + 4], 0, d[i + 6], d[i + 7], d[i + 8], 0, d[i + 5] === 1, i / 9, 0, 0);
    }
  }

}
