import type { GameContext } from '../core/context';
import { Roads, trimPassed, type RoutePoint } from './roads';

// The corner map (free roam): a round map in the bottom-right that turns with the camera (what is ahead is up), drawn
// from the real road data. When given a destination it draws the road route there in amber and puts the
// destination on the map; a destination beyond the edge sits on the rim in its direction.
//   base   every road drawn once into a large offscreen canvas (wider roads brighter)
//   frame  the base turned and moved under the player, then the route, the destination, the north letter and the player's arrow

const SIZE = 200;          // CSS pixels across
const VIEW_R = 170;        // metres from the centre to the rim
const AMBER = '#ffb547';

export class Minimap {
  private el: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private base: HTMLCanvasElement;
  private minX = 0; private minZ = 0; private s = 1; // base canvas: pixel = (world - min) * s
  private roads: Roads;
  private route: RoutePoint[] | undefined;
  private routeFor = { x: NaN, z: NaN };
  private replanT = 0;
  private avoided = 0;

  constructor(private ctx: GameContext) {
    this.roads = new Roads(ctx.graph);
    this.base = this.drawBase();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.el = document.createElement('canvas');
    this.el.className = 'minimap';
    this.el.width = this.el.height = Math.round(SIZE * dpr);
    this.g = this.el.getContext('2d')!;
    this.g.scale(dpr, dpr);
    this.el.style.display = 'none';
    document.querySelectorAll('.minimap').forEach((e) => e.remove()); // one left by a hot reload in development
    document.body.appendChild(this.el);
  }

  private drawBase(): HTMLCanvasElement {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const r of this.ctx.roads) for (const p of r.points) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    }
    const pad = 40;
    this.minX = minX - pad; this.minZ = minZ - pad;
    // about 1.2 map pixels per screen pixel at the corner map's zoom, capped for memory
    const span = Math.max(maxX - minX, maxZ - minZ) + pad * 2;
    this.s = Math.min((SIZE / 2 / VIEW_R) * 2, 3000 / span);
    const c = document.createElement('canvas');
    c.width = Math.ceil((maxX - minX + pad * 2) * this.s);
    c.height = Math.ceil((maxZ - minZ + pad * 2) * this.s);
    const g = c.getContext('2d')!;
    g.fillStyle = '#20262e';
    g.fillRect(0, 0, c.width, c.height);
    g.lineCap = g.lineJoin = 'round';
    // footpaths and small lanes first, big roads on top
    const order = [...this.ctx.roads].sort((a, b) => a.width - b.width);
    for (const pass of ['edge', 'fill'] as const) {
      for (const r of order) {
        if (r.points.length < 2) continue;
        const w = Math.max(1.5, (r.drivable ? r.width : r.width * 0.7) * this.s);
        g.beginPath();
        r.points.forEach((p, i) => { const x = (p[0] - this.minX) * this.s, y = (p[2] - this.minZ) * this.s; if (i) g.lineTo(x, y); else g.moveTo(x, y); });
        if (pass === 'edge') { g.strokeStyle = '#11151a'; g.lineWidth = w + 2; }
        else { g.strokeStyle = !r.drivable ? '#4a525c' : r.width >= 12 ? '#c9cdd2' : r.width >= 7 ? '#9aa1a9' : '#737b85'; g.lineWidth = w; }
        g.stroke();
      }
    }
    return c;
  }

  /** `target`: where the player should go, or undefined (map without a route). `noRoute`: mark it, draw no way there. */
  update(dt: number, show: boolean, target: { x: number; z: number } | undefined, avoid?: readonly { x: number; z: number }[], noRoute = false) {
    show &&= document.body.classList.contains('in-game');
    this.el.style.display = show ? 'block' : 'none';
    if (!show) return;
    const c = this.ctx, pl = c.player;
    const v = pl.mode === 'driving' ? c.api.vehicles?.playerVehicle() : undefined;
    const px = v ? v.position.x : pl.position.x, pz = v ? v.position.z : pl.position.z;
    const heading = v ? v.heading : pl.heading;

    // route: re-plan for a new or moved destination, when the player leaves it, and every few seconds
    this.replanT -= dt;
    if (!target || noRoute) this.route = undefined;
    else if (Math.hypot(target.x - px, target.z - pz) < 40) {
      // a destination close by (a door in the same flat) gets a straight line, not a road route
      this.route = [];
      this.replanT = 0;
    } else {
      const moved = Math.hypot(target.x - this.routeFor.x, target.z - this.routeFor.z) > 10;
      if (this.route) trimPassed(this.route, px, pz, 10);
      const nAvoid = avoid?.length ?? 0;
      if (moved || this.replanT <= 0 || !this.route || this.offRoute(px, pz) || nAvoid !== this.avoided) {
        this.avoided = nAvoid;
        // roads near a police check cost a long detour; right next to it, more than any detour
        const cost = nAvoid ? (i: number) => {
          const n = this.roads.point(i);
          const d = Math.min(...avoid!.map((a) => Math.hypot(n.x - a.x, n.z - a.z)));
          return d < 25 ? 50000 : d < 45 ? 5000 : 0;
        } : undefined;
        this.route = this.roads.route(px, pz, target.x, target.z, 8, cost);
        if (!this.route) { console.error('[minimap]: no road route to', target); this.route = []; }
        this.routeFor = { x: target.x, z: target.z };
        this.replanT = 3;
      }
    }

    // camera forward on the ground; the map turns so it points up
    const e = c.camera.matrixWorld.elements; // forward = -(column 2)
    const ax = Math.atan2(-e[8], e[10]);
    const g = this.g, R = SIZE / 2, k = R / VIEW_R; // screen pixels per metre
    g.save();
    g.clearRect(0, 0, SIZE, SIZE);
    g.beginPath(); g.arc(R, R, R - 1, 0, Math.PI * 2); g.clip();
    g.fillStyle = '#20262e'; g.fillRect(0, 0, SIZE, SIZE);
    g.translate(R, R);
    g.rotate(-ax);
    // base map
    g.save();
    g.scale(k / this.s, k / this.s);
    g.drawImage(this.base, -(px - this.minX) * this.s, -(pz - this.minZ) * this.s);
    g.restore();
    // route
    if (target && this.route) {
      g.lineCap = g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(0, 0);
      for (const p of this.route) g.lineTo((p.x - px) * k, (p.z - pz) * k);
      g.lineTo((target.x - px) * k, (target.z - pz) * k);
      g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 7; g.stroke();
      g.strokeStyle = AMBER; g.lineWidth = 4; g.stroke();
    }
    g.restore();

    // destination: on the map, or on the rim in its direction
    if (target) {
      let dx = (target.x - px) * k, dz = (target.z - pz) * k;
      const cs = Math.cos(-ax), sn = Math.sin(-ax);
      [dx, dz] = [dx * cs - dz * sn, dx * sn + dz * cs];
      const d = Math.hypot(dx, dz), rim = R - 11;
      const edge = d > rim;
      if (edge) { dx *= rim / d; dz *= rim / d; }
      g.beginPath(); g.arc(R + dx, R + dz, edge ? 7 : 8, 0, Math.PI * 2);
      g.fillStyle = AMBER; g.fill();
      g.lineWidth = 2.5; g.strokeStyle = '#2b1a00'; g.stroke();
      g.beginPath(); g.arc(R + dx, R + dz, 2.5, 0, Math.PI * 2); g.fillStyle = '#2b1a00'; g.fill();
    }

    // police checks: a blue and red dot, on the map or on the rim
    if (avoid) for (const a of avoid) {
      let dx = (a.x - px) * k, dz = (a.z - pz) * k;
      const cs = Math.cos(-ax), sn = Math.sin(-ax);
      [dx, dz] = [dx * cs - dz * sn, dx * sn + dz * cs];
      const d = Math.hypot(dx, dz), rim = R - 11;
      if (d > rim) { dx *= rim / d; dz *= rim / d; }
      g.beginPath(); g.arc(R + dx, R + dz, 7, 0, Math.PI * 2); g.fillStyle = '#1d3c8f'; g.fill();
      g.lineWidth = 2; g.strokeStyle = '#f4f1ea'; g.stroke();
      g.beginPath(); g.arc(R + dx, R + dz, 3, 0, Math.PI * 2); g.fillStyle = '#e23b3b'; g.fill();
    }

    // north letter on the rim
    const nx = R + Math.sin(-ax) * (R - 12), ny = R - Math.cos(-ax) * (R - 12);
    g.beginPath(); g.arc(nx, ny, 9, 0, Math.PI * 2); g.fillStyle = 'rgba(10,12,16,.85)'; g.fill();
    g.fillStyle = '#f4ecd8'; g.font = '600 11px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('N', nx, ny + 0.5);

    // the player: an arrow in their facing direction (forward = (-sin h, -cos h))
    g.save();
    g.translate(R, R);
    g.rotate(-heading - ax);
    g.beginPath(); g.moveTo(0, -9); g.lineTo(6.5, 7); g.lineTo(0, 3.5); g.lineTo(-6.5, 7); g.closePath();
    g.fillStyle = '#ffffff'; g.fill();
    g.lineWidth = 2; g.strokeStyle = '#11151a'; g.stroke();
    g.restore();

    // rim
    g.beginPath(); g.arc(R, R, R - 1.5, 0, Math.PI * 2);
    g.lineWidth = 3; g.strokeStyle = 'rgba(244,236,216,.85)'; g.stroke();
  }

  /** More than 30 m from the first stretch of the route. */
  private offRoute(x: number, z: number) {
    const r = this.route!;
    let best = Infinity;
    for (let i = 0; i < Math.min(r.length - 1, 4); i++) {
      const a = r[i], b = r[i + 1];
      const vx = b.x - a.x, vz = b.z - a.z, l2 = vx * vx + vz * vz || 1;
      const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / l2));
      best = Math.min(best, Math.hypot(a.x + vx * t - x, a.z + vz * t - z));
    }
    if (r.length === 0) return false;
    return r.length < 2 ? Math.hypot(r[0].x - x, r[0].z - z) > 30 : best > 30;
  }

  dispose() { this.el.remove(); }
}
