// Shared contracts. Every module builds against these; change only with an ADR.
// Coordinates: 1 unit = 1 metre. +X = east, +Y = up, -Z = north (so +Z = south).
// Positions are local metres from the world anchor in WorldManifest.anchor.

export type Vec2 = [number, number]; // [x, z]

export type VerificationStatus = 'unverified' | 'estimated' | 'reference_verified' | 'field_verified';

export interface Verification {
  status: VerificationStatus;
  confidence: number; // 0..1
  verifiedAt?: string;
  notes?: string;
}

export interface SourceRef {
  kind: 'osm' | 'field_capture' | 'business_submission' | 'open_data' | 'licensed_asset' | 'manual_estimate' | 'procedural';
  sourceId?: string; // e.g. "way/123"
  capturedAt?: string;
  license?: string;
}

// ---------- Generated world data (data/generated/world, served at /world) ----------

export interface WorldManifest {
  generator: string;
  sourceFile: string;
  sourceSha256: string;
  generatedAt: string;
  license: string;
  anchor: { lat: number; lon: number };
  cellSize: number; // 128
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  cells: string[]; // keys "cx_cz" that have content
  spawn: { x: number; z: number; heading: number; note: string };
  counts: Record<string, number>;
}

export type RoadKind =
  | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'living_street'
  | 'service' | 'unclassified' | 'link' | 'footway' | 'path' | 'steps' | 'pedestrian';

export interface Road {
  id: string; // "road_<osmId>"
  osmId: number;
  name?: string;
  kind: RoadKind;
  width: number; // carriageway width in metres
  footpath: number; // footpath width each side (0 = none)
  lanes: number;
  oneway: boolean;
  bridge: boolean;
  layer: number;
  /** 'concrete' = white-topped concrete carriageway (OSM surface tag); absent = asphalt */
  surface?: 'concrete';
  points: [number, number, number][]; // [x, y, z]; y = road surface elevation (flyover > 0)
  drivable: boolean;
  verification: Verification;
}

export interface RoadGraph {
  // Drivable network. nodes[i] = [x, y, z]
  nodes: [number, number, number][];
  // edges: [fromNode, toNode, roadIndex, lanesForward, speedLimitKmh]; one entry per allowed direction
  edges: [number, number, number, number, number][];
}

export interface Building {
  id: string; // "bld_<osmType><osmId>"
  osmId: number;
  name?: string;
  footprint: Vec2[]; // closed ring without repeated last point, CCW seen from above
  height: number;
  levels: number;
  minHeight: number;
  kind: string; // osm building=* value
  colour?: string; // from building:colour when present
  roofShape?: string;
  seed: number; // deterministic per-building random seed
  frontage?: string; // name of nearest named road within 25 m
  verification: Verification;
  sources: SourceRef[];
}

export interface Poi {
  id: string; // "poi_<osmType><osmId>"
  osmId: number;
  name: string;
  category: string; // amenity or shop value
  x: number;
  z: number;
  buildingId?: string;
  registryId?: string; // location_id from location_registry.yaml when matched
  tags: Record<string, string>;
  verification: Verification;
}

export interface Park {
  id: string;
  name?: string;
  polygon: Vec2[];
}

export interface CellData {
  key: string;
  cx: number;
  cz: number;
  buildings: Building[];
  pois: Poi[];
  trees: Vec2[]; // mapped OSM trees
  parks: Park[];
}

// ---------- Runtime contracts ----------

export interface InputState {
  move: { x: number; y: number }; // -1..1, y = forward
  look: { x: number; y: number }; // per-frame delta (pixels-ish), consumed each frame
  sprint: boolean;
  walk: boolean;
  jump: boolean; // edge-triggered (true for one frame)
  interact: boolean; // edge-triggered: enter/exit vehicle, sit/stand, use door
  throttle: number; // 0..1 (vehicle)
  brake: number; // 0..1 (vehicle, also reverse)
  steer: number; // -1..1
  handbrake: boolean;
  horn: boolean;
  toggleLights: boolean; // edge
  cameraReset: boolean; // edge
  lookBack: boolean;
  nextStation: boolean; // edge: N / gamepad D-pad right (vehicle radio)
  fire: boolean; // held: left mouse / RT / touch FIRE (on foot: punch or shoot)
  aim: boolean; // held: right mouse / LT / touch AIM (on foot, with the gun)
  reload: boolean; // edge: X / gamepad X / touch RELOAD
  weaponNext: number; // edge: +1 / -1 next / previous weapon (mouse wheel, Tab, gamepad RB, touch)
  weaponSlot: number; // edge: 1 fists, 2 gun (number keys), 0 = none
}

export type PlayerMode = 'foot' | 'entering_vehicle' | 'driving' | 'exiting_vehicle' | 'seated';

export interface PlayerState {
  mode: PlayerMode;
  position: { x: number; y: number; z: number };
  heading: number; // radians, 0 = facing -Z (north)
  velocity: { x: number; y: number; z: number };
  vehicleId?: string;
  seatId?: string;
  venueId?: string; // interior currently inside, if any
  floor?: number;
}

export interface Interactable {
  id: string;
  label: string; // "Sit", "Enter car", "Enter Bob's Bar"
  position: { x: number; y: number; z: number };
  radius: number;
  enabled: () => boolean;
  onInteract: () => void;
}

export interface Collider {
  id: string;
  polygon: Vec2[]; // solid footprint
  minY: number;
  maxY: number;
  enabled: boolean;
}

export interface GroundProvider {
  id: string;
  // Return the walkable surface height at x,z for an actor currently at y, or undefined if this provider has none there.
  heightAt(x: number, z: number, y: number): number | undefined;
}

export interface MovingObstacle {
  id: string;
  x: number;
  z: number;
  radius: number;
  vx: number;
  vz: number;
  kind: 'car' | 'scooter' | 'auto' | 'bus' | 'pedestrian' | 'player' | 'player_vehicle';
  /** kg, for momentum exchange in crashes (vehicles only; absent = unknown). */
  mass?: number;
}

export type TimePreset = 'day' | 'sunset' | 'night';

export interface EnvState {
  time: TimePreset;
  rain: boolean;
}

export interface DebugInfo {
  title: string;
  lines: string[];
}

export interface QualityTier {
  name: 'low' | 'medium' | 'high';
  pixelScale: number; // screen pixels per render pixel
  drawDistance: number; // metres
  shadows: boolean;
  trafficCount: number;
  pedestrianCount: number;
}
