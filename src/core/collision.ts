import type { Collider, GroundProvider, MovingObstacle, Vec2 } from './types';

// Static 2D colliders (building footprints, interior walls) in a uniform grid,
// plus ground providers (flat ground = 0, flyover deck, interior floors, stairs)
// and a per-frame list of moving obstacles (traffic, pedestrians, player).

const GRID = 16;

function pointInPoly(x: number, z: number, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function closestOnSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): Vec2 {
  const dx = bx - ax, dz = bz - az;
  const len2 = dx * dx + dz * dz || 1e-9;
  let t = ((px - ax) * dx + (pz - az) * dz) / len2;
  t = Math.max(0, Math.min(1, t));
  return [ax + dx * t, az + dz * t];
}

export class CollisionWorld {
  private grid = new Map<string, Set<Collider>>();
  private colliders = new Map<string, { c: Collider; keys: string[] }>();
  private grounds: GroundProvider[] = [];
  private obstacleGroups = new Map<string, MovingObstacle[]>();

  add(c: Collider) {
    this.remove(c.id);
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const [x, z] of c.polygon) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const keys: string[] = [];
    for (let gx = Math.floor(minX / GRID); gx <= Math.floor(maxX / GRID); gx++)
      for (let gz = Math.floor(minZ / GRID); gz <= Math.floor(maxZ / GRID); gz++) {
        const k = gx + ',' + gz;
        keys.push(k);
        let s = this.grid.get(k);
        if (!s) this.grid.set(k, (s = new Set()));
        s.add(c);
      }
    this.colliders.set(c.id, { c, keys });
  }

  remove(id: string) {
    const e = this.colliders.get(id);
    if (!e) return;
    for (const k of e.keys) this.grid.get(k)?.delete(e.c);
    this.colliders.delete(id);
  }

  get(id: string): Collider | undefined {
    return this.colliders.get(id)?.c;
  }

  addGround(g: GroundProvider) {
    this.removeGround(g.id);
    this.grounds.push(g);
  }

  removeGround(id: string) {
    this.grounds = this.grounds.filter((g) => g.id !== id);
  }

  /** Highest walkable surface at or below y + stepUp. Base ground is 0. */
  groundAt(x: number, z: number, y: number, stepUp = 0.6): number {
    let best = 0;
    for (const g of this.grounds) {
      const h = g.heightAt(x, z, y);
      if (h !== undefined && h <= y + stepUp && h > best) best = h;
    }
    return best;
  }

  /**
   * Push a circle at (x,z) with radius r out of every enabled static collider overlapping
   * the vertical range [y, y+height]. Returns corrected position and whether it hit.
   */
  resolveCircle(x: number, z: number, r: number, y = 0, height = 1.8): { x: number; z: number; hit: boolean; nx: number; nz: number } {
    let hit = false, nx = 0, nz = 0;
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      const seen = new Set<Collider>();
      for (let gx = Math.floor((x - r) / GRID); gx <= Math.floor((x + r) / GRID); gx++)
        for (let gz = Math.floor((z - r) / GRID); gz <= Math.floor((z + r) / GRID); gz++) {
          const s = this.grid.get(gx + ',' + gz);
          if (!s) continue;
          for (const c of s) {
            if (seen.has(c) || !c.enabled) continue;
            seen.add(c);
            // Below knee height (y + 0.5) counts as step-over, so a stair's under-volume never blocks someone on the stair.
            if (y + height < c.minY || y + 0.5 > c.maxY) continue;
            const poly = c.polygon;
            const inside = pointInPoly(x, z, poly);
            let bestD = Infinity, bx = 0, bz = 0;
            for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
              const [cx, cz] = closestOnSegment(x, z, poly[j][0], poly[j][1], poly[i][0], poly[i][1]);
              const d = Math.hypot(x - cx, z - cz);
              if (d < bestD) { bestD = d; bx = cx; bz = cz; }
            }
            if (!inside && bestD >= r) continue;
            let dx = x - bx, dz = z - bz;
            const len = Math.hypot(dx, dz) || 1e-6;
            dx /= len; dz /= len;
            if (inside) { dx = -dx; dz = -dz; }
            const push = inside ? bestD + r : r - bestD;
            x += dx * push; z += dz * push;
            nx = dx; nz = dz; hit = true; moved = true;
          }
        }
      if (!moved) break;
    }
    return { x, z, hit, nx, nz };
  }

  /** Ray-march a segment against static colliders (camera collision). Returns fraction 0..1 of first hit. */
  raycast(ax: number, ay: number, az: number, bx: number, by: number, bz: number, step = 0.25): number {
    const len = Math.hypot(bx - ax, by - ay, bz - az);
    const n = Math.max(1, Math.ceil(len / step));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const x = ax + (bx - ax) * t, y = ay + (by - ay) * t, z = az + (bz - az) * t;
      const s = this.grid.get(Math.floor(x / GRID) + ',' + Math.floor(z / GRID));
      if (!s) continue;
      for (const c of s) {
        if (!c.enabled || y < c.minY || y > c.maxY) continue;
        if (pointInPoly(x, z, c.polygon)) return (i - 1) / n;
      }
    }
    return 1;
  }

  /** Each system publishes its moving obstacles once per frame under its own owner key ("traffic", "pedestrians", "player"). */
  setObstacles(owner: string, list: MovingObstacle[]) {
    this.obstacleGroups.set(owner, list);
  }

  obstaclesNear(x: number, z: number, radius: number, excludeId?: string): MovingObstacle[] {
    const out: MovingObstacle[] = [];
    for (const list of this.obstacleGroups.values())
      for (const o of list) if (o.id !== excludeId && Math.hypot(o.x - x, o.z - z) < radius + o.radius) out.push(o);
    return out;
  }
}

export { pointInPoly };
