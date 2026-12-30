// The player's fists and SMG: input, punch combo, aiming, firing (hitscan from the camera through the crosshair),
// reloads, hits on people / vehicles / walls / the ground, the player's own health, and the HUD numbers.
// Owned by the player system (src/player/index.ts), which calls control -> (move) -> pose -> late each frame.
import * as THREE from 'three';
import type { CombatHit, CombatTarget, GameContext } from '../core/context';
import { sharedUniforms } from '../core/context';
import { impactFx } from '../core/impact';
import type { CharacterInstance } from '../characters';
import type { CameraRig } from '../player/cameraRig';
import { CombatFx } from './fx';
import { buildGun, GUN, setGunDaylight, type GunModel } from './gun';
import { bulletDamage } from './health';
import { nearestHit, rayCylinder, type Capsule, type Ray } from './hitscan';
import { combatHud } from './hud';
import { fistPose, gunPose, PUNCH_HIT, PUNCH_TIME } from './poses';
import { play, prepareSounds, setListener } from './sound';
import { Gun, UZI, type GunEvent } from './weapon';

export type Weapon = 'fists' | 'uzi';
const WEAPONS: Weapon[] = ['fists', 'uzi'];

const PUNCH_DAMAGE = [16, 16, 28];
const PUNCH_REACH = 1.15;
const RANGE = 160;
const MAX_HP = 100;

/** Vehicle hit heights by obstacle kind (metres): body top and where the glass starts. */
const VEH_H: Record<string, [number, number]> = { car: [1.45, 0.95], auto: [1.7, 0.9], bus: [3.0, 1.3], scooter: [1.1, 9], player_vehicle: [1.45, 0.95] };

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _cf = new THREE.Vector3(), _mz = new THREE.Vector3(), _md = new THREE.Vector3();
const _e = new THREE.Euler();

export class PlayerCombat {
  weapon: Weapon = 'fists';
  readonly gun = new Gun(UZI);
  hp = MAX_HP;
  /** Wanted facing this frame (aiming, punching at someone), or undefined to keep normal movement facing. */
  faceYaw: number | undefined;
  /** Movement speed factor (slower while aiming or punching) and whether sprint is allowed. */
  speedScale = 1;
  noSprint = false;
  /** Forward push (m/s) while stepping into a punch. */
  lunge = 0;
  /** Called when the player's health hits zero (fists from someone fighting back). */
  onKnockdown?: (fromX: number, fromZ: number) => void;

  private ctx!: GameContext;
  private model!: GunModel;
  private fx!: CombatFx;
  private active = false;
  private down = false;
  private hold = 0; // 0..1 gun in the hands (blend after drawing)
  private shoulder = 0; // 0..1 low ready -> shouldered
  private camAim = 0;
  private guard = 0;
  private guardT = 9;
  private recoil = 0;
  private heat = 0;
  private sinceShot = 9;
  private prevFire = false;
  private scareCd = 0;
  private regenT = 0;
  private hitstop = 0;
  private hits = 0; private kills = 0; private hurts = 0;
  private pendingShots = 0;
  private gunOut = { shots: 0, event: undefined as GunEvent };
  private lastReload = -1;
  private punch = { kind: -1, t: 0, hit: false, combo: 0, queued: false, since: 9, target: -1 };
  private aimDir = new THREE.Vector3(0, 0, -1);
  private palmL = new THREE.Vector3();
  private caps: Capsule[] = [];
  private capT: CombatTarget[] = [];
  private tOut = [0];
  private ray: Ray = { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: -1 };
  private ray0: Ray = { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: -1 };

  init(ctx: GameContext) {
    this.ctx = ctx;
    this.model = buildGun();
    this.model.root.visible = false;
    ctx.scene.add(this.model.root);
    this.fx = new CombatFx(ctx.scene, ctx.collision);
    prepareSounds();
    ctx.api.combat = {
      hurtPlayer: (a, x, z) => this.hurt(a, x, z),
      bloodPool: (x, y, z, s) => this.fx.pool(x, y, z, s),
      playerDown: () => this.down,
    };
    combatHud.set({ mag: this.gun.mag, reserve: this.gun.reserve });
  }

  /** Whether the player is lying after being knocked down (people stop hitting). */
  setDown(d: boolean) { if (this.down && !d) this.hp = Math.max(this.hp, 60); this.down = d; }

  /** Inputs, weapon switching, punch timing, gun state. Before the player moves. */
  control(dt: number, cam: CameraRig, facing: number, canFight: boolean) {
    const ctx = this.ctx, inp = ctx.input;
    this.faceYaw = undefined; this.speedScale = 1; this.noSprint = false; this.lunge = 0;
    this.active = canFight;
    this.sinceShot += dt; this.guardT += dt; this.punch.since += dt;
    this.recoil = Math.max(0, this.recoil - dt * 9);
    this.heat = Math.max(0, this.heat - dt * (this.sinceShot > 0.15 ? 2.5 : 0.4));
    this.scareCd -= dt;
    // health comes back slowly after a while without being hit
    this.regenT += dt;
    if (this.regenT > 6 && this.hp < MAX_HP) this.hp = Math.min(MAX_HP, this.hp + dt * 4);
    if (!canFight) {
      this.camAim = 0; this.shoulder = 0; this.hold = 0; this.guard = 0; this.punch.kind = -1;
      if (this.gun.reloading) this.gun.cancelReload();
      this.prevFire = inp.fire;
      cam.aim = 0; cam.gunOut = 0;
      return;
    }
    // weapon switch
    let want = this.weapon;
    if (inp.weaponSlot) want = WEAPONS[inp.weaponSlot - 1] ?? want;
    if (inp.weaponNext) want = WEAPONS[(WEAPONS.indexOf(this.weapon) + inp.weaponNext + WEAPONS.length) % WEAPONS.length];
    if (want !== this.weapon) {
      this.weapon = want;
      this.hold = 0; this.punch.kind = -1;
      if (this.gun.reloading) this.gun.cancelReload();
      play('equip', undefined, undefined, undefined, 0.8);
    }
    const fireEdge = inp.fire && !this.prevFire;
    this.prevFire = inp.fire;

    if (this.weapon === 'fists') {
      this.camAim = 0;
      const p = this.punch;
      if (this.hitstop > 0) this.hitstop -= dt;
      else if (p.kind >= 0) p.t += dt;
      if (p.kind >= 0) {
        const dur = PUNCH_TIME[p.kind];
        const ph = p.t / dur;
        if (fireEdge && ph > 0.3) p.queued = true;
        if (ph < 0.45) { this.speedScale = 0.25; this.lunge = p.target >= 0 ? 1.6 : 0.6; }
        else this.speedScale = 0.45;
        if (ph >= 1) {
          p.kind = -1; p.since = 0;
          if (p.queued) { p.queued = false; this.startPunch(facing, cam); }
        }
      } else if (fireEdge) this.startPunch(facing, cam);
      if (this.punch.kind >= 0) this.faceYaw = this.faceToward(facing);
      if (inp.aim) { this.guardT = 0; this.faceYaw ??= cam.yaw; this.speedScale = Math.min(this.speedScale, 0.6); this.noSprint = true; }
      const gWant = this.guardT < 2.2 || this.punch.kind >= 0 ? 1 : 0;
      this.guard += (gWant - this.guard) * Math.min(1, dt * (gWant ? 14 : 4));
      cam.aim = 0; cam.gunOut = 0;
      return;
    }

    // ---- SMG
    this.guard = 0;
    this.hold = Math.min(1, this.hold + dt * 5);
    const aiming = inp.aim || (this.ctx.ui.state.touch && inp.fire);
    const raise = aiming || inp.fire || this.sinceShot < 0.6;
    this.shoulder += ((raise ? 1 : 0) - this.shoulder) * Math.min(1, dt * (raise ? 16 : 6));
    this.camAim += ((aiming ? 1 : 0) - this.camAim) * Math.min(1, dt * 10);
    cam.aim = this.camAim;
    cam.gunOut = this.hold;
    if (this.shoulder > 0.3) { this.faceYaw = cam.yaw; this.speedScale = 0.55; this.noSprint = true; }
    if (inp.reload && this.gun.startReload()) this.reloadStarted();
    const trigger = inp.fire && this.shoulder > 0.75 && this.hold > 0.9;
    this.gun.update(dt, trigger, this.gunOut);
    if (this.gunOut.event === 'reload_start') this.reloadStarted();
    else if (this.gunOut.event === 'dry') play('dry', undefined, undefined, undefined, 0.9);
    this.pendingShots += this.gunOut.shots;
    this.reloadEvents();
  }

  private reloadStarted() { this.lastReload = 0; this.shoulder = Math.min(this.shoulder, 0.6); }

  /** Sounds and the dropped magazine along the reload. */
  private reloadEvents() {
    const t = this.gun.reloadT;
    if (t < 0) { this.lastReload = -1; return; }
    const was = this.lastReload;
    this.lastReload = t;
    const cross = (x: number) => was < x && t >= x;
    const g = this.model.root;
    if (cross(0.3)) play('magOut', g.position.x, g.position.y, g.position.z, 0.9);
    if (cross(0.45)) {
      _v.copy(GUN.magBase).add(_v2.set(0, 0.06, 0)).applyMatrix4(g.matrixWorld);
      _e.setFromQuaternion(g.quaternion);
      this.fx.dropMag(_v.x, _v.y, _v.z, _e, this.ctx.collision.groundAt(_v.x, _v.z, _v.y, 0.2));
    }
    if (cross(1.08)) play('magIn', g.position.x, g.position.y, g.position.z, 1);
    if (cross(1.38)) play('bolt', g.position.x, g.position.y, g.position.z, 1);
  }

  private startPunch(facing: number, cam: CameraRig) {
    const p = this.punch;
    if (p.since > 0.7) p.combo = 0;
    p.kind = p.combo % 3;
    p.combo++;
    p.t = 0; p.hit = false; p.queued = false;
    this.guardT = 0;
    // soft lock: the nearest standing person in front within a couple of metres
    const pl = this.ctx.player.position;
    const inp = this.ctx.input;
    const ref = Math.hypot(inp.move.x, inp.move.y) > 0.2 ? facing : cam.yaw;
    p.target = -1;
    let best = 2.6;
    for (const t of this.ctx.api.pedestrians?.targets(pl.x, pl.z, 3) ?? []) {
      if (t.dead || t.down) continue;
      const dx = t.x - pl.x, dz = t.z - pl.z, d = Math.hypot(dx, dz);
      if (d > best || d < 0.05) continue;
      const ang = Math.abs(wrap(Math.atan2(-dx, -dz) - ref));
      if (ang > 1.3) continue;
      best = d; p.target = t.id;
      this.lockX = t.x; this.lockZ = t.z;
    }
    if (p.target < 0) { this.lockX = pl.x - Math.sin(ref) * 2; this.lockZ = pl.z - Math.cos(ref) * 2; }
    play('whoosh', pl.x, pl.y + 1.4, pl.z, 0.55, 0.9 + Math.random() * 0.25);
  }
  private lockX = 0; private lockZ = 0;

  private faceToward(facing: number): number {
    const pl = this.ctx.player.position;
    if (this.punch.target >= 0) {
      for (const t of this.ctx.api.pedestrians?.targets(pl.x, pl.z, 3.5) ?? []) if (t.id === this.punch.target) { this.lockX = t.x; this.lockZ = t.z; break; }
      if (Math.hypot(this.lockX - pl.x, this.lockZ - pl.z) < 0.85) this.lunge = 0;
    }
    const dx = this.lockX - pl.x, dz = this.lockZ - pl.z;
    return Math.hypot(dx, dz) > 0.05 ? Math.atan2(-dx, -dz) : facing;
  }

  /** Procedural arms / torso on top of the clip, then the hits (needs the posed gun / fists). After rig.update. */
  pose(person: CharacterInstance | undefined, cam: CameraRig) {
    const ctx = this.ctx;
    const showGun = this.active && this.weapon === 'uzi' && !!person;
    this.model.root.visible = showGun;
    if (!person || !this.active) { this.pendingShots = 0; return; }
    if (this.weapon === 'fists') {
      const p = this.punch;
      fistPose(person, this.guard, p.kind, p.kind >= 0 ? Math.min(1, p.t / PUNCH_TIME[p.kind]) : -1);
      if (p.kind >= 0 && !p.hit && p.t / PUNCH_TIME[p.kind] >= PUNCH_HIT) { p.hit = true; this.landPunch(); }
      return;
    }
    // aim point: far along the crosshair ray, so the muzzle converges on what the camera looks at
    ctx.camera.getWorldDirection(_cf);
    const cp = ctx.camera.position;
    person.root.getWorldPosition(_v2);
    _v.copy(cp).addScaledVector(_cf, 40).sub(_v2.set(_v2.x, _v2.y + 1.4, _v2.z)).normalize();
    this.aimDir.lerp(_v, 0.5).normalize();
    gunPose(person, this.model, { aim: this.aimDir, aimW: this.shoulder, recoil: this.recoil, reloadT: this.gun.reloadT, w: this.hold }, this.palmL);
    while (this.pendingShots > 0) { this.pendingShots--; this.fire(cam); }
  }

  private landPunch() {
    const ctx = this.ctx, pl = ctx.player.position, p = this.punch, peds = ctx.api.pedestrians;
    if (!peds) return;
    const fx = -Math.sin(ctx.player.heading), fz = -Math.cos(ctx.player.heading);
    let best: CombatTarget | undefined, bd = 9;
    for (const t of peds.targets(pl.x, pl.z, 3)) {
      if (t.dead || t.down) continue;
      const dx = t.x - pl.x, dz = t.z - pl.z, d = Math.hypot(dx, dz);
      if (d > PUNCH_REACH + t.radius || d < 1e-3) continue;
      if ((dx * fx + dz * fz) / d < 0.45) continue; // within ~63 degrees of straight ahead
      if (d < bd) { bd = d; best = t; }
    }
    if (!best) return;
    const dx = best.x - pl.x, dz = best.z - pl.z, d = Math.hypot(dx, dz) || 1;
    const hit: CombatHit = { kind: 'punch', damage: PUNCH_DAMAGE[p.kind], dx: dx / d, dy: 0, dz: dz / d, fromX: pl.x, fromZ: pl.z };
    const res = peds.damage(best.id, hit);
    if (res === 'none') return;
    const hy = best.y + best.height * 0.88;
    const hx = best.x - (dx / d) * 0.12, hz = best.z - (dz / d) * 0.12;
    play(p.kind === 2 || res === 'knockdown' ? 'punchHeavy' : 'punch', hx, hy, hz, 1, 0.92 + Math.random() * 0.16);
    impactFx.shake = Math.max(impactFx.shake, p.kind === 2 ? 0.16 : 0.09);
    this.hitstop = p.kind === 2 ? 0.07 : 0.045;
    if (p.kind === 2 || Math.random() < 0.25) this.fx.bleed(hx, hy, hz, dx / d, 0.2, dz / d, 0.15, best.y);
    this.hits++;
    if (res === 'dead') this.kills++;
  }

  private fire(cam: CameraRig) {
    const ctx = this.ctx, pl = ctx.player.position, col = ctx.collision;
    const G = this.model.root.matrixWorld;
    _mz.copy(GUN.muzzle).applyMatrix4(G);
    _md.set(0, 0, -1).transformDirection(G);
    this.fx.muzzle(_mz.x, _mz.y, _mz.z, _md.x, _md.y, _md.z);
    // brass out of the port to the right
    _v.copy(GUN.port).applyMatrix4(G);
    _v2.set(1, 0.25, 0.3).transformDirection(G);
    this.fx.shell(_v.x, _v.y, _v.z, _v2.x, _v2.y, _v2.z, -_md.x, -_md.z, col.groundAt(_v.x, _v.z, _v.y, 0.3));
    play('shot', _mz.x, _mz.y, _mz.z, 1, 0.96 + Math.random() * 0.08);
    this.sinceShot = 0;
    this.recoil = Math.min(1, this.recoil + 0.6);
    this.heat = Math.min(1, this.heat + 0.09);
    const aimed = this.camAim > 0.8;
    cam.pitch -= (aimed ? 0.0045 : 0.003) + Math.random() * 0.002;
    cam.yaw += (Math.random() - 0.5) * 0.005;
    impactFx.shake = Math.max(impactFx.shake, 0.03);

    // hitscan from the camera through the crosshair, with a little spread
    const cp = ctx.camera.position;
    ctx.camera.getWorldDirection(_cf);
    const spread = (aimed ? 0.004 : 0.022) + this.heat * 0.018;
    const r = this.ray;
    const a = Math.random() * Math.PI * 2, m = Math.sqrt(Math.random()) * spread;
    _v.set(Math.cos(a) * m, Math.sin(a) * m, 0).applyQuaternion(ctx.camera.quaternion);
    _cf.add(_v).normalize();
    r.ox = cp.x; r.oy = cp.y; r.oz = cp.z; r.dx = _cf.x; r.dy = _cf.y; r.dz = _cf.z;
    // start just past the player (nothing between the camera and the player is shot)
    const t0 = Math.max(0.3, (pl.x - cp.x) * r.dx + (pl.y + 1.3 - cp.y) * r.dy + (pl.z - cp.z) * r.dz - 0.25);
    let best = RANGE, what: 'none' | 'wall' | 'ground' | 'ped' | 'veh' = 'none';
    // walls (static colliders): coarse march, then refine
    const ex = r.ox + r.dx * RANGE, ey = r.oy + r.dy * RANGE, ez = r.oz + r.dz * RANGE;
    const sx = r.ox + r.dx * t0, sy = r.oy + r.dy * t0, sz = r.oz + r.dz * t0;
    const f = col.raycast(sx, sy, sz, ex, ey, ez, 0.25);
    if (f < 1) {
      const ta = t0 + f * (RANGE - t0);
      const f2 = col.raycast(r.ox + r.dx * ta, r.oy + r.dy * ta, r.oz + r.dz * ta, r.ox + r.dx * (ta + 0.3), r.oy + r.dy * (ta + 0.3), r.oz + r.dz * (ta + 0.3), 0.02);
      best = ta + f2 * 0.3; what = 'wall';
    }
    // ground
    if (r.dy < -1e-3) {
      let tg = (pl.y - r.oy) / r.dy;
      for (let k = 0; k < 2; k++) {
        const gx = r.ox + r.dx * tg, gz = r.oz + r.dz * tg;
        tg = (col.groundAt(gx, gz, r.oy + r.dy * tg + 0.6, 1.2) - r.oy) / r.dy;
      }
      if (tg > t0 && tg < best) { best = tg; what = 'ground'; }
    }
    // people
    let pedIdx = -1;
    const peds = ctx.api.pedestrians;
    if (peds) {
      const ts = peds.targets(pl.x, pl.z, Math.min(best, RANGE) + 2);
      let n = 0;
      for (const t of ts) {
        const c = (this.caps[n] ??= { id: 0, kind: 0, ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0, r: 0 });
        const far = Math.hypot(t.x - pl.x, t.z - pl.z) > 40;
        const rr = t.radius * (far ? 1.35 : 1);
        c.id = t.id; c.kind = n; c.r = rr;
        c.ax = t.x + t.ux * rr; c.ay = t.y + t.uy * rr; c.az = t.z + t.uz * rr;
        const top = t.height - rr * 0.6;
        c.bx = t.x + t.ux * top; c.by = t.y + t.uy * top; c.bz = t.z + t.uz * top;
        this.capT[n] = t;
        n++;
      }
      const ro = this.ray0; // origin moved to t0 so nothing behind the player is hit
      ro.ox = r.ox + r.dx * t0; ro.oy = r.oy + r.dy * t0; ro.oz = r.oz + r.dz * t0; ro.dx = r.dx; ro.dy = r.dy; ro.dz = r.dz;
      const i = nearestHit(ro, this.caps, n, best - t0, this.tOut);
      if (i >= 0) { best = t0 + this.tOut[0]; what = 'ped'; pedIdx = i; }
    }
    // vehicles (traffic and parked-and-driven cars): vertical cylinders
    let veh: { x: number; z: number; kind: string } | undefined;
    for (const o of col.obstaclesNear(pl.x, pl.z, Math.min(best, RANGE))) {
      const h = VEH_H[o.kind];
      if (!h || o.kind === 'player_vehicle') continue;
      const t = rayCylinder(r, o.x, o.z, o.radius * 0.92, 0.15, h[0], best);
      if (t > t0 && t < best) { best = t; what = 'veh'; veh = o; }
    }

    const hx = r.ox + r.dx * best, hy = r.oy + r.dy * best, hz = r.oz + r.dz * best;
    this.fx.tracer(_mz.x, _mz.y, _mz.z, hx, hy, hz);
    if (this.scareCd <= 0) { this.scareCd = 0.4; peds?.scare(pl.x, pl.z, 45, true); }
    if (what === 'ped' && peds) {
      const t = this.capT[pedIdx];
      const along = (hx - t.x) * t.ux + (hy - t.y) * t.uy + (hz - t.z) * t.uz;
      const head = !t.down && !t.dead && along > t.height * 0.84;
      const hit: CombatHit = { kind: 'bullet', damage: bulletDamage(head, Math.random()), dx: r.dx, dy: r.dy, dz: r.dz, fromX: pl.x, fromZ: pl.z, head };
      const res = peds.damage(t.id, hit);
      this.fx.bleed(hx, hy, hz, r.dx, r.dy, r.dz, head ? 1 : t.dead ? 0.35 : 0.65, col.groundAt(hx, hz, hy, 0.3));
      play('flesh', hx, hy, hz, 0.9);
      if (res !== 'none') { this.hits++; if (res === 'dead') this.kills++; }
    } else if (what === 'veh' && veh) {
      const l = Math.hypot(hx - veh.x, hz - veh.z) || 1;
      const glass = hy > VEH_H[veh.kind][1];
      this.fx.metalHit(hx, hy, hz, (hx - veh.x) / l, (hz - veh.z) / l, glass);
      play(glass ? 'glass' : 'metal', hx, hy, hz, glass ? 0.8 : 0.9);
      peds?.scare(hx, hz, 12);
    } else if (what === 'wall') {
      const rs = col.resolveCircle(hx, hz, 0.12, hy - 0.5, 1.0);
      let nx = rs.hit ? rs.nx : -r.dx, nz = rs.hit ? rs.nz : -r.dz;
      const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
      // put the hole on the face (the march stops a few cm inside)
      const back = rs.hit ? Math.hypot(rs.x - hx, rs.z - hz) - 0.12 : 0;
      this.fx.impact(hx + nx * Math.max(0, back), hy, hz + nz * Math.max(0, back), nx, 0, nz, false);
      play('concrete', hx, hy, hz, 0.8);
      peds?.scare(hx, hz, 10);
    } else if (what === 'ground') {
      this.fx.impact(hx, hy + 0.003, hz, 0, 1, 0, true);
      play('concrete', hx, hy, hz, 0.6);
      peds?.scare(hx, hz, 10);
    }
  }

  private hurt(amount: number, fromX: number, fromZ: number) {
    const pl = this.ctx.player;
    if (pl.mode !== 'foot' || this.down) return;
    this.hp -= amount;
    this.regenT = 0;
    this.hurts++;
    play('punch', pl.position.x, pl.position.y + 1.5, pl.position.z, 0.9, 0.85 + Math.random() * 0.2);
    impactFx.shake = Math.max(impactFx.shake, 0.18);
    if (this.punch.kind >= 0 && Math.random() < 0.5) this.punch.kind = -1; // a hit interrupts a punch
    if (this.hp <= 0) { this.hp = 0; this.onKnockdown?.(fromX, fromZ); }
  }

  /** Effects, listener, HUD. After the camera has moved. */
  late(dt: number, cam: CameraRig) {
    const ctx = this.ctx;
    const c = ctx.camera;
    setListener(c.position.x, c.position.y, c.position.z, cam.yaw);
    setGunDaylight(1 - sharedUniforms.uNight.value);
    this.fx.update(dt);
    const onFoot = ctx.player.mode === 'foot';
    combatHud.set({
      visible: onFoot,
      weapon: this.weapon,
      mag: this.gun.mag, reserve: this.gun.reserve, reloading: this.gun.reloading,
      crosshair: onFoot && this.active && this.weapon === 'uzi' && (this.camAim > 0.5 || this.shoulder > 0.5) && !this.gun.reloading,
      spread: Math.round((this.camAim > 0.8 ? 0.15 : 0.5) * 20 + this.heat * 20) / 20,
      hits: this.hits, kills: this.kills, hurts: this.hurts,
      hp: Math.ceil(this.hp), showHp: this.hp < MAX_HP,
    });
  }

  dispose() {
    this.fx?.dispose();
    this.model?.root.removeFromParent();
  }
}

function wrap(a: number) {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}
