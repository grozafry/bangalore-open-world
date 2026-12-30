import * as THREE from 'three';
import { VEHICLE_CATALOG } from '../traffic/vehicle-catalog';
import { buildVehicleModel } from './adopt';

// The player's starter hatchbacks: the WagonR model from the vehicle catalog (tools/vehicles/build.mjs).
// Local frame: origin on the ground at the centre of the body, forward = -Z, right = +X (driver sits on the right).

export const CAR_COLOURS: { name: string; hex: number }[] = [
  { name: 'white', hex: 0xeeeeea },
  { name: 'silver', hex: 0xb4b8bc },
  { name: 'red', hex: 0xb5201a },
  { name: 'grey', hex: 0x5e6064 },
  { name: 'blue', hex: 0x24457e },
  { name: 'gold', hex: 0xb39a6c },
];

const STARTER = VEHICLE_CATALOG.findIndex((e) => e.id === 'wagonr');
const E = VEHICLE_CATALOG[STARTER];
const FRONT_RIGHT = E.wheels.find((w) => w.front && w.x > 0)!;

export const WHEEL_X = FRONT_RIGHT.x;
export const WHEEL_Z = -FRONT_RIGHT.z;
/** Hip position of a seated driver (character root-space hip joint), local metres. */
export const DRIVER_SEAT_LOCAL = { x: E.seat[0], y: E.seat[1], z: E.seat[2] };
/** Front passenger seat hip position. */
export const PASSENGER_SEAT_LOCAL = { x: -E.seat[0], y: E.seat[1], z: E.seat[2] };
/** Where the driver stands outside the door (on the ground), and the door grab point. */
export const CAR_DOOR_STAND_LOCAL = { x: E.door[0], z: E.door[2] };
export const CAR_DOOR_LOCAL = { x: E.width / 2, z: E.seat[2] - 0.3 };

export interface CarModel {
  group: THREE.Group;
  wheels: { pivot: THREE.Group; spin: THREE.Group; front: boolean }[];
  doorPivot: THREE.Group;
  shadow: THREE.Mesh;
  /** Update lamp emissive. headOn = headlights, brake = brake lights, tailGlow = running tail lamps */
  setLamps(headOn: boolean, brake: boolean, tailGlow: boolean): void;
  setDoor(open01: number): void;
  dispose(): void;
}

export function buildCar(bodyHex: number): CarModel {
  const c = new THREE.Color(bodyHex);
  return buildVehicleModel(STARTER, [c.r, c.g, c.b], false);
}
