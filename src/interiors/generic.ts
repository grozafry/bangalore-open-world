// Finds enterable places (POIs) in the loaded world cells and runs a generic Tier G interior for the ones near the player.
// Each venue is a normal VenueDef generated in memory by templates.ts and driven by the same VenueRuntime as Bob's Bar.
import type { GameContext } from '../core/context';
import type { Building, Poi, Vec2 } from '../core/types';
import { buildFrame, polygonCentroid, type VenueFrame } from './frame';
import type { VenueDef } from './schema';
import { generateBuildingVenue, levelFromTags, templateFor, type TemplateInput } from './templates';
import { VenueRuntime } from './venue';

export const GENERIC_LOAD_M = 40; // build a venue when the player is this close to its door
export const GENERIC_UNLOAD_M = 80; // free it beyond this (never while the player is inside)
export const GENERIC_MAX_LOADED = 6;
const PREPARE_M = 90; // generate the (cheap, ~1 ms) VenueDef this far from the building centre
const SCAN_S = 0.5;
const MAX_PREPARE_PER_SCAN = 4;
const MAX_BUILD_STEPS_PER_FRAME = 2;

interface Rec {
  pois: Poi[]; // every enterable place in the building, by id; they become units of one venue
  building: Building;
  centre: Vec2;
  state: 'new' | 'ready' | 'rejected';
  def?: VenueDef;
  frame?: VenueFrame;
  door?: Vec2; // world position of the street side of the door
  rt?: VenueRuntime;
}

export class GenericVenues {
  private recs = new Map<string, Rec>(); // by buildingId: one generic venue per building
  private seen = new Set<string>(); // POI ids already looked at
  private scanT = 0;
  private reserved: Set<string>;

  constructor(private ctx: GameContext, reservedBuildingIds: Iterable<string>) {
    this.reserved = new Set(reservedBuildingIds);
  }

  private dist(x: number, z: number): number {
    const p = this.ctx.player.position;
    return Math.hypot(p.x - x, p.z - z);
  }

  private scan() {
    const world = this.ctx.api.world;
    if (!world) return;
    const pois = world.loadedPois().filter((p) => !this.seen.has(p.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const poi of pois) {
      if (!poi.buildingId || !templateFor(poi.category) || this.reserved.has(poi.buildingId)) { this.seen.add(poi.id); continue; }
      const building = world.getBuilding(poi.buildingId);
      if (!building) continue; // its cell is not built yet; look again next scan
      this.seen.add(poi.id);
      const rec = this.recs.get(building.id);
      if (rec) { if (rec.state === 'new') rec.pois.push(poi); continue; } // joins the building's units
      this.recs.set(building.id, { pois: [poi], building, centre: polygonCentroid(building.footprint), state: 'new' });
    }
    let prepared = 0;
    for (const r of this.recs.values()) {
      if (r.state !== 'new' || prepared >= MAX_PREPARE_PER_SCAN) continue;
      if (this.dist(r.centre[0], r.centre[1]) > PREPARE_M) continue;
      prepared++;
      const frame = buildFrame(r.building.footprint, this.ctx.roads, r.building.frontage, { x: r.pois[0].x, z: r.pois[0].z });
      const inputs: TemplateInput[] = r.pois.map((p) => ({
        poiId: p.id, registryId: p.registryId, osmId: p.osmId, name: p.name, category: p.category,
        buildingId: r.building.id, anchor: { x: p.x, z: p.z }, seed: r.building.seed, frontageRoad: r.building.frontage,
        level: levelFromTags(p.tags), levels: r.building.levels,
      }));
      const gen = generateBuildingVenue(inputs, frame);
      const def = gen?.def;
      if (!def) { r.state = 'rejected'; continue; }
      r.def = def; r.frame = frame; r.state = 'ready';
      r.door = frame.toWorld(def.portals[0].outside);
    }
  }

  private loaded(): Rec[] {
    const out: Rec[] = [];
    for (const r of this.recs.values()) if (r.rt) out.push(r);
    return out;
  }

  private unloadRec(r: Rec) {
    r.rt?.dispose();
    r.rt = undefined;
  }

  update(dt: number) {
    this.scanT -= dt;
    if (this.scanT <= 0) { this.scanT = SCAN_S; this.scan(); }

    let loadedCount = 0;
    for (const r of this.recs.values()) {
      if (r.state !== 'ready') continue;
      const d = this.dist(r.door![0], r.door![1]);
      if (r.rt) {
        if (!r.rt.active && d > GENERIC_UNLOAD_M) this.unloadRec(r);
        else loadedCount++;
      }
    }
    // load the nearest first, evicting the farthest idle venue when full
    const wanted: { r: Rec; d: number }[] = [];
    for (const r of this.recs.values()) {
      if (r.state !== 'ready' || r.rt) continue;
      const d = this.dist(r.door![0], r.door![1]);
      if (d < GENERIC_LOAD_M) wanted.push({ r, d });
    }
    wanted.sort((a, b) => a.d - b.d);
    for (const { r, d } of wanted) {
      if (loadedCount >= GENERIC_MAX_LOADED) {
        let far: Rec | undefined, farD = d;
        for (const o of this.loaded()) {
          if (o.rt!.active) continue;
          const od = this.dist(o.door![0], o.door![1]);
          if (od > farD) { far = o; farD = od; }
        }
        if (!far) break;
        this.unloadRec(far);
        loadedCount--;
      }
      r.rt = new VenueRuntime(r.def!, r.frame!, this.ctx);
      r.rt.preload();
      loadedCount++;
    }

    let steps = 0;
    for (const r of this.loaded()) {
      if (!r.rt!.ready && steps < MAX_BUILD_STEPS_PER_FRAME) { r.rt!.stepBuild(); steps++; }
      r.rt!.update(dt);
    }
  }

  lateUpdate() {
    for (const r of this.loaded()) r.rt!.lateUpdate();
  }

  runtimes(): VenueRuntime[] {
    return this.loaded().map((r) => r.rt!);
  }

  active(): VenueRuntime | undefined {
    return this.loaded().find((r) => r.rt!.active)?.rt;
  }

  stats() {
    let ready = 0;
    for (const r of this.recs.values()) if (r.state === 'ready') ready++;
    return { known: this.recs.size, ready, loaded: this.loaded().length };
  }

  venues() {
    return this.loaded().map((r) => ({ id: r.def!.id, loaded: true, active: r.rt!.active, tier: r.def!.fidelityTier, status: r.def!.verification.status }));
  }

  dispose() {
    for (const r of this.recs.values()) this.unloadRec(r);
    this.recs.clear();
  }
}
