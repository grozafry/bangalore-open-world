import type { GameContext, InteriorsApi, System } from '../core/context';
import type { Building, CellData, DebugInfo } from '../core/types';
import { updateBouncers } from './bouncers';
import { buildFrame } from './frame';
import { streetFrontFor, type StreetFront } from './fronts';
import { GenericVenues } from './generic';
import { validateVenue, type VenueDef } from './schema';
import { PRELOAD_M, UNLOAD_M, VenueRuntime } from './venue';
import { OutsideMusic } from './venueMusic';

export { validateVenue } from './schema';
export type { VenueDef } from './schema';

// Every venue is one JSON file; adding a venue means adding a file here.
const venueFiles = import.meta.glob<VenueDef>('/data/curated/venues/*.json', { eager: true, import: 'default' });

/** Extra methods on top of InteriorsApi that the debug overlay can use. */
export interface InteriorsDebugApi extends InteriorsApi {
  debugInfo(): DebugInfo | undefined;
  venues(): { id: string; loaded: boolean; active: boolean; tier: string; status: string }[];
}

async function findBuilding(ctx: GameContext, v: VenueDef): Promise<Building | undefined> {
  const loaded = ctx.api.world?.getBuilding(v.buildingId);
  if (loaded) return loaded;
  const cs = ctx.manifest.cellSize;
  const cx = Math.floor(v.anchor.x / cs), cz = Math.floor(v.anchor.z / cs);
  const order: [number, number][] = [[0, 0], [0, -1], [-1, 0], [-1, -1], [1, 0], [0, 1], [1, 1], [-1, 1], [1, -1]];
  for (const [dx, dz] of order) {
    try {
      const r = await fetch(`/world/cells/${cx + dx}_${cz + dz}.json`);
      if (!r.ok) continue;
      const cell = (await r.json()) as CellData;
      const b = cell.buildings.find((x) => x.id === v.buildingId);
      if (b) return b;
    } catch { /* try the next cell */ }
  }
  return undefined;
}

export function createInteriorsSystem(): System {
  const venues: VenueRuntime[] = [];
  const bouncerCool = new Map<string, number>();
  const fronts: StreetFront[] = [];
  let generic: GenericVenues | undefined;
  let ctxRef: GameContext | undefined;
  const outside = new OutsideMusic();
  let musicT = 0;

  return {
    name: 'interiors',
    async init(ctx) {
      ctxRef = ctx;
      await Promise.all(Object.entries(venueFiles).map(async ([file, def]) => {
        const b = await findBuilding(ctx, def);
        if (!b) { console.error(`[interiors] ${file}: building ${def.buildingId} not found; venue disabled`); return; }
        const frame = buildFrame(b.footprint, ctx.roads, def.frame.frontageRoad, def.anchor);
        const errs = validateVenue(def, { footprintLocal: frame.footprintLocal });
        if (errs.length) { console.error(`[interiors] ${file} failed validation; venue disabled:\n` + errs.join('\n')); return; }
        venues.push(new VenueRuntime(def, frame, ctx));
        const front = streetFrontFor(def, frame);
        if (front) { ctx.scene.add(front.group); front.colliders.forEach((c) => ctx.collision.add(c)); if (front.trees.length) ctx.api.world?.addTrees(`front:${def.id}`, front.trees); fronts.push(front); }
      }));
      // Hand-authored JSON always wins: its building is never given a template interior.
      generic = new GenericVenues(ctx, Object.values(venueFiles).map((d) => d.buildingId));
      const api: InteriorsDebugApi = {
        activeVenue: () => (venues.find((v) => v.active) ?? generic?.active())?.def.id,
        debugInfo: () => (venues.find((v) => v.active) ?? generic?.active())?.debugInfo(),
        venueToWorld: (id, x, z) => { const v = venues.find((q) => q.def.id === id); return v ? (v.frame.toWorld([x, z]) as [number, number]) : undefined; },
        venueHeading: (id, h) => venues.find((q) => q.def.id === id)?.frame.headingToWorld(h),
        enterAt: (id, x, z, h) => {
          const v = venues.find((q) => q.def.id === id);
          if (!v) return false;
          for (const o of venues) if (o !== v && o.active) o.exit();
          generic?.active()?.exit();
          v.enterAt([x, z], h);
          return true;
        },
        counterStaff: () => (venues.find((v) => v.active) ?? generic?.active())?.counterStaff(),
        leave: () => { for (const v of venues) if (v.active) v.exit(); generic?.active()?.exit(); },
        venues: () => [
          ...venues.map((v) => ({ id: v.def.id, loaded: v.loaded, active: v.active, tier: v.def.fidelityTier, status: v.def.verification.status })),
          ...(generic?.venues() ?? []),
        ],
      };
      ctx.api.interiors = api;
    },
    update(dt) {
      for (const v of venues) {
        const d = v.distance();
        if (!v.loaded && d < PRELOAD_M) v.preload();
        else if (v.loaded && !v.active && d > UNLOAD_M) v.unload();
        if (v.loaded && !v.ready) v.stepBuild();
        v.update(dt);
      }
      generic?.update(dt);
      for (const f of fronts) f.update();
      if (ctxRef) updateBouncers(ctxRef, [...venues, ...(generic?.runtimes() ?? [])], bouncerCool, dt);
      musicT -= dt;
      if (musicT <= 0 && ctxRef) {
        musicT = 0.25;
        const all = [...venues, ...(generic?.runtimes() ?? [])];
        outside.update(ctxRef.player.position, all.some((v) => v.active), all.filter((v) => v.ready).map((v) => v.musicSource()));
      }
    },
    lateUpdate() {
      for (const v of venues) v.lateUpdate();
      generic?.lateUpdate();
    },
    dispose() {
      outside.stop();
      generic?.dispose();
      generic = undefined;
      venues.forEach((v) => v.dispose());
      venues.length = 0;
      for (const f of fronts) { ctxRef?.scene.remove(f.group); f.colliders.forEach((c) => ctxRef?.collision.remove(c.id)); }
      fronts.length = 0;
      if (ctxRef?.api.interiors) ctxRef.api.interiors = undefined;
    },
  };
}
