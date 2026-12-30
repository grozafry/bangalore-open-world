// Shared state between the vehicles system (writer) and the player system (reader: camera, character visibility).
// Both systems are owned by the same module group; this is not part of the lead's shared contracts.

export interface BridgeCar {
  id: string;
  x: number; y: number; z: number;
  heading: number;
  vx: number; vz: number;
  speed: number; // m/s, magnitude
  vf: number; // forward speed, m/s (negative = reversing)
  steer: number; // -1 (left) .. 1 (right), visual steering
  radius: number; // body half-width-ish for obstacle publishing
  halfLength: number;
  /** Offsets along the heading of the collision circles (each of `radius`). */
  circles: number[];
  /** Driver hip, vehicle-local (+X right, -Z forward), and which pose to show. */
  seat: { x: number; y: number; z: number };
  pose: 'drive' | 'ride';
  /** Vehicle type ('bike', 'scooter', 'hatch'...). */
  modelId: string;
  /** The vehicle's visual root; the character is parented to it while driving. */
  object: import('three').Object3D;
}

export const vehicleBridge: {
  /** The car the player is entering / driving, else undefined. */
  car: BridgeCar | undefined;
  /** False while the character is inside the car (hide the on-foot model). */
  charVisible: boolean;
  /** 0..1 progress of an enter/exit transition (for camera / animation hints). */
  transition: number;
  /** True while pulling the driver out (car-jack): the player reaches forward. */
  reach: boolean;
} = { car: undefined, charVisible: true, transition: 0, reach: false };
