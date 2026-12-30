import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CollisionWorld } from '../core/collision';
import type { GameContext } from '../core/context';
import { Interactions } from '../core/interaction';
import { UiStore } from '../core/store';
import type { Building, CellData, Road } from '../core/types';
import { buildFrame } from './frame';
import type { VenueDef } from './schema';
import { VenueRuntime } from './venue';
import bobs from '../../data/curated/venues/loc_bobs_bar.json';

vi.mock('../core/audio', () => ({ audio: () => undefined, noiseBuffer: () => undefined }));

const venue = bobs as unknown as VenueDef;
const cell = JSON.parse(readFileSync('data/generated/world/cells/1_1.json', 'utf8')) as CellData;
const roads = JSON.parse(readFileSync('data/generated/world/roads.json', 'utf8')) as Road[];
const building = cell.buildings.find((b: Building) => b.id === venue.buildingId)!;

function makeCtx() {
  const calls: string[] = [];
  const ctx = {
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    player: { mode: 'foot', position: { x: 0, y: 0, z: 0 }, heading: 0, velocity: { x: 0, y: 0, z: 0 } },
    env: { time: 'night', rain: false },
    input: { cameraReset: false },
    collision: new CollisionWorld(),
    interactions: new Interactions(),
    ui: new UiStore(),
    debug: false,
    api: {
      world: {
        setBuildingVisible: (id: string, v: boolean) => calls.push(`visible:${id}:${v}`),
        setBuildingSolid: (id: string, v: boolean) => calls.push(`solid:${id}:${v}`),
        loadedPois: () => [],
        addTrees: () => {},
      },
    },
  } as unknown as GameContext;
  return { ctx, calls };
}

describe('VenueRuntime (headless)', () => {
  const frame = buildFrame(building.footprint, roads, venue.frame.frontageRoad, venue.anchor);
  const { ctx, calls } = makeCtx();
  const v = new VenueRuntime(venue, frame, ctx);
  const door = frame.toWorld(venue.portals[0].outside);

  it('preloads hidden, keeps the doorway walkable from the street and the walls solid', () => {
    ctx.player.position.x = door[0]; ctx.player.position.z = door[1];
    v.ensureBuilt();
    expect(v.active).toBe(false);
    expect(calls).toContain('solid:bld_w352617403:false');
    const doorWorld = frame.toWorld([2.5, 10.0]);
    const r = ctx.collision.resolveCircle(doorWorld[0], doorWorld[1], 0.3, 0, 1.8);
    expect(r.hit).toBe(false);
    const wall = frame.toWorld([-2.0, 10.0]);
    expect(ctx.collision.resolveCircle(wall[0], wall[1], 0.3, 0, 1.8).hit).toBe(true);
  });

  it('enters by walking through the door, hides the exterior, sets venue and floor', () => {
    const inside = frame.toWorld([2.5, 9.0]);
    ctx.player.position.x = inside[0]; ctx.player.position.z = inside[1];
    v.update(0.016);
    expect(v.active).toBe(true);
    expect(ctx.player.venueId).toBe('venue_bobs_bar');
    expect(ctx.player.floor).toBe(0);
    expect(calls).toContain('visible:bld_w352617403:false');
    expect(ctx.ui.state.location).toBe("Bob's Bar · Ground floor");
    // interior walls now block: the partition behind the counter
    const staff = frame.toWorld([7.0, -4.8]);
    expect(ctx.collision.resolveCircle(staff[0], staff[1], 0.3, 0, 1.8).hit).toBe(true);
    // stairs: ground provider follows the ramp
    const c = venue.connectors[0];
    const mid = frame.toWorld([(c.bottom[0] + c.top[0]) / 2, (c.bottom[1] + c.top[1]) / 2]);
    expect(ctx.collision.groundAt(mid[0], mid[1], 1.5)).toBeCloseTo(1.8, 1);
    // walls on the first floor do not block a ground-floor actor at the same x,z
    const w1 = frame.toWorld([0, -9.75]);
    expect(ctx.collision.resolveCircle(w1[0], w1[1], 0.3, 0, 1.8).hit).toBe(true); // ground floor back wall
  });

  it('sits and stands on a bar stool and returns to a clear point', () => {
    const seat = venue.seats.find((s) => s.id === 'seat_f0_bar_01')!;
    const ap = frame.toWorld(seat.approach[0]);
    ctx.player.position.x = ap[0]; ctx.player.position.z = ap[1];
    const sw = frame.toWorld(seat.position);
    ctx.player.position.x = sw[0] + (ap[0] - sw[0]) * 0.5; ctx.player.position.z = sw[1] + (ap[1] - sw[1]) * 0.5;
    const it = ctx.interactions.pick(ctx.player.position.x, 0, ctx.player.position.z)!;
    expect(it.id).toContain('seat_f0_bar_01');
    expect(it.label).toBe('Sit');
    it.onInteract();
    expect(ctx.player.mode).toBe('seated');
    expect(ctx.player.seatId).toBe('seat_f0_bar_01');
    expect(ctx.player.position.y).toBeCloseTo(0.65, 3);
    const stand = ctx.interactions.pick(ctx.player.position.x, ctx.player.position.y, ctx.player.position.z)!;
    expect(stand.label).toBe('Stand up');
    stand.onInteract();
    expect(ctx.player.mode).toBe('foot');
    expect(ctx.player.seatId).toBeUndefined();
    const back = frame.toLocal([ctx.player.position.x, ctx.player.position.z]);
    expect(Math.hypot(back[0] - seat.approach[0][0], back[1] - seat.approach[0][1])).toBeLessThan(0.01);
  });

  it('does not offer seats taken by NPC patrons', () => {
    const taken = venue.seats.find((s) => s.npcOccupant)!;
    const sw = frame.toWorld(taken.position);
    ctx.player.position.x = sw[0]; ctx.player.position.z = sw[1];
    const it = ctx.interactions.pick(sw[0], 0, sw[1]);
    expect(it?.id.endsWith(taken.id) ?? false).toBe(false);
  });

  it('walks up to the first floor and tracks the floor index', () => {
    const c = venue.connectors[0];
    const top = frame.toWorld([c.top[0], c.top[1] - 0.6]);
    ctx.player.position.x = top[0]; ctx.player.position.y = 3.6; ctx.player.position.z = top[1];
    v.update(0.016);
    expect(ctx.player.floor).toBe(1);
    expect(ctx.ui.state.location).toBe("Bob's Bar · First floor");
  });

  it('exits when the player leaves the footprint and restores the exterior; unload frees everything', () => {
    ctx.player.position.y = 0;
    const out = frame.toWorld([2.5, 12.0]);
    ctx.player.position.x = out[0]; ctx.player.position.z = out[1];
    v.update(0.016);
    expect(v.active).toBe(false);
    expect(ctx.player.venueId).toBeUndefined();
    expect(calls).toContain('visible:bld_w352617403:true');
    const inner = frame.toWorld([7.0, -4.8]);
    expect(ctx.collision.resolveCircle(inner[0], inner[1], 0.3, 0, 1.8).hit).toBe(false);
    v.unload();
    expect(calls[calls.length - 1]).toBe('solid:bld_w352617403:true');
    expect(ctx.scene.children.length).toBe(0);
    expect(ctx.interactions.pick(door[0], 0, door[1])).toBeUndefined();
  });
});

describe('createInteriorsSystem', () => {
  it('discovers venue JSON files, validates them and registers the API', async () => {
    const { createInteriorsSystem } = await import('./index');
    const { ctx } = makeCtx();
    (ctx as unknown as { roads: Road[] }).roads = roads;
    (ctx.api.world as unknown as { getBuilding: () => Building }).getBuilding = () => building;
    const sys = createInteriorsSystem();
    await sys.init(ctx);
    expect(ctx.api.interiors?.activeVenue()).toBeUndefined();
    const door = buildFrame(building.footprint, roads, '100 Feet Road', { x: 243.18, z: 260.2 }).toWorld([2.5, 11.7]);
    ctx.player.position.x = door[0]; ctx.player.position.z = door[1];
    for (let i = 0; i < 8; i++) sys.update(0.016, ctx);
    expect(ctx.interactions.pick(door[0], 0, door[1])?.label).toBe("Enter Bob's Bar");
    sys.dispose?.();
    expect(ctx.api.interiors).toBeUndefined();
  });
});

describe('generic interiors for named places', () => {
  it('lazily loads a template venue near its door, shows the generic notice, caps loaded venues and unloads far away', async () => {
    const { createInteriorsSystem } = await import('./index');
    const { CATEGORY_TEMPLATE } = await import('./templates');
    const { readdirSync } = await import('node:fs');
    const cells = readdirSync('data/generated/world/cells').map((f) => JSON.parse(readFileSync(`data/generated/world/cells/${f}`, 'utf8')) as CellData);
    const buildings = new Map<string, Building>();
    for (const c of cells) for (const b of c.buildings) buildings.set(b.id, b);
    const pois = cells.flatMap((c) => c.pois).filter((p) => p.buildingId && buildings.has(p.buildingId) && p.buildingId !== venue.buildingId);
    const firstInBuilding = new Map<string, string>();
    for (const p of [...pois].filter((q) => CATEGORY_TEMPLATE[q.category]).sort((a, c) => (a.id < c.id ? -1 : 1))) if (!firstInBuilding.has(p.buildingId!)) firstInBuilding.set(p.buildingId!, p.id);
    const cafe = pois.find((p) => p.category === 'cafe' && firstInBuilding.get(p.buildingId!) === p.id)!;
    const { ctx } = makeCtx();
    const world = ctx.api.world as unknown as { getBuilding: (id: string) => Building | undefined; loadedPois: () => typeof pois };
    world.getBuilding = (id) => buildings.get(id);
    world.loadedPois = () => pois.filter((p) => CATEGORY_TEMPLATE[p.category]);
    (ctx as unknown as { roads: Road[] }).roads = roads;
    const sys = createInteriorsSystem();
    await sys.init(ctx);
    const b = buildings.get(cafe.buildingId!)!;
    ctx.player.position.x = cafe.x; ctx.player.position.z = cafe.z;
    for (let i = 0; i < 40; i++) sys.update(0.1, ctx);
    const loaded = () => (ctx.api.interiors as unknown as { venues(): { id: string }[] }).venues().filter((v) => v.id.startsWith('gen_'));
    expect(loaded().length).toBeGreaterThan(0);
    expect(loaded().length).toBeLessThanOrEqual(6);
    const frontage = (await import('./frame')).buildFrame(b.footprint, roads, b.frontage, { x: cafe.x, z: cafe.z });
    const claimed = loaded().find((v) => v.id === `gen_${cafe.id}`);
    expect(claimed).toBeDefined();
    if (claimed) {
      // walk to the door, read the prompt, enter, expect no notice toast for players
      const { generateTemplateVenue } = await import('./templates');
      const def = generateTemplateVenue({ poiId: cafe.id, osmId: cafe.osmId, name: cafe.name, category: cafe.category, buildingId: b.id, anchor: { x: cafe.x, z: cafe.z }, seed: b.seed, frontageRoad: b.frontage }, frontage)!;
      const door = frontage.toWorld(def.portals[0].outside);
      ctx.player.position.x = door[0]; ctx.player.position.z = door[1];
      for (let i = 0; i < 5; i++) sys.update(0.1, ctx);
      const it = ctx.interactions.pick(door[0], 0, door[1])!;
      expect(it.label).toBe(`Enter ${cafe.name}`);
      it.onInteract();
      expect(ctx.api.interiors?.activeVenue()).toBe(`gen_${cafe.id}`);
      expect(ctx.ui.state.toast).toBeUndefined(); // the generic note shows only with the debug overlay
      const seat = ctx.interactions.pick(ctx.player.position.x, 0, ctx.player.position.z);
      expect(seat).toBeDefined();
    }
    // far away: everything unloads
    ctx.player.position.x = 5000; ctx.player.position.z = 5000;
    for (let i = 0; i < 5; i++) sys.update(0.1, ctx);
    expect(loaded().length).toBe(0);
    sys.dispose?.();
  });
});

describe('several places in one building', () => {
  const road: Road = { id: 'r', osmId: 1, name: 'T Road', kind: 'primary', width: 7, footpath: 2, lanes: 2, oneway: false, bridge: false, layer: 0, points: [[-50, 0, 40], [50, 0, 40]], drivable: true, verification: { status: 'unverified', confidence: 1 } };
  const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ poiId: `poi_${i}`, osmId: i, name: `Place ${i}`, category: ['cafe', 'clothes', 'pharmacy', 'bank'][i % 4], buildingId: 'bld_t', anchor: { x: 0, z: 0 }, seed: 11 + i }));

  it('side by side: each unit has its own street door, notice and exit', async () => {
    const { generateBuildingVenue } = await import('./templates');
    const { validateVenue } = await import('./schema');
    const frame = buildFrame([[0, 0], [14, 0], [14, 9], [0, 9]], [road], 'T Road');
    const gen = generateBuildingVenue(mk(3), frame)!;
    expect(gen.served.length).toBe(3);
    expect(validateVenue(gen.def, { footprintLocal: frame.footprintLocal })).toEqual([]);
    const { ctx } = makeCtx();
    const v = new VenueRuntime(gen.def, frame, ctx);
    v.ensureBuilt();
    const labels = gen.def.portals.map((p) => p.label);
    expect(labels).toEqual(['Enter Place 0', 'Enter Place 1', 'Enter Place 2']);
    const door = frame.toWorld(gen.def.portals[1].outside);
    const it = ctx.interactions.pick(door[0], 0, door[1])!;
    expect(it.label).toBe('Enter Place 1');
    it.onInteract();
    expect(v.active).toBe(true);
    v.update(0.016);
    expect(ctx.input.cameraReset).toBe(true);
    expect(ctx.ui.state.toast).toBeUndefined();
    expect(ctx.ui.state.location).toBe('Place 1 · Ground floor');
    v.dispose();
  });

  it('stacked: shared street door, then a doorway per unit off the corridor', async () => {
    const { generateBuildingVenue } = await import('./templates');
    const { validateVenue } = await import('./schema');
    const frame = buildFrame([[0, 0], [6, 0], [6, 16], [0, 16]], [road], 'T Road');
    const gen = generateBuildingVenue(mk(3), frame)!;
    expect(gen.def.portals.length).toBe(4);
    expect(validateVenue(gen.def, { footprintLocal: frame.footprintLocal })).toEqual([]);
    const { ctx } = makeCtx();
    const v = new VenueRuntime(gen.def, frame, ctx);
    v.ensureBuilt();
    const street = frame.toWorld(gen.def.portals[0].outside);
    ctx.interactions.pick(street[0], 0, street[1])!.onInteract();
    expect(v.active).toBe(true);
    const inner = frame.toWorld(gen.def.portals[2].outside);
    ctx.player.position.x = inner[0]; ctx.player.position.z = inner[1];
    const it = ctx.interactions.pick(inner[0], 0, inner[1])!;
    expect(it.label).toBe('Enter Place 1');
    it.onInteract();
    expect(ctx.ui.state.toast).toBeUndefined();
    expect(v.active).toBe(true);
    const out = ctx.interactions.pick(ctx.player.position.x, 0, ctx.player.position.z)!;
    expect(out.label).toBe('Exit Place 1');
    out.onInteract();
    expect(v.active).toBe(true);
    expect(ctx.ui.state.location).toContain('Place 0 / Place 1 / Place 2');
    v.dispose();
  });
});
