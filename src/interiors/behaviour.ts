// Per-person state machines: pure and deterministic (seeded), no three.js. A person only ever outputs an Action (+ a prop,
// head turn and position); actions.ts turns that into a pose, so the look can later be swapped for skeletal clips.
// Venue-local metres; heading 0 faces -Z, forward = (-sin h, -cos h).
import type { Vec2 } from '../core/types';
import { Action, type PropKind } from './actions';
import type { PatronRole, VenueType } from './schema';

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const wrapPi = (a: number) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
export const headingTo = (from: Vec2, to: Vec2) => Math.atan2(-(to[0] - from[0]), -(to[1] - from[1]));
export const forwardOf = (h: number): Vec2 => [-Math.sin(h), -Math.cos(h)];

export const NEAR_COUNTER_M = 2.5; // the player is "at the counter" within this of the staff post
const LOOK_M = 6;
const WALK_SPEED = 1.0;
const TURN_RATE = 4;

export interface Site { stop: Vec2; face: number }
export interface Sites {
  tables: Site[]; // where a waiter stops (face = towards the table)
  fixtures: Site[]; // where a shopper / shop assistant stands at a shelf or rack
  /** Counter fronts: queue slot k = base + fwd * 0.8 * k; pickup is to the side. */
  tills: { base: Vec2; fwd: Vec2; pickup: Vec2 }[];
}
export const EMPTY_SITES: Sites = { tables: [], fixtures: [], tills: [] };

export class Crowd {
  queue: Person[] = [];
  nextTable = 0;
  calls = 0; // customers waiting to be served at the counter (silent service by free staff)
}

export interface BEnv {
  t: number;
  /** Player position in this floor's frame; undefined when on another floor / not inside. */
  player?: Vec2;
  /** Path request; undefined = no route (caller retries later). */
  path(from: Vec2, to: Vec2): Vec2[] | undefined;
  sites: Sites;
  crowd: Crowd;
  /** Speech hook: staff say something (kind picks the line). */
  say(p: Person, kind: 'ask' | 'reply' | 'handover'): void;
}

export interface Person {
  id: string;
  role: PatronRole;
  kind: VenueType;
  seated: boolean;
  x: number; z: number; heading: number;
  home: Vec2; homeHeading: number;
  workX: [number, number];
  action: Action;
  prop?: PropKind;
  drink: PropKind;
  tray: boolean; bag: boolean;
  headYaw: number;
  moving: boolean;
  state: string;
  timer: number;
  step: number; // index into a work cycle
  path: Vec2[];
  rnd: () => number;
  phase: number;
  partner?: Person;
  near: boolean; // counter staff: the player is at the counter (set by the venue each frame)
  nearT: number; // seconds since the player was last near
  npcServe: boolean;
  slot: number;
  face: number; // heading to hold while working at a site
  walkPhase: number;
  waitPath: number; // retry delay when no route
}

export function makePerson(o: { id: string; role: PatronRole; kind: VenueType; seated: boolean; x: number; z: number; heading: number; workX?: [number, number]; seed: number }): Person {
  const rnd = mulberry32(o.seed);
  const bar = o.kind === 'bar';
  const p: Person = {
    id: o.id, role: o.role, kind: o.kind, seated: o.seated, x: o.x, z: o.z, heading: o.heading,
    home: [o.x, o.z], homeHeading: o.heading,
    workX: o.workX ?? [o.x - 0.6, o.x + 0.6],
    action: o.seated ? Action.Sit : Action.Idle, drink: bar || o.kind === 'restaurant' ? 'glass' : 'cup',
    tray: false, bag: false, headYaw: 0, moving: false, state: 'start', timer: 0, step: 0, path: [], rnd,
    phase: rnd() * 6.28, near: false, nearT: 99, npcServe: false, slot: -1, face: o.heading, walkPhase: rnd() * 6.28, waitPath: 0,
  };
  p.timer = 0.2 + rnd() * 2.5; // stagger so a room does not move in lock step
  return p;
}

const rr = (p: Person, a: number, b: number) => a + (b - a) * p.rnd();

function turn(p: Person, target: number, dt: number, rate = TURN_RATE): boolean {
  const d = wrapPi(target - p.heading);
  const s = rate * dt;
  if (Math.abs(d) <= s) { p.heading = target; return true; }
  p.heading += Math.sign(d) * s;
  return false;
}

/** Walk along p.path; true when the path is finished. */
function walk(p: Person, dt: number, env: BEnv, speed = WALK_SPEED): boolean {
  p.moving = false;
  if (p.path.length === 0) return true;
  const [tx, tz] = p.path[0];
  const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
  if (env.player && Math.hypot(env.player[0] - p.x, env.player[1] - p.z) < 0.8) {
    const toP = Math.atan2(-(env.player[0] - p.x), -(env.player[1] - p.z));
    if (Math.abs(wrapPi(toP - Math.atan2(-dx, -dz))) < 0.9) return false; // the player is in the way: wait
  }
  const stride = speed * dt;
  if (d <= stride) { p.x = tx; p.z = tz; p.path.shift(); return p.path.length === 0; }
  p.x += (dx / d) * stride; p.z += (dz / d) * stride;
  turn(p, Math.atan2(-dx, -dz), dt, 7);
  p.moving = true;
  p.walkPhase += stride * 5.2;
  return false;
}

function goTo(p: Person, to: Vec2, env: BEnv): boolean {
  const path = env.path([p.x, p.z], to);
  if (!path) { p.waitPath = 2; return false; }
  p.path = path;
  return true;
}

function look(p: Person, env: BEnv, dt: number, range: number, chat?: number) {
  let target = 0;
  if (chat !== undefined) target = chat;
  else if (env.player) {
    const d = Math.hypot(env.player[0] - p.x, env.player[1] - p.z);
    if (d < range) {
      const rel = wrapPi(headingTo([p.x, p.z], env.player) - p.heading);
      if (Math.abs(rel) < 2.0) target = Math.max(-1.0, Math.min(1.0, rel));
    }
  }
  p.headYaw += (target - p.headYaw) * Math.min(1, dt * 5);
}

function relTo(p: Person, q: Vec2): number {
  return Math.max(-1.1, Math.min(1.1, wrapPi(headingTo([p.x, p.z], q) - p.heading)));
}

// ---------------- seated diners / drinkers ----------------

const SEATED_MIX: Record<string, [Action, number][]> = {
  cafe: [[Action.Drink, 3], [Action.Phone, 2], [Action.Chat, 3], [Action.Sit, 1]],
  restaurant: [[Action.Eat, 4], [Action.Chat, 3], [Action.Drink, 2], [Action.Phone, 1]],
  fast_food: [[Action.Eat, 4], [Action.Phone, 2], [Action.Chat, 2]],
  bakery: [[Action.Eat, 2], [Action.Drink, 2], [Action.Chat, 2]],
  bar: [[Action.Drink, 4], [Action.Chat, 3], [Action.Phone, 1], [Action.Sit, 1]],
  other: [[Action.Drink, 2], [Action.Chat, 2], [Action.Phone, 2], [Action.Sit, 1]],
  office: [[Action.Type, 7], [Action.Phone, 1], [Action.Chat, 2], [Action.Drink, 1]],
};
const DUR: Partial<Record<Action, [number, number]>> = {
  [Action.Type]: [8, 16], [Action.Eat]: [6, 10], [Action.Drink]: [4, 7], [Action.Chat]: [6, 10], [Action.Phone]: [5, 9], [Action.Sit]: [2, 4], [Action.Sway]: [5, 9],
};

function pickWeighted(p: Person, mix: [Action, number][]): Action {
  const tot = mix.reduce((s, m) => s + m[1], 0);
  let r = p.rnd() * tot;
  for (const [a, w] of mix) { if ((r -= w) < 0) return a; }
  return mix[0][0];
}

function stepGuest(p: Person, dt: number, env: BEnv) {
  const standing = !p.seated;
  p.timer -= dt;
  if (p.timer <= 0) {
    const mix = (SEATED_MIX[p.kind] ?? SEATED_MIX.other).map(([a, w]) => [standing && a === Action.Sit ? Action.Sway : a, w] as [Action, number]);
    let a = pickWeighted(p, mix);
    if (standing && a === Action.Eat) a = Action.Drink;
    if (a === Action.Chat && !p.partner) a = Action.Drink;
    p.action = a;
    p.timer = rr(p, ...(DUR[a] ?? [3, 5]));
    p.state = Action[a].toLowerCase();
    if (standing && a === Action.Sit) p.action = Action.Sway;
    if (a === Action.Chat && p.partner && p.partner.action !== Action.Chat) { p.partner.action = Action.Chat; p.partner.state = 'chat'; p.partner.timer = p.timer; }
  }
  const chatting = p.action === Action.Chat && p.partner;
  look(p, env, dt, p.seated ? 3 : 4.5, chatting ? relTo(p, [p.partner!.x, p.partner!.z]) : p.action === Action.Sit && p.seated ? 0.5 * Math.sin(env.t * 0.4 + p.phase) : undefined);
  p.prop = p.action === Action.Drink ? p.drink : p.action === Action.Phone ? 'phone' : p.action === Action.Sway ? p.drink : undefined;
  p.moving = false;
}

// ---------------- counter staff and bartenders ----------------

interface Beat { state: string; action: Action; back: boolean; dur: [number, number] }
const CYCLE_COUNTER: Beat[] = [
  { state: 'wipe', action: Action.WipeCounter, back: false, dur: [5, 8] },
  { state: 'arrange', action: Action.Arrange, back: true, dur: [4, 7] },
  { state: 'wipe', action: Action.WipeCounter, back: false, dur: [4, 6] },
  { state: 'prepare', action: Action.Prepare, back: true, dur: [3, 5] },
];
const CYCLE_BAR: Beat[] = [
  { state: 'polish', action: Action.Polish, back: false, dur: [4, 6] },
  { state: 'pour', action: Action.Pour, back: false, dur: [3, 4.5] },
  { state: 'wipe', action: Action.WipeCounter, back: false, dur: [4, 6] },
  { state: 'shake', action: Action.Shake, back: true, dur: [3, 4] },
  { state: 'arrange', action: Action.Arrange, back: true, dur: [4, 6] },
];

/** Begin the order exchange (player pressed Order): ask -> turn and prepare -> turn back -> hand over. */
export function startService(p: Person, npc = false): boolean {
  if (p.state.startsWith('svc_')) return false;
  p.npcServe = npc;
  p.state = npc ? 'svc_prep' : 'svc_ask';
  p.timer = npc ? 0 : 2.4;
  p.prop = undefined;
  if (npc) { p.timer = 3.2; }
  return true;
}
export const isServing = (p: Person) => p.state.startsWith('svc_');

function prepAction(p: Person): Action {
  return p.role === 'bartender' ? (p.kind === 'bar' ? (p.step % 2 ? Action.Shake : Action.Pour) : Action.Pour) : Action.Prepare;
}

function stepCounter(p: Person, dt: number, env: BEnv) {
  const cycle = p.role === 'bartender' ? CYCLE_BAR : CYCLE_COUNTER;
  const facing = p.homeHeading; // towards the customers
  const backing = wrapPi(facing + Math.PI);
  p.moving = false;
  p.timer -= dt;
  p.nearT = p.near ? 0 : p.nearT + dt;
  let targetHeading = facing;
  switch (p.state) {
    case 'svc_ask':
      p.action = Action.Attend; targetHeading = env.player ? headingTo([p.x, p.z], env.player) : facing;
      if (p.timer <= 0) { env.say(p, 'reply'); p.state = 'svc_prep'; p.timer = 3.6; p.step++; }
      break;
    case 'svc_prep':
      p.action = prepAction(p); targetHeading = backing;
      if (p.timer <= 0) { p.state = 'svc_turn'; p.timer = 0.9; }
      break;
    case 'svc_turn':
      p.action = Action.Attend; targetHeading = facing;
      if (p.timer <= 0) { p.state = 'svc_hand'; p.timer = 2.0; if (!p.npcServe) env.say(p, 'handover'); }
      break;
    case 'svc_hand':
      p.action = Action.Handover; targetHeading = env.player && !p.npcServe ? headingTo([p.x, p.z], env.player) : facing;
      if (p.timer <= 0) { p.state = 'attend'; p.timer = 1; p.npcServe = false; }
      break;
    case 'attend':
      p.action = Action.Attend;
      targetHeading = env.player && p.near ? headingTo([p.x, p.z], env.player) : facing;
      if (!p.near && p.nearT > 1.2) { p.state = 'start'; p.timer = 0; }
      break;
    case 'shift': {
      p.action = Action.Walk;
      if (walk(p, dt, env, 0.6)) { p.state = 'start'; p.timer = 0; }
      targetHeading = p.heading;
      break;
    }
    default: {
      if (p.near && p.nearT === 0) { p.state = 'attend'; p.timer = 1; targetHeading = facing; p.action = Action.Attend; break; }
      if (p.state === 'start' || p.timer <= 0) {
        if (env.crowd.calls > 0 && !p.near) { env.crowd.calls--; startService(p, true); break; }
        const b = cycle[p.step % cycle.length];
        p.step++;
        p.state = b.state; p.action = b.action; p.timer = rr(p, b.dur[0], b.dur[1]);
        p.face = b.back ? backing : facing;
        const room = p.workX[1] - p.workX[0];
        if (room > 0.8 && p.rnd() < 0.5) {
          const nx = p.workX[0] + p.rnd() * room;
          p.path = [[nx, p.z]]; p.state = 'shift';
        }
      }
      targetHeading = p.face;
    }
  }
  if (p.state !== 'shift') turn(p, targetHeading, dt, 5);
  look(p, env, dt, LOOK_M, p.action === Action.Arrange && p.face !== facing ? 0 : undefined);
}

// ---------------- walkers: waiter, shop assistant, shopper, queue ----------------

function stepWaiter(p: Person, dt: number, env: BEnv) {
  const tables = env.sites.tables;
  p.timer -= dt; p.waitPath -= dt;
  p.moving = false;
  switch (p.state) {
    case 'go':
      p.action = Action.CarryTray; p.tray = true;
      if (walk(p, dt, env)) { p.state = 'serve'; p.timer = 2.4; p.face = env.sites.tables[p.slot]?.face ?? p.heading; }
      break;
    case 'serve':
      p.action = Action.Serve; p.tray = true; turn(p, p.face, dt);
      if (p.timer <= 0) { p.state = 'back'; if (!goTo(p, p.home, env)) { p.state = 'wait'; p.timer = 3; } }
      break;
    case 'back':
      p.action = Action.CarryTray; p.tray = true;
      if (walk(p, dt, env)) { p.state = 'wait'; p.timer = rr(p, 2.5, 4.5); }
      break;
    default: // 'start' | 'wait': load the tray at the counter end
      p.action = Action.Idle; p.tray = false; turn(p, p.homeHeading, dt);
      if (p.timer <= 0 && p.waitPath <= 0) {
        if (tables.length === 0) { p.timer = 4; break; }
        p.slot = env.crowd.nextTable++ % tables.length;
        if (goTo(p, tables[p.slot].stop, env)) { p.state = 'go'; p.tray = true; } else p.timer = 3;
      }
  }
  p.prop = p.tray ? 'tray' : undefined;
  look(p, env, dt, 4);
}

function stepAssistant(p: Person, dt: number, env: BEnv) {
  const fx = env.sites.fixtures;
  p.timer -= dt; p.waitPath -= dt;
  p.moving = false;
  switch (p.state) {
    case 'go':
      p.action = Action.Walk;
      if (walk(p, dt, env)) { p.state = 'work'; p.timer = rr(p, 5, 8); p.face = fx[p.slot]?.face ?? p.heading; }
      break;
    case 'work':
      p.action = Action.Arrange; turn(p, p.face, dt);
      if (p.timer <= 0) { p.state = 'idle'; p.timer = rr(p, 1, 2.5); }
      break;
    default:
      p.action = Action.Idle;
      if (p.timer <= 0 && p.waitPath <= 0) {
        if (fx.length === 0) { p.timer = 4; break; }
        p.slot = Math.floor(p.rnd() * fx.length);
        if (goTo(p, fx[p.slot].stop, env)) p.state = 'go'; else p.timer = 3;
      }
  }
  look(p, env, dt, 4);
}

function stepShopper(p: Person, dt: number, env: BEnv) {
  const fx = env.sites.fixtures, till = env.sites.tills[0];
  p.timer -= dt; p.waitPath -= dt;
  p.moving = false;
  switch (p.state) {
    case 'go':
      p.action = Action.Walk;
      if (walk(p, dt, env)) { p.state = 'browse'; p.timer = rr(p, 5, 9); p.face = fx[p.slot]?.face ?? p.heading; }
      break;
    case 'browse':
      p.action = Action.Browse; turn(p, p.face, dt);
      if (p.timer <= 0) {
        if (till && p.rnd() < 0.6 && goTo(p, till.base, env)) { p.state = 'to_till'; }
        else { p.state = 'idle'; p.timer = 0; }
      }
      break;
    case 'to_till':
      p.action = Action.Walk;
      if (walk(p, dt, env)) { p.state = 'pay'; p.timer = 3.4; env.crowd.calls++; }
      break;
    case 'pay':
      p.action = Action.Pay; turn(p, Math.atan2(till!.fwd[0], till!.fwd[1]), dt);
      if (p.timer <= 0) { p.bag = true; p.state = 'idle'; p.timer = 0; }
      break;
    default:
      p.action = Action.Idle;
      if (p.timer <= 0 && p.waitPath <= 0) {
        if (fx.length === 0) { p.timer = 4; break; }
        p.slot = Math.floor(p.rnd() * fx.length);
        if (goTo(p, fx[p.slot].stop, env)) p.state = 'go'; else p.timer = 3;
      }
  }
  p.prop = p.bag ? 'bag' : undefined;
  look(p, env, dt, 3);
}

function queueSlot(env: BEnv, k: number): Vec2 | undefined {
  const t = env.sites.tills[0];
  return t ? [t.base[0] + t.fwd[0] * 0.8 * k, t.base[1] + t.fwd[1] * 0.8 * k] : undefined;
}

function stepQueue(p: Person, dt: number, env: BEnv) {
  const q = env.crowd.queue;
  if (!q.includes(p) && p.state !== 'pickup' && p.state !== 'to_pickup') q.push(p);
  p.timer -= dt; p.waitPath -= dt;
  p.moving = false;
  const till = env.sites.tills[0];
  const idx = q.indexOf(p);
  switch (p.state) {
    case 'order':
      p.action = Action.Pay; if (till) turn(p, Math.atan2(till.fwd[0], till.fwd[1]), dt);
      if (p.timer <= 0) {
        q.splice(q.indexOf(p), 1);
        if (till && goTo(p, till.pickup, env)) p.state = 'to_pickup'; else { q.push(p); p.state = 'idle'; }
      }
      break;
    case 'to_pickup':
      p.action = Action.Walk;
      if (walk(p, dt, env)) { p.state = 'pickup'; p.timer = 3.2; }
      break;
    case 'pickup':
      p.action = Action.Phone; p.bag = true;
      if (p.timer <= 0) { p.bag = false; q.push(p); p.state = 'idle'; p.slot = -1; }
      break;
    case 'move':
      p.action = Action.Walk;
      if (walk(p, dt, env)) p.state = 'idle';
      break;
    default: {
      p.action = Action.Idle;
      if (idx < 0) break;
      const spot = queueSlot(env, idx);
      if (!spot) break;
      const away = Math.hypot(spot[0] - p.x, spot[1] - p.z);
      if (away > 0.35 && p.waitPath <= 0) { if (goTo(p, spot, env)) p.state = 'move'; }
      else if (away <= 0.35 && idx === 0 && till) {
        p.state = 'order'; p.timer = 4; env.crowd.calls++;
      } else if (till) turn(p, Math.atan2(till.fwd[0], till.fwd[1]), dt);
    }
  }
  p.prop = p.bag ? 'bag' : p.action === Action.Phone ? 'phone' : undefined;
  look(p, env, dt, 3);
}

/** Advance one person by dt. Persons not on the player's floor may skip calls entirely. */
export function stepPerson(p: Person, dt: number, env: BEnv) {
  switch (p.role) {
    case 'counter': case 'bartender': stepCounter(p, dt, env); break;
    case 'waiter': stepWaiter(p, dt, env); break;
    case 'floor': stepAssistant(p, dt, env); break;
    case 'shopper': stepShopper(p, dt, env); break;
    case 'queue': stepQueue(p, dt, env); break;
    default: stepGuest(p, dt, env);
  }
}

/** Default role for a patron def that has none. */
export function defaultRole(seated: boolean, id: string): PatronRole {
  if (id.includes('staff')) return 'counter';
  if (id.includes('cust')) return 'shopper';
  return seated ? 'diner' : 'drinker';
}
