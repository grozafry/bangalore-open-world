import { describe, expect, it } from 'vitest';
import { Action } from './actions';
import { Crowd, EMPTY_SITES, isServing, makePerson, startService, stepPerson, type BEnv, type Person } from './behaviour';
import { GREETINGS, GreetingTrigger, ORDER_LINES, greetingFor, spokenText } from './greetings';

function env(over: Partial<BEnv> = {}): BEnv & { said: string[] } {
  const said: string[] = [];
  return { t: 0, sites: EMPTY_SITES, crowd: new Crowd(), path: (_a, b) => [b], say: (_p, k) => said.push(k), said, ...over };
}
const run = (p: Person, e: BEnv, secs: number, dt = 0.1) => { const seq: string[] = []; for (let t = 0; t < secs; t += dt) { e.t = t; stepPerson(p, dt, e); seq.push(p.state); } return seq; };

describe('behaviour state machine', () => {
  it('is deterministic for the same seed and differs for another', () => {
    const mk = (seed: number) => makePerson({ id: 'a', role: 'diner', kind: 'cafe', seated: true, x: 0, z: 0, heading: 0, seed });
    const a = run(mk(5), env(), 60), b = run(mk(5), env(), 60), c = run(mk(6), env(), 60);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it('a seated diner cycles between eating, drinking, chatting and phone; chat needs a partner', () => {
    const p = makePerson({ id: 'd', role: 'diner', kind: 'restaurant', seated: true, x: 0, z: 0, heading: 0, seed: 3 });
    const seen = new Set<Action>();
    const e = env();
    for (let t = 0; t < 300; t += 0.1) { stepPerson(p, 0.1, e); seen.add(p.action); }
    expect(seen.has(Action.Eat)).toBe(true);
    expect(seen.has(Action.Chat)).toBe(false); // no tablemate
    const q = makePerson({ id: 'q', role: 'diner', kind: 'restaurant', seated: true, x: 1, z: 0, heading: 0, seed: 4 });
    p.partner = q; q.partner = p;
    const seen2 = new Set<Action>();
    for (let t = 0; t < 300; t += 0.1) { stepPerson(p, 0.1, e); stepPerson(q, 0.1, e); seen2.add(p.action); }
    expect(seen2.has(Action.Chat)).toBe(true);
  });

  it('counter staff: order exchange runs ask -> prepare -> turn back -> hand over, then returns to work', () => {
    const p = makePerson({ id: 'staff', role: 'counter', kind: 'cafe', seated: false, x: 0, z: 0, heading: Math.PI, seed: 1 });
    const e = env({ player: [0, 1.6] });
    run(p, e, 1);
    expect(startService(p)).toBe(true);
    expect(startService(p)).toBe(false); // already serving
    const seq = run(p, e, 12);
    const order = seq.filter((s, i) => s.startsWith('svc_') && s !== seq[i - 1]);
    expect(order).toEqual(['svc_ask', 'svc_prep', 'svc_turn', 'svc_hand']);
    expect(e.said).toEqual(['reply', 'handover']);
    expect(isServing(p)).toBe(false);
    // during preparation the staff has their back to the customers
    const p2 = makePerson({ id: 'staff', role: 'counter', kind: 'cafe', seated: false, x: 0, z: 0, heading: Math.PI, seed: 1 });
    startService(p2);
    run(p2, e, 5);
    expect(p2.action).toBe(Action.Prepare);
    expect(Math.cos(p2.heading - Math.PI)).toBeLessThan(-0.9);
  });

  it('bartenders pour and shake instead of wiping', () => {
    const p = makePerson({ id: 'staff', role: 'bartender', kind: 'bar', seated: false, x: 0, z: 0, heading: Math.PI, seed: 2 });
    const e = env();
    const seen = new Set<Action>();
    for (let t = 0; t < 120; t += 0.1) { stepPerson(p, 0.1, e); seen.add(p.action); }
    expect(seen.has(Action.Pour)).toBe(true);
    expect(seen.has(Action.Shake)).toBe(true);
  });

  it('a waiter loads a tray, walks to a table, serves and comes back', () => {
    const sites = { ...EMPTY_SITES, tables: [{ stop: [3, 0] as [number, number], face: 1 }] };
    const p = makePerson({ id: 'w', role: 'waiter', kind: 'cafe', seated: false, x: 0, z: 0, heading: Math.PI, seed: 9 });
    const e = env({ sites, path: (_a, b) => [b] });
    const seq = run(p, e, 30);
    const order = seq.filter((s, i) => s !== seq[i - 1] && s !== 'start');
    expect(order.slice(0, 4)).toEqual(['go', 'serve', 'back', 'wait']);
    expect(p.prop === 'tray' || p.state === 'wait').toBe(true);
  });
});

describe('greeting', () => {
  it('fires when the player comes within 2.5 m, once, and re-arms only after 4 m and the cool-down', () => {
    const g = new GreetingTrigger();
    expect(g.update(0.1, 6)).toBe(false);
    expect(g.update(0.1, 2.4)).toBe(true);
    expect(g.update(0.1, 2.0)).toBe(false);
    expect(g.update(0.1, 5)).toBe(false); // cool-down still running
    expect(g.update(11, 5)).toBe(false);
    expect(g.update(0.1, 2.0)).toBe(true);
  });

  it('has several lines for every kind of place, a spoken form without brackets, and a generic player order line', () => {
    for (const [k, l] of Object.entries(GREETINGS)) { expect(l.length, k).toBeGreaterThanOrEqual(3); expect(ORDER_LINES[k as keyof typeof ORDER_LINES]).toBeTruthy(); }
    expect(greetingFor('cafe', 0)).toBe('Hi! What would you like to have?');
    expect(spokenText('Enu beku? (What would you like?)')).toBe('Enu beku? What would you like?');
    expect(GREETINGS.bar[0]).toBe('What are you drinking tonight?');
  });
});
