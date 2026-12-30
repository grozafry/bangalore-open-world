import { statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VEHICLE_CATALOG } from './vehicle-catalog';
import { buildVehicleModels } from './models';

/** Real-world size ranges per type, metres: [min length, max length, min width, max width, min height, max height]. */
const SIZE: Record<string, number[]> = {
  hatch: [3, 4, 1.4, 2.0, 1.3, 1.8], sedan: [3.9, 4.8, 1.6, 2.0, 1.25, 1.7], suv: [3.9, 5, 1.7, 2.4, 1.5, 2.1],
  auto: [2.5, 2.9, 1.1, 1.5, 1.6, 1.95], scooter: [1.6, 2.0, 0.6, 0.85, 1.1, 1.4], bike: [1.9, 2.3, 0.6, 1.0, 1.0, 1.3],
  truck: [3.3, 4.5, 1.5, 2.1, 1.7, 2.3], bus: [8, 12.5, 2.3, 3.1, 2.6, 3.4],
};
const WHEELS: Record<string, number> = { scooter: 2, bike: 2, auto: 3 };

describe('vehicle catalog (tools/vehicles/build.mjs output)', () => {
  for (const e of VEHICLE_CATALOG) {
    it(`${e.id}: wheels found, on the ground, sizes sane`, () => {
      expect(e.wheels.length).toBe(WHEELS[e.type] ?? 4);
      for (const w of e.wheels) {
        expect(Math.abs(w.y - w.r)).toBeLessThan(0.04); // tyre touches y = 0
        expect(w.r).toBeGreaterThan(0.12);
        expect(w.r).toBeLessThan(0.6);
      }
      const front = e.wheels.filter((w) => w.front), rear = e.wheels.filter((w) => !w.front);
      expect(front.length).toBeGreaterThan(0);
      expect(Math.max(...front.map((w) => w.z))).toBeLessThan(Math.min(...rear.map((w) => w.z))); // front = -Z
      const [l0, l1, w0, w1, h0, h1] = SIZE[e.type];
      expect(e.length).toBeGreaterThanOrEqual(l0); expect(e.length).toBeLessThanOrEqual(l1);
      expect(e.width).toBeGreaterThanOrEqual(w0); expect(e.width).toBeLessThanOrEqual(w1);
      expect(e.height).toBeGreaterThanOrEqual(h0); expect(e.height).toBeLessThanOrEqual(h1);
      // driver seat inside the body, door beside it
      expect(Math.abs(e.seat[2])).toBeLessThan(e.length / 2);
      expect(e.seat[1]).toBeGreaterThan(0.3);
      expect(e.seat[1]).toBeLessThan(e.height);
      expect(Math.abs(e.door[0])).toBeGreaterThan(Math.abs(e.seat[0]));
      expect(statSync(`data/generated/vehicles/${e.file}`).size).toBe(e.bytes);
      expect(e.credit.licence).toBe('CC BY 4.0');
    });
  }

  it('fits the download budget (40 MB)', () => {
    expect(VEHICLE_CATALOG.reduce((s, e) => s + e.bytes, 0)).toBeLessThan(40e6);
  });
});

describe('vehicle type -> model mapping', () => {
  const models = buildVehicleModels();

  it('every type has models, each model shows a vehicle of its own type', () => {
    for (const t of ['hatch', 'sedan', 'suv', 'auto', 'scooter', 'bike', 'truck', 'bus']) expect(models.some((m) => m.id === t)).toBe(true);
    for (const m of models) {
      expect(VEHICLE_CATALOG[m.variant].type).toBe(m.id);
      expect(m.geometry.userData.variant).toBe(m.variant);
    }
    expect(VEHICLE_CATALOG[models.find((m) => m.id === 'scooter')!.variant].id).toBe('scooter_activa');
    expect(VEHICLE_CATALOG[models.find((m) => m.id === 'bike')!.variant].id).toBe('pulsar');
    expect(VEHICLE_CATALOG[models.find((m) => m.id === 'truck')!.variant].id).toBe('mini_truck');
  });

  it("the transit service's 'bus' model is a bus and kinds match the physics / collision kinds", () => {
    expect(models.findIndex((m) => m.id === 'bus')).toBe(0);
    const kind = Object.fromEntries(models.map((m) => [m.id, m.kind]));
    expect(kind).toMatchObject({ hatch: 'car', sedan: 'car', suv: 'car', truck: 'car', scooter: 'scooter', bike: 'scooter', auto: 'auto', bus: 'bus' });
  });

  it('Bengaluru mix: two-wheelers, autos and hatchbacks are most of the traffic', () => {
    const sum = (f: (id: string) => boolean) => models.filter((m) => f(m.id)).reduce((s, m) => s + m.weight, 0);
    const all = sum(() => true);
    expect(sum((id) => id === 'scooter' || id === 'bike') / all).toBeGreaterThan(0.35);
    expect(sum((id) => id === 'auto') / all).toBeGreaterThan(0.18);
    expect(sum((id) => id === 'hatch')).toBeGreaterThan(sum((id) => id === 'sedan') + sum((id) => id === 'suv') - 0.01);
  });
});
