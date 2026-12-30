import * as THREE from 'three';
import { VEHICLE_CATALOG, type VehicleCatalogEntry } from './vehicle-catalog';

export type VehicleKind = 'car' | 'scooter' | 'auto' | 'bus';
type RGB = [number, number, number];

/**
 * Instance colour with the driver flag (used by the player's adopted vehicle, see vehicles/adopt.ts): red written
 * NEGATIVE means "driver hidden". Paint uses abs() so the colour is unchanged.
 */
export const DRIVER_HIDDEN_SIGN = -1;
export function packInstanceColour(out: Float32Array, index: number, r: number, g: number, b: number, driverHidden: boolean): void {
  out[index * 3] = driverHidden ? -Math.max(r, 1e-4) : r;
  out[index * 3 + 1] = g;
  out[index * 3 + 2] = b;
}

/** One traffic / parked vehicle model: a downloaded model (VEHICLE_CATALOG entry) and how it drives. */
export interface VehicleModel {
  /** Vehicle type: hatch, sedan, suv, auto, scooter, bike, truck, bus (also the physics / VEHICLE_PARAMS key). */
  id: string;
  kind: VehicleKind;
  /** Index into VEHICLE_CATALOG (which model it looks like). */
  variant: number;
  /** Token geometry naming the variant (userData.variant) for VehicleSpec; the meshes come from traffic/assets.ts. */
  geometry: THREE.BufferGeometry;
  /** Driver hip position in vehicle-local metres (-Z forward, +X right) and driver-door position (on the ground). */
  driverSeat: [number, number, number];
  driverDoor: [number, number, number];
  halfLen: number;
  halfWid: number;
  /** z offsets (along heading, + = forward) of collision circles, and their radius. */
  circles: number[];
  radius: number;
  /** Relative spawn weight and the minimum carriageway width it will spawn / route on. */
  weight: number;
  minRoad: number;
  twoWheeler: boolean;
  maxAccel: number;
  topSpeedFactor: number;
  /** Paint colours (white = keep the model's own colours: liveries, textured bodies). */
  palette: RGB[];
  /** Front tyre radius (wheel spin). */
  wheelR: number;
}

/** How each vehicle type drives, and its share of Bengaluru traffic (many autos, hatchbacks and two-wheelers). */
const TYPES: Record<string, { kind: VehicleKind; weight: number; minRoad: number; accel: number; top: number }> = {
  scooter: { kind: 'scooter', weight: 26, minRoad: 2.5, accel: 2.8, top: 1.05 },
  bike: { kind: 'scooter', weight: 14, minRoad: 2.5, accel: 3.2, top: 1.1 },
  auto: { kind: 'auto', weight: 22, minRoad: 3.5, accel: 2.2, top: 0.9 },
  hatch: { kind: 'car', weight: 18, minRoad: 4.5, accel: 2.4, top: 1 },
  sedan: { kind: 'car', weight: 7, minRoad: 4.5, accel: 2.2, top: 1 },
  suv: { kind: 'car', weight: 8, minRoad: 4.5, accel: 2.0, top: 1 },
  truck: { kind: 'car', weight: 2, minRoad: 5, accel: 1.6, top: 0.85 },
  bus: { kind: 'bus', weight: 3, minRoad: 7, accel: 1.2, top: 0.85 },
};

/** Buses first in the list: the transit service takes the first 'bus' model for its route buses. */
const ORDER = ['bus', 'hatch', 'sedan', 'suv', 'scooter', 'bike', 'auto', 'truck'];

/** Detailed models get twice the share of the low-poly traffic-pack ones of the same type. */
const share = (e: VehicleCatalogEntry) => (e.id.startsWith('pack_') ? 1 : 2);

export function modelFor(e: VehicleCatalogEntry, variant: number, weight: number): VehicleModel {
  const t = TYPES[e.type];
  const L = e.length, W = e.width;
  const two = t.kind === 'scooter';
  const geometry = new THREE.BufferGeometry();
  geometry.userData.variant = variant;
  return {
    id: e.type, kind: t.kind, variant, geometry,
    driverSeat: e.seat, driverDoor: e.door,
    halfLen: L / 2, halfWid: two ? Math.min(W / 2, 0.32) : W / 2 * 0.96,
    circles: two || e.type === 'auto' ? [0] : e.type === 'bus' ? [-L / 3, 0, L / 3] : [-L * 0.25, L * 0.25],
    radius: two ? 0.55 : e.type === 'auto' ? 0.95 : e.type === 'bus' ? 1.45 : (W / 2) * 0.62,
    weight, minRoad: t.minRoad, twoWheeler: two, maxAccel: t.accel, topSpeedFactor: t.top,
    palette: e.colours ?? [[1, 1, 1]],
    wheelR: e.wheels.find((w) => w.front)?.r ?? e.wheels[0].r,
  };
}

/** One model per catalog vehicle; each type's traffic share is split over its models. */
export function buildVehicleModels(): VehicleModel[] {
  const out: VehicleModel[] = [];
  for (const type of ORDER) {
    const list = VEHICLE_CATALOG.map((e, i) => ({ e, i })).filter((q) => q.e.type === type);
    const total = list.reduce((s, q) => s + share(q.e), 0);
    for (const { e, i } of list) out.push(modelFor(e, i, (TYPES[type].weight * share(e)) / total));
  }
  return out;
}
