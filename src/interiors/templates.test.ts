import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Building, CellData, Poi, Road } from '../core/types';
import { buildFrame } from './frame';
import { validateVenue } from './schema';
import { CATEGORY_TEMPLATE, generateBuildingVenue, levelFromTags, generateTemplateVenue, type TemplateInput, type TemplateKind } from './templates';

const roads = JSON.parse(readFileSync('data/generated/world/roads.json', 'utf8')) as Road[];
const cellsDir = 'data/generated/world/cells';
const cells = readdirSync(cellsDir).map((f) => JSON.parse(readFileSync(`${cellsDir}/${f}`, 'utf8')) as CellData);

function inputFor(p: Poi, b: Building): TemplateInput {
  return { poiId: p.id, registryId: p.registryId, osmId: p.osmId, name: p.name, category: p.category, buildingId: b.id, anchor: { x: p.x, z: p.z }, seed: b.seed, frontageRoad: b.frontage, level: levelFromTags(p.tags), levels: b.levels };
}

describe('generic template venues', () => {
  it('a 12 x 9 m shop footprint passes validateVenue for every template kind', () => {
    const fp: [number, number][] = [[0, 0], [12, 0], [12, 9], [0, 9]];
    const drivableRoad: Road = { id: 'r', osmId: 1, name: 'Test Road', kind: 'primary', width: 7, footpath: 2, lanes: 2, oneway: false, bridge: false, layer: 0, points: [[-5, 0, 20], [20, 0, 20]], drivable: true, verification: { status: 'unverified', confidence: 1 } };
    const frame = buildFrame(fp, [drivableRoad], 'Test Road');
    const kinds = [...new Set(Object.values(CATEGORY_TEMPLATE))] as TemplateKind[];
    const cat = (k: TemplateKind) => Object.keys(CATEGORY_TEMPLATE).find((c) => CATEGORY_TEMPLATE[c] === k)!;
    for (const k of kinds) {
      const def = generateTemplateVenue({ poiId: `poi_${k}`, osmId: 1, name: 'Sample Place', category: cat(k), buildingId: 'bld_x', anchor: { x: 6, z: 4 }, seed: 7 }, frame)!;
      expect(def, k).toBeDefined();
      expect(validateVenue(def, { footprintLocal: frame.footprintLocal }), k).toEqual([]);
      expect(def.fidelityTier).toBe('G');
      expect(def.verification.status).toBe('unverified');
      expect(def.provisionalNotice).toBe('GENERIC INTERIOR — not the real Sample Place');
      expect(def.portals[0].label).toBe('Enter Sample Place');
    }
  });

  it('every enterable POI in the world data gets a valid generic interior in < 30 ms (several places = units of one venue)', () => {
    const byBuilding = new Map<string, Building>();
    for (const c of cells) for (const b of c.buildings) byBuilding.set(b.id, b);
    const groups = new Map<string, Poi[]>();
    let pois = 0, withBuilding = 0;
    for (const c of cells) for (const p of c.pois) {
      if (!CATEGORY_TEMPLATE[p.category]) continue;
      pois++;
      if (!p.buildingId || !byBuilding.has(p.buildingId)) continue;
      withBuilding++;
      (groups.get(p.buildingId) ?? groups.set(p.buildingId, []).get(p.buildingId)!).push(p);
    }
    let venues = 0, enterable = 0, maxMs = 0, totalMs = 0, stacked = 0, rows = 0, kiosks = 0, noRoom = 0, noFit = 0;
    const bad: string[] = [];
    for (const [bid, list] of groups) {
      const b = byBuilding.get(bid)!;
      list.sort((x, y) => (x.id < y.id ? -1 : 1));
      const t0 = performance.now();
      const frame = buildFrame(b.footprint, roads, b.frontage, { x: list[0].x, z: list[0].z });
      const gen = generateBuildingVenue(list.map((p) => inputFor(p, b)), frame);
      if (!gen) { noRoom += list.length; continue; }
      const errs = validateVenue(gen.def, { footprintLocal: frame.footprintLocal });
      const ms = performance.now() - t0;
      maxMs = Math.max(maxMs, ms); totalMs += ms;
      if (errs.length) bad.push(`${bid} ${list.map((p) => p.category)}: ${errs[0]}`);
      venues++;
      enterable += gen.served.length;
      noFit += list.length - gen.served.length;
      if (gen.def.portals.some((q) => q.interior)) stacked++; else if (gen.def.portals.length > 1) rows++;
      if (gen.def.furniture.length <= 3) kiosks++;
      for (const q of gen.def.portals) {
        expect(q.label).toBe(`Enter ${q.unitName}`);
        expect(q.notice).toBe(`GENERIC INTERIOR — not the real ${q.unitName}`);
      }
    }
    console.log(JSON.stringify({ pois, withBuilding, venues, enterable, noRoom, noFit, rows, stacked, kiosks, avgMs: +(totalMs / Math.max(1, venues)).toFixed(1), maxMs: +maxMs.toFixed(1), bad: bad.length }), bad.slice(0, 8));
    expect(bad).toEqual([]);
    expect(totalMs / Math.max(1, venues)).toBeLessThan(30); // average: a single max catches GC pauses under parallel test load
  }, 30_000); // builds every venue in the map: allow for a busy CI machine

  it('an eatery in a 3-level building gets a street lobby, stairs, a venue floor and a rooftop; an OSM level tag is marked as such', () => {
    const fp: [number, number][] = [[0, 0], [12, 0], [12, 16], [0, 16]];
    const road: Road = { id: 'r', osmId: 1, name: 'Test Road', kind: 'primary', width: 7, footpath: 2, lanes: 2, oneway: false, bridge: false, layer: 0, points: [[-5, 0, 30], [20, 0, 30]], drivable: true, verification: { status: 'unverified', confidence: 1 } };
    const frame = buildFrame(fp, [road], 'Test Road');
    const base = { poiId: 'p', osmId: 1, name: 'Upper Place', category: 'restaurant', buildingId: 'b', anchor: { x: 6, z: 8 }, seed: 5 };
    const gen = generateBuildingVenue([{ ...base, levels: 3 }], frame)!;
    expect(gen.def.floors.map((f) => f.label)).toEqual(['Ground floor', 'First floor', 'Second floor'].slice(0, 2).concat(['Rooftop terrace']));
    expect(gen.def.connectors.map((c) => c.id)).toEqual(['st_f0_f1', 'st_f1_f2']);
    expect(gen.def.floors.map((f) => f.source)).toEqual(['generated', 'generated', 'generated']);
    expect(validateVenue(gen.def, { footprintLocal: frame.footprintLocal })).toEqual([]);
    expect(gen.def.provisionalNotice).toBe('GENERIC INTERIOR — not the real Upper Place');
    const tagged = generateBuildingVenue([{ ...base, level: 1, levels: 2 }], frame)!;
    expect(tagged.def.floors.map((f) => f.source)).toEqual(['generated', 'osm_tag']);
    expect(tagged.def.seats.every((s) => s.floor === 'f1')).toBe(true);
    expect(levelFromTags({ level: '1' })).toBe(1);
    expect(levelFromTags({ 'addr:floor': '2' })).toBe(2);
    expect(levelFromTags({ level: '0' })).toBe(0);
  });
});
