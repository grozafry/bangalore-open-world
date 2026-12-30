import { describe, expect, it } from 'vitest';
import { applyHit, bulletDamage, newHealth, recover } from './health';
import { Gun, UZI, type GunEvent } from './weapon';
import { nearestHit, rayCapsule, type Capsule, type Ray } from './hitscan';

describe('health', () => {
  it('three punches of a combo knock a person down, and they can take a few combos', () => {
    const h = newHealth();
    expect(applyHit(h, 'punch', 16)).toBe('hurt');
    expect(applyHit(h, 'punch', 16)).toBe('hurt');
    expect(applyHit(h, 'punch', 28)).toBe('knockdown');
    expect(h.dead).toBe(false);
  });
  it('stun wears off, so slow punches do not knock down', () => {
    const h = newHealth();
    applyHit(h, 'punch', 16); recover(h, 3);
    applyHit(h, 'punch', 16); recover(h, 3);
    expect(applyHit(h, 'punch', 16)).toBe('hurt');
  });
  it('two or three body shots kill; one head shot kills', () => {
    const a = newHealth();
    expect(applyHit(a, 'bullet', bulletDamage(false, 0.99))).toBe('hurt');
    expect(applyHit(a, 'bullet', bulletDamage(false, 0.99))).toBe('dead');
    const b = newHealth();
    applyHit(b, 'bullet', bulletDamage(false, 0)); applyHit(b, 'bullet', bulletDamage(false, 0));
    expect(b.dead).toBe(false);
    expect(applyHit(b, 'bullet', bulletDamage(false, 0))).toBe('dead');
    expect(applyHit(newHealth(), 'bullet', bulletDamage(true, 0))).toBe('dead');
    expect(applyHit(b, 'bullet', 50)).toBe('none');
  });
});

describe('gun', () => {
  const out = { shots: 0, event: undefined as GunEvent };
  it('fires 10 rounds a second and empties a 32-round magazine', () => {
    const g = new Gun(UZI, 64);
    let shots = 0;
    for (let i = 0; i < 60; i++) { g.update(1 / 60, true, out); shots += out.shots; }
    expect(shots).toBe(10);
    for (let i = 0; i < 600 && g.mag > 0; i++) { g.update(1 / 60, true, out); shots += out.shots; }
    expect(shots).toBe(32);
  });
  it('reloads from the reserve after the reload time, by itself when empty', () => {
    const g = new Gun(UZI, 40);
    g.mag = 0;
    g.update(1 / 60, true, out);
    expect(out.event).toBe('reload_start');
    let t = 0;
    while (g.reloading && t < 5) { g.update(1 / 60, false, out); t += 1 / 60; }
    expect(t).toBeCloseTo(UZI.reloadTime, 1);
    expect(g.mag).toBe(32);
    expect(g.reserve).toBe(8);
  });
  it('a partial reload takes only what is missing; no reserve = dry click', () => {
    const g = new Gun(UZI, 100);
    g.mag = 30;
    expect(g.startReload()).toBe(true);
    for (let i = 0; i < 200; i++) g.update(1 / 60, false, out);
    expect(g.mag).toBe(32); expect(g.reserve).toBe(98);
    const e = new Gun(UZI, 0);
    e.mag = 0;
    e.update(1 / 60, true, out);
    expect(out.event).toBe('dry');
    expect(e.startReload()).toBe(false);
  });
});

describe('hitscan', () => {
  const person = (id: number, x: number, z: number): Capsule => ({ id, kind: 0, ax: x, ay: 0.3, az: z, bx: x, by: 1.45, bz: z, r: 0.3 });
  const ray: Ray = { ox: 0, oy: 1.4, oz: 0, dx: 0, dy: 0, dz: -1 };
  it('hits a person in front and misses one to the side', () => {
    expect(rayCapsule(ray, person(1, 0, -10), 100)).toBeCloseTo(9.7, 2);
    expect(rayCapsule(ray, person(2, 1, -10), 100)).toBe(-1);
    expect(rayCapsule(ray, person(3, 0, 10), 100)).toBe(-1);
  });
  it('picks the nearest of several people on the line', () => {
    const caps = [person(1, 0, -20), person(2, 0.1, -8), person(3, 0, -14), person(4, 3, -5)];
    const t = [0];
    expect(nearestHit(ray, caps, caps.length, 100, t)).toBe(1);
    expect(t[0]).toBeCloseTo(7.7, 1);
    expect(nearestHit(ray, caps, caps.length, 5, t)).toBe(-1);
  });
});
