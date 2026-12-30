// Generic (Tier G) interiors: a VenueDef generated in memory from a place category and the building's real
// footprint. Same schema, validator and runtime as hand-authored venues. NOT the real place (see ADR 0008):
// the only real facts used are the OSM name, the category and the building footprint.
import { pointInPoly } from '../core/collision';
import type { Vec2 } from '../core/types';
import type { VenueFrame } from './frame';
import {
  allColliders, circleBlocked, classifyEdges, floorWalkable, PLAYER_RADIUS, reachabilityReport,
} from './layout';
import type {
  AudioZoneDef, ConnectorDef, FloorDef, FurnitureDef, FurnitureFamily, LightDef, OpeningDef, PatronDef, PortalDef, SeatDef, SignDef, TimeName, VenueDef, WallDef, ZoneDef,
} from './schema';

export type TemplateKind =
  | 'cafe' | 'restaurant' | 'fast_food' | 'bakery' | 'bar' | 'clothing' | 'grocery' | 'pharmacy' | 'electronics' | 'bank' | 'salon';

/** OSM amenity/shop value -> template. Anything not listed is not enterable. */
export const CATEGORY_TEMPLATE: Record<string, TemplateKind> = {
  cafe: 'cafe', coffee: 'cafe', tea: 'cafe', juice_bar: 'cafe', juice: 'cafe',
  restaurant: 'restaurant',
  fast_food: 'fast_food', ice_cream: 'fast_food', food_court: 'fast_food',
  bakery: 'bakery', pastry: 'bakery', confectionery: 'bakery',
  pub: 'bar', bar: 'bar', biergarten: 'bar',
  clothes: 'clothing', shoes: 'clothing', boutique: 'clothing', fashion_accessories: 'clothing', bag: 'clothing',
  convenience: 'grocery', supermarket: 'grocery', pharmacy: 'pharmacy', chemist: 'pharmacy', greengrocer: 'grocery', books: 'grocery',
  electronics: 'electronics', mobile_phone: 'electronics', jewelry: 'electronics',
  beauty: 'salon', hairdresser: 'salon',
  bank: 'bank',
};

export function templateFor(category: string): TemplateKind | undefined {
  return CATEGORY_TEMPLATE[category];
}

interface Cfg {
  words: string; // generic category words for the name board, never real products or prices
  height: number;
  floor: string; wall: string; ceiling: string;
  lamp: string; lightIntensity: number;
  audio: Omit<AudioZoneDef, 'id' | 'floor'>;
  palette: Record<string, string>;
  night: boolean; // crowd is bigger after dark
}

const BASE_PALETTE = {
  wood: '#6b4423', woodDark: '#3f2a1a', metal: '#2b2b30', cushion: '#7a2f2f', cushionAlt: '#2f5a5a', plant: '#3f7a3f', pot: '#8a5a3a',
  glass: '#9fc4d8', bottleA: '#2f6b3a', bottleB: '#8a5a1f', bottleC: '#c9c3a0', bottleD: '#6b2a2a', lamp: '#ffd9a0', screen: '#79a8d8',
  rail: '#2b2b30', door: '#3a3a40',
};

const CFG: Record<TemplateKind, Cfg> = {
  cafe: { words: 'CAFE · COFFEE · SNACKS', height: 3.2, floor: '#7a5b40', wall: '#b59d80', ceiling: '#d8ccb6', lamp: '#ffc27a', lightIntensity: 14,
    audio: { chatter: 0.45, music: 0.4, lowpassHz: 2200, streetLeak: 0.15 }, palette: BASE_PALETTE, night: false },
  restaurant: { words: 'RESTAURANT · DINING', height: 3.3, floor: '#5b4030', wall: '#a88f72', ceiling: '#cdbfa6', lamp: '#ffb35c', lightIntensity: 15,
    audio: { chatter: 0.65, music: 0.25, lowpassHz: 1800, streetLeak: 0.1 }, palette: BASE_PALETTE, night: true },
  fast_food: { words: 'FOOD · COUNTER SERVICE', height: 3.2, floor: '#8c8c86', wall: '#d9d2c2', ceiling: '#e6e3da', lamp: '#fff1d6', lightIntensity: 16,
    audio: { chatter: 0.55, music: 0.3, lowpassHz: 2600, streetLeak: 0.2 },
    palette: { ...BASE_PALETTE, wood: '#c9b27a', woodDark: '#7a4a2a', cushion: '#b8452f', cushionAlt: '#d9a730' }, night: false },
  bakery: { words: 'BAKERY · TREATS', height: 3.2, floor: '#b8a58a', wall: '#e6d8bd', ceiling: '#f0e8d6', lamp: '#ffe1a8', lightIntensity: 14,
    audio: { chatter: 0.3, music: 0.3, lowpassHz: 2400, streetLeak: 0.18 }, palette: { ...BASE_PALETTE, wood: '#a87a4a', woodDark: '#5a3a22' }, night: false },
  bar: { words: 'BAR · DRINKS', height: 3.4, floor: '#3a2c26', wall: '#6a5646', ceiling: '#3a302a', lamp: '#ff9d4a', lightIntensity: 12,
    audio: { chatter: 0.6, music: 0.5, lowpassHz: 1500, streetLeak: 0.1 }, palette: BASE_PALETTE, night: true },
  clothing: { words: 'CLOTHING · FASHION', height: 3.3, floor: '#a8a094', wall: '#e0dad0', ceiling: '#efece6', lamp: '#fff4e0', lightIntensity: 16,
    audio: { chatter: 0.2, music: 0.4, lowpassHz: 3000, streetLeak: 0.2 }, palette: { ...BASE_PALETTE, wood: '#d8c9a8', woodDark: '#4a4a52' }, night: false },
  grocery: { words: 'STORE · EVERYDAY NEEDS', height: 3.3, floor: '#b0b0aa', wall: '#e4e2da', ceiling: '#f2f0ea', lamp: '#f6f6ee', lightIntensity: 16,
    audio: { chatter: 0.18, music: 0.12, lowpassHz: 3200, streetLeak: 0.25 }, palette: { ...BASE_PALETTE, wood: '#c8c0b0', woodDark: '#55565c' }, night: false },
  pharmacy: { words: 'PHARMACY · HEALTH', height: 3.3, floor: '#b8b8b2', wall: '#e8ece8', ceiling: '#f4f6f2', lamp: '#f2f8f2', lightIntensity: 17,
    audio: { chatter: 0.15, music: 0, lowpassHz: 3200, streetLeak: 0.25 }, palette: { ...BASE_PALETTE, wood: '#c8d0c8', woodDark: '#55605a' }, night: false },
  electronics: { words: 'ELECTRONICS · GADGETS', height: 3.3, floor: '#7e8084', wall: '#d6d8dc', ceiling: '#e8eaee', lamp: '#eaf2ff', lightIntensity: 17,
    audio: { chatter: 0.18, music: 0.3, lowpassHz: 3200, streetLeak: 0.2 }, palette: { ...BASE_PALETTE, wood: '#b8bcc4', woodDark: '#2d2f36' }, night: false },
  bank: { words: 'BANK · COUNTER SERVICE', height: 3.5, floor: '#9c9a94', wall: '#d8d6cc', ceiling: '#ecebe4', lamp: '#f4f4ee', lightIntensity: 16,
    audio: { chatter: 0.15, music: 0.05, lowpassHz: 2800, streetLeak: 0.2 }, palette: { ...BASE_PALETTE, wood: '#8a7a5a', woodDark: '#3a3a40' }, night: false },
  salon: { words: 'SALON · BEAUTY', height: 3.2, floor: '#b0a8a0', wall: '#e6d6d8', ceiling: '#f2eaea', lamp: '#fff0f0', lightIntensity: 15,
    audio: { chatter: 0.25, music: 0.4, lowpassHz: 2800, streetLeak: 0.18 }, palette: { ...BASE_PALETTE, wood: '#d6c0b8', woodDark: '#5a4a50' }, night: false },
};

// ---------- the room: biggest rectangle behind the frontage edge that fits inside the real footprint ----------

export interface Room {
  x0: number; x1: number; zb: number; zf: number; // walkable rectangle (zf = front side, towards the street)
  xd: number; // door centre along the frontage edge
  zEdge: number; // frontage edge z (the outer wall line)
  ex0: number; ex1: number; // frontage edge extent
}

const STEP = 0.4;
export const WALL_INSET = 0.62; // wall inner face (0.3) + player radius (0.3) + margin
export const MIN_ROOM_W = 2.0;
export const MIN_ROOM_D = 1.5;
const MAX_ROOM_W = 40;
const MAX_ROOM_D = 16;

function edgeDist(x: number, z: number, fp: Vec2[]): number {
  let best = Infinity;
  for (let i = 0, j = fp.length - 1; i < fp.length; j = i++) {
    const [ax, az] = fp[j], [bx, bz] = fp[i];
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

/** footprintLocal is in the venue frame (+Z = out through the frontage). Undefined when the building is too small or odd. */
export function findRoom(fp: Vec2[]): Room | undefined {
  // the primary front wall (outermost street-facing one), the same wall the envelope cuts the door into
  const front = classifyEdges(fp).find((e) => e.primary && e.name === 'front' && e.normal[1] > 0.9999);
  if (!front) return undefined;
  const zEdge = (front.a[1] + front.b[1]) / 2;
  const ex0 = Math.min(front.a[0], front.b[0]), ex1 = Math.max(front.a[0], front.b[0]);
  if (ex1 - ex0 < 2.4) return undefined;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity;
  for (const [x, z] of fp) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); }
  const nCols = Math.floor((maxX - minX - 2 * WALL_INSET) / STEP) + 1;
  if (nCols < 2) return undefined;
  const depth: number[] = [];
  for (let i = 0; i < nCols; i++) {
    const x = minX + WALL_INSET + i * STEP;
    let d = 0;
    for (let z = zEdge - WALL_INSET; z > minZ; z -= STEP) {
      if (pointInPoly(x, z, fp) && edgeDist(x, z, fp) >= WALL_INSET - 1e-6) d++; else break;
    }
    depth.push(d);
  }
  let best: Room | undefined, bestArea = 0;
  for (let i = 0; i < nCols; i++) {
    let minD = Infinity;
    for (let k = i; k < nCols; k++) {
      minD = Math.min(minD, depth[k]);
      if (minD === 0) break;
      const W = (k - i) * STEP;
      if (W > MAX_ROOM_W) break;
      const D = Math.min((minD - 1) * STEP, MAX_ROOM_D);
      if (W < MIN_ROOM_W || D < MIN_ROOM_D) continue;
      const xi = minX + WALL_INSET + i * STEP, xk = minX + WALL_INSET + k * STEP;
      const xd = Math.max(ex0 + 0.9, Math.min(ex1 - 0.9, (xi + xk) / 2));
      if (xd < xi + 0.8 || xd > xk - 0.8) continue;
      if (W * D > bestArea) {
        bestArea = W * D;
        const zf = zEdge - WALL_INSET;
        best = { x0: xi, x1: xk, zb: zf - D, zf, xd, zEdge, ex0, ex1 };
      }
    }
  }
  return best;
}

// ---------- deterministic randomness ----------

function rng(seed: number) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- the generator ----------

export interface TemplateInput {
  poiId: string;
  registryId?: string;
  osmId: number;
  name: string;
  category: string;
  buildingId: string;
  anchor: { x: number; z: number };
  seed: number;
  frontageRoad?: string;
  /** OSM `level` / `addr:floor` of the place (> 0 = above the street), and the building's level count. */
  level?: number;
  levels?: number;
}

const ALL_TIMES: TimeName[] = ['day', 'sunset', 'night'];

export const GENERIC_NOTICE = (name: string) => `GENERIC INTERIOR — not the real ${name}`;

const UNIT_GAP = 0.9; // wall between two units: centre line is 0.45 from each unit's walkable edge
const MIN_UNIT_W = 2.0;

/** One shop inside the building: everything is in unit-local coordinates until placed (rotated for stacked units). */
interface UnitParts {
  kind: TemplateKind;
  input: TemplateInput;
  furniture: FurnitureDef[];
  seats: SeatDef[];
  patrons: PatronDef[];
  lights: LightDef[];
  openings: OpeningDef[];
  zones: ZoneDef[];
  signs: SignDef[];
  audio: AudioZoneDef;
  walkable: Vec2[];
  safePoint: Vec2;
  inside: Vec2;
}

/** Single place in a building. Undefined when the footprint cannot hold a room or the category has no template. */
export function generateTemplateVenue(input: TemplateInput, frame: VenueFrame): VenueDef | undefined {
  return generateBuildingVenue([input], frame)?.def;
}

/**
 * One venue per building. Several places share it: side by side along the frontage (each with its own street door),
 * or, when the frontage is too narrow, stacked along a short corridor behind one shared street door.
 * `served` lists the inputs that got a unit (the rest did not fit even at kiosk size).
 */
export function generateBuildingVenue(inputs: TemplateInput[], frame: VenueFrame): { def: VenueDef; served: TemplateInput[] } | undefined {
  const list = inputs.filter((i) => templateFor(i.category));
  if (list.length === 0) return undefined;
  const room = findRoom(frame.footprintLocal);
  if (!room) return undefined;
  if (list.length === 1) {
    const plan = towerPlan(list[0]);
    const tower = plan && assembleTower(list[0], room, plan);
    if (tower) return finishVenue(tower, [list[0]], frame);
  }
  const W = room.x1 - room.x0;
  const rowCap = Math.floor((W + UNIT_GAP) / (MIN_UNIT_W + UNIT_GAP));
  const stack = list.length > rowCap ? stackLayout(room) : undefined;
  const useStack = !!stack && stack.cap > rowCap;
  const cap = useStack ? stack!.cap : rowCap;
  const served = list.slice(0, Math.max(1, Math.min(cap, list.length)));
  const def = useStack ? assembleStack(served, room, stack!) : assembleRow(served, room);
  if (!def) return undefined;
  return finishVenue(def, served, frame);
}

function finishVenue(def: VenueDef, served: TemplateInput[], frame: VenueFrame): { def: VenueDef; served: TemplateInput[] } {
  prune(def, frame.footprintLocal);
  // a seat boxed in by furniture is dropped rather than shipped unreachable
  const stuck = reachabilityReport(def, frame.footprintLocal).unreachable.map((m) => /approach points of seat (\S+)/.exec(m)?.[1]).filter((x): x is string => !!x);
  if (stuck.length) {
    def.seats = def.seats.filter((q) => !stuck.includes(q.id));
    def.patrons = def.patrons.filter((q) => !(q.seatId && stuck.includes(q.seatId)));
  }
  return { def, served };
}

interface StackLayout { xd: number; xuf: number; Du: number; cap: number }

function stackLayout(room: Room): StackLayout | undefined {
  const xd = Math.min(room.x1 - 0.55, room.ex1 - 0.9);
  if (xd < room.ex0 + 0.9) return undefined;
  const xuf = xd - 1.45;
  const Du = xuf - room.x0;
  if (Du < 1.5) return undefined;
  const cap = Math.floor((room.zf - room.zb + UNIT_GAP) / (MIN_UNIT_W + UNIT_GAP));
  return cap >= 1 ? { xd, xuf, Du, cap } : undefined;
}

const poly = (a: number, b: number, c: number, d: number): Vec2[] => [[a, c], [b, c], [b, d], [a, d]];

interface Rect { x0: number; x1: number; z0: number; z1: number }

function buildUnit(input: TemplateInput, room: Room, prefix: string, doorless: boolean, F = 'f0', reserve: Rect[] = []): UnitParts {
  const kind = templateFor(input.category)!;
  const cfg = CFG[kind];
  const rand = rng(input.seed ^ 0x9e3779b9 ^ (prefix.length * 7919 + prefix.charCodeAt(1 % Math.max(1, prefix.length)) * 31));
  const { x0, x1, zb, zf, xd } = room;
  const W = x1 - x0, D = zf - zb;
  const cx = (x0 + x1) / 2;
  const H = cfg.height;

  const furniture: FurnitureDef[] = [];
  const seats: SeatDef[] = [];
  const patrons: PatronDef[] = [];
  const lights: LightDef[] = [];
  let n = 0;
  const id = (p: string) => `${prefix}${p}_${n++}`;
  const zid = (p: string) => `${prefix}${p}`;
  const addF = (family: FurnitureFamily, x: number, z: number, heading = 0, size?: [number, number], extra: Partial<FurnitureDef> = {}) =>
    furniture.push({ id: id('fn'), family, floor: F, position: [x, z], heading, size, ...extra });

  let counterAt: { sx: number; zc: number; cxs: number; cw: number } | undefined;
  const kiosk = D < 3.4; // a counter at the back and a strip to stand in
  const hasService = !kiosk;
  const zc = zb + 1.55; // service counter centre
  const bodyTop = hasService ? zc + 0.4 : zb;
  const lane = { x0: xd - 1.1, x1: xd + 1.1, z: zf - 2.6 }; // keep the entrance clear
  const inLane = (x: number, z: number, r = 0.7) =>
    (z > lane.z - r && x > lane.x0 - r && x < lane.x1 + r) || reserve.some((q) => x > q.x0 - r && x < q.x1 + r && z > q.z0 - r && z < q.z1 + r);

  if (kiosk) {
    addF('bar_counter', cx, zb - 0.05, 0, [Math.min(W + 0.4, 8), 0.7]);
  } else {
    const cw = Math.min(W, kind === 'bar' ? 9 : kind === 'bank' ? 8 : 6.5);
    const cxs = Math.max(x0 + cw / 2, Math.min(x1 - cw / 2, cx + (rand() - 0.5) * (W - cw)));
    const shelfFamily: FurnitureFamily = kind === 'clothing' || kind === 'grocery' || kind === 'electronics' ? 'shelf_unit' : 'back_bar_shelf';
    addF('bar_counter', cxs, zc, 0, [cw, kind === 'bar' ? 0.8 : 0.7]);
    const sw = Math.min(cw, 3.4);
    for (let sx = cxs - cw / 2 + sw / 2; sx + sw / 2 <= cxs + cw / 2 + 0.01; sx += sw)
      addF(shelfFamily, sx, zb + 0.28, shelfFamily === 'shelf_unit' ? Math.PI : 0, [sw, shelfFamily === 'shelf_unit' ? 0.45 : 0.35], { collide: false });
    const staff = kind === 'fast_food' || kind === 'bank' ? 2 : 1;
    for (let s = 0; s < staff; s++) {
      const sx = cxs - cw / 2 + 0.9 + s * 1.6;
      if (sx > cxs + cw / 2 - 0.3) break;
      patrons.push({
        id: id('staff'), floor: F, pose: 'standing', position: [sx, zc - 0.85], heading: Math.PI, palette: 1 + s * 3 + Math.floor(rand() * 3), presence: ALL_TIMES,
        role: kind === 'bar' ? 'bartender' : 'counter', kind, workX: [Math.max(cxs - cw / 2 + 0.5, sx - 0.7), Math.min(cxs + cw / 2 - 0.5, sx + 0.7)],
      });
    }
    counterAt = { sx: cxs - cw / 2 + 0.9, zc, cxs, cw };
  }

  const tables: { x: number; z: number }[] = [];
  const addTableUnit = (tx: number, tz: number, table: FurnitureFamily, chair: 'chair' | 'bar_stool') => {
    addF(table, tx, tz, 0, table === 'table_square' ? [0.9, 0.9] : undefined);
    tables.push({ x: tx, z: tz });
    const h = chair === 'chair' ? 0.45 : 0.65;
    const off = chair === 'chair' ? 0.8 : 0.75;
    for (const s of [-1, 1]) {
      const sx = tx + s * off;
      seats.push({
        id: id('seat'), floor: F, zone: zid('z_main'), type: chair === 'chair' ? 'chair' : 'bar_stool', family: chair, position: [sx, tz],
        heading: s * Math.PI / 2, height: h, approach: [[tx + s * (off + 0.8), tz], [sx, tz + 1.0], [sx, tz - 1.0]], enabled: true,
      });
    }
  };
  const colsFor = (pitchX: number) => {
    const cols = Math.max(1, Math.floor((W - 3.0) / pitchX) + 1);
    return { cols, startX: cols === 1 ? cx : x0 + 1.5 + (W - 3.0 - (cols - 1) * pitchX) / 2, pitchX: cols === 1 ? 0 : pitchX };
  };
  const tableRows = (z0: number, pitchZ: number, table: FurnitureFamily, chair: 'chair' | 'bar_stool', max: number, pitchX = 2.8) => {
    const { cols, startX, pitchX: px } = colsFor(pitchX);
    let count = 0;
    for (let z = z0; z <= zf - 1.6 && count < max; z += pitchZ)
      for (let c = 0; c < cols && count < max; c++) {
        const tx = startX + c * px;
        if (inLane(tx, z, 1.4)) continue;
        addTableUnit(tx, z, table, chair);
        count++;
      }
  };
  const sideShelves = (family: FurnitureFamily) => {
    const z0 = bodyTop + 1.0, z1 = zf - 3.0;
    for (const side of [-1, 1]) {
      const x = side < 0 ? x0 + 0.27 : x1 - 0.27;
      for (let z = z0 + 1.05; z + 1.05 <= z1; z += 2.1) if (!inLane(x, z, 0.3)) addF(family, x, z, side < 0 ? -Math.PI / 2 : Math.PI / 2, [2.0, 0.45]);
    }
  };
  const gondolas = () => {
    const gw = Math.min(6, W - 3.4);
    if (gw < 1.8) return;
    for (let z = bodyTop + 2.2; z <= zf - 3.2; z += 2.2) addF('shelf_unit', cx, z, 0, [gw, 0.5]);
  };
  const grid = (family: FurnitureFamily, size: [number, number], pitchX: number, pitchZ: number, max: number) => {
    const { cols, startX, pitchX: px } = colsFor(pitchX);
    let count = 0;
    for (let z = bodyTop + 2.0; z <= zf - 3.0 && count < max; z += pitchZ)
      for (let c = 0; c < cols && count < max; c++) {
        const x = startX + c * px;
        if (inLane(x, z, 0.9)) continue;
        addF(family, x, z, 0, size);
        count++;
      }
  };
  const waitingChairs = (count: number) => {
    const z = Math.min(zf - 3.4, bodyTop + 2.4);
    for (let i = 0; i < count; i++) {
      const x = x0 + 0.9 + i * 0.75;
      if (x > x1 - 0.5 || inLane(x, z, 0.4)) break;
      seats.push({
        id: id('seat'), floor: F, zone: zid('z_main'), type: 'chair', family: 'chair', position: [x, z], heading: 0, height: 0.45,
        approach: [[x, z + 0.8], [x, z + 1.2]], enabled: true,
      });
    }
  };

  if (!kiosk) switch (kind) {
    case 'cafe': tableRows(bodyTop + 1.6, 2.2, 'table_square', 'chair', 8); break;
    case 'restaurant': tableRows(bodyTop + 1.6, 2.2, 'table_square', 'chair', 12); break;
    case 'fast_food': tableRows(bodyTop + 1.6, 2.3, 'table_square', 'chair', 4); break;
    case 'bakery':
      grid('display_case', [1.4, 0.6], 2.6, 2.4, 4);
      tableRows(bodyTop + 3.6, 2.2, 'table_square', 'chair', 2);
      break;
    case 'bar': {
      const stools = Math.min(7, Math.floor((W - 1.6) / 0.95));
      const sx0 = cx - ((stools - 1) * 0.95) / 2;
      for (let i = 0; i < stools; i++) {
        const x = sx0 + i * 0.95;
        seats.push({
          id: id('seat'), floor: F, zone: zid('z_main'), type: 'bar_stool', family: 'bar_stool', position: [x, zc + 0.95], heading: 0, height: 0.65,
          approach: [[x, zc + 1.95], [x, zc + 2.35]], enabled: true,
        });
      }
      tableRows(bodyTop + 2.8, 2.2, 'table_high', 'bar_stool', 6, 3.0);
      break;
    }
    case 'clothing':
      sideShelves('shelf_unit');
      grid('clothes_rack', [1.2, 0.6], 2.4, 2.3, 6);
      break;
    case 'grocery': case 'pharmacy':
      sideShelves('shelf_unit');
      gondolas();
      break;
    case 'electronics':
      sideShelves('shelf_unit');
      grid('display_case', [1.4, 0.6], 2.4, 2.3, 6);
      break;
    case 'bank':
      waitingChairs(4);
      break;
    case 'salon':
      grid('display_case', [1.4, 0.6], 2.6, 2.6, 2);
      waitingChairs(3);
      break;
  }

  if (!kiosk) for (const x of [x0 + 0.4, x1 - 0.4]) if (!inLane(x, zf - 0.5, 0.2)) addF('plant', x, zf - 0.45);
  tables.slice(0, 6).forEach((t) => addF('lamp_pendant', t.x, t.z, 0, undefined, { y: 2.3, collide: false }));

  const pool = seats.filter((s) => s.family);
  const fill = kind === 'bar' || kind === 'restaurant' ? 0.55 : 0.4;
  pool.forEach((s, i) => {
    if (rand() > fill) return;
    const pid = id('npc');
    s.npcOccupant = pid;
    const night = cfg.night && rand() < 0.4;
    patrons.push({
      id: pid, floor: F, pose: 'seated', position: [...s.position] as Vec2, heading: s.heading, seatId: s.id,
      palette: i + Math.floor(rand() * 6), presence: night ? ['sunset', 'night'] : ALL_TIMES, role: kind === 'bar' ? 'drinker' : 'diner', kind,
    });
  });
  const shopKinds: TemplateKind[] = ['clothing', 'grocery', 'pharmacy', 'electronics', 'salon', 'bakery'];
  if (shopKinds.includes(kind) && !kiosk) {
    const fixtures = furniture.filter((f) => f.family === 'clothes_rack' || f.family === 'display_case' || f.family === 'shelf_unit');
    const f = fixtures.find((q) => q.position[1] > bodyTop + 1.5 && !inLane(q.position[0], q.position[1], 1.5));
    if (f) patrons.push({ id: id('cust'), floor: F, pose: 'standing', position: [f.position[0], f.position[1] + 1.1], heading: Math.PI, palette: 2 + Math.floor(rand() * 4), presence: ALL_TIMES, role: 'shopper', kind });
    if (kind !== 'salon' && W > 4.5) patrons.push({ id: id('staff_floor'), floor: F, pose: 'standing', position: [x0 + 0.95, bodyTop + 1.0], heading: -Math.PI / 2, palette: 4 + Math.floor(rand() * 3), presence: ALL_TIMES, role: 'floor', kind });
  }
  if (!kiosk && counterAt && (kind === 'cafe' || kind === 'restaurant' || kind === 'bar') && tables.length >= 2)
    patrons.push({ id: id('staff_wait'), floor: F, pose: 'standing', position: [x1 - 0.9, bodyTop + 0.75], heading: Math.PI, palette: 2 + Math.floor(rand() * 3), presence: ALL_TIMES, role: 'waiter', kind });
  if (!kiosk && counterAt && kind === 'fast_food')
    for (let q = 0; q < 2; q++) {
      const qz = counterAt.zc + 0.7 + 0.8 * q;
      if (qz < lane.z - 0.3) patrons.push({ id: id('cust_q'), floor: F, pose: 'standing', position: [counterAt.sx, qz], heading: 0, palette: 3 + q * 2 + Math.floor(rand() * 2), presence: ALL_TIMES, role: 'queue', kind });
    }
  if (!kiosk && kind === 'bar' && tables.length > 0) {
    const t = tables[0];
    patrons.push({ id: id('cust_stand'), floor: F, pose: 'standing', position: [t.x, t.z + 0.8], heading: Math.PI, palette: 1 + Math.floor(rand() * 5), presence: ['sunset', 'night'], role: 'drinker', kind });
  }

  [[cx, zb + Math.min(2.0, D * 0.4)], [cx, (zb + zf) / 2], [xd, zf - Math.min(1.8, D * 0.4)]].forEach(([lx, lz], i) =>
    lights.push({
      id: `${prefix}lt_${i}`, floor: F, kind: 'point', position: [lx, H - 0.6, lz], distance: 11,
      color: kind === 'bar' ? ['#ff9d4a', '#c0408a', '#4a6bff'][i % 3] : cfg.lamp, intensity: kind === 'bar' ? 10 : cfg.lightIntensity,
    }));

  // street door plus windows either side when there is room (units reached from a corridor have no street door)
  const openings: OpeningDef[] = [];
  if (!doorless) {
    openings.push({ id: `${prefix}op_door`, edge: 'front', floor: F, kind: 'door', along: xd, width: 1.4, sill: 0, head: 2.2 });
    const lo = Math.max(room.ex0, x0 - 0.1), hi = Math.min(room.ex1, x1 + 0.1);
    const gapL = xd - 0.7 - lo, gapR = hi - (xd + 0.7);
    let wi = 0;
    if (gapL >= 2.2) openings.push({ id: `${prefix}op_w${wi++}`, edge: 'front', floor: F, kind: 'window', along: lo + gapL / 2 + 0.05, width: Math.min(2.4, gapL - 0.8), sill: 0.9, head: 2.5 });
    if (gapR >= 2.2) openings.push({ id: `${prefix}op_w${wi++}`, edge: 'front', floor: F, kind: 'window', along: xd + 0.7 + gapR / 2 - 0.05, width: Math.min(2.4, gapR - 0.8), sill: 0.9, head: 2.5 });
  }

  const audioId = zid('a');
  const zones: ZoneDef[] = [
    { id: zid('z_entry'), floor: F, kind: 'entry', name: 'Entry', polygon: poly(xd - 1.2, xd + 1.2, Math.max(zb, zf - 2.4), zf), audioZoneId: audioId, lightGroupIds: [], missionAnchorIds: [] },
    { id: zid('z_main'), floor: F, kind: seats.length ? 'seating' : 'circulation', name: seats.length ? 'Seating' : 'Shop floor', polygon: poly(x0, x1, bodyTop, zf), audioZoneId: audioId, lightGroupIds: [], missionAnchorIds: [] },
  ];
  if (hasService) zones.push({ id: zid('z_service'), floor: F, kind: kind === 'bank' ? 'public_service' : 'bar', name: 'Counter', polygon: poly(x0, x1, zb, bodyTop), audioZoneId: audioId, lightGroupIds: [], missionAnchorIds: [] });

  return {
    kind, input, furniture, seats, patrons, lights, openings, zones,
    signs: [{
      id: `${prefix}sign_name`, floor: F, title: input.name, subtitle: cfg.words,
      position: [cx, H - 0.55, zb - 0.33], heading: 0, width: Math.min(Math.max(2.4, W * 0.55), 4.2, W + 0.6), height: 0.7,
    }],
    audio: { id: audioId, floor: F, ...cfg.audio },
    walkable: poly(x0, x1, zb, zf),
    safePoint: [xd, Math.max(zb + 0.9, zf - 1.2)],
    inside: [xd, zf - 0.15],
  };
}

/** Rotate a unit a quarter turn into venue-local coordinates: unit (x, z) -> (z + ox, -x + oz); headings gain pi/2. */
function rotateUnit(u: UnitParts, ox: number, oz: number) {
  const p = (v: Vec2): Vec2 => [v[1] + ox, -v[0] + oz];
  const h = (a: number) => a + Math.PI / 2;
  for (const f of u.furniture) { f.position = p(f.position); f.heading = h(f.heading); }
  for (const s of u.seats) { s.position = p(s.position); s.heading = h(s.heading); s.approach = s.approach.map(p); }
  for (const q of u.patrons) { q.position = p(q.position); q.heading = h(q.heading); if (q.workX) q.workX = [q.position[0], q.position[0]]; }
  for (const l of u.lights) { const [x, y, z] = l.position; const [nx, nz] = p([x, z]); l.position = [nx, y, nz]; }
  for (const z of u.zones) z.polygon = z.polygon.map(p);
  for (const s of u.signs) { const [x, y, z] = s.position; const [nx, nz] = p([x, z]); s.position = [nx, y, nz]; s.heading = h(s.heading); }
  u.walkable = u.walkable.map(p);
  u.safePoint = p(u.safePoint);
  u.inside = p(u.inside);
}

class WallSet {
  walls: WallDef[] = [];
  private keys = new Set<string>();
  constructor(private height: number, private prefix = 'w_') {}
  add(a: Vec2, b: Vec2) {
    const k = [a, b].map((q) => q.map((n) => n.toFixed(2)).join(',')).sort().join('|');
    if (this.keys.has(k)) return;
    this.keys.add(k);
    this.walls.push({ id: `${this.prefix}${this.walls.length}`, a, b, thickness: 0.2, height: this.height, kind: 'solid' });
  }
}

const OFF = 0.45; // wall centre line outside the walkable rectangle

function finish(units: UnitParts[], portals: PortalDef[], openings: OpeningDef[], walkable: Vec2[][], walls: WallDef[], safePoint: Vec2, zones: ZoneDef[], height: number): VenueDef {
  const first = units[0];
  const cfg = CFG[first.kind];
  const multi = units.length > 1;
  const names = units.map((u) => u.input.name);
  const F = 'f0';
  return {
    schemaVersion: 1,
    id: multi ? `gen_${first.input.buildingId}` : `gen_${first.input.poiId}`,
    locationId: first.input.registryId ?? first.input.poiId,
    buildingId: first.input.buildingId,
    storefrontId: `sf_${first.input.poiId}`,
    publicName: names.join(' / '),
    interiorStatus: 'not_started',
    fidelityTier: 'G',
    publicOpeningState: 'always_available_in_simulation',
    provisionalNotice: GENERIC_NOTICE(names.join(' / ')),
    verification: {
      status: 'unverified', confidence: 0.02,
      notes: `Generic ${units.map((u) => u.kind).join(' + ')} template sized to the OSM building footprint; name and category from OSM only. Not the real place.`,
    },
    sources: [
      ...units.map((u) => ({ kind: 'procedural' as const, sourceId: `template/${u.kind}` })),
      ...units.map((u) => ({ kind: 'osm' as const, sourceId: `poi/${u.input.osmId}`, license: 'ODbL' })),
    ],
    revision: 'g-0002',
    anchor: first.input.anchor,
    frame: { origin: 'footprint_centroid', alignTo: 'frontage_edge', frontageRoad: first.input.frontageRoad },
    openings,
    portals,
    floors: [{
      id: F, label: 'Ground floor', level: 0, elevation: 0, height, openAir: false, capped: true,
      walkable, walls, safePoint, surface: { floor: cfg.floor, wall: cfg.wall, ceiling: cfg.ceiling },
    }],
    connectors: [],
    zones,
    seats: units.flatMap((u) => u.seats),
    furniture: units.flatMap((u) => u.furniture),
    signs: units.flatMap((u) => u.signs),
    lights: units.flatMap((u) => u.lights),
    audio: { zones: units.map((u) => u.audio) },
    patrons: units.flatMap((u) => u.patrons),
    missionAnchors: [],
    palette: cfg.palette,
    venueType: first.kind,
  };
}

function unitPortal(u: UnitParts, i: number, outside: Vec2, inside: Vec2, width: number, interior: boolean): PortalDef {
  return {
    id: `portal_${i}`, kind: 'entrance', openingId: `u${i}_op_door`, floor: 'f0',
    label: `Enter ${u.input.name}`, exitLabel: `Exit ${u.input.name}`,
    outside, inside, width, interior, unitName: u.input.name, notice: GENERIC_NOTICE(u.input.name),
  };
}

/** Units side by side along the frontage, each with its own street door. */
function assembleRow(inputs: TemplateInput[], room: Room): VenueDef | undefined {
  const n = inputs.length;
  const W = room.x1 - room.x0;
  const Wu = (W - (n - 1) * UNIT_GAP) / n;
  const units: UnitParts[] = [];
  const portals: PortalDef[] = [];
  inputs.forEach((input, i) => {
    const xa = room.x0 + i * (Wu + UNIT_GAP), xb = xa + Wu;
    const xd = Math.max(room.ex0 + 0.9, Math.min(room.ex1 - 0.9, (xa + xb) / 2));
    if (xd < xa + 0.8 || xd > xb - 0.8) return; // the frontage edge does not reach this unit
    const u = buildUnit(input, { ...room, x0: xa, x1: xb, xd }, `u${units.length}_`, false);
    portals.push(unitPortal(u, units.length, [xd, room.zEdge + 1.6], u.inside, 1.4, false));
    units.push(u);
  });
  if (units.length === 0) return undefined;
  const height = Math.max(...units.map((u) => CFG[u.kind].height));
  const ws = new WallSet(height);
  const zTop = room.zEdge - 0.25;
  for (const u of units) {
    const xs = u.walkable.map((p) => p[0]);
    const xa = Math.min(...xs), xb = Math.max(...xs);
    ws.add([xa - OFF, room.zb - OFF], [xb + OFF, room.zb - OFF]);
    ws.add([xa - OFF, room.zb - OFF], [xa - OFF, zTop]);
    ws.add([xb + OFF, room.zb - OFF], [xb + OFF, zTop]);
  }
  const zones = units.flatMap((u) => u.zones);
  // all units share one front wall: openings on the primary front edge
  const openings = units.flatMap((u) => u.openings);
  return finish(units, portals, openings, units.map((u) => u.walkable), ws.walls, units[0].safePoint, zones, height);
}

/** Units stacked behind a corridor that runs from one shared street door to the back of the building. */
function assembleStack(inputs: TemplateInput[], room: Room, st: StackLayout): VenueDef | undefined {
  const n = inputs.length;
  const L = room.zf - room.zb;
  const Wu = (L - (n - 1) * UNIT_GAP) / n;
  const { xd, Du } = st;
  const units: UnitParts[] = [];
  const unitZ: number[] = [];
  inputs.forEach((input, i) => {
    const z0 = room.zb + i * (Wu + UNIT_GAP);
    const u = buildUnit(input, { x0: 0, x1: Wu, zb: 0, zf: Du, xd: Wu / 2, zEdge: Du + 1, ex0: 0, ex1: Wu }, `u${i + 1}_`, true);
    rotateUnit(u, room.x0, z0 + Wu);
    units.push(u);
    unitZ.push(z0 + Wu / 2);
  });
  const height = Math.max(...units.map((u) => CFG[u.kind].height));
  const names = inputs.map((i) => i.name).join(' / ');
  const cfg0 = CFG[units[0].kind];
  const corridorSafe: Vec2 = [xd, room.zf - 1.2];
  // lobby: the shared street door
  const lobby: PortalDef = {
    id: 'portal_0', kind: 'entrance', openingId: 'u0_op_door', floor: 'f0', label: `Enter ${names}`, exitLabel: `Exit ${names}`,
    outside: [xd, room.zEdge + 1.6], inside: [xd, room.zf - 0.15], width: 1.0, unitName: names, notice: GENERIC_NOTICE(names),
  };
  const portals: PortalDef[] = [lobby];
  const xp = xd - 1.0; // corridor-side partition
  units.forEach((u, i) => portals.push(unitPortal(u, i + 1, [xd - 0.2, unitZ[i]], u.inside, 1.1, true)));
  const ws = new WallSet(height);
  const zTop = room.zEdge - 0.25;
  const xl = room.x0 - OFF, xr = xd + 1.0;
  ws.add([xl, room.zb - OFF], [xr, room.zb - OFF]);
  ws.add([xl, room.zb - OFF], [xl, room.zf + OFF]);
  ws.add([xr, room.zb - OFF], [xr, zTop]);
  ws.add([xl, room.zf + OFF], [xp, room.zf + OFF]);
  for (let i = 0; i + 1 < n; i++) { const zz = room.zb + (i + 1) * Wu + i * UNIT_GAP + UNIT_GAP / 2; ws.add([xl, zz], [xp, zz]); }
  // partition along the corridor with a doorway per unit
  let cursor = room.zb - OFF;
  for (const zc of unitZ) { ws.add([xp, cursor], [xp, zc - 0.55]); cursor = zc + 0.55; }
  ws.add([xp, cursor], [xp, zTop]);
  const corridor: Vec2[] = poly(xd - 0.55, xd + 0.55, room.zb, room.zf);
  const zones: ZoneDef[] = [
    { id: 'z_corridor', floor: 'f0', kind: 'circulation', name: 'Corridor', polygon: corridor, audioZoneId: units[0].audio.id, lightGroupIds: [], missionAnchorIds: [] },
    ...units.flatMap((u) => u.zones),
  ];
  const openings: OpeningDef[] = [{ id: 'u0_op_door', edge: 'front', floor: 'f0', kind: 'door', along: xd, width: 1.0, sill: 0, head: 2.2 }];
  const lights: LightDef[] = [0.25, 0.75].map((t, i) => ({ id: `cl_${i}`, floor: 'f0', kind: 'point' as const, position: [xd, CFG[units[0].kind].height - 0.6, room.zb + (room.zf - room.zb) * t] as [number, number, number], color: cfg0.lamp, intensity: cfg0.lightIntensity, distance: 9 }));
  const def = finish(units, portals, openings, [corridor, ...units.map((u) => u.walkable), ...unitZ.map((zc) => poly(st.xuf - 0.05, xd - 0.5, zc - 0.5, zc + 0.5))], ws.walls, corridorSafe, zones, height);
  def.lights.unshift(...lights);
  return def;
}


// ---------- upper floors: a street lobby with stairs up to the venue floor, and a rooftop ----------

const EATERY: TemplateKind[] = ['cafe', 'restaurant', 'bar', 'fast_food'];
const ROOFTOP: TemplateKind[] = ['cafe', 'restaurant', 'bar'];
const STAIR_SLOPE = 0.6; // rise over run; the validator allows up to 0.75
const STAIR_W = 1.4;
const FLOOR_LABELS = ['Ground floor', 'First floor', 'Second floor'];

export interface TowerPlan { level: number; fromTag: boolean; roof: boolean }

/** OSM `level` / `addr:floor` as a whole number above the street (0 when absent, ground or below). */
export function levelFromTags(tags: Record<string, string> | undefined): number {
  for (const k of ['level', 'addr:floor']) {
    const n = parseInt(tags?.[k] ?? '', 10);
    if (Number.isFinite(n)) return Math.max(0, n);
  }
  return 0;
}

/** Which floor the venue is on: the OSM level tag when present, else the first floor of an eatery in a 2+ level building. */
export function towerPlan(input: TemplateInput): TowerPlan | undefined {
  const kind = templateFor(input.category);
  if (!kind) return undefined;
  const tag = input.level ?? 0, levels = input.levels ?? 1;
  let level = 0, fromTag = false;
  if (tag > 0) { level = Math.min(tag, 2); fromTag = true; }
  else if (levels >= 2 && EATERY.includes(kind)) level = 1;
  if (level === 0) return undefined;
  return { level, fromTag, roof: levels >= 3 && ROOFTOP.includes(kind) };
}

interface StairGeom { c: ConnectorDef; strip: Rect }

function stairGeom(room: Room, H: number, k: number): StairGeom | undefined {
  const xs = k % 2 === 0 ? room.x1 - 0.9 : room.x0 + 0.9;
  if (Math.abs(xs - room.xd) < 2.2) return undefined;
  const zs0 = room.zf - 1.3, run = H / STAIR_SLOPE, zt = zs0 - run;
  if (zt - 0.5 < room.zb + 0.4 || room.x1 - room.x0 < 5) return undefined;
  return {
    c: { id: `st_f${k}_f${k + 1}`, kind: 'stairs', fromFloor: `f${k}`, toFloor: `f${k + 1}`, bottom: [xs, zs0], top: [xs, zt], width: STAIR_W, steps: Math.round(H / 0.18), publicAccess: true, traversal: 'walk' },
    strip: { x0: xs - 1.25, x1: xs + 1.25, z0: zt - 0.9, z1: zs0 + 0.7 },
  };
}

function assembleTower(input: TemplateInput, room: Room, plan: TowerPlan): VenueDef | undefined {
  const kind = templateFor(input.category)!;
  const cfg = CFG[kind];
  const H = cfg.height;
  const L = plan.level, top = plan.roof ? L + 1 : L;
  const geoms: StairGeom[] = [];
  for (let k = 0; k < top; k++) { const g = stairGeom(room, H, k); if (!g) return undefined; geoms.push(g); }
  // the counter wall must stay clear of the stairs on the venue floor
  const venueReserve = [geoms[L - 1].strip, ...(plan.roof ? [geoms[L].strip] : [])];
  if (venueReserve.some((q) => q.z0 < room.zb + 2.4)) return undefined;
  const venueF = `f${L}`;
  const u = buildUnit(input, room, 'u0_', false, venueF, venueReserve);
  const { x0, x1, zb, zf, xd } = room;
  const D = zf - zb, cx = (x0 + x1) / 2;
  const rand = rng(input.seed ^ 0x51ed270b);

  // openings: the street door and windows on the ground floor, the same windows on the venue floor
  const openings: OpeningDef[] = [];
  for (const o of u.openings) {
    openings.push({ ...o, floor: 'f0' });
    if (o.kind === 'window') openings.push({ ...o, id: `${o.id}_up`, floor: venueF });
  }

  // floors and their partition walls
  const floors: FloorDef[] = [];
  const mkWalls = (id: string) => {
    const ws = new WallSet(H, `${id}_w_`);
    const zTop = room.zEdge - 0.25;
    ws.add([x0 - OFF, zb - OFF], [x1 + OFF, zb - OFF]);
    ws.add([x0 - OFF, zb - OFF], [x0 - OFF, zTop]);
    ws.add([x1 + OFF, zb - OFF], [x1 + OFF, zTop]);
    return ws.walls;
  };
  for (let i = 0; i <= top; i++) {
    const isRoof = plan.roof && i === top;
    floors.push({
      id: `f${i}`, label: isRoof ? 'Rooftop terrace' : FLOOR_LABELS[i], level: i, elevation: i * H, height: isRoof ? 1.1 : H, openAir: isRoof,
      walkable: [poly(x0, x1, zb, zf)], walls: isRoof ? [] : mkWalls(`f${i}`),
      safePoint: i === L ? u.safePoint : [xd, zf - 1.2],
      surface: isRoof ? { floor: '#7d7468', wall: '#8b8378', ceiling: '#8b8378' } : { floor: cfg.floor, wall: cfg.wall, ceiling: cfg.ceiling },
      capped: i === top && !isRoof,
      source: i === L && plan.fromTag ? 'osm_tag' : 'generated',
    });
  }

  const furniture: FurnitureDef[] = [], lights: LightDef[] = [], seats: SeatDef[] = [], patrons: PatronDef[] = [], zones: ZoneDef[] = [], signs: SignDef[] = [];
  const audioZones: AudioZoneDef[] = [];
  let n = 0;
  const fid = (p: string) => `tw_${p}_${n++}`;
  // ground floor lobby: plants either side of the door, a name board
  for (let i = 0; i < top; i++) {
    const f = `f${i}`;
    for (const x of [x0 + 0.4, x1 - 0.4]) {
      if (geoms.some((g) => x > g.strip.x0 - 0.3 && x < g.strip.x1 + 0.3)) continue;
      furniture.push({ id: fid('plant'), family: 'plant', floor: f, position: [x, zf - 0.45], heading: 0 });
    }
    if (i !== L) lights.push({ id: fid('lt'), floor: f, kind: 'point', position: [cx, H - 0.6, (zb + zf) / 2], color: cfg.lamp, intensity: cfg.lightIntensity, distance: 11 });
    zones.push({ id: `tw_z_${f}`, floor: f, kind: i === 0 ? 'entry' : 'circulation', name: i === 0 ? 'Entrance lobby' : 'Landing', polygon: poly(x0, x1, zb, zf), audioZoneId: u.audio.id, lightGroupIds: [], missionAnchorIds: [] });
  }
  signs.push({ id: 'tw_sign_lobby', floor: 'f0', title: input.name, subtitle: 'ENTRANCE · STAIRS UP', position: [cx, H - 0.55, zb - 0.33], heading: 0, width: Math.min(Math.max(2.4, (x1 - x0) * 0.55), 4.2), height: 0.7 });

  if (plan.roof) {
    const rf = `f${top}`, rz = (id: string) => `rf_${id}`;
    const strip = geoms[L].strip;
    const free = (x: number, z: number, r: number) => !(x > strip.x0 - r && x < strip.x1 + r && z > strip.z0 - r && z < strip.z1 + r);
    const tables: Vec2[] = [];
    for (let z = zb + 1.4; z <= zf - 1.8 && tables.length < 8; z += 2.6)
      for (let x = x0 + 1.4; x <= x1 - 1.4 && tables.length < 8; x += 3.0) if (free(x, z, 1.3)) tables.push([x, z]);
    tables.forEach(([tx, tz], i) => {
      furniture.push({ id: fid('rt'), family: 'table_high', floor: rf, position: [tx, tz], heading: 0 });
      for (const sd of [-1, 1]) {
        const sx = tx + sd * 0.75, sid = `${rz('seat')}_${i}_${sd < 0 ? 'w' : 'e'}`;
        seats.push({ id: sid, floor: rf, zone: rz('z_main'), type: 'bar_stool', family: 'bar_stool', position: [sx, tz], heading: sd * Math.PI / 2, height: 0.65, approach: [[tx + sd * 1.55, tz], [sx, tz + 1.0], [sx, tz - 1.0]], enabled: true });
        if (rand() < 0.45) {
          const pid = `${rz('npc')}_${i}_${sd < 0 ? 'w' : 'e'}`;
          seats[seats.length - 1].npcOccupant = pid;
          patrons.push({ id: pid, floor: rf, pose: 'seated', position: [sx, tz], heading: sd * Math.PI / 2, seatId: sid, palette: i + Math.floor(rand() * 6), presence: ['sunset', 'night'], role: 'drinker', kind });
        }
      }
    });
    for (const [x, z] of [[x0 + 0.5, zb + 0.5], [x1 - 0.5, zb + 0.5], [x0 + 0.5, zf - 0.5], [x1 - 0.5, zf - 0.5]] as Vec2[])
      if (free(x, z, 0.8)) furniture.push({ id: fid('rp'), family: 'planter', floor: rf, position: [x, z], heading: 0, size: [0.8, 0.8] });
    lights.push(
      { id: fid('lt'), floor: rf, kind: 'point', position: [cx, 2.6, zb + D * 0.3], color: '#ffd9a0', intensity: 12, distance: 12 },
      { id: fid('lt'), floor: rf, kind: 'point', position: [cx, 2.6, zb + D * 0.7], color: '#ffd9a0', intensity: 12, distance: 12 },
      ...[zb + 1.2, zb + D / 2].map((z, i) => ({ id: `tw_str_${i}`, floor: rf, kind: 'string' as const, position: [x0 + 0.2, 3.0, z] as [number, number, number], to: [x1 - 0.2, 3.0, z] as [number, number, number], bulbs: 14, sag: 0.5, color: '#ffd98a', intensity: 0, distance: 0 })),
    );
    const aid = 'tw_a_roof';
    audioZones.push({ id: aid, floor: rf, chatter: 0.35, music: 0.3, lowpassHz: 2800, streetLeak: 0.35 });
    zones.push({ id: rz('z_main'), floor: rf, kind: 'seating', name: 'Rooftop', polygon: poly(x0, x1, zb, zf), audioZoneId: aid, lightGroupIds: [], missionAnchorIds: [] });
  }

  const portal = unitPortal(u, 0, [xd, room.zEdge + 1.6], u.inside, 1.4, false);
  const ws0 = new WallSet(H);
  const def = finish([u], [portal], openings, [], ws0.walls, u.safePoint, [...u.zones, ...zones], H);
  def.floors = floors;
  def.connectors = geoms.map((g) => g.c);
  def.furniture.push(...furniture); def.lights.push(...lights); def.seats.push(...seats); def.patrons.push(...patrons);
  def.signs = [...(def.signs ?? []), ...signs];
  def.audio.zones.push(...audioZones);
  const where = plan.fromTag ? `on the OSM level tag (${L})` : 'generated (building has several levels)';
  def.verification.notes += ` Venue floor ${L}: ${where}${plan.roof ? '; rooftop generated' : ''}; lobby and stairs generated.`;
  return def;
}

/** Drop what the layout got wrong on an awkward footprint: seats with no clear approach. */
function prune(def: VenueDef, fp: Vec2[]) {
  const colliders = allColliders(def, fp);
  const dropped = new Set<string>();
  for (const s of def.seats) {
    const fl = def.floors.find((f) => f.id === s.floor) ?? def.floors[0];
    const ok = (p: Vec2) => floorWalkable(def, fl, p) && !circleBlocked(colliders, p, PLAYER_RADIUS, fl.elevation);
    s.approach = s.approach.filter(ok);
    if (s.approach.length === 0) dropped.add(s.id);
  }
  if (dropped.size) {
    def.seats = def.seats.filter((s) => !dropped.has(s.id));
    def.patrons = def.patrons.filter((p) => !(p.seatId && dropped.has(p.seatId)));
  }
}
