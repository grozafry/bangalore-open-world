import * as THREE from 'three';
import type { CollisionWorld } from './collision';
import type { Interactions } from './interaction';
import type { UiStore } from './store';
import type { EnvState, InputState, PlayerState, QualityTier, WorldManifest, RoadGraph, Road, DebugInfo } from './types';

/** Uniforms shared by every material that reacts to time of day / weather. Owned by environment, read by all. */
export const sharedUniforms = {
  uTime: { value: 0 },
  uNight: { value: 0 }, // 0 = day, 1 = full night (lit windows, signs, lamps)
  uRain: { value: 0 }, // 0..1 wetness
  uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.3).normalize() },
};

/**
 * One object passed to every system. Systems communicate only through this, the
 * contracts in types.ts, and the small per-system APIs registered below.
 */
export interface GameContext {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  manifest: WorldManifest;
  roads: Road[];
  graph: RoadGraph;
  input: InputState;
  player: PlayerState;
  env: EnvState;
  quality: QualityTier;
  collision: CollisionWorld;
  interactions: Interactions;
  ui: UiStore;
  debug: boolean;
  /** APIs other systems call. Filled in by the owning system's init. */
  api: {
    world?: WorldApi;
    vehicles?: VehiclesApi;
    traffic?: TrafficApi;
    pedestrians?: PedestriansApi;
    interiors?: InteriorsApi;
    environment?: EnvironmentApi;
    combat?: CombatApi;
  };
}

export interface System {
  name: string;
  init(ctx: GameContext): Promise<void> | void;
  update(dt: number, ctx: GameContext): void;
  /** Called after update of all systems, before render. Optional. */
  lateUpdate?(dt: number, ctx: GameContext): void;
  dispose?(): void;
}

export interface WorldApi {
  /** Hide/show a building's exterior mesh (used when the player is inside a venue). */
  setBuildingVisible(buildingId: string, visible: boolean): void;
  /** Enable/disable a building's collider. */
  setBuildingSolid(buildingId: string, solid: boolean): void;
  getBuilding(buildingId: string): import('./types').Building | undefined;
  /** Read-only: every named place (POI) in the currently loaded cells. */
  loadedPois(): import('./types').Poi[];
  /** Debug: describe whatever is under the screen-centre ray. */
  inspect(ray: THREE.Ray): DebugInfo | undefined;
  /** Street lamp positions in loaded cells (environment adds light to the nearest few). */
  lampPositions(): THREE.Vector3[];
  /** Adds tree / bush instances (vegetation.ts addVeg layout) outside the streamed cells, e.g. a venue's own tree. */
  addTrees(key: string, veg: number[]): void;
  /** Ensures cells around a point are loaded (teleport / spawn). */
  preload(x: number, z: number): Promise<void>;
}

/** A traffic or parked vehicle turned into data so the vehicles system can build a player-drivable copy of it. */
export interface VehicleSpec {
  modelId: string; // traffic model id: hatch, sedan, suv, van, scooter, bike, auto, bus
  kind: 'car' | 'scooter' | 'auto' | 'bus';
  geometry: THREE.BufferGeometry; // shared with the traffic model, never dispose
  colour: [number, number, number];
  x: number; y: number; z: number; heading: number;
  vx: number; vz: number;
  halfLength: number; halfWidth: number;
  /** Driver hip and driver-door standing point, vehicle-local metres (+X right, -Z forward, y up) as in models.ts. */
  driverSeat: [number, number, number];
  driverDoor: [number, number, number];
  /** True for moving traffic: `geometry` includes the seated driver, who is pulled out before the player takes over. */
  hasDriver: boolean;
}

/** Something near the player that can be taken. */
export interface VehicleHandle {
  source: 'traffic' | 'parked';
  id: number | string;
  label: string; // "Ride scooter", "Take car"
  doorX: number; doorZ: number; y: number;
}

export interface VehiclesApi {
  /** The vehicle the player is driving, if any. */
  playerVehicle(): { id: string; position: THREE.Vector3; heading: number; speed: number; object: THREE.Object3D } | undefined;
  /** Start using a vehicle taken from traffic / parked: parked -> walk in; with a driver -> car-jack. */
  board(spec: VehicleSpec): void;
  /** Leave a player-usable copy of `spec` parked where it stands (e.g. a scripted bike); returns its id. */
  park(spec: VehicleSpec, label?: string): string;
  /** Scripting hook: get out at once (no door animation): the vehicle stays parked where it is. Done on the next frame. */
  leave?(): void;
}

export interface TrafficApi {
  count(): number;
  /** Nearest takeable vehicle (moving < 20 km/h, or parked) whose door is within r of (x,z). */
  nearestVehicle(x: number, z: number, r: number): VehicleHandle | undefined;
  /** Remove it from traffic / hide the parked instance and return its data. */
  take(h: VehicleHandle): VehicleSpec | undefined;
  /** A crash from outside: new velocity for the traffic vehicle `id` (obstacle id "tr_<id>_<k>"), hit at world point (px,pz); dv = speed change (m/s). */
  hit(id: number, vx: number, vz: number, px: number, pz: number, dv: number): void;
  /** Auto stands near (x,z): drivers sit in the auto (lean = false) or stand beside it (lean = true; pedestrians spawn him). */
  standSpots(x: number, z: number, r: number): { key: string; x: number; z: number; heading: number; lean: boolean }[];
  /** A fresh vehicle of a traffic model (hatch, sedan, suv, van, scooter, bike, auto, bus) at (x, z), as data for park / board. */
  makeSpec(modelId: string, x: number, z: number, heading: number, colour?: [number, number, number]): VehicleSpec | undefined;
}

export interface PedestriansApi {
  count(): number;
  /** A driver thrown out of a vehicle: flies from `from` to `to`, lies a moment, gets up and runs. from == to = just steps out. */
  spawnEjected(from: { x: number; y: number; z: number }, to: { x: number; z: number }): void;
  /** People within r of (x,z) run away from it. scream: gunfire / a killing (someone screams, people standing still run too). */
  scare(x: number, z: number, r: number, scream?: boolean): void;
  /** A person standing still at (x,z) (auto driver leaning on his auto, a driver arguing after a crash). life in seconds (Infinity = until far away). Returns an id for removeStander. */
  spawnStander(x: number, z: number, heading: number, life: number, key?: string, look?: string): number;
  /** Whether a standing person spawned with this key is still there (they are removed when the player is far). */
  hasStander(key: string): boolean;
  removeStander(id: number): void;
  /** People within r of (x,z) as hit volumes for punches and bullets (a reused array: read it before the next call). */
  targets(x: number, z: number, r: number): readonly CombatTarget[];
  /** A punch or bullet lands on person `id` (from targets). Returns what it did. */
  damage(id: number, hit: CombatHit): 'none' | 'hurt' | 'knockdown' | 'dead';
}

/** A person as a hit volume: feet point (x,y,z), body axis (ux,uy,uz) unit (straight up when standing), height, radius. */
export interface CombatTarget {
  id: number; x: number; y: number; z: number; ux: number; uy: number; uz: number; height: number; radius: number;
  /** Dead (lying, never gets up), down (knocked down, getting up later). */
  dead: boolean; down: boolean;
}

/** A punch or a bullet: hit points, travel direction (unit), and where the attacker stands. */
export interface CombatHit { kind: 'punch' | 'bullet'; damage: number; dx: number; dy: number; dz: number; fromX: number; fromZ: number; head?: boolean }

/** Fists and guns (owned by the player system, src/combat). */
export interface CombatApi {
  /** Someone hits the player (a pedestrian fighting back). */
  hurtPlayer(amount: number, fromX: number, fromZ: number): void;
  /** A blood pool spreading under a body at (x,y,z), final width in metres. */
  bloodPool(x: number, y: number, z: number, size: number): void;
  /** The player is lying after being knocked down (people stop hitting). */
  playerDown(): boolean;
}

export interface InteriorsApi {
  activeVenue(): string | undefined;
  /** Scripting hook: venue-local point / heading of a hand-authored venue in world terms (undefined if the venue is not loaded). */
  venueToWorld?(id: string, x: number, z: number): [number, number] | undefined;
  venueHeading?(id: string, h: number): number | undefined;
  /** Scripting hook: place the player inside a venue at a venue-local point. */
  enterAt?(id: string, x: number, z: number, heading: number): boolean;
  /** Scripting hook: world point of the counter staff in the venue the player is in. */
  counterStaff?(): [number, number] | undefined;
  /** Scripting hook: leave whatever venue the player is in (no door walk). */
  leave?(): void;
}

export interface EnvironmentApi {
  setTime(t: EnvState['time']): void;
  setRain(r: boolean): void;
}
