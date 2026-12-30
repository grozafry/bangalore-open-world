import { describe, expect, it } from 'vitest';
import { Callouts, StreetChatter, type Nearby } from './callouts';
import { LINES, SPEAKER, linesOf, type LineCat } from './lines';

describe('auto callouts', () => {
  it('calls only inside 6 m, once, then waits for the cooldowns', () => {
    const c = new Callouts(() => 0.5);
    expect(c.update(0.1, false, [{ id: 'a', dist: 8 }])).toBeUndefined();
    const first = c.update(0.1, false, [{ id: 'a', dist: 4 }]);
    expect(first?.id).toBe('a');
    expect(['callout', 'refuse']).toContain(first!.line.cat);
    expect(c.update(0.1, false, [{ id: 'a', dist: 4 }])).toBeUndefined(); // global cooldown
    expect(c.update(8, false, [{ id: 'a', dist: 4 }])).toBeUndefined(); // same driver, 30 s cooldown
    expect(c.update(8, false, [{ id: 'b', dist: 5 }])?.id).toBe('b'); // another driver can call
    expect(c.update(40, false, [{ id: 'a', dist: 4 }])?.id).toBe('a'); // after 30 s the first again
  });
  it('stays quiet while someone else is speaking and picks the nearest driver', () => {
    const c = new Callouts(() => 0.5);
    expect(c.update(0.1, true, [{ id: 'a', dist: 3 }])).toBeUndefined();
    expect(c.update(0.1, false, [{ id: 'a', dist: 5 }, { id: 'b', dist: 2 }])?.id).toBe('b');
  });
  it('line data is complete', () => {
    for (const l of LINES) { expect(l.text.length).toBeGreaterThan(0); expect(l.gloss.length).toBeGreaterThan(0); }
    for (const cat of Object.keys(SPEAKER) as LineCat[]) expect(linesOf(cat).length).toBeGreaterThanOrEqual(2);
  });
});

describe('street chatter', () => {
  const near: { people: Nearby[]; shops: Nearby[] } = { people: [{ x: 6, z: 0, dist: 6 }], shops: [] };
  const run = (c: StreetChatter, secs: number, find: () => typeof near, busy = false) => {
    for (let t = 0; t < secs; t += 0.1) { const r = c.update(0.1, busy, find); if (r) return { r, t }; }
    return undefined;
  };
  it('one line every 8-15 s from someone 3.5-14 m away, never from someone bumping into the player', () => {
    const c = new StreetChatter(() => 0.5);
    const first = run(c, 30, () => near)!;
    expect(first.t).toBeGreaterThanOrEqual(8); expect(first.t).toBeLessThanOrEqual(15);
    expect(['chat', 'phone']).toContain(first.r.cat);
    const next = run(c, 30, () => near)!;
    expect(next.t).toBeGreaterThanOrEqual(8);
    expect(run(new StreetChatter(() => 0.5), 40, () => ({ people: [{ x: 1, z: 0, dist: 1 }, { x: 20, z: 0, dist: 20 }], shops: [] }))).toBeUndefined();
  });
  it('waits while someone else talks, and lets a shopkeeper call when near a shop', () => {
    const c = new StreetChatter(() => 0.2);
    expect(run(c, 30, () => near, true)).toBeUndefined();
    const r = run(c, 30, () => ({ people: [], shops: [{ x: 5, z: 0, dist: 5 }] }))!;
    expect(r.r.cat).toBe('shop');
    expect(r.t).toBeGreaterThanOrEqual(8);
  });
});
