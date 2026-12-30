import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CollisionWorld } from '../core/collision';
import type { GameContext } from '../core/context';
import { Interactions } from '../core/interaction';
import { UiStore } from '../core/store';
import type { Building, CellData, Road } from '../core/types';
import { GREETINGS, ORDER_LINES } from './greetings';
import { buildFrame } from './frame';
import type { VenueDef } from './schema';
import { VenueRuntime } from './venue';
import bobs from '../../data/curated/venues/loc_bobs_bar.json';

vi.mock('../core/audio', () => ({ audio: () => undefined, noiseBuffer: () => undefined }));

const venue = bobs as unknown as VenueDef;
const cell = JSON.parse(readFileSync('data/generated/world/cells/1_1.json', 'utf8')) as CellData;
const roads = JSON.parse(readFileSync('data/generated/world/roads.json', 'utf8')) as Road[];
const building = cell.buildings.find((b: Building) => b.id === venue.buildingId)!;

describe('Bob\'s Bar people', () => {
  const frame = buildFrame(building.footprint, roads, venue.frame.frontageRoad, venue.anchor);
  const ctx = {
    scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(),
    player: { mode: 'foot', position: { x: 0, y: 0, z: 0 }, heading: 0, velocity: { x: 0, y: 0, z: 0 } },
    env: { time: 'night', rain: false }, input: { cameraReset: false }, collision: new CollisionWorld(), interactions: new Interactions(), ui: new UiStore(), debug: false,
    api: { world: { setBuildingVisible() {}, setBuildingSolid() {}, loadedPois: () => [] } },
  } as unknown as GameContext;
  const v = new VenueRuntime(venue, frame, ctx);
  v.ensureBuilt();
  const at = (x: number, z: number) => { const w = frame.toWorld([x, z]); ctx.player.position.x = w[0]; ctx.player.position.z = w[1]; return w; };

  it('has bartenders behind the bar, a waiter and standing drinkers with roles', () => {
    const people = (v as unknown as { people: { persons: { p: { role: string } }[]; said: { who: string; text: string }[] } }).people;
    const roles = people.persons.map((r) => r.p.role);
    expect(roles.filter((r) => r === 'bartender').length).toBe(3);
    expect(roles).toContain('waiter');
  });

  it('greets from the counter when the player walks up, then runs the F Order exchange', () => {
    at(2.5, 8.9);
    v.update(0.1); // enters
    expect(v.active).toBe(true);
    const people = (v as unknown as { people: { said: { who: string; text: string }[] } }).people;
    for (let i = 0; i < 20; i++) v.update(0.1);
    expect(people.said.length).toBe(0); // far from the bar
    at(-4.5, -3.2);
    for (let i = 0; i < 5; i++) v.update(0.1);
    expect(people.said[0].who).toBe('staff');
    expect(GREETINGS.bar).toContain(people.said[0].text);
    const w = ctx.player.position;
    const it = ctx.interactions.pick(w.x, 0, w.z)!;
    expect(it.label).toBe('Order');
    it.onInteract();
    expect(people.said.at(-1)).toEqual({ who: 'player', text: ORDER_LINES.bar });
    expect(ctx.interactions.pick(w.x, 0, w.z)?.label).not.toBe('Order'); // busy while serving
    for (let i = 0; i < 100; i++) v.update(0.1);
    const lines = people.said.map((s) => s.who);
    expect(lines.slice(-3)).toEqual(['player', 'staff', 'staff']); // order, reply, hand-over
    expect(ctx.interactions.pick(w.x, 0, w.z)?.label).toBe('Order');
  });

  it('Order is offered from the customer side of the bar: standing at the counter edge or a metre or two back, for the nearest bartender', () => {
    at(2.5, 8.9); v.update(0.1);
    const bars = (v as unknown as { people: { persons: { p: { id: string; x: number } }[] } }).people.persons.filter((r) => r.p.id.startsWith('staff_bar_') && r.p.id !== 'staff_bar_3').map((r) => r.p);
    for (const [x, z] of [[3.6, -3.9], ...bars.map((b) => [b.x + 0.2, -2.1])] as [number, number][]) {
      const w = at(x, z);
      for (let i = 0; i < 3; i++) v.update(0.1);
      const it = ctx.interactions.pick(w[0], 0, w[1]);
      expect(it?.label, `${x},${z}`).toBe('Order');
      expect(it!.id).toContain('order:');
    }
    expect(venue.portals[0].exitLabel).toBe(`Exit to ${frame.frontageRoad}`);
  });

  it('the waiter walks to tables and the bartenders move behind the bar', () => {
    const people = (v as unknown as { people: { persons: { p: { id: string; x: number; z: number; role: string; state: string } }[] } }).people;
    const w = people.persons.find((r) => r.p.role === 'waiter')!.p, b = people.persons.find((r) => r.p.id === 'staff_bar_1')!.p;
    const start = [w.x, w.z], bstart = [b.x, b.z];
    let far = 0; const bstates = new Set<string>();
    at(2.5, 8.9);
    for (let i = 0; i < 1200; i++) { v.update(0.1); far = Math.max(far, Math.hypot(w.x - start[0], w.z - start[1])); bstates.add(b.state); }
    expect(far).toBeGreaterThan(2);
    expect(Math.hypot(b.x - bstart[0], b.z - bstart[1])).toBeLessThan(3.5);
    expect(bstates.has('pour') || bstates.has('shift')).toBe(true);
  });

  it('updates all its people in well under a millisecond per frame', () => {
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) v.update(0.016);
    expect((performance.now() - t0) / 200).toBeLessThan(1);
    v.dispose();
  });
});
