import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Net } from '../traffic/net';
import { idmAccel } from '../traffic/logic';
import type { TransitData } from './data';
import { BusService, DWELL, type BusAgent } from './busService';

const load = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const transit: TransitData = load('data/generated/transit/transit.json');
const roads = load('data/generated/world/roads.json');
const net = new Net(load('data/generated/world/graph.json'), roads);

describe('buses at bus stops', () => {
  const svc = new BusService(net, roads, { stops: transit.busStops, routes: transit.busRoutes });

  it('attaches most mapped stops to a kerb-side lane', () => {
    expect(svc.snappedStops).toBeGreaterThan(transit.busStops.length * 0.7);
  });

  it('a bus slows, stops at the stop, waits with doors open, then drives on', () => {
    const k = transit.busStops.findIndex((_, i) => { const sl = svc.slotOf(i); return !!sl && sl.s > 45; });
    expect(k).toBeGreaterThanOrEqual(0);
    const slot = svc.slotOf(k)!;
    const bus: BusAgent = { active: true, free: false, x: 0, y: 0, z: 0, heading: 0, pitch: 0, v: 11, hw: 1.25, mdl: { id: 'bus', halfLen: 5.25, halfWid: 1.25 } };
    svc.onSpawn(bus, slot.edge, 0.3);
    let s = slot.s - 45, held = 0, stopAt = NaN, lat = 0;
    const dt = 1 / 30;
    for (let f = 0; f < 30 * 40 && s < net.len[slot.edge] - 0.5; f++) {
      const r = svc.control(bus, slot.edge, s, -1, bus.v, dt);
      if (r.lat !== undefined) lat = r.lat;
      if (r.hold) { bus.v = 0; held += dt; if (isNaN(stopAt)) stopAt = s; expect(svc.fleet()[0].doorsOpen || held >= DWELL - dt).toBe(true); continue; }
      bus.v = Math.max(0, bus.v + idmAccel(bus.v, 11, r.gap, bus.v, 1.2, 3, 1.2, 2) * dt);
      s += bus.v * dt;
    }
    expect(Math.abs(stopAt - slot.s)).toBeLessThan(1.3);
    expect(held).toBeGreaterThan(DWELL - 0.2);
    expect(held).toBeLessThan(DWELL + 0.5);
    expect(s).toBeGreaterThan(slot.s + 2); // left again
    expect(lat).toBeGreaterThan(0); // kerb side (left of travel)
  });
});
