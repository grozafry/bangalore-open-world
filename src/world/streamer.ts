import * as THREE from 'three';
import type { GameContext, WorldApi } from '../core/context';
import type { Building, GroundProvider, DebugInfo } from '../core/types';
import { buildCell, createEntry, registerRecords, type BuildingRec, type CellEntry, type WorldEnv } from './cell';
import { inspectRay } from './debug';
import { buildFlyover, type Flyover } from './flyover';
import { createMaterials, SURF, type WorldMaterials } from './materials';
import { createWorldTextures } from './textures';
import { createPropTemplates, type PropTemplates } from './props';
import { RoadIndex } from './roadData';
import { FOOT_Y } from './roadsBuild';
import { loadTreeArt, TreeRenderer, VegLayer } from './treeRender';
import { pointInPoly } from '../core/collision';

const BUILD_BUDGET_MS = 3;
const MAX_LOADS = 4;
/** fraction of the draw distance within which cells show trees / props / wires / signs */
const DETAIL_FRACTION = 0.6;

export class World implements WorldApi {
  mats!: WorldMaterials;
  index!: RoadIndex;
  tpl!: PropTemplates;
  readonly veg = new VegLayer();
  private readonly ownTrees = new THREE.Object3D();
  private treeRenderer?: TreeRenderer;
  flyover?: Flyover;
  entries = new Map<string, CellEntry>();
  buildingsById = new Map<string, BuildingRec>();
  hidden = new Set<string>();
  nonSolid = new Set<string>();
  private manifestCells = new Set<string>();
  private current?: CellEntry;
  private loading = 0;
  private timer = 10;
  private hudTimer = 0;
  private lastLocation: string | undefined;
  private lampCache: THREE.Vector3[] = [];
  private lampDirty = true;
  private farGround?: THREE.Mesh;
  private debugGrid?: THREE.LineSegments;
  private disposed = false;
  private failed = new Set<string>();
  private footProvider: GroundProvider = {
    id: 'world-footpaths',
    heightAt: (x, z, y) => this.footHeight(x, z, y),
  };
  private lastInspect = 0;
  private lastInfo: DebugInfo | undefined;

  constructor(public ctx: GameContext) {}

  private env!: WorldEnv;

  async init() {
    const ctx = this.ctx;
    this.mats = createMaterials(createWorldTextures());
    this.index = new RoadIndex(ctx.roads, ctx.manifest);
    this.tpl = createPropTemplates();
    for (const k of ctx.manifest.cells) this.manifestCells.add(k);
    this.env = {
      ctx, mats: this.mats, index: this.index, tpl: this.tpl, veg: this.veg,
      nonSolid: this.nonSolid, hidden: this.hidden, entries: this.entries,
      blocked: (x, z, m) => this.blocked(x, z, m),
      onBuilt: (e) => this.onBuilt(e),
    };

    // far ground plane (everything outside streamed cells)
    const b = ctx.manifest.bounds;
    const pad = 900;
    const g = new THREE.PlaneGeometry(b.maxX - b.minX + pad * 2, b.maxZ - b.minZ + pad * 2);
    g.rotateX(-Math.PI / 2);
    g.translate((b.minX + b.maxX) / 2, -0.06, (b.minZ + b.maxZ) / 2);
    const colors = new Float32Array(g.getAttribute('position').count * 3);
    colors.fill(0.9);
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.setAttribute('aSurf', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count).fill(SURF.ground), 1));
    this.farGround = new THREE.Mesh(g, this.mats.farGround);
    this.farGround.matrixAutoUpdate = false;
    this.farGround.frustumCulled = false;
    ctx.scene.add(this.farGround);

    // flyover (always loaded)
    this.flyover = buildFlyover(this.index, this.mats);
    ctx.scene.add(this.flyover.group);
    for (const c of this.flyover.colliders) ctx.collision.add(c);
    ctx.collision.addGround(this.flyover.ground);
    ctx.collision.addGround(this.footProvider);

    // debug grid
    const cs = ctx.manifest.cellSize, N = 6;
    const pos: number[] = [];
    for (let k = -N; k <= N + 1; k++) {
      pos.push(-N * cs, 0, k * cs, (N + 1) * cs, 0, k * cs);
      pos.push(k * cs, 0, -N * cs, k * cs, 0, (N + 1) * cs);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    this.debugGrid = new THREE.LineSegments(lg, this.mats.debugLine);
    this.debugGrid.frustumCulled = false;
    this.debugGrid.visible = false;
    ctx.scene.add(this.debugGrid);

    ctx.api.world = this;
    if (typeof document !== 'undefined') {
      loadTreeArt()
        .then((art) => { if (!this.disposed) this.treeRenderer = new TreeRenderer(art, this.veg, ctx.scene); })
        .catch((err) => console.error('world: tree models failed to load', err));
    }
    const sp = ctx.manifest.spawn;
    ctx.ui.set({ loading: { done: false, progress: 0.5, message: 'Building the neighbourhood' } });
    await this.preload(sp.x, sp.z);
  }

  // ---------- WorldApi ----------

  setBuildingVisible(id: string, visible: boolean) {
    if (visible) this.hidden.delete(id);
    else this.hidden.add(id);
    const rec = this.buildingsById.get(id);
    if (rec) this.applyVisibility(rec);
  }

  private applyVisibility(rec: BuildingRec) {
    const e = rec.entry;
    const hide = this.hidden.has(rec.b.id);
    const geo = e.buildingMesh?.geometry;
    if (geo?.index) {
      const arr = geo.index.array as Uint32Array;
      if (hide && !rec.hiddenBackup) {
        rec.hiddenBackup = arr.slice(rec.idxStart, rec.idxStart + rec.idxCount);
        arr.fill(0, rec.idxStart, rec.idxStart + rec.idxCount);
        geo.index.needsUpdate = true;
      } else if (!hide && rec.hiddenBackup) {
        arr.set(rec.hiddenBackup, rec.idxStart);
        rec.hiddenBackup = undefined;
        geo.index.needsUpdate = true;
      }
    }
    const sg = e.sign?.mesh.geometry;
    const ranges = e.sign?.ranges.get(rec.b.id);
    if (sg?.index && ranges) {
      const arr = sg.index.array as Uint32Array;
      if (hide && !rec.signBackup) {
        rec.signBackup = ranges.map((r) => ({ start: r.start, backup: arr.slice(r.start, r.start + r.count) }));
        for (const r of ranges) arr.fill(0, r.start, r.start + r.count);
        sg.index.needsUpdate = true;
      } else if (!hide && rec.signBackup) {
        for (const r of rec.signBackup) arr.set(r.backup, r.start);
        rec.signBackup = undefined;
        sg.index.needsUpdate = true;
      }
    }
  }

  setBuildingSolid(id: string, solid: boolean) {
    if (solid) this.nonSolid.delete(id);
    else this.nonSolid.add(id);
    const c = this.ctx.collision.get(id);
    if (c) c.enabled = solid;
  }

  getBuilding(id: string): Building | undefined {
    return this.buildingsById.get(id)?.b;
  }

  loadedPois(): import('../core/types').Poi[] {
    const out: import('../core/types').Poi[] = [];
    for (const e of this.entries.values()) if (e.state === 'ready' && e.data) out.push(...e.data.pois);
    return out;
  }

  inspect(ray: THREE.Ray): DebugInfo | undefined {
    const now = performance.now();
    if (now - this.lastInspect < 120) return this.lastInfo;
    this.lastInspect = now;
    this.lastInfo = inspectRay(this, ray);
    return this.lastInfo;
  }

  lampPositions(): THREE.Vector3[] {
    if (this.lampDirty) {
      this.lampCache = [];
      for (const e of this.entries.values()) if (e.state === 'ready') for (const l of e.lamps) this.lampCache.push(l);
      this.lampDirty = false;
    }
    return this.lampCache;
  }

  addTrees(key: string, veg: number[]) {
    this.veg.add(key, veg, this.ownTrees);
  }

  async preload(x: number, z: number, radius = 190): Promise<void> {
    const wanted = this.cellsAround([[x, z]], radius);
    const list: CellEntry[] = [];
    for (const [cx, cz, d] of wanted) {
      let e = this.entries.get(cx + '_' + cz);
      if (!e) { e = createEntry(cx, cz); this.entries.set(e.key, e); }
      e.prio = d;
      e.urgent = true;
      this.startLoad(e, true);
      list.push(e);
    }
    await Promise.all(list.map((e) => e.loadPromise));
    for (;;) {
      if (list.every((e) => e.state === 'ready' || e.state === 'disposed')) break;
      this.pump(40);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  // ---------- streaming ----------

  private cs() {
    return this.ctx.manifest.cellSize;
  }

  /** Cells (cx,cz,distance) whose box lies within R of any of the points. */
  private cellsAround(points: [number, number][], R: number): [number, number, number][] {
    const cs = this.cs();
    const out = new Map<string, [number, number, number]>();
    for (const [px, pz] of points) {
      for (let cx = Math.floor((px - R) / cs); cx <= Math.floor((px + R) / cs); cx++)
        for (let cz = Math.floor((pz - R) / cs); cz <= Math.floor((pz + R) / cs); cz++) {
          if (!this.index.inBounds(cx, cz)) continue;
          const dx = Math.max(cx * cs - px, 0, px - (cx + 1) * cs), dz = Math.max(cz * cs - pz, 0, pz - (cz + 1) * cs);
          const d = Math.hypot(dx, dz);
          if (d > R) continue;
          const k = cx + '_' + cz;
          const o = out.get(k);
          if (!o || d < o[2]) out.set(k, [cx, cz, d]);
        }
    }
    return [...out.values()];
  }

  private startLoad(e: CellEntry, force = false) {
    if (e.state !== 'queued' || (!force && this.loading >= MAX_LOADS)) return;
    e.state = 'loading';
    if (!this.manifestCells.has(e.key)) {
      e.state = 'loaded'; registerRecords(e);
      e.loadPromise = Promise.resolve();
      return;
    }
    this.loading++;
    e.loadPromise = fetch(`/world/cells/${e.key}.json`)
      .then((r) => (r.ok ? r.json() : undefined))
      .then((d) => {
        if (e.state === 'loading') { e.data = d; e.state = 'loaded'; registerRecords(e); }
      })
      .catch((err) => {
        console.error('world: failed to load cell', e.key, err);
        if (e.state === 'loading') { e.state = 'loaded'; registerRecords(e); }
      })
      .finally(() => { this.loading--; });
  }

  private refresh() {
    const p = this.ctx.player.position, v = this.ctx.player.velocity;
    let lx = v.x * 3.5, lz = v.z * 3.5;
    const ll = Math.hypot(lx, lz);
    if (ll > 120) { lx *= 120 / ll; lz *= 120 / ll; }
    const R = this.ctx.quality.drawDistance;
    const pts: [number, number][] = [[p.x, p.z]];
    if (ll > 8) pts.push([p.x + lx, p.z + lz]);
    const want = this.cellsAround(pts, R);
    const wantKeys = new Set<string>();
    for (const [cx, cz, d] of want) {
      const k = cx + '_' + cz;
      wantKeys.add(k);
      if (this.failed.has(k)) continue;
      let e = this.entries.get(k);
      if (!e) { e = createEntry(cx, cz); this.entries.set(k, e); }
      e.prio = d;
    }
    // unload far cells (hysteresis)
    const keepR = R + this.cs() * 0.75;
    const keep = new Set(this.cellsAround(pts, keepR).map(([cx, cz]) => cx + '_' + cz));
    for (const [k, e] of this.entries) {
      if (!keep.has(k) && !e.urgent) this.unload(e);
    }
    // start loads nearest first
    const queued = [...this.entries.values()].filter((e) => e.state === 'queued').sort((a, b) => a.prio - b.prio);
    for (const e of queued) {
      if (this.loading >= MAX_LOADS) break;
      this.startLoad(e);
    }
    // urgent flag expires once built
    for (const e of this.entries.values()) if (e.urgent && e.state === 'ready') e.urgent = false;
    // small detail (trees, props, wires, signs, markings) only in nearer cells; far cells keep buildings + ground
    const cs = this.cs(), detailR = R * DETAIL_FRACTION;
    for (const e of this.entries.values()) {
      if (!e.detail.length) continue;
      const dx = Math.max(e.cx * cs - p.x, 0, p.x - (e.cx + 1) * cs), dz = Math.max(e.cz * cs - p.z, 0, p.z - (e.cz + 1) * cs);
      const vis = Math.hypot(dx, dz) < detailR;
      for (const o of e.detail) o.visible = vis;
    }
  }

  private unload(e: CellEntry) {
    if (e.state === 'disposed') return;
    if (this.current === e) this.current = undefined;
    e.gen = undefined;
    for (const id of e.colliderIds) this.ctx.collision.remove(id);
    for (const [id, rec] of e.buildings) if (this.buildingsById.get(id) === rec) this.buildingsById.delete(id);
    if (e.group) this.ctx.scene.remove(e.group);
    e.disposers.forEach((d) => d());
    e.disposers = [];
    e.state = 'disposed';
    e.resolveReady();
    this.entries.delete(e.key);
    this.lampDirty = true;
  }

  private onBuilt(e: CellEntry) {
    e.state = 'ready';
    for (const [id, rec] of e.buildings) {
      this.buildingsById.set(id, rec);
      if (this.hidden.has(id)) this.applyVisibility(rec);
    }
    this.lampDirty = true;
    e.resolveReady();
  }

  /** A neighbouring cell's data is still on its way (its buildings are not registered yet). */
  private neighbourLoading(key: string): boolean {
    const [ix, iz] = key.split('_').map(Number);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const n = this.entries.get(`${ix + dx}_${iz + dz}`);
      if (n && (n.state === 'queued' || n.state === 'loading')) return true;
    }
    return false;
  }

  /** Time-sliced cell building. */
  pump(budgetMs: number) {
    const t0 = performance.now();
    while (performance.now() - t0 < budgetMs) {
      if (!this.current) {
        let best: CellEntry | undefined;
        for (const e of this.entries.values()) {
          if (e.state !== 'loaded' || this.neighbourLoading(e.key)) continue;
          if (!best || e.prio < best.prio) best = e;
        }
        if (!best) return;
        best.state = 'building';
        best.gen = buildCell(best, this.env);
        this.current = best;
      }
      const cur = this.current;
      const gen = cur.gen;
      if (!gen) { this.current = undefined; continue; }
      let r: IteratorResult<void>;
      try {
        r = gen.next();
      } catch (err) {
        console.error('world: cell build failed', cur.key, err);
        this.failed.add(cur.key);
        this.unload(cur);
        this.current = undefined;
        continue;
      }
      if (r.done) { cur.gen = undefined; this.current = undefined; }
    }
  }

  /** True if (x,z) lies inside any loaded building footprint expanded by margin. */
  blocked(x: number, z: number, margin: number): boolean {
    const cs = this.cs();
    const e = this.entries.get(Math.floor(x / cs) + '_' + Math.floor(z / cs));
    const check = (en: CellEntry | undefined) => {
      if (!en) return false;
      const l = en.bBins.near(x, z, margin);
      for (const r of l) {
        if (x < r.minX - margin || x > r.maxX + margin || z < r.minZ - margin || z > r.maxZ + margin) continue;
        if (pointInPoly(x, z, r.ring)) return true;
        if (margin > 0) for (const ed of r.edges) {
          const dx = x - ed.x0, dz = z - ed.z0;
          const t = Math.max(0, Math.min(ed.len, dx * ed.tx + dz * ed.tz));
          if (Math.hypot(dx - ed.tx * t, dz - ed.tz * t) < margin) return true;
        }
      }
      return false;
    };
    if (check(e)) return true;
    if (margin > 0) {
      // neighbouring cell when near a boundary
      const lx = x - Math.floor(x / cs) * cs, lz = z - Math.floor(z / cs) * cs;
      const cx = Math.floor(x / cs), cz = Math.floor(z / cs);
      const dx = lx < margin + 1 ? -1 : lx > cs - margin - 1 ? 1 : 0;
      const dz = lz < margin + 1 ? -1 : lz > cs - margin - 1 ? 1 : 0;
      if (dx && check(this.entries.get(cx + dx + '_' + cz))) return true;
      if (dz && check(this.entries.get(cx + '_' + (cz + dz)))) return true;
    }
    return false;
  }

  private footHeight(x: number, z: number, y: number): number | undefined {
    if (y > 2.5) return undefined;
    const cs = this.cs();
    const cx = Math.floor(x / cs), cz = Math.floor(z / cs);
    let best: number | undefined;
    // a footpath strip belongs to its road segment's cell, which can be the neighbour of the cell under the point
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const e = this.entries.get((cx + dx) + '_' + (cz + dz));
    if (!e || e.state !== 'ready') continue;
    const l = e.footBins.at(x, z);
    if (!l) continue;
    const f = e.foot;
    for (const i of l) {
      let pos = 0, neg = 0;
      for (let k = 0; k < 4; k++) {
        const ax = f[i + k * 2], az = f[i + k * 2 + 1];
        const bx = f[i + ((k + 1) % 4) * 2], bz = f[i + ((k + 1) % 4) * 2 + 1];
        const c = (bx - ax) * (z - az) - (bz - az) * (x - ax);
        if (c > 0) pos++;
        else if (c < 0) neg++;
      }
      if (pos === 0 || neg === 0) best = Math.max(best ?? 0, e.footY[i / 8] ?? FOOT_Y);
    }
    }
    return best;
  }

  update(dt: number) {
    if (this.disposed) return;
    const ctx = this.ctx;
    this.timer += dt;
    if (this.timer > 0.25) { this.timer = 0; this.refresh(); }
    // build faster while many cells are waiting
    let waiting = 0;
    for (const e of this.entries.values()) if (e.state === 'loaded' || e.state === 'building') waiting++;
    this.pump(waiting > 4 ? BUILD_BUDGET_MS * 2 : BUILD_BUDGET_MS);
    this.treeRenderer?.update(ctx.camera);

    if (this.debugGrid) {
      this.debugGrid.visible = ctx.debug;
      if (ctx.debug) {
        const cs = this.cs();
        this.debugGrid.position.set(Math.floor(ctx.player.position.x / cs) * cs, 0.3, Math.floor(ctx.player.position.z / cs) * cs);
      }
    }

    this.hudTimer += dt;
    if (this.hudTimer > 1) {
      this.hudTimer = 0;
      this.updateLocation();
    }
  }

  private updateLocation() {
    if (this.ctx.player.venueId) { this.lastLocation = undefined; return; } // the interiors system names the floor
    const p = this.ctx.player.position;
    const cs = this.cs();
    let loc: string | undefined;
    const e = this.entries.get(Math.floor(p.x / cs) + '_' + Math.floor(p.z / cs));
    if (e && e.state === 'ready' && p.y < 3) {
      let bestD = 8;
      for (const poi of e.poiBins.near(p.x, p.z, 8)) {
        const d = Math.hypot(poi.x - p.x, poi.z - p.z);
        if (d < bestD) { bestD = d; loc = poi.name; }
      }
    }
    if (!loc) {
      const h = this.index.nearest(p.x, p.z, 25, { deck: p.y > 3.5, named: true });
      if (h) loc = this.index.infos[h.ri].r.name;
      else if (p.y > 3.5) {
        const h2 = this.index.nearest(p.x, p.z, 25, { deck: false, named: true });
        if (h2) loc = this.index.infos[h2.ri].r.name;
      }
    }
    if (loc !== this.lastLocation) {
      this.lastLocation = loc;
      this.ctx.ui.set({ location: loc });
    }
  }

  dispose() {
    this.disposed = true;
    for (const e of [...this.entries.values()]) this.unload(e);
    const ctx = this.ctx;
    if (this.flyover) {
      ctx.scene.remove(this.flyover.group);
      for (const c of this.flyover.colliders) ctx.collision.remove(c.id);
      ctx.collision.removeGround('world-flyover');
      this.flyover.dispose();
    }
    ctx.collision.removeGround('world-footpaths');
    this.treeRenderer?.dispose();
    if (this.farGround) { ctx.scene.remove(this.farGround); this.farGround.geometry.dispose(); }
    if (this.debugGrid) { ctx.scene.remove(this.debugGrid); this.debugGrid.geometry.dispose(); }
    this.mats.dispose();
  }
}
