// One venue's runtime: lazy preload of meshes/colliders/lights, enter/exit, floor tracking, sit/stand, patrons, audio.
import * as THREE from 'three';
import { sharedUniforms, type GameContext } from '../core/context';
import type { DebugInfo, Interactable, Vec2 } from '../core/types';
import { Ambience } from './ambience';
import {
  buildFamily, connectorGeometry, envelopeGeometry, familyKey, holeRailGeometry, merge,
  partitionGeometry, slabGeometries, box,
} from './builders';
import { Entrance } from './entrance';
import { buildFixtures, buildGlowQuads, lightSpecFor, radialTexture, Spill, type LightSpec } from './lighting';
import { VenuePeople } from './people';
import { decalTexture, floorPatternTexture } from './textures';
import { InsideMusic, type MusicSource } from './venueMusic';
import type { VenueFrame } from './frame';
import {
  allColliders, circleBlocked, distToPolygon, envelopePieces, floorHoles, floorIndexOf, floorWalkable,
  groundHeightLocal, pointInAnyPoly, PLAYER_RADIUS, type LocalCollider,
} from './layout';
import { MOBILE_ROLES, type AudioZoneDef, type FloorDef, type FurnitureFamily, type PatronDef, type SeatDef, type VenueDef } from './schema';

export const PRELOAD_M = 40;
export const UNLOAD_M = 70;
/** "Enter <name>" shows from this far from a street door. */
export const STREET_DOOR_PROMPT_M = 5;
const EXIT_MARGIN = 0.5;
const MAX_LIGHTS = 4;

/** Point lights are shared by every loaded venue (only the active one drives them): extra scene lights slow every material. */
const lightPool: { lights: THREE.PointLight[]; refs: number; scene?: THREE.Scene } = { lights: [], refs: 0 };

function acquireLights(scene: THREE.Scene): THREE.PointLight[] {
  if (lightPool.refs++ === 0) {
    lightPool.scene = scene;
    for (let i = 0; i < MAX_LIGHTS; i++) {
      const l = new THREE.PointLight('#ffb35c', 0, 12, 1.6);
      scene.add(l);
      lightPool.lights.push(l);
    }
  }
  return lightPool.lights;
}

function releaseLights() {
  if (--lightPool.refs > 0) return;
  lightPool.refs = 0;
  lightPool.lights.forEach((l) => { lightPool.scene?.remove(l); l.dispose(); });
  lightPool.lights = [];
}

interface FloorRT {
  def: FloorDef;
  slab: THREE.Group; // slab + its underside (the ceiling of the floor below)
  body: THREE.Group; // walls, furniture, patrons of this floor
  cap?: THREE.Mesh; // ceiling of a capped top floor (hidden when the camera is above it)
}


interface SeatRT {
  def: SeatDef;
  elevation: number;
  world: { x: number; y: number; z: number };
  interactable: Interactable;
}

export class VenueRuntime {
  active = false;
  loaded = false;
  private ctx: GameContext;
  private root = new THREE.Group();
  private floors: FloorRT[] = [];
  private disposables: { dispose(): void }[] = [];
  private queue: (() => void)[] = [];
  private colliders: LocalCollider[];
  private colliderIds: { env: string[]; inner: string[] } = { env: [], inner: [] };
  private people?: VenuePeople;
  private music = new InsideMusic();
  private spec: LightSpec;
  private accents: string[];
  private spill?: Spill;
  private entrance?: Entrance;
  private slots: { cur: number; next: number }[] = [];
  private cands: { pos: THREE.Vector3; color: THREE.Color; dist: number; intensity: number }[] = [];
  private lightRetarget = 0;
  private seats = new Map<string, SeatRT>();
  private interactableIds: string[] = [];
  private lights: THREE.PointLight[] = [];
  private glowMat?: THREE.MeshBasicMaterial;
  private ambience = new Ambience();
  private debugGroup?: THREE.Group;
  private debugSeats?: THREE.InstancedMesh;
  private debugTimer = 0;
  private floorIdx = 0;
  private playerSeat?: SeatRT;
  private lastTime = '';
  private savedLocation: string | undefined;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private camResetFrames = 0;
  private animT = Math.random() * 10;
  private worldOrigin: Vec2;
  /** Which portal (unit) the player is in: the street door they used, or the unit door they went through. */
  private activePortal = 0;

  constructor(readonly def: VenueDef, readonly frame: VenueFrame, ctx: GameContext) {
    this.ctx = ctx;
    this.colliders = allColliders(def, frame.footprintLocal);
    // the exit prompt names the street the door actually faces
    for (const q of def.portals) if (!q.interior && q.exitLabel.startsWith('Exit to ')) q.exitLabel = frame.frontageRoad ? `Exit to ${frame.frontageRoad}` : 'Exit to the street';
    const ls = lightSpecFor(def);
    this.spec = ls.spec;
    this.accents = ls.accents;
    this.worldOrigin = frame.origin;
    this.root.position.set(frame.origin[0], 0, frame.origin[1]);
    this.root.rotation.y = frame.theta;
    this.root.visible = false;
    this.root.name = `interior:${def.id}`;
  }

  // ---------- lifecycle ----------

  distance(): number {
    const p = this.ctx.player.position;
    return Math.hypot(p.x - this.worldOrigin[0], p.z - this.worldOrigin[1]);
  }

  /** Start building hidden meshes, colliders for the envelope, interactables and (silent) lights. One step per frame. */
  preload() {
    if (this.loaded) return;
    this.loaded = true;
    const ctx = this.ctx;
    ctx.scene.add(this.root);
    this.registerColliders((c) => c.id.startsWith('env:'), this.colliderIds.env);
    ctx.api.world?.setBuildingSolid(this.def.buildingId, false);
    this.registerInteractables();
    this.lights = acquireLights(ctx.scene);
    this.slots = this.lights.map(() => ({ cur: -1, next: -1 }));
    this.queue.push(() => this.initMaterials());
    this.def.floors.forEach((_, i) => this.queue.push(() => this.buildFloor(i)));
    this.queue.push(() => this.buildPatrons());
    this.queue.push(() => this.buildOutside());
  }

  get ready() { return this.loaded && this.queue.length === 0; }

  stepBuild() {
    this.queue.shift()?.();
  }

  ensureBuilt() {
    this.preload();
    while (this.queue.length) this.stepBuild();
  }

  /** Free everything: the venue goes dormant. */
  unload() {
    if (!this.loaded) return;
    if (this.active) this.exit();
    const ctx = this.ctx;
    this.colliderIds.env.forEach((id) => ctx.collision.remove(id));
    this.colliderIds.env = [];
    ctx.api.world?.setBuildingSolid(this.def.buildingId, true);
    this.interactableIds.forEach((id) => ctx.interactions.unregister(id));
    this.interactableIds = [];
    this.seats.clear();
    releaseLights();
    this.lights = [];
    this.slots = [];
    this.cands = [];
    this.people?.dispose();
    this.people = undefined;
    this.spill?.dispose(); this.entrance?.dispose();
    if (this.spill) ctx.scene.remove(this.spill.group);
    if (this.entrance) ctx.scene.remove(this.entrance.group);
    this.spill = undefined; this.entrance = undefined;
    ctx.scene.remove(this.root);
    this.root.clear();
    this.floors = [];
    this.disposables.forEach((d) => d.dispose());
    this.disposables = [];
    this.debugGroup = undefined;
    this.debugSeats = undefined;
    this.glowMat = undefined;
    this.queue = [];
    this.loaded = false;
  }

  dispose() {
    this.unload();
    this.ambience.dispose();
    this.music.stop(0.1);
    if (this.toastTimer) clearTimeout(this.toastTimer);
  }

  // ---------- enter / exit ----------

  enter(portalIdx?: number) {
    if (this.active) return;
    this.ensureBuilt();
    this.activePortal = portalIdx ?? this.nearestStreetPortal();
    const ctx = this.ctx;
    this.active = true;
    this.root.visible = true;
    ctx.api.world?.setBuildingVisible(this.def.buildingId, false);
    ctx.api.world?.setBuildingSolid(this.def.buildingId, false);
    this.registerColliders((c) => !c.id.startsWith('env:'), this.colliderIds.inner);
    this.syncNpcColliders();
    ctx.collision.addGround({
      id: `interior:${this.def.id}`,
      heightAt: (x, z, y) => {
        if (Math.hypot(x - this.worldOrigin[0], z - this.worldOrigin[1]) > 16) return undefined;
        return groundHeightLocal(this.def, this.frame.toLocal([x, z]), y);
      },
    });
    ctx.player.venueId = this.def.id;
    this.savedLocation = ctx.ui.state.location;
    this.floorIdx = this.floorFromY(ctx.player.position.y);
    ctx.player.floor = this.floorIdx;
    this.applyFloor(true);
    this.lastTime = ctx.env.time;
    this.music.start(this.def);
    this.ambience.bedScale = this.music.playing ? 0 : 1;
    this.ambience.start(this.audioZone(), this.crowd());
    this.showNotice();
  }

  private noticeText(): string | undefined {
    return this.def.portals[this.activePortal]?.notice ?? this.def.provisionalNotice;
  }

  private showNotice() {
    const ctx = this.ctx;
    const text = this.noticeText();
    if (!text || !ctx.debug) return; // "generic / provisional" notes are for the debug overlay only, not players
    ctx.ui.set({ toast: text });
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      if (ctx.ui.state.toast === text) ctx.ui.set({ toast: undefined });
    }, 4500);
  }

  private nearestStreetPortal(): number {
    const p = this.ctx.player.position;
    const l = this.frame.toLocal([p.x, p.z]);
    let best = 0, bd = Infinity;
    this.def.portals.forEach((q, i) => {
      if (q.interior) return;
      const d = Math.hypot(q.inside[0] - l[0], q.inside[1] - l[1]);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }

  exit() {
    if (!this.active) return;
    if (this.playerSeat) this.stand();
    const ctx = this.ctx;
    this.active = false;
    this.root.visible = false;
    this.colliderIds.inner.forEach((id) => ctx.collision.remove(id));
    this.colliderIds.inner = [];
    ctx.collision.removeGround(`interior:${this.def.id}`);
    ctx.api.world?.setBuildingVisible(this.def.buildingId, true);
    ctx.player.venueId = undefined;
    ctx.player.floor = undefined;
    ctx.ui.set({ location: this.savedLocation });
    this.ambience.stop();
    this.music.stop();
    this.people?.hideBubbles();
    this.slots.forEach((q) => { q.cur = q.next = -1; });
    this.lights.forEach((l) => { l.intensity = 0; });
    if (this.debugGroup) this.debugGroup.visible = false;
  }

  /** Point the follow camera the way the player now faces (into the room), for the next few frames. */
  private faceCamera() { this.camResetFrames = 3; }

  private enterByDoor(i: number) {
    const portal = this.def.portals[i];
    if (portal.interior) {
      // a unit off the shared corridor: already inside the building, just move into the unit
      this.activePortal = i;
      this.placePlayer(this.frame.toWorld(portal.inside), 0, this.frame.headingToWorld(Math.PI / 2));
      this.applyFloor(false);
      this.showNotice();
      this.faceCamera();
      return;
    }
    this.ensureBuilt();
    this.placePlayer(this.frame.toWorld(portal.inside), 0, this.frame.headingToWorld(0));
    this.enter(i);
    this.faceCamera();
  }

  /** Scripting hook: world point of the counter staff member, once the people are built. */
  counterStaff(): [number, number] | undefined {
    const l = this.people?.counterStaff();
    return l ? (this.frame.toWorld(l) as [number, number]) : undefined;
  }

  /** Scripting hook: put the player inside at a venue-local point (ground floor), as if they had walked in. */
  enterAt(local: Vec2, localHeading: number) {
    this.ensureBuilt();
    if (this.playerSeat) this.stand();
    this.placePlayer(this.frame.toWorld(local), this.def.floors[0].elevation, this.frame.headingToWorld(localHeading));
    if (!this.active) this.enter();
    else { this.floorIdx = 0; this.ctx.player.floor = 0; this.applyFloor(false); }
    this.faceCamera();
  }

  private exitByDoor(i: number) {
    const portal = this.def.portals[i];
    const w = this.frame.toWorld(portal.outside);
    if (portal.interior) {
      this.activePortal = 0;
      this.placePlayer(w, 0, this.frame.headingToWorld(-Math.PI / 2));
      this.applyFloor(false);
      this.showNotice();
      this.faceCamera();
      return;
    }
    this.exit();
    this.placePlayer(w, 0, this.frame.headingToWorld(Math.PI));
    this.faceCamera();
  }

  private placePlayer(w: Vec2, y: number, heading: number) {
    const p = this.ctx.player;
    p.position.x = w[0]; p.position.y = y; p.position.z = w[1];
    p.heading = heading;
    p.velocity.x = p.velocity.y = p.velocity.z = 0;
  }

  // ---------- per-frame ----------

  update(dt: number) {
    const ctx = this.ctx;
    if (this.camResetFrames > 0) { ctx.input.cameraReset = true; this.camResetFrames--; }
    const p = ctx.player.position;
    const local = this.frame.toLocal([p.x, p.z]);
    this.updateOutside(dt, local);
    if (!this.active) {
      if (ctx.player.mode === 'foot' && this.loaded && pointInAnyPoly(local, [this.frame.footprintLocal]) && p.y < 1.5) this.enter();
      return;
    }
    if (distToPolygon(local, this.frame.footprintLocal) > EXIT_MARGIN || (ctx.player.mode !== 'foot' && ctx.player.mode !== 'seated')) {
      this.exit();
      return;
    }
    this.animT += dt;
    if (ctx.player.mode === 'seated' && this.playerSeat) this.holdSeat(this.playerSeat);
    const fi = this.floorFromY(p.y);
    if (fi !== this.floorIdx) {
      this.floorIdx = fi;
      this.applyFloor(false);
    }
    ctx.player.floor = this.floorIdx;
    if (ctx.env.time !== this.lastTime) {
      this.lastTime = ctx.env.time;
      this.syncNpcColliders();
      this.ambience.setZone(this.audioZone(local), this.crowd());
    }
    this.animate(dt, local);
    this.ambience.update(dt);
    this.updateLights(dt);
    this.updateDebug(dt);
  }

  lateUpdate() {
    if (!this.active) return;
    // On stairs the camera rises past the ceiling before the player reaches the next floor: show the walls of every
    // floor the camera is in, so nobody looks out through a hidden storey. A floor slab stays hidden only when the
    // camera is below it.
    const camY = this.ctx.camera.position.y;
    const camFloor = Math.max(this.floorIdx, this.floorFromY(camY - 0.35));
    this.floors.forEach((f, i) => {
      f.body.visible = i <= camFloor;
      f.slab.visible = i <= camFloor || (i === camFloor + 1 && camY < f.def.elevation - 0.05); // the stairwell hole keeps the player in view
      if (f.cap) f.cap.visible = i === camFloor && camY < (f.cap.userData.y as number) + 0.05;
    });
    if (this.glowMat) this.glowMat.color.setScalar(0.82 + 0.18 * sharedUniforms.uNight.value);
    if (this.ctx.debug) this.publishDebugInfo();
  }

  private floorFromY(y: number): number {
    let idx = 0;
    this.def.floors.forEach((f, i) => { if (f.elevation <= y + 0.35) idx = i; });
    return idx;
  }

  private applyFloor(_initial: boolean) {
    const cur = this.floorIdx;
    this.floors.forEach((f, i) => {
      f.body.visible = i <= cur;
      f.slab.visible = i <= cur + 1;
    });
    const def = this.def.floors[cur];
    const portal = this.def.portals[this.activePortal];
    this.ctx.ui.set({ location: `${portal?.unitName ?? this.def.publicName} · ${def.label}` });
    this.cands = this.def.lights.filter((l) => l.kind === 'point' && l.floor === def.id).map((d) => {
      const w = this.frame.toWorld([d.position[0], d.position[2]]);
      return { pos: new THREE.Vector3(w[0], def.elevation + d.position[1], w[1]), color: new THREE.Color(d.color), dist: d.distance, intensity: d.intensity };
    });
    this.slots.forEach((q) => { q.cur = q.next = -1; });
    this.lights.forEach((l) => { l.intensity = 0; });
    this.assignLights(true);
    this.ambience.setZone(this.audioZone(), this.crowd());
  }

  /** The four point lights go to the lights nearest the player; a light fades out before it moves to a new spot. */
  private assignLights(immediate: boolean) {
    const p = this.ctx.player.position;
    const order = this.cands.map((c, i) => ({ i, d: Math.hypot(c.pos.x - p.x, c.pos.z - p.z) })).sort((a, b) => a.d - b.d).slice(0, this.slots.length).map((o) => o.i);
    const keep = new Set(order);
    const taken = new Set<number>();
    for (const q of this.slots) if (q.next >= 0 && keep.has(q.next)) taken.add(q.next);
    const missing = order.filter((i) => !taken.has(i));
    for (const q of this.slots) {
      if (q.next >= 0 && keep.has(q.next)) continue;
      q.next = missing.shift() ?? -1;
      if (immediate) q.cur = q.next;
    }
  }

  private updateLights(dt: number) {
    const k = (0.8 + 0.5 * sharedUniforms.uNight.value) * (this.spec.glow);
    this.lightRetarget -= dt;
    if (this.lightRetarget <= 0) { this.lightRetarget = 0.4; this.assignLights(false); }
    const a = 1 - Math.exp(-dt * 4);
    this.lights.forEach((l, i) => {
      const q = this.slots[i];
      if (q.cur !== q.next && l.intensity < 0.4) {
        q.cur = q.next;
        const c = this.cands[q.cur];
        if (c) { l.position.copy(c.pos); l.color.copy(c.color); l.distance = c.dist; }
      }
      const c = q.cur === q.next ? this.cands[q.cur] : undefined;
      l.intensity += ((c ? c.intensity * k : 0) - l.intensity) * a;
      if (q.cur >= 0 && l.intensity < 0.4 && q.cur === q.next) { const cc = this.cands[q.cur]; if (cc) { l.position.copy(cc.pos); l.color.copy(cc.color); l.distance = cc.dist; } }
    });
  }

  private present(p: PatronDef): boolean {
    return p.presence.includes(this.ctx.env.time);
  }

  private crowd(): number {
    const total = this.def.patrons.length || 1;
    return this.def.patrons.filter((p) => this.present(p)).length / total;
  }

  private audioZone(local?: Vec2): AudioZoneDef {
    const f = this.def.floors[this.floorIdx];
    const zs = this.def.audio.zones;
    if (local) {
      for (const z of this.def.zones) {
        if (z.floor !== f.id || !z.audioZoneId || z.kind === 'restricted_boundary') continue;
        if (pointInAnyPoly(local, [z.polygon])) return zs.find((a) => a.id === z.audioZoneId) ?? zs[0];
      }
    }
    return zs.find((a) => a.floor === f.id) ?? zs[0];
  }

  private animate(dt: number, local: Vec2) {
    const p = this.ctx.player.position;
    this.people?.update(dt, this.floorIdx, local, p.y);
  }

  /** Exterior door, name board and night spill: updated while the venue is loaded, even when the player is outside. */
  private updateOutside(dt: number, local: Vec2) {
    if (!this.loaded || !this.ready) return;
    const night = sharedUniforms.uNight.value;
    this.spill?.update(night);
    const near = Math.hypot(local[0], local[1]) < 40 ? local : undefined;
    this.entrance?.update(dt, near, night);
  }

  /** Local-frame x of the street door, for music and prompts. */
  doorWorld(): [number, number] {
    const portal = this.def.portals.find((q) => !q.interior) ?? this.def.portals[0];
    return this.frame.toWorld(portal.outside);
  }

  musicSource(): MusicSource { return { id: this.def.id, def: this.def, door: this.doorWorld(), active: this.active }; }

  private buildOutside() {
    const ctx = this.ctx;
    const edgeZ = this.frame.footprintLocal.reduce((m, q) => Math.max(m, q[1]), -Infinity);
    this.spill = new Spill(this.def, this.frame.origin, this.frame.theta, edgeZ, this.spec);
    this.entrance = new Entrance(this.def, this.frame.origin, this.frame.theta, edgeZ, this.spec);
    ctx.scene.add(this.spill.group, this.entrance.group);
  }

  // ---------- colliders & interactables ----------

  private registerColliders(filter: (c: LocalCollider) => boolean, ids: string[]) {
    for (const c of this.colliders) {
      if (!filter(c)) continue;
      const id = `int:${this.def.id}:${c.id}`;
      this.ctx.collision.add({ id, polygon: c.polygon.map((p) => this.frame.toWorld(p)), minY: c.minY, maxY: c.maxY, enabled: true });
      ids.push(id);
    }
  }

  private syncNpcColliders() {
    for (const p of this.def.patrons) {
      if (p.pose !== 'standing' || (p.role && MOBILE_ROLES.has(p.role))) continue;
      const c = this.ctx.collision.get(`int:${this.def.id}:npc:${p.id}`);
      if (c) c.enabled = this.present(p);
    }
  }

  private registerInteractables() {
    const ctx = this.ctx;
    this.def.portals.forEach((portal, i) => {
      const outside = this.frame.toWorld(portal.outside);
      const inside = this.frame.toWorld(portal.inside);
      const enter: Interactable = {
        id: `door:${this.def.id}:${i}:enter`,
        label: portal.label,
        position: { x: outside[0], y: 0, z: outside[1] },
        radius: portal.interior ? 1.4 : STREET_DOOR_PROMPT_M,
        enabled: () => ctx.player.mode === 'foot' && (portal.interior ? this.active && this.activePortal === 0 && this.floorIdx === 0 : !this.active),
        onInteract: () => this.enterByDoor(i),
      };
      const exit: Interactable = {
        id: `door:${this.def.id}:${i}:exit`,
        label: portal.exitLabel,
        position: { x: inside[0], y: 0, z: inside[1] },
        radius: portal.interior ? 1.2 : 2.0,
        enabled: () => this.active && ctx.player.mode === 'foot' && this.floorIdx === 0 && this.activePortal === i,
        onInteract: () => this.exitByDoor(i),
      };
      for (const it of [enter, exit]) { ctx.interactions.register(it); this.interactableIds.push(it.id); }
    });

    for (const s of this.def.seats) {
      const fl = this.def.floors[floorIndexOf(this.def, s.floor)];
      const w = this.frame.toWorld(s.position);
      const rt = {} as SeatRT;
      const it: Interactable = {
        id: `seat:${this.def.id}:${s.id}`,
        label: 'Sit',
        position: { x: w[0], y: fl.elevation, z: w[1] },
        radius: 1.5,
        enabled: () => {
          if (!this.active) return false;
          if (this.playerSeat === rt) return ctx.player.mode === 'seated';
          return s.enabled && ctx.player.mode === 'foot' && !this.playerSeat && this.floorIdx === floorIndexOf(this.def, s.floor) && !this.npcOnSeat(s);
        },
        onInteract: () => (this.playerSeat === rt ? this.stand() : this.sit(rt)),
      };
      rt.def = s;
      rt.elevation = fl.elevation;
      rt.world = { x: w[0], y: fl.elevation + s.height, z: w[1] };
      rt.interactable = it;
      this.seats.set(s.id, rt);
      ctx.interactions.register(it);
      this.interactableIds.push(it.id);
    }
  }

  private npcOnSeat(s: SeatDef): boolean {
    const p = s.npcOccupant ? this.def.patrons.find((x) => x.id === s.npcOccupant) : undefined;
    return !!p && this.present(p);
  }

  // ---------- sit / stand ----------

  /** First approach point (then the floor's safe point) that is walkable and clear, in local coords. */
  private clearPoint(s: SeatDef, includeSafe: boolean): Vec2 | undefined {
    const fl = this.def.floors[floorIndexOf(this.def, s.floor)];
    const cands = includeSafe ? [...s.approach, fl.safePoint] : s.approach;
    for (const c of cands) {
      if (!floorWalkable(this.def, fl, c)) continue;
      if (circleBlocked(this.colliders, c, PLAYER_RADIUS, fl.elevation)) continue;
      const w = this.frame.toWorld(c);
      const r = this.ctx.collision.resolveCircle(w[0], w[1], PLAYER_RADIUS, fl.elevation + 0.1, 1.6);
      if (r.hit && Math.hypot(r.x - w[0], r.z - w[1]) > 0.05) continue;
      return c;
    }
    return undefined;
  }

  private sit(rt: SeatRT) {
    const ctx = this.ctx;
    if (ctx.player.mode !== 'foot') return;
    if (!this.clearPoint(rt.def, false)) {
      ctx.ui.set({ toast: 'No clear way out of that seat' });
      return;
    }
    this.playerSeat = rt;
    ctx.player.mode = 'seated';
    ctx.player.seatId = rt.def.id;
    ctx.ui.set({ mode: 'seated' });
    rt.interactable.label = 'Stand up';
    this.holdSeat(rt);
  }

  private holdSeat(rt: SeatRT) {
    const p = this.ctx.player;
    p.position.x = rt.world.x; p.position.y = rt.world.y; p.position.z = rt.world.z;
    p.heading = this.frame.headingToWorld(rt.def.heading);
    p.velocity.x = p.velocity.y = p.velocity.z = 0;
  }

  private stand() {
    const rt = this.playerSeat;
    if (!rt) return;
    const ctx = this.ctx;
    const pt = this.clearPoint(rt.def, true) ?? this.def.floors[floorIndexOf(this.def, rt.def.floor)].safePoint;
    const w = this.frame.toWorld(pt);
    const heading = Math.atan2(-(w[0] - rt.world.x), -(w[1] - rt.world.z));
    this.playerSeat = undefined;
    rt.interactable.label = 'Sit';
    ctx.player.mode = 'foot';
    ctx.player.seatId = undefined;
    ctx.ui.set({ mode: 'foot' });
    this.placePlayer(w, rt.elevation, heading);
  }

  // ---------- building the scene graph ----------

  private litMat?: THREE.MeshLambertMaterial;
  private glassMat?: THREE.MeshLambertMaterial;

  private own<T extends { dispose(): void }>(o: T): T {
    this.disposables.push(o);
    return o;
  }

  private initMaterials() {
    this.litMat = this.own(new THREE.MeshLambertMaterial({ vertexColors: true, emissive: new THREE.Color(this.spec.emissive) }));
    this.glowMat = this.own(new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
    this.glassMat = this.own(new THREE.MeshLambertMaterial({ color: '#9fc4d8', transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }));
  }

  private buildFloor(i: number) {
    const def = this.def;
    const f = def.floors[i];
    const lit = this.litMat!;
    const slab = new THREE.Group();
    const body = new THREE.Group();
    slab.name = `slab:${f.id}`;
    body.name = `body:${f.id}`;

    // slab: real footprint with the stair openings cut out
    const holes = floorHoles(def, f);
    const { body: sb, top } = slabGeometries(this.frame.footprintLocal, holes, f.elevation);
    const sbMesh = new THREE.Mesh(this.own(sb), this.own(new THREE.MeshLambertMaterial({ color: f.surface.ceiling, emissive: new THREE.Color('#1a120c') })));
    const floorMap = f.surface.floorPattern ? floorPatternTexture(f.surface.floorPattern) : undefined;
    if (floorMap) this.own(floorMap);
    const topMesh = new THREE.Mesh(this.own(top), this.own(new THREE.MeshLambertMaterial({ color: floorMap ? '#ffffff' : f.surface.floor, map: floorMap ?? null, emissive: new THREE.Color(this.spec.emissive) })));
    slab.add(sbMesh, topMesh);

    // static structure
    const litParts: THREE.BufferGeometry[] = [];
    const glassParts: THREE.BufferGeometry[] = [];
    const env = envelopeGeometry(envelopePieces(def, this.frame.footprintLocal, f), f, def.palette);
    litParts.push(...env.lit); glassParts.push(...env.glass);
    for (const w of f.walls) litParts.push(...partitionGeometry(w, f, def.palette, glassParts));
    for (const c of def.connectors) {
      if (c.fromFloor === f.id) litParts.push(...connectorGeometry(c, def, def.palette));
      if (c.toFloor === f.id) litParts.push(...holeRailGeometry(c, f, def.palette));
    }
    for (const portal of def.portals) {
      if (portal.floor !== f.id || portal.interior) continue;
      const op = def.openings.find((o) => o.id === portal.openingId)!;
      const edgeZ = this.frame.footprintLocal.reduce((m, p) => Math.max(m, p[1]), -Infinity);
      for (const s of [-1, 1])
        litParts.push(box(0.1, op.head, 0.34, op.along + s * (op.width / 2 + 0.05), f.elevation + op.head / 2, edgeZ - 0.15, def.palette.woodDark ?? '#3f2a1a'));
    }
    const litGeo = merge(litParts);
    if (litGeo) { body.add(new THREE.Mesh(this.own(litGeo), lit)); }
    const glassGeo = merge(glassParts);
    if (glassGeo) { const m = new THREE.Mesh(this.own(glassGeo), this.glassMat!); m.renderOrder = 2; body.add(m); }

    this.buildFurniture(f, body);
    this.buildStrings(f, body);
    this.buildSigns(f, body);
    this.buildDecals(f, body);
    const fx = buildFixtures(def, f, this.spec, this.accents);
    if (fx.glow) body.add(new THREE.Mesh(this.own(fx.glow), this.glowMat!));
    const quads = buildGlowQuads(fx.pools, radialTexture(), (o) => this.own(o));
    if (quads) { this.own(quads); body.add(quads); }

    let cap: THREE.Mesh | undefined;
    if (f.capped) {
      const { body: cb } = slabGeometries(this.frame.footprintLocal, [], f.elevation + f.height + 0.25);
      cap = new THREE.Mesh(this.own(cb), this.own(new THREE.MeshLambertMaterial({ color: f.surface.ceiling, emissive: new THREE.Color(f.surface.ceilingGlow ?? '#1a120c') })));
      cap.position.y = 0;
      cap.name = `cap:${f.id}`;
      cap.userData.y = f.elevation + f.height;
      body.add(cap);
    }

    this.root.add(slab, body);
    this.floors[i] = { def: f, slab, body, cap };
    slab.visible = false;
    body.visible = false;
  }

  private buildFurniture(f: FloorDef, body: THREE.Group) {
    const def = this.def;
    interface Placement { family: FurnitureFamily; size?: [number, number]; y?: number; variant?: string; style?: string; x: number; z: number; h: number }
    const groups = new Map<string, { sample: Placement; list: Placement[] }>();
    const add = (pl: Placement) => {
      const key = `${familyKey(pl, f.height)}|${pl.style ?? ''}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { sample: pl, list: [] }));
      g.list.push(pl);
    };
    for (const fu of def.furniture) if (fu.floor === f.id) add({ family: fu.family, size: fu.size, y: fu.y, variant: fu.variant, x: fu.position[0], z: fu.position[1], h: fu.heading });
    for (const s of def.seats) if (s.floor === f.id && s.family) add({ family: s.family, style: s.style, x: s.position[0], z: s.position[1], h: s.heading });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), sc = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
    for (const g of groups.values()) {
      const geo = buildFamily(g.sample as Parameters<typeof buildFamily>[0], f.height, def.palette);
      for (const [kind, geometry] of [['lit', geo.lit], ['glow', geo.glow]] as const) {
        if (!geometry) continue;
        const mesh = new THREE.InstancedMesh(this.own(geometry), kind === 'lit' ? this.litMat! : this.glowMat!, g.list.length);
        g.list.forEach((pl, i) => {
          pos.set(pl.x, f.elevation, pl.z);
          q.setFromAxisAngle(up, pl.h);
          m.compose(pos, q, sc);
          mesh.setMatrixAt(i, m);
        });
        mesh.instanceMatrix.needsUpdate = true;
        this.own(mesh);
        body.add(mesh);
      }
    }
  }

  private buildStrings(f: FloorDef, body: THREE.Group) {
    const strings = this.def.lights.filter((l) => l.kind === 'string' && l.floor === f.id && l.to);
    if (strings.length === 0) return;
    const bulbGeo = this.own(new THREE.SphereGeometry(0.06, 6, 4));
    const n = strings.reduce((s, l) => s + (l.bulbs ?? 12), 0);
    const bulbMat = this.own(new THREE.MeshBasicMaterial({ color: strings[0].color }));
    const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, n);
    const cable: number[] = [];
    const m = new THREE.Matrix4();
    let k = 0;
    for (const l of strings) {
      const a = l.position, b = l.to!;
      const count = l.bulbs ?? 12, sag = l.sag ?? 0.5;
      let prev: [number, number, number] | undefined;
      for (let i = 0; i <= count; i++) {
        const t = i / count;
        const p: [number, number, number] = [a[0] + (b[0] - a[0]) * t, f.elevation + a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t];
        if (prev) cable.push(...prev, ...p);
        prev = p;
        if (i > 0 && i < count + 1 && k < n) { m.makeTranslation(p[0], p[1] - 0.06, p[2]); bulbs.setMatrixAt(k++, m); }
      }
    }
    bulbs.count = k;
    bulbs.instanceMatrix.needsUpdate = true;
    const lineGeo = this.own(new THREE.BufferGeometry());
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(cable, 3));
    const line = new THREE.LineSegments(lineGeo, this.own(new THREE.LineBasicMaterial({ color: '#1b1b1f' })));
    this.own(bulbs);
    body.add(bulbs, line);
  }

  /** Name boards: one canvas texture per sign, text is only the place name and generic category words. */
  private buildSigns(f: FloorDef, body: THREE.Group) {
    if (typeof document === 'undefined') return;
    for (const sg of this.def.signs ?? []) {
      if (sg.floor !== f.id) continue;
      const cv = document.createElement('canvas');
      cv.width = 512; cv.height = Math.max(64, Math.round(512 * sg.height / sg.width));
      const c2 = cv.getContext('2d');
      if (!c2) continue;
      c2.fillStyle = '#1d1a17'; c2.fillRect(0, 0, cv.width, cv.height);
      c2.strokeStyle = '#c8b27a'; c2.lineWidth = 6; c2.strokeRect(6, 6, cv.width - 12, cv.height - 12);
      c2.fillStyle = '#f2e8cf'; c2.textAlign = 'center'; c2.textBaseline = 'middle';
      let size = Math.round(cv.height * 0.34);
      c2.font = `bold ${size}px sans-serif`;
      while (c2.measureText(sg.title).width > cv.width - 40 && size > 14) { size -= 2; c2.font = `bold ${size}px sans-serif`; }
      c2.fillText(sg.title, cv.width / 2, cv.height * 0.4);
      c2.fillStyle = '#c8b27a'; c2.font = `${Math.round(cv.height * 0.17)}px sans-serif`;
      c2.fillText(sg.subtitle, cv.width / 2, cv.height * 0.75);
      const tex = this.own(new THREE.CanvasTexture(cv));
      tex.colorSpace = THREE.SRGBColorSpace;
      const m = new THREE.Mesh(this.own(new THREE.PlaneGeometry(sg.width, sg.height)), this.own(new THREE.MeshBasicMaterial({ map: tex })));
      m.position.set(sg.position[0], f.elevation + sg.position[1], sg.position[2]);
      m.rotation.y = sg.heading;
      m.name = `sign:${sg.id}`;
      body.add(m);
    }
  }

  /** Floor patches and wall pictures (pebble mosaic, mural, dark border bands), drawn just above their surface. */
  private buildDecals(f: FloorDef, body: THREE.Group) {
    for (const d of this.def.decals ?? []) {
      if (d.floor !== f.id) continue;
      const map = decalTexture(d);
      if (map) this.own(map);
      const mat = this.own(new THREE.MeshLambertMaterial({
        color: map ? '#ffffff' : '#161514', map: map ?? null, emissive: new THREE.Color(this.spec.emissive),
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }));
      const m = new THREE.Mesh(this.own(new THREE.PlaneGeometry(d.width, d.height)), mat);
      m.position.set(d.position[0], f.elevation + d.position[1], d.position[2]);
      if (d.vertical) m.rotation.y = d.heading;
      else m.rotation.set(-Math.PI / 2, 0, d.heading, 'YXZ');
      m.name = `decal:${d.id}`;
      body.add(m);
    }
  }

  /** People use the shared pedestrian model (src/pedestrians/model.ts) through figures.ts; behaviour lives in people.ts. */
  private buildPatrons() {
    this.people = new VenuePeople(this.def, this.frame, this.ctx, this.colliders, this.floors, this.root, (o) => this.own(o), (p) => this.present(p));
    this.people.build();
    this.people.interactableIds.forEach((id) => this.interactableIds.push(id));
  }

  // ---------- debug ----------

  private ensureDebugGroup() {
    if (this.debugGroup) return;
    const g = new THREE.Group();
    g.name = 'interior-debug';
    const zoneColors: Record<string, number> = { bar: 0xffaa33, seating: 0x44cc88, entry: 0x44aaff, circulation: 0xaaaaaa, balcony: 0x88ddff, restricted_boundary: 0xff3344 };
    for (const z of this.def.zones) {
      const el = this.def.floors[floorIndexOf(this.def, z.floor)].elevation + 0.12;
      const pts = [...z.polygon, z.polygon[0]].map((p) => new THREE.Vector3(p[0], el, p[1]));
      const line = new THREE.Line(this.own(new THREE.BufferGeometry().setFromPoints(pts)), this.own(new THREE.LineBasicMaterial({ color: zoneColors[z.kind] ?? 0xffffff })));
      g.add(line);
    }
    for (const c of this.def.connectors) {
      const lo = this.def.floors[floorIndexOf(this.def, c.fromFloor)].elevation;
      const hi = this.def.floors[floorIndexOf(this.def, c.toFloor)].elevation;
      const pts = [new THREE.Vector3(c.bottom[0], lo + 0.2, c.bottom[1]), new THREE.Vector3(c.top[0], hi + 0.2, c.top[1])];
      g.add(new THREE.Line(this.own(new THREE.BufferGeometry().setFromPoints(pts)), this.own(new THREE.LineBasicMaterial({ color: 0xff44ff }))));
    }
    for (const p of this.def.portals) {
      const m = new THREE.Mesh(this.own(new THREE.BoxGeometry(p.width, 0.1, 0.4)), this.own(new THREE.MeshBasicMaterial({ color: 0x44aaff })));
      m.position.set((p.inside[0] + p.outside[0]) / 2, 0.15, (p.inside[1] + p.outside[1]) / 2);
      g.add(m);
    }
    const seatGeo = this.own(new THREE.SphereGeometry(0.12, 6, 4));
    const seatMat = this.own(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const seats = new THREE.InstancedMesh(seatGeo, seatMat, this.def.seats.length);
    const m = new THREE.Matrix4();
    this.def.seats.forEach((s, i) => {
      const el = this.def.floors[floorIndexOf(this.def, s.floor)].elevation;
      m.makeTranslation(s.position[0], el + s.height + 0.3, s.position[1]);
      seats.setMatrixAt(i, m);
      seats.setColorAt(i, new THREE.Color(0x44ff66));
    });
    seats.frustumCulled = false;
    this.own(seats);
    g.add(seats);
    this.debugSeats = seats;
    // floating banner so nobody mistakes the placeholder for a reconstruction
    const cv = document.createElement('canvas');
    cv.width = 512; cv.height = 96;
    const c2 = cv.getContext('2d')!;
    c2.fillStyle = 'rgba(160,20,20,0.9)'; c2.fillRect(0, 0, 512, 96);
    c2.fillStyle = '#fff'; c2.font = 'bold 30px monospace'; c2.textAlign = 'center';
    c2.fillText(this.def.fidelityTier === 'G' ? 'TIER G - GENERIC' : 'TIER P - PROVISIONAL', 256, 40); c2.fillText(this.def.fidelityTier === 'G' ? 'NOT THE REAL PLACE' : 'UNVERIFIED LAYOUT', 256, 78);
    const tex = this.own(new THREE.CanvasTexture(cv));
    const sprite = new THREE.Sprite(this.own(new THREE.SpriteMaterial({ map: tex, depthTest: false })));
    const ip = this.def.portals[0].inside;
    sprite.position.set(ip[0], 2.9, ip[1] - 1.5);
    sprite.scale.set(2.4, 0.45, 1);
    sprite.renderOrder = 10;
    g.add(sprite);
    this.root.add(g);
    this.debugGroup = g;
  }

  private updateDebug(dt: number) {
    const dbg = this.ctx.debug;
    if (!dbg) { if (this.debugGroup) this.debugGroup.visible = false; return; }
    this.ensureDebugGroup();
    this.debugGroup!.visible = true;
    this.debugTimer -= dt;
    if (this.debugTimer > 0 || !this.debugSeats) return;
    this.debugTimer = 0.25;
    const c = new THREE.Color();
    this.def.seats.forEach((s, i) => {
      const mine = this.playerSeat?.def.id === s.id;
      c.set(mine ? 0x44aaff : this.npcOnSeat(s) ? 0xff4444 : 0x44ff66);
      this.debugSeats!.setColorAt(i, c);
    });
    if (this.debugSeats.instanceColor) this.debugSeats.instanceColor.needsUpdate = true;
  }

  debugInfo(): DebugInfo {
    const d = this.def;
    const local = this.frame.toLocal([this.ctx.player.position.x, this.ctx.player.position.z]);
    const f = d.floors[this.floorIdx];
    const zone = d.zones.find((z) => z.floor === f.id && pointInAnyPoly(local, [z.polygon]));
    const free = d.seats.filter((s) => s.enabled && !this.npcOnSeat(s) && this.playerSeat?.def.id !== s.id).length;
    return {
      title: `INTERIOR ${d.publicName} - Tier ${d.fidelityTier} ${d.fidelityTier === 'G' ? 'GENERIC' : 'PROVISIONAL'}, ${d.verification.status.toUpperCase()}`,
      lines: [
        d.verification.notes ?? '',
        `venue ${d.id}  location ${d.locationId}  building ${d.buildingId}  rev ${d.revision}  status ${d.interiorStatus}`,
        `floor ${f.id} "${f.label}" elev ${f.elevation.toFixed(1)}  zone ${zone ? zone.id + ' (' + zone.kind + ')' : 'none'}`,
        `local ${local[0].toFixed(1)}, ${local[1].toFixed(1)}  frame theta ${(this.frame.theta * 57.2958).toFixed(1)} deg  frontage ${this.frame.frontageRoad ?? '?'}`,
        `seats ${d.seats.length} (free ${free})  patrons ${d.patrons.filter((p) => this.present(p)).length}/${d.patrons.length}  colliders ${this.colliders.length}`,
        `mission anchors ${d.missionAnchors.length} (all disabled)  lights ${this.slots.filter((q) => q.cur >= 0).length}/${this.cands.length}  look ${this.def.lighting?.profile ?? this.def.venueType ?? '-'}`,
        `people ${this.people?.summary() ?? '-'}  floors ${this.def.floors.map((fl) => `${fl.label}=${fl.source ?? (this.def.fidelityTier === 'G' ? 'generated' : 'authored')}`).join(', ')}`,
      ],
    };
  }

  private publishDebugInfo() {
    const info = this.debugInfo();
    if (this.ctx.ui.state.debugInfo?.title !== info.title || this.ctx.ui.state.debugInfo.lines[2] !== info.lines[2]) this.ctx.ui.set({ debugInfo: info });
  }
}
