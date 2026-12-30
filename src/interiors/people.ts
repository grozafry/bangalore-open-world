// The people of one venue: builds them from the VenueDef, runs their behaviour (behaviour.ts) every frame, turns each
// Action into a pose (actions.ts / figures.ts), holds small props, and runs the counter greeting + "Order" exchange.
import * as THREE from 'three';
import type { GameContext } from '../core/context';
import type { Interactable, Vec2 } from '../core/types';
import { Action, handLocal, newPose, poseFor, type Pose, type PropKind } from './actions';
import {
  Crowd, EMPTY_SITES, defaultRole, forwardOf, headingTo, isServing, makePerson, startService, stepPerson,
  NEAR_COUNTER_M, type BEnv, type Person, type Site, type Sites,
} from './behaviour';
import { Figure, figureName } from './figures';
import type { VenueFrame } from './frame';
import { greetingFor, GreetingTrigger, HANDOVER_LINES, ORDER_LINES, replyFor } from './greetings';
import { floorIndexOf, type LocalCollider } from './layout';
import { buildNav, findPath, nearestFree, type Nav } from './nav';
import type { PatronDef, VenueDef, VenueType } from './schema';
import { Bubble, speak } from './speech';

/** Customer side of the counter, from the staff member's post (staff stand about 0.5-0.9 m behind a 0.7-0.8 m deep counter). */
const COUNTER_EDGE_M = 1.25;
const STAFF_ROLES = new Set(['counter', 'bartender', 'waiter', 'floor']);

const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1), _zero = new THREE.Vector3(0, 0, 0);
const _h = new THREE.Vector3();

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

interface PersonRT {
  p: Person; def: PatronDef; fig: Figure; floor: number; baseY: number;
  pose: Pose; hidden: boolean; staff: boolean; trigger?: GreetingTrigger; order?: Interactable;
}

class PropSet {
  readonly group = new THREE.Group();
  private meshes = new Map<PropKind, THREE.InstancedMesh>();
  constructor(count: number, own: <T extends { dispose(): void }>(o: T) => T) {
    const make = (k: PropKind, geo: THREE.BufferGeometry, color: string, emissive = '#000000') => {
      const mesh = new THREE.InstancedMesh(own(geo), own(new THREE.MeshLambertMaterial({ color, emissive: new THREE.Color(emissive) })), count);
      mesh.frustumCulled = false;
      this.meshes.set(k, mesh);
      this.group.add(mesh);
    };
    make('cup', new THREE.CylinderGeometry(0.036, 0.028, 0.09, 8), '#f2eee4', '#201e1a');
    make('glass', new THREE.CylinderGeometry(0.033, 0.03, 0.13, 8), '#bcd8e0', '#2a3a40');
    make('phone', new THREE.BoxGeometry(0.065, 0.125, 0.01), '#1a1a20', '#2a4a8a');
    make('bag', new THREE.BoxGeometry(0.22, 0.28, 0.1), '#c43b3b', '#2a0c0c');
    make('tray', new THREE.BoxGeometry(0.42, 0.02, 0.3), '#b8b4aa', '#1a1a18');
    for (const m of this.meshes.values()) for (let i = 0; i < count; i++) m.setMatrixAt(i, _m4.compose(_p.set(0, -50, 0), _q.identity(), _zero));
  }
  hideAll(i: number) { for (const m of this.meshes.values()) m.setMatrixAt(i, _m4.compose(_p.set(0, -50, 0), _q.identity(), _zero)); }
  place(k: PropKind, i: number, x: number, y: number, z: number, yaw: number, pitch: number) {
    this.meshes.get(k)!.setMatrixAt(i, _m4.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(pitch, yaw, 0, 'YXZ')), _one));
  }
  flush() { for (const m of this.meshes.values()) m.instanceMatrix.needsUpdate = true; }
}

export class VenuePeople {
  readonly persons: PersonRT[] = [];
  private sites: Sites[] = [];
  private navs: (Nav | undefined)[] = [];
  private crowds: Crowd[] = [];
  private props: (PropSet | undefined)[] = [];
  private env: BEnv;
  private pathBudget = 1;
  private t = 0;
  private greetN = 0;
  private staffBubble = new Bubble('#ffcf6e');
  private playerBubble = new Bubble('#7ec8ff');
  private activeFloor = 0;
  private playerLocal?: Vec2;
  private playerY = 0;
  readonly interactableIds: string[] = [];
  /** Lines said, newest last (debug and tests). */
  readonly said: { who: 'staff' | 'player'; text: string }[] = [];

  constructor(
    private def: VenueDef, private frame: VenueFrame, private ctx: GameContext, private colliders: LocalCollider[],
    private floors: { body: THREE.Group }[], private root: THREE.Group,
    private own: <T extends { dispose(): void }>(o: T) => T, private present: (p: PatronDef) => boolean,
  ) {
    this.env = {
      t: 0, sites: EMPTY_SITES, crowd: new Crowd(),
      path: (a, b) => this.requestPath(a, b),
      say: (p, kind) => this.sayFor(p, kind),
    };
  }

  // ---------- build ----------

  build() {
    const def = this.def;
    const groups = new Map<string, PatronDef[]>();
    for (const p of def.patrons) {
      const k = `${floorIndexOf(def, p.floor)}|${p.pose}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(p);
    }
    const perFloor = new Map<number, number>();
    for (const p of def.patrons) { const fi = floorIndexOf(def, p.floor); perFloor.set(fi, (perFloor.get(fi) ?? 0) + 1); }
    for (const [fi, n] of perFloor) {
      const ps = new PropSet(n, this.own);
      this.props[fi] = ps;
      this.floors[fi].body.add(ps.group);
      this.crowds[fi] = new Crowd();
      this.sites[fi] = EMPTY_SITES;
    }
    const propIndex = new Map<number, number>();
    let uniformed = 0; // staff in the venue's outfit take the outfit's cast in turn, so faces don't repeat
    for (const [key, list] of groups) {
      const [fi, pose] = [Number(key.split('|')[0]), key.split('|')[1] as 'seated' | 'standing'];
      const f = def.floors[fi];
      list.forEach((d) => {
        const role = d.role ?? defaultRole(pose === 'seated', d.id);
        const staff = STAFF_ROLES.has(role) || d.id.startsWith('staff');
        const seat = d.seatId ? def.seats.find((s) => s.id === d.seatId) : undefined;
        const kind: VenueType = d.kind ?? def.venueType ?? 'cafe';
        const p = makePerson({ id: d.id, role, kind, seated: pose === 'seated', x: d.position[0], z: d.position[1], heading: d.heading, workX: d.workX, seed: hashStr(d.id) ^ hashStr(def.id) });
        const idx = propIndex.get(fi) ?? 0; propIndex.set(fi, idx + 1);
        const outfit = staff ? def.staffOutfit : undefined;
        const fig = new Figure(figureName(role, staff, outfit ? uniformed++ : hashStr(d.id) ^ hashStr(def.id), outfit), pose === 'seated', seat?.height ?? 0.45, outfit);
        const rt: PersonRT = { p, def: d, fig, floor: fi, baseY: f.elevation, pose: newPose(), hidden: false, staff };
        (rt as PersonRT & { propSlot: number }).propSlot = idx;
        this.own(fig);
        this.persons.push(rt);
        if (role === 'counter' || role === 'bartender') rt.trigger = new GreetingTrigger(NEAR_COUNTER_M);
      });
    }
    this.findPartners();
    this.buildSites();
    this.registerOrders();
    const bubbles = [this.staffBubble.sprite, this.playerBubble.sprite].filter((s): s is THREE.Sprite => !!s);
    if (bubbles.length) this.root.add(...bubbles); // speech is a subtitle now, so usually none
  }

  private findPartners() {
    const guests = this.persons.filter((r) => r.p.role === 'diner' || r.p.role === 'drinker');
    for (const a of guests) {
      let best: PersonRT | undefined, bd = 2.3;
      for (const b of guests) {
        if (a === b || a.floor !== b.floor) continue;
        const d = Math.hypot(a.p.x - b.p.x, a.p.z - b.p.z);
        if (d < bd) { bd = d; best = b; }
      }
      a.p.partner = best?.p;
    }
  }

  private buildSites() {
    const def = this.def;
    for (const fi of this.props.keys()) {
      const f = def.floors[fi];
      const folks = this.persons.filter((r) => r.floor === fi);
      const needsNav = folks.some((r) => ['waiter', 'floor', 'shopper', 'queue'].includes(r.p.role));
      const nav = needsNav ? buildNav(def, fi, this.colliders) : undefined;
      this.navs[fi] = nav;
      const sites: Sites = { tables: [], fixtures: [], tills: [] };
      for (const r of folks) {
        if (r.p.role !== 'counter' && r.p.role !== 'bartender') continue;
        const fwd = forwardOf(r.p.homeHeading);
        const raw: Vec2 = [r.p.home[0] + fwd[0] * 1.55, r.p.home[1] + fwd[1] * 1.55];
        const base = (nav && nearestFree(nav, raw, 3)) ?? raw;
        const perp: Vec2 = [-fwd[1], fwd[0]];
        const rawP: Vec2 = [base[0] + perp[0] * 1.5, base[1] + perp[1] * 1.5];
        sites.tills.push({ base, fwd, pickup: (nav && nearestFree(nav, rawP, 3)) ?? rawP });
      }
      if (nav) {
        const home = folks.find((r) => r.p.role === 'waiter')?.p.home ?? [0, 0];
        for (const fu of def.furniture) {
          if (fu.floor !== f.id) continue;
          const isTable = fu.family === 'table_square' || fu.family === 'table_high';
          const isFix = fu.family === 'shelf_unit' || fu.family === 'clothes_rack' || fu.family === 'display_case';
          if (!isTable && !isFix) continue;
          const [w, d] = fu.size ?? [1, 1];
          const reach = isTable ? 1.0 : 0.55;
          const cands: Vec2[] = [];
          for (const [lx, lz] of [[0, d / 2 + reach], [0, -d / 2 - reach], [w / 2 + reach, 0], [-w / 2 - reach, 0]]) {
            const c = Math.cos(fu.heading), s = Math.sin(fu.heading);
            cands.push([fu.position[0] + lx * c + lz * s, fu.position[1] - lx * s + lz * c]);
          }
          let best: Vec2 | undefined, bd = Infinity;
          for (const c of cands) {
            const fr = nearestFree(nav, c, 1);
            if (!fr || Math.hypot(fr[0] - c[0], fr[1] - c[1]) > 0.5) continue;
            const dd = Math.hypot(fr[0] - home[0], fr[1] - home[1]);
            if (dd < bd) { bd = dd; best = fr; }
          }
          if (!best) continue;
          const site: Site = { stop: best, face: headingTo(best, fu.position) };
          if (isTable) { if (sites.tables.length < 14 && (!folks.some((r) => r.p.role === 'waiter') || findPath(nav, home, best))) sites.tables.push(site); }
          else if (sites.fixtures.length < 16) sites.fixtures.push(site);
        }
      }
      this.sites[fi] = sites;
    }
  }

  private registerOrders() {
    const ctx = this.ctx;
    for (const r of this.persons) {
      if (!r.trigger) continue;
      const pos = { x: 0, y: this.def.floors[r.floor].elevation, z: 0 };
      const it: Interactable = {
        id: `order:${this.def.id}:${r.p.id}`,
        label: 'Order',
        position: pos,
        radius: 2.4, // bar stools (Sit, 1.5 m) win when you stand right at one
        enabled: () => this.activeFloor === r.floor && !r.hidden && !isServing(r.p) && ctx.player.mode !== 'driving' && this.orderOk(r),
        onInteract: () => this.order(r),
      };
      r.order = it;
      ctx.interactions.register(it);
      this.interactableIds.push(it.id);
      this.syncOrderPos(r);
    }
  }

  private orderOk(r: PersonRT) { return !!this.playerLocal && r.p.near; }

  private syncOrderPos(r: PersonRT) {
    const fwd = forwardOf(r.p.homeHeading);
    const w = this.frame.toWorld([r.p.x + fwd[0] * 1.7, r.p.z + fwd[1] * 1.7]);
    r.order!.position.x = w[0]; r.order!.position.z = w[1];
  }

  // ---------- speech ----------

  private requestPath(a: Vec2, b: Vec2): Vec2[] | undefined {
    const nav = this.navs[this.activeFloor];
    if (!nav || this.pathBudget <= 0) return undefined;
    this.pathBudget--;
    return findPath(nav, a, b);
  }

  private bubbleAt(b: Bubble, text: string, x: number, y: number, z: number) {
    b.sprite?.position.set(x, y, z);
    b.show(text);
  }

  /** Venue-local point of the first counter / bar staff member (scripting: who the player talks to at a counter). */
  counterStaff(): [number, number] | undefined {
    const r = this.persons.find((q) => q.p.role === 'counter' || q.p.role === 'bartender');
    return r ? [r.p.x, r.p.z] : undefined;
  }

  private sayFor(p: Person, kind: 'ask' | 'reply' | 'handover') {
    const rt = this.persons.find((r) => r.p === p);
    if (!rt) return;
    const text = kind === 'handover' ? HANDOVER_LINES[p.kind] : replyFor(this.greetN++);
    this.said.push({ who: 'staff', text });
    this.bubbleAt(this.staffBubble, text, p.x, rt.baseY + 2.05, p.z);
    speak(text, 1.05);
  }

  /** Greeting and the F Order exchange; `near` flags are set before the people step. */
  private order(r: PersonRT) {
    if (!startService(r.p)) return;
    const text = ORDER_LINES[r.p.kind];
    this.said.push({ who: 'player', text });
    const pl = this.playerLocal;
    if (pl) this.bubbleAt(this.playerBubble, text, pl[0], this.playerY + 2.05, pl[1]);
    speak(text, 0.85);
  }

  private greet(r: PersonRT) {
    const text = greetingFor(r.p.kind, this.greetN++ + (hashStr(r.p.id) & 3));
    this.said.push({ who: 'staff', text });
    this.bubbleAt(this.staffBubble, text, r.p.x, r.baseY + 2.05, r.p.z);
    speak(text, 1.05);
  }

  // ---------- per frame ----------

  /** player: venue-local position, or undefined when outside; floorIdx = floor being shown. */
  update(dt: number, floorIdx: number, player: Vec2 | undefined, playerY: number) {
    this.t += dt;
    this.activeFloor = floorIdx;
    this.playerLocal = player;
    this.playerY = playerY;
    this.pathBudget = 1;
    const env = this.env;
    env.t = this.t;
    env.player = player;
    env.sites = this.sites[floorIdx] ?? EMPTY_SITES;
    env.crowd = this.crowds[floorIdx] ?? env.crowd;
    // who is at the counter
    let nearest: PersonRT | undefined, nd = Infinity;
    for (const r of this.persons) {
      if (r.floor !== floorIdx) continue;
      const here = this.present(r.def);
      r.hidden = !here;
      if (!r.trigger) continue;
      r.p.near = false;
      if (!here || !player) continue;
      // measured to the counter edge (not to the staff member standing behind it)
      const fwd = forwardOf(r.p.homeHeading);
      const ex = r.p.x + fwd[0] * COUNTER_EDGE_M, ez = r.p.z + fwd[1] * COUNTER_EDGE_M;
      const d = Math.hypot(player[0] - ex, player[1] - ez);
      const front = (player[0] - r.p.x) * fwd[0] + (player[1] - r.p.z) * fwd[1] > 0.3;
      if (d <= NEAR_COUNTER_M && front) { r.p.near = true; if (d < nd) { nd = d; nearest = r; } }
    }
    for (const r of this.persons) {
      if (r.floor !== floorIdx || !r.trigger) continue;
      if (r.trigger.update(dt, r === nearest ? nd : Infinity)) this.greet(r);
    }
    const props = this.props[floorIdx];
    for (const r of this.persons) {
      if (r.floor !== floorIdx) continue;
      const slot = (r as PersonRT & { propSlot: number }).propSlot;
      if (r.hidden) {
        r.fig.setVisible(false);
        props?.hideAll(slot);
        continue;
      }
      stepPerson(r.p, dt, env);
      const p = r.p;
      poseFor(p.action, this.t, p.phase, r.pose);
      if (p.role === 'bartender' && p.action === Action.Attend) r.pose.lo = 0.2;
      const y = r.baseY + r.pose.bob;
      if (r.fig.ensure(this.floors[r.floor].body)) {
        r.fig.setVisible(true);
        r.fig.update(dt, p.x, r.baseY, p.z, p.heading, r.pose.roll, r.pose.bob, p.action, p.moving, p.role, this.t, p.phase);
      }
      if (props) this.placeProp(props, slot, r, y);
      if (r.order && r.p.near) this.syncOrderPos(r);
      else if (r.order) this.syncOrderPos(r);
    }
    props?.flush();
    this.staffBubble.update(dt);
    this.playerBubble.update(dt);
  }

  private placeProp(props: PropSet, slot: number, r: PersonRT, y: number) {
    props.hideAll(slot);
    const p = r.p;
    const kind = p.prop;
    if (!kind) return;
    const h: [number, number, number] = [0, 0, 0];
    if (r.fig.hand(kind === 'tray' ? 'both' : 'right', props.group, _h)) {
      // the character's real hand bone (wrist), floor-local
      const dy = kind === 'tray' ? 0.05 : kind === 'bag' ? -0.2 : kind === 'phone' ? 0.03 : 0.06;
      props.place(kind, slot, _h.x, _h.y + dy, _h.z, p.heading, kind === 'phone' ? -0.3 : 0);
      return;
    }
    if (kind === 'tray') {
      const a = handLocal(r.pose, 'l'), b = handLocal(r.pose, 'r');
      h[0] = (a[0] + b[0]) / 2; h[1] = (a[1] + b[1]) / 2 + 0.03; h[2] = (a[2] + b[2]) / 2;
    } else {
      handLocal(r.pose, 'r', h);
      if (kind === 'bag') h[1] -= 0.18;
      else if (kind === 'phone') { h[1] += 0.04; h[2] -= 0.04; }
      else h[1] += 0.045;
    }
    const c = Math.cos(p.heading), s = Math.sin(p.heading);
    props.place(kind, slot, p.x + h[0] * c + h[2] * s, y + h[1], p.z - h[0] * s + h[2] * c, p.heading, kind === 'phone' ? -0.3 : 0);
  }

  hideBubbles() { this.staffBubble.hide(); this.playerBubble.hide(); }

  /** Debug line for the overlay. */
  summary(): string {
    const by: Record<string, number> = {};
    for (const r of this.persons) by[r.p.role] = (by[r.p.role] ?? 0) + 1;
    return Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ');
  }

  dispose() {
    this.staffBubble.dispose(); this.playerBubble.dispose();
    for (const id of this.interactableIds) this.ctx.interactions.unregister(id);
    this.interactableIds.length = 0;
    this.persons.length = 0;
  }
}
