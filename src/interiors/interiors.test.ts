import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Building, CellData, Road } from '../core/types';
import { buildFrame } from './frame';
import { groundHeightLocal, reachabilityReport } from './layout';
import { validateVenue, type VenueDef } from './schema';
import bobs from '../../data/curated/venues/loc_bobs_bar.json';

const venue = bobs as unknown as VenueDef;
const cell = JSON.parse(readFileSync('data/generated/world/cells/1_1.json', 'utf8')) as CellData;
const roads = JSON.parse(readFileSync('data/generated/world/roads.json', 'utf8')) as Road[];
const building = cell.buildings.find((b: Building) => b.id === venue.buildingId)!;
const frame = buildFrame(building.footprint, roads, venue.frame.frontageRoad, venue.anchor);

describe('Bob\'s Bar provisional venue', () => {
  it('is honestly labelled', () => {
    expect(venue.fidelityTier).toBe('P');
    expect(venue.verification.status).toBe('unverified');
    expect(venue.verification.notes).toMatch(/placeholder/i);
    expect(venue.missionAnchors.every((a) => !a.enabledForGameplay)).toBe(true);
  });

  it('puts the street door on the wall that carries the Bob\'s Bar sign', () => {
    const outside = frame.toWorld(venue.portals[0].outside);
    const inside = frame.toWorld(venue.portals[0].inside);
    // the sign hangs on the east wall (x about 242.4, facing 100 Feet Road, nearest the map point); the door opens out of it
    expect(outside[0]).toBeGreaterThan(242.9);
    expect(outside[0]).toBeGreaterThan(inside[0]);
    expect(frame.frontageRoad).toBe('100 Feet Road');
    const back = frame.toLocal(frame.toWorld([3, -4]));
    expect(back[0]).toBeCloseTo(3, 6);
    expect(back[1]).toBeCloseTo(-4, 6);
  });

  it('passes schema validation, including reachability of every seat from the street', () => {
    expect(validateVenue(venue, { footprintLocal: frame.footprintLocal })).toEqual([]);
  });

  it('flood fill reaches both floors through the stair', () => {
    const rep = reachabilityReport(venue, frame.footprintLocal);
    expect(rep.unreachable).toEqual([]);
    expect(rep.cells).toBeGreaterThan(9000);
    const walled = JSON.parse(JSON.stringify(venue)) as VenueDef;
    walled.connectors = []; // remove the stair: terrace seats become unreachable
    expect(reachabilityReport(walled, frame.footprintLocal).unreachable.join()).toMatch(/seat seat_f1/);
  });

  it('rejects a venue that claims verification while Tier P', () => {
    const bad = { ...venue, verification: { ...venue.verification, status: 'field_verified' as const } };
    expect(validateVenue(bad, { footprintLocal: frame.footprintLocal }).join('\n')).toMatch(/Tier P/);
  });

  it('rejects an enabled mission anchor and an unreachable seat', () => {
    const bad = JSON.parse(JSON.stringify(venue)) as VenueDef;
    bad.missionAnchors[0].enabledForGameplay = true;
    bad.seats[0].approach = [[0, -9]];
    const errs = validateVenue(bad, { footprintLocal: frame.footprintLocal }).join('\n');
    expect(errs).toMatch(/must stay disabled/);
    expect(errs).toMatch(/seat seat_f0_bar_01 approach/);
  });

  it('stairs form a continuous ramp between floors', () => {
    const c = venue.connectors[0];
    const mid: [number, number] = [(c.bottom[0] + c.top[0]) / 2, (c.bottom[1] + c.top[1]) / 2];
    expect(groundHeightLocal(venue, c.bottom, 0)).toBeCloseTo(0, 5);
    expect(groundHeightLocal(venue, mid, 1.5)).toBeCloseTo(1.8, 1);
    expect(groundHeightLocal(venue, c.top, 3.0)).toBeCloseTo(3.6, 5);
    // an actor on the ground floor beside the stair does not get lifted to the first floor
    expect(groundHeightLocal(venue, [0, 3], 0)).toBe(0);
    expect(groundHeightLocal(venue, [0, 3], 3.6)).toBe(3.6);
  });
});
