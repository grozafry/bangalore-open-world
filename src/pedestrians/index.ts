import type { CombatHit, CombatTarget, GameContext, System } from '../core/context';
import { characters, type CharacterInstance } from '../characters';
import { applyHit, newHealth, recover, resetHealth } from '../combat/health';
import { deadPose, fistPose, flinchPose, PUNCH_HIT, PUNCH_TIME } from '../combat/poses';
import { play } from '../combat/sound';
import { crashSound, impactFx } from '../core/impact';
import { smoothstep } from '../player/math';
import { pickLine } from '../traffic/lines';
import { voiceFor } from '../traffic/voice';
import type { MovingObstacle, Road } from '../core/types';
import { buildLane, nearestPoint, nearestVertex, sampleLane, type Lane } from './lanes';
import { CROSS_WAIT, CROSSING, IDLE, KNOCK, PedestrianCrowd, PedestrianLook, WALK, nearCount } from './model';

const CAP = 192;
const CELL = 48;
const HIT_SPEED = 2.8; // m/s = 10 km/h: faster than this a vehicle knocks a person down, slower just pushes
const G = 14; // gravity for thrown people
/** Fighting the player back (punched and decided to hit back). The renderer draws it like walking ('move' clip). */
const FIGHT = 5;
const HURT_TIME = 0.45;

class Ped {
  active = false;
  lane: Lane | null = null;
  s = 0; dir = 1; hint = 0;
  x = 0; y = 0; z = 0; px = 0; pz = 0; heading = 0;
  v = 0; vTarget = 1.3; vx = 0; vz = 0;
  state = WALK; timer = 0; lat = 0; offx = 0; offz = 0; stuck = 0; hurry = 0;
  /** Which avatar (src/characters/catalog.ts) and how this person idles; scale ~1. */
  look = new PedestrianLook(); hasUmb = false; scale = 1;
  phase = 0; amp = 0;
  buddy = -1; follower = false;
  tx = 0; tz = 0; crossLane: Lane | null = null; crossVertex = 0;
  accum = 0; idleCd = 0;
  /** Knocked down: phase 0 flying, 1 lying, 2 getting up. Fall axis direction (kdx,kdz), tumble angle, threat point to run from. */
  kph = 0; kt = 0; kvx = 0; kvy = 0; kvz = 0; klie = 0; ktheta = 0; ktarget = 0; kdx = 0; kdz = 1; kfly = 1; thx = 0; thz = 0;
  flee = 0; recover = 0;
  /** Standing still (auto driver beside his auto, a driver arguing after a crash): base facing in `sway`; gestures while life is finite. */
  stander = false; standKey = ''; sway = 0; swayT = 0;
  casual = false; crossCd = 0; lineCd = 0;
  /** Fights: health, flinch from the last hit (timer, direction), fighting back (time left, attack cooldown, current punch), dead. */
  hp = newHealth(); hurtT = 0; hurtX = 0; hurtZ = 1; fightT = 0; atkCd = 0; punchK = -1; punchT = 0; punchHit = false;
  dead = false; deadT = 0; pooled = false; headSide = 1;
}

function resetCombat(p: Ped) {
  resetHealth(p.hp); p.ktheta = 0; p.hurtT = 0; p.fightT = 0; p.punchK = -1; p.dead = false; p.deadT = 0; p.pooled = false;
}
const isFemale = (p: Ped) => /Female/.test(p.look.name);

function eligible(r: Road): boolean {
  if (r.bridge || r.layer > 0) return false;
  for (const p of r.points) if (p[1] > 0.4) return false;
  if (r.kind === 'footway' || r.kind === 'path' || r.kind === 'pedestrian') return true;
  return r.drivable && r.footpath > 0 && r.kind !== 'link';
}

export function createPedestriansSystem(): System {
  let ctx: GameContext;
  let crowd: PedestrianCrowd;
  const peds: Ped[] = [];
  const roadCells = new Map<number, number[]>();
  const laneCache = new Map<number, Lane>();
  const obsOut: MovingObstacle[] = [];
  const obsIn: MovingObstacle[] = [];
  const tmp = { x: 0, z: 0, tx: 0, tz: 0, ox: 0, oz: 0 };
  let active = 0;
  let frame = 0;
  let frameDt = 1 / 60;
  let drawR = 115, despawnR = 130;
  const standKeys = new Set<string>();
  const pedIds: string[] = [];
  const targetsOut: CombatTarget[] = [];
  let screamCd = 0;
  const rand = Math.random;
  const pick = <T,>(a: T[]): T => a[Math.floor(rand() * a.length)];

  const cellKey = (cx: number, cz: number) => (cx + 4000) * 8192 + (cz + 4000);

  function getLane(ri: number, side: number): Lane | undefined {
    const key = ri * 3 + side + 1;
    let l = laneCache.get(key);
    if (l) return l;
    const r = ctx.roads[ri];
    const off = side === 0 ? 0 : r.width / 2 + r.footpath * 0.65;
    l = buildLane(r.points, off, side, ri);
    if (l.total < 3) return undefined;
    laneCache.set(key, l);
    return l;
  }

  function lanesOf(ri: number): Lane[] {
    const r = ctx.roads[ri];
    const out: Lane[] = [];
    const sides = r.kind === 'footway' || r.kind === 'path' || r.kind === 'pedestrian' ? [0] : [1, -1];
    for (const s of sides) { const l = getLane(ri, s); if (l) out.push(l); }
    return out;
  }

  function appearance(p: Ped, driver = false) {
    p.scale = 0.97 + rand() * 0.06;
    p.vTarget = 1.15 + rand() * 0.5;
    p.hasUmb = rand() < 0.7;
    p.look.pick(rand, driver);
    if (p.look.child) p.vTarget = 1.0 + rand() * 0.5;
  }

  function nearAnyVehicle(x: number, z: number, r: number, minSp = 1.2): boolean {
    for (let k = 0; k < obsIn.length; k++) {
      const o = obsIn[k];
      if (o.kind === 'pedestrian' || o.kind === 'player') continue;
      if (Math.abs(o.x - x) > r + o.radius || Math.abs(o.z - z) > r + o.radius) continue;
      if (Math.hypot(o.x - x, o.z - z) < r + o.radius && Math.hypot(o.vx, o.vz) > minSp) return true;
    }
    return false;
  }

  function spawnOne(lenient: boolean): boolean {
    const pl = ctx.player.position;
    const ce = ctx.camera.matrixWorld.elements;
    const cfx = -ce[8], cfz = -ce[10];
    const cl = Math.hypot(cfx, cfz) || 1;
    const dmin = lenient ? 14 : 30;
    const dmax = despawnR - 15;
    let slot = -1;
    for (let i = 0; i < peds.length; i++) if (!peds[i].active) { slot = i; break; }
    if (slot < 0) return false;
    for (let tries = 0; tries < 24; tries++) {
      const ang = rand() * Math.PI * 2, d = dmin + (dmax - dmin) * Math.pow(rand(), 1.6); // denser near the player, still some out to the draw distance
      const px = pl.x + Math.cos(ang) * d, pz = pl.z + Math.sin(ang) * d;
      const roads = roadCells.get(cellKey(Math.floor(px / CELL), Math.floor(pz / CELL)));
      if (!roads) continue;
      const ri = roads[Math.floor(rand() * roads.length)];
      const lanes = lanesOf(ri);
      if (!lanes.length) continue;
      const lane = pick(lanes);
      const r = ctx.roads[ri];
      const w = r.kind === 'primary' || r.kind === 'secondary' || r.kind === 'tertiary' ? 1 : r.kind === 'footway' ? 0.6 : 0.5;
      if (rand() > w) continue;
      const s = rand() * lane.total;
      sampleLane(lane, s, tmp);
      const dist = Math.hypot(tmp.x - pl.x, tmp.z - pl.z);
      if (dist < dmin || dist > dmax) continue;
      if (!lenient && dist < 95 && ((tmp.x - pl.x) * cfx + (tmp.z - pl.z) * cfz) / (dist * cl) > 0.25) continue;
      if (ctx.collision.resolveCircle(tmp.x, tmp.z, 0.35, 0, 1.7).hit) continue;
      let clear = true;
      for (const o of peds) if (o.active && Math.abs(o.x - tmp.x) < 1.5 && Math.abs(o.z - tmp.z) < 1.5) { clear = false; break; }
      if (!clear) continue;
      initPed(peds[slot], lane, s, tmp.x, tmp.z, rand() < 0.5 ? 1 : -1);
      // chat / walking pair
      if (rand() < 0.2) {
        for (let j = 0; j < peds.length; j++) {
          if (peds[j].active || j === slot) continue;
          const f = peds[j];
          initPed(f, lane, s, tmp.x + 0.7, tmp.z, peds[slot].dir);
          f.follower = true; f.buddy = slot; peds[slot].buddy = j;
          f.vTarget = peds[slot].vTarget;
          break;
        }
      }
      return true;
    }
    return false;
  }

  function initPed(p: Ped, lane: Lane, s: number, x: number, z: number, dir: number) {
    p.active = true; active++;
    p.lane = lane; p.s = s; p.dir = dir; p.hint = 0;
    p.x = x; p.z = z; p.px = x; p.pz = z; p.y = 0;
    p.state = WALK; p.timer = 0; p.offx = 0; p.offz = 0; p.stuck = 0; p.hurry = 0; p.v = 0.8; p.amp = 0.6;
    p.lat = (rand() - 0.5) * (lane.side === 0 ? 0.6 : 0.5);
    p.buddy = -1; p.follower = false; p.idleCd = 5 + rand() * 20; p.flee = 0; p.recover = 0; p.kph = 0; p.stander = false; p.standKey = ''; p.casual = false; p.crossCd = 10 + rand() * 40; p.lineCd = 0;
    resetCombat(p);
    p.phase = rand() * 6.28;
    appearance(p);
    sampleLane(lane, s, tmp);
    p.heading = Math.atan2(-tmp.tx * dir, -tmp.tz * dir);
  }

  function despawn(i: number) {
    const p = peds[i];
    if (!p.active) return;
    p.active = false; active--;
    if (p.standKey) standKeys.delete(p.standKey);
    p.stander = false; p.standKey = '';
    if (p.buddy >= 0 && !p.follower && peds[p.buddy].active && peds[p.buddy].follower) despawn(p.buddy);
    p.buddy = -1;
  }

  /** Closest footpath / path lane to (x,z) within 40 m. */
  function nearestLane(x: number, z: number): { lane: Lane; i: number } | undefined {
    let best: { lane: Lane; i: number } | undefined, bd = 40;
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL);
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        for (const ri of roadCells.get(cellKey(gx + dx, gz + dz)) ?? [])
          for (const l of lanesOf(ri)) {
            const nv = nearestVertex(l, x, z);
            if (nv.d < bd) { bd = nv.d; best = { lane: l, i: nv.i }; }
          }
    return best;
  }

  /** Thrown / knocked down: flies with velocity (vx,vy,vz), tumbles to lying, lies `lie` s, gets up and runs from (thx,thz). */
  function startKnock(p: Ped, vx: number, vy: number, vz: number, lie: number, tumble: number, thx: number, thz: number) {
    p.state = KNOCK; p.kph = 0; p.kt = 0; p.kvx = vx; p.kvy = vy; p.kvz = vz; p.klie = lie; p.ktarget = tumble; p.ktheta = 0;
    const sp = Math.hypot(vx, vz);
    p.kdx = sp > 0.05 ? vx / sp : -Math.sin(p.heading); p.kdz = sp > 0.05 ? vz / sp : -Math.cos(p.heading);
    p.thx = thx; p.thz = thz; p.v = 0; p.offx = p.offz = 0; p.stuck = 0;
    if (vy <= 0) { p.kph = 1; p.ktheta = tumble; }
  }

  function stepKnock(p: Ped, dt: number) {
    if (p.dead) { stepDead(p, dt); return; }
    p.kt += dt;
    if (p.kph === 0) {
      p.kvy -= G * dt;
      p.y += p.kvy * dt;
      const T = Math.max(0.25, (2 * Math.max(0, p.kvy + G * p.kt)) / G);
      p.ktheta = p.ktarget * Math.min(1, p.kt / T);
      const gh = ctx.collision.groundAt(p.x, p.z, p.y, 0.1);
      if (p.y <= gh && p.kvy < 0) { p.y = gh; p.kph = 1; p.kt = 0; p.kvx *= 0.5; p.kvz *= 0.5; p.ktheta = p.ktarget; }
    } else {
      const fr = Math.exp(-5 * dt);
      p.kvx *= fr; p.kvz *= fr;
      if (p.kph === 1 && p.kt > p.klie) { p.kph = 2; p.kt = 0; }
      else if (p.kph === 2) {
        p.ktheta = p.ktarget * (1 - smoothstep(0, 0.6, p.kt));
        if (p.kt >= 0.6) { wakeUp(p); return; }
      }
    }
    let x = p.x + p.kvx * dt, z = p.z + p.kvz * dt;
    const r = ctx.collision.resolveCircle(x, z, 0.3, p.y, 1.7);
    if (r.hit) { p.kvx = p.kvz = 0; }
    x = r.x; z = r.z;
    p.vx = (x - p.x) / Math.max(dt, 1e-3); p.vz = (z - p.z) / Math.max(dt, 1e-3);
    p.x = x; p.z = z;
    if (p.kph > 0) p.y = ctx.collision.groundAt(p.x, p.z, p.y + 0.3);
  }

  /** Back on the feet: join the nearest footpath heading away from the threat and run. */
  function wakeUp(p: Ped) {
    const found = nearestLane(p.x, p.z);
    if (!found) { p.active = false; active--; return; }
    const { lane } = found;
    let ax = p.x - p.thx, az = p.z - p.thz;
    const al = Math.hypot(ax, az) || 1; ax /= al; az /= al;
    // join the path at its nearest point (a vertex can be tens of metres along it)
    const np = nearestPoint(lane, p.x, p.z);
    p.lane = lane; p.s = np.s; p.hint = np.i;
    sampleLane(lane, p.s, tmp, p.hint);
    p.dir = tmp.tx * ax + tmp.tz * az >= 0 ? 1 : -1;
    p.state = WALK; p.ktheta = 0; p.flee = 7; p.recover = 0.6; p.v = 1.5; p.lat = 0; p.offx = p.offz = 0;
  }

  /** People near a crash run away from it; with `scream` (gunfire, a killing) someone screams and standers / fighters run too. */
  function scare(x: number, z: number, r: number, scream = false) {
    for (const p of peds) {
      if (!p.active || p.state === KNOCK || p.state === CROSSING) continue;
      const dx = p.x - x, dz = p.z - z, d = Math.hypot(dx, dz);
      if (d > r) continue;
      if (scream && p.flee <= 0 && screamCd <= 0 && !p.look.child) {
        screamCd = 0.8 + rand() * 1.2;
        play(isFemale(p) ? 'screamF' : 'screamM', p.x, p.y + 1.6, p.z, 0.8, 0.95 + rand() * 0.1);
      }
      if (scream && (p.state === FIGHT || p.stander || !p.lane)) { runFrom(p, x, z); continue; }
      if (p.state === FIGHT) continue;
      p.flee = 4 + rand() * 2.5;
      if (p.state !== WALK) { p.state = WALK; p.timer = 0; }
      if (-Math.sin(p.heading) * dx - Math.cos(p.heading) * dz < -0.2 * d) p.dir = -p.dir;
    }
  }

  function spawnEjected(from: { x: number; y: number; z: number }, to: { x: number; z: number }) {
    let slot = peds.findIndex((q) => !q.active);
    if (slot < 0) {
      let far = -1, fd = -1;
      peds.forEach((q, i) => { const d = Math.hypot(q.x - to.x, q.z - to.z); if (q.active && q.state !== KNOCK && d > fd) { fd = d; far = i; } });
      if (far < 0) return;
      despawn(far);
      slot = far;
    }
    const near = nearestLane(to.x, to.z);
    if (!near) return;
    const p = peds[slot];
    initPed(p, near.lane, near.lane.cum[near.i], from.x, from.z, 1);
    p.y = from.y;
    p.follower = false; p.buddy = -1;
    const pl = ctx.player.position;
    const fly = Math.hypot(to.x - from.x, to.z - from.z) > 0.2;
    if (fly) startKnock(p, (to.x - from.x) / 0.5, 3.5, (to.z - from.z) / 0.5, 0.5, Math.PI / 2, pl.x, pl.z);
    else { startKnock(p, 0, 0, 0, 0, Math.PI / 2, pl.x, pl.z); p.kph = 2; p.kt = 0.25; }
  }

  // ------------------------------------------------------------ fights (punches, bullets, people hitting back)

  /** A dead body: crumples over (knees give, falls away from the hit) in ~0.8 s, then lies; a pool of blood spreads. */
  function stepDead(p: Ped, dt: number) {
    p.kt += dt; p.deadT += dt;
    if (p.kph === 0) {
      const k = Math.min(1, p.kt / 0.8);
      p.ktheta = p.ktarget * k * k;
      if (k >= 1) {
        p.kph = 1; p.kt = 0;
        play('fall', p.x + p.kdx * 0.9, p.y + 0.2, p.z + p.kdz * 0.9, 0.9, 0.9 + rand() * 0.2);
      }
    } else if (!p.pooled && p.kt > 0.5) {
      p.pooled = true;
      const h = (characters.template(p.look.name)?.height ?? 1.7) * p.scale;
      const cx = p.x + p.kdx * h * 0.55, cz = p.z + p.kdz * h * 0.55;
      ctx.api.combat?.bloodPool(cx, ctx.collision.groundAt(cx, cz, p.y + 0.3, 0.5), cz, (p.look.child ? 0.8 : 1.15) + rand() * 0.35);
    }
    const fr = Math.exp(-6 * dt);
    p.kvx *= fr; p.kvz *= fr;
    const r = ctx.collision.resolveCircle(p.x + p.kvx * dt, p.z + p.kvz * dt, 0.3, p.y, 1.7);
    p.vx = 0; p.vz = 0;
    p.x = r.x; p.z = r.z;
    p.y = ctx.collision.groundAt(p.x, p.z, p.y + 0.3);
  }

  /** A walking pair splits when one of them is hit: the other runs off on their own. */
  function unlink(p: Ped) {
    if (p.buddy < 0) return;
    const o = peds[p.buddy];
    p.buddy = -1; p.follower = false;
    if (o?.active && o.buddy >= 0 && peds[o.buddy] === p) { o.buddy = -1; o.follower = false; if (o.state !== KNOCK) runFrom(o, p.x, p.z); }
  }

  /** Run from (x, z) along the nearest footpath (people without one, e.g. door staff, run on the spot's road). */
  function runFrom(p: Ped, x: number, z: number) {
    p.fightT = 0; p.punchK = -1;
    p.thx = x; p.thz = z;
    if (!nearestLane(p.x, p.z)) { p.state = IDLE; p.timer = 3; return; }
    p.stander = false;
    wakeUp(p);
    p.flee = 8 + rand() * 4;
    p.recover = 0.3;
  }

  function startFight(p: Ped) {
    p.state = FIGHT; p.fightT = 18 + rand() * 12; p.atkCd = 0.35 + rand() * 0.4; p.punchK = -1;
    p.stander = false; p.flee = 0; p.hurry = 0;
  }

  /** Stops fighting: door staff and auto drivers go back to standing, others walk off. */
  function endFight(p: Ped) {
    p.fightT = 0; p.punchK = -1;
    if (p.standKey || !nearestLane(p.x, p.z)) { p.state = IDLE; p.stander = !!p.standKey; p.timer = p.standKey ? 1e9 : 4; p.sway = p.heading; p.v = 0; return; }
    p.thx = p.x; p.thz = p.z;
    wakeUp(p);
    p.flee = 0;
  }

  /** Chase the player, keep at arm's length, throw jabs / crosses / hooks; the player loses health when one lands. */
  function stepFight(p: Ped, dt: number) {
    const pl = ctx.player.position;
    p.fightT -= dt; p.atkCd -= dt;
    const dx = pl.x - p.x, dz = pl.z - p.z, d = Math.hypot(dx, dz) || 1e-3;
    if (ctx.player.mode !== 'foot' || p.fightT <= 0 || d > 24 || ctx.api.combat?.playerDown()) { endFight(p); return; }
    p.heading += angleTo(p.heading, Math.atan2(-dx, -dz)) * Math.min(1, dt * 9);
    if (p.punchK >= 0) {
      p.punchT += dt;
      const ph = p.punchT / PUNCH_TIME[p.punchK];
      if (!p.punchHit && ph >= PUNCH_HIT) {
        p.punchHit = true;
        const facing = (-Math.sin(p.heading) * dx - Math.cos(p.heading) * dz) / d;
        if (d < 1.4 && facing > 0.6) ctx.api.combat?.hurtPlayer(p.punchK === 2 ? 12 : 7 + rand() * 3, p.x, p.z);
      }
      if (ph >= 1) p.punchK = -1;
    } else if (d < 1.2 && p.atkCd <= 0 && p.hurtT <= 0) {
      p.punchK = rand() < 0.3 ? 2 : rand() < 0.5 ? 0 : 1;
      p.punchT = 0; p.punchHit = false;
      p.atkCd = 0.75 + rand() * 0.9;
      play('whoosh', p.x, p.y + 1.4, p.z, 0.4, 0.9 + rand() * 0.2);
    }
    // footwork: close in, keep ~1 m, back off when crowded
    let want = d > 1.05 ? Math.min(3.6, (d - 0.95) * 3) : d < 0.75 ? -0.8 : 0;
    if (p.hurtT > 0 || p.punchK >= 0) want *= 0.2;
    p.v += Math.max(-6 * dt, Math.min(6 * dt, want - p.v));
    const step = p.v * dt;
    const r = ctx.collision.resolveCircle(p.x + (dx / d) * step, p.z + (dz / d) * step, 0.3, p.y, 1.7);
    const inv = 1 / Math.max(dt, 1e-3);
    p.vx = (r.x - p.x) * inv; p.vz = (r.z - p.z) * inv;
    p.x = r.x; p.z = r.z;
    p.y = ctx.collision.groundAt(p.x, p.z, p.y + 0.3);
  }

  /** Whether someone who is punched hits back: door staff always, men often, women sometimes, children never. */
  function fightsBack(p: Ped) {
    if (p.look.child) return false;
    if (p.standKey.startsWith('bouncer:')) return true;
    return rand() < (isFemale(p) ? 0.2 : 0.45);
  }

  function die(p: Ped, dx: number, dz: number) {
    p.dead = true; p.fightT = 0; p.punchK = -1; p.stander = false;
    p.state = KNOCK; p.kph = 0; p.kt = 0; p.kvy = 0; p.kvx = dx * 0.8; p.kvz = dz * 0.8; p.klie = Infinity; p.ktarget = Math.PI / 2;
    if (p.ktheta === 0) { p.kdx = dx; p.kdz = dz; } // already lying: stays as it fell
    else { p.kph = 1; p.ktheta = p.ktarget; }
    p.headSide = rand() < 0.5 ? -1 : 1;
    p.v = 0; p.flee = 0; p.hurtT = HURT_TIME;
    play(isFemale(p) ? 'groanF' : 'groanM', p.x, p.y + 1.5, p.z, 0.7, 0.9 + rand() * 0.15);
    scare(p.x, p.z, 30, true);
  }

  function damage(id: number, hit: CombatHit): 'none' | 'hurt' | 'knockdown' | 'dead' {
    const p = peds[id];
    if (!p?.active || p.dead) return 'none';
    const res = applyHit(p.hp, hit.kind, hit.damage);
    if (res === 'none') return res;
    unlink(p);
    const l = Math.hypot(hit.dx, hit.dz) || 1, dx = hit.dx / l, dz = hit.dz / l;
    p.hurtT = HURT_TIME; p.hurtX = dx; p.hurtZ = dz;
    if (res === 'dead') { die(p, dx, dz); return res; }
    if (p.state === KNOCK) return res;
    if (res === 'knockdown') {
      p.fightT = 0; p.punchK = -1; p.stander = false;
      startKnock(p, dx * 2.4, 2.2, dz * 2.4, 2.5 + rand() * 2, Math.PI / 2, hit.fromX, hit.fromZ);
      play(isFemale(p) ? 'groanF' : 'groanM', p.x, p.y + 1.5, p.z, 0.6, 1 + rand() * 0.15);
      scare(p.x, p.z, 9);
      return res;
    }
    if (hit.kind === 'punch') {
      // knocked back a little
      const r = ctx.collision.resolveCircle(p.x + dx * 0.18, p.z + dz * 0.18, 0.3, p.y, 1.7);
      p.x = r.x; p.z = r.z;
      if (p.state !== FIGHT) { if (fightsBack(p)) startFight(p); else runFrom(p, hit.fromX, hit.fromZ); }
    } else {
      runFrom(p, hit.fromX, hit.fromZ);
      if (screamCd < 0.3) { screamCd = 0.8; play(isFemale(p) ? 'screamF' : 'screamM', p.x, p.y + 1.6, p.z, 0.9, 1.05 + rand() * 0.1); }
    }
    return res;
  }

  /** Everyone within r as a hit volume (feet point, body axis tipped over when lying, height, radius). */
  function targets(x: number, z: number, r: number): readonly CombatTarget[] {
    let n = 0;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (!p.active || Math.abs(p.x - x) > r || Math.abs(p.z - z) > r) continue;
      const t = (targetsOut[n] ??= { id: 0, x: 0, y: 0, z: 0, ux: 0, uy: 1, uz: 0, height: 1.7, radius: 0.26, dead: false, down: false });
      const th = p.state === KNOCK ? p.ktheta : 0, s = Math.sin(Math.min(th, Math.PI / 2));
      t.id = i; t.x = p.x; t.y = p.y + 0.12 * s; t.z = p.z;
      t.ux = p.kdx * Math.sin(th); t.uy = Math.cos(th); t.uz = p.kdz * Math.sin(th);
      if (!th) { t.ux = 0; t.uy = 1; t.uz = 0; }
      t.height = (characters.template(p.look.name)?.height ?? 1.7) * p.scale;
      t.radius = p.look.child ? 0.2 : 0.26;
      t.dead = p.dead; t.down = p.state === KNOCK && !p.dead;
      n++;
    }
    targetsOut.length = n;
    return targetsOut;
  }

  /** Procedural fight layers on near people, after their clip (src/combat/poses.ts). */
  function combatPose(p: Ped, inst: CharacterInstance) {
    if (p.dead) { deadPose(inst, p.headSide, Math.min(1, p.ktheta / (Math.PI / 2))); return; }
    if (p.state === FIGHT) fistPose(inst, 1, p.punchK, p.punchK >= 0 ? Math.min(1, p.punchT / PUNCH_TIME[p.punchK]) : -1);
    if (p.hurtT > 0 && p.state !== KNOCK) flinchPose(inst, p.hurtX, p.hurtZ, Math.sin(Math.PI * Math.min(1, 1 - p.hurtT / HURT_TIME)) * (p.hurtT > HURT_TIME * 0.8 ? 1 : 0.85));
  }

  function startMidblockCross(p: Ped) {
    const other = getLane(p.lane!.road, -p.lane!.side);
    if (!other) return;
    const nv = nearestVertex(other, p.x, p.z);
    if (nv.d < 3 || nv.d > 25) return;
    const hx = -Math.sin(p.heading), hz = -Math.cos(p.heading);
    const j = Math.min(other.x.length - 1, nv.i + 1), k = Math.max(0, nv.i - 1);
    p.dir = (other.x[j] - other.x[k]) * hx + (other.z[j] - other.z[k]) * hz >= 0 ? 1 : -1;
    p.state = CROSS_WAIT; p.timer = 1 + rand() * 2; p.casual = true;
    p.tx = other.x[nv.i]; p.tz = other.z[nv.i]; p.crossLane = other; p.crossVertex = nv.i;
  }

  /** A person standing still (auto driver by his auto, a driver arguing after a crash). */
  function spawnStander(x: number, z: number, heading: number, life: number, key = '', look?: string): number {
    let slot = peds.findIndex((q) => !q.active);
    if (slot < 0) {
      let far = -1, fd = -1;
      peds.forEach((q, i) => { const d = Math.hypot(q.x - x, q.z - z); if (q.active && !q.stander && q.state !== KNOCK && d > fd) { fd = d; far = i; } });
      if (far < 0) return -1;
      despawn(far);
      slot = far;
    }
    const p = peds[slot];
    p.active = true; active++;
    p.lane = null; p.x = p.px = x; p.z = p.pz = z; p.y = ctx.collision.groundAt(x, z, 0.3);
    p.state = IDLE; p.timer = Number.isFinite(life) ? life : 1e9;
    p.offx = p.offz = 0; p.stuck = 0; p.hurry = 0; p.v = 0; p.amp = 0; p.vx = p.vz = 0;
    p.buddy = -1; p.follower = false; p.idleCd = 1e9; p.flee = 0; p.recover = 0; p.kph = 0; p.casual = false; p.crossCd = 1e9; p.lineCd = 0;
    resetCombat(p);
    p.phase = rand() * 6.28;
    appearance(p, true);
    if (look) { p.look.set(look); p.hasUmb = false; }
    p.heading = p.sway = heading; p.swayT = rand() * 6;
    p.stander = true; p.standKey = key;
    if (key) standKeys.add(key);
    return slot;
  }

  function removeStander(id: number) {
    const p = peds[id];
    if (p?.active && p.stander) despawn(id);
  }

  /** Lane end reached: choose a connecting lane (maybe across the road) or turn around. */
  function continueAt(p: Ped) {
    const lane = p.lane!;
    const atEnd = p.dir > 0;
    const ex = atEnd ? lane.x[lane.x.length - 1] : lane.x[0], ez = atEnd ? lane.z[lane.z.length - 1] : lane.z[0];
    sampleLane(lane, p.s, tmp, p.hint);
    const cx = tmp.tx * p.dir, cz = tmp.tz * p.dir;
    const cands: { lane: Lane; i: number; dir: number; d: number; w: number }[] = [];
    let total = 0;
    const gx = Math.floor(ex / CELL), gz = Math.floor(ez / CELL);
    const seen = new Set<number>();
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const rs = roadCells.get(cellKey(gx + dx, gz + dz));
        if (!rs) continue;
        for (const ri of rs) {
          if (seen.has(ri)) continue;
          seen.add(ri);
          for (const l of lanesOf(ri)) {
            const nv = nearestVertex(l, ex, ez);
            if (nv.d > 9) continue;
            for (const d of [1, -1]) {
              if (d > 0 && nv.i >= l.x.length - 1) continue;
              if (d < 0 && nv.i <= 0) continue;
              const j = nv.i + (d > 0 ? 1 : -1);
              let tx = l.x[j] - l.x[nv.i], tz = l.z[j] - l.z[nv.i];
              const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
              const dot = tx * cx + tz * cz;
              let w = 0.12 + Math.max(0, dot + 0.25);
              if (l === lane && nv.d < 2) w = dot < -0.5 ? 0.05 : 0.01; // same lane, reverse
              if (nv.d > 2.5) w *= 0.3;
              total += w;
              cands.push({ lane: l, i: nv.i, dir: d, d: nv.d, w });
            }
          }
        }
      }
    if (!cands.length) { p.dir = -p.dir; return; }
    let r = rand() * total, c = cands[0];
    for (const k of cands) { r -= k.w; if (r <= 0) { c = k; break; } }
    if (c.d > 2.5) {
      p.state = CROSS_WAIT; p.timer = 7;
      p.tx = c.lane.x[c.i]; p.tz = c.lane.z[c.i];
      p.crossLane = c.lane; p.crossVertex = c.i; p.dir = c.dir;
    } else {
      p.lane = c.lane; p.s = c.lane.cum[c.i]; p.dir = c.dir; p.hint = Math.max(0, c.i - 1);
    }
  }

  function step(i: number, dt: number) {
    const p = peds[i];
    const rain = ctx.env.rain;

    if (p.state === KNOCK) { stepKnock(p, dt); return; }
    recover(p.hp, dt);
    if (p.hurtT > 0) p.hurtT -= dt;
    if (p.state === FIGHT) { stepFight(p, dt); return; }
    if (p.follower) {
      const l = peds[p.buddy];
      if (!l || !l.active) { despawn(i); return; }
      const fx = -Math.sin(l.heading), fz = -Math.cos(l.heading);
      const tx = l.x - fz * 0.85 - fx * 0.15, tz = l.z + fx * 0.85 - fz * 0.15;
      const k = Math.min(1, dt * 4);
      let nx = p.x + (tx - p.x) * k, nz = p.z + (tz - p.z) * k;
      const rs = ctx.collision.resolveCircle(nx, nz, 0.3, p.y, 1.7);
      nx = rs.x; nz = rs.z;
      const mx = nx - p.x, mz = nz - p.z;
      p.x = nx; p.z = nz;
      p.y = ctx.collision.groundAt(nx, nz, l.y + 0.3); // walking partner: on the footpath like the leader, not at road level
      p.v = l.v;
      if (l.state === IDLE) p.heading = Math.atan2(-(l.x - p.x), -(l.z - p.z));
      else p.heading = l.heading;
      if (Math.hypot(mx, mz) > 0.002) p.hurry = 0;
      return;
    }

    // --- decide
    let vWant = p.vTarget * (rain ? 1.25 : 1);
    if (p.hurry > 0) { p.hurry -= dt; vWant *= 1.7; }
    if (p.flee > 0) { p.flee -= dt; vWant = Math.max(vWant, 3.6); }
    if (p.hurtT > 0) vWant = 0; // flinching
    let ax = 0, az = 0; // avoidance push (m/s)
    let threatened = false;
    const partner = p.buddy >= 0 ? peds[p.buddy] : undefined;

    for (let k = 0; k < obsIn.length; k++) {
      const o = obsIn[k];
      const rx = p.x - o.x, rz = p.z - o.z;
      if (rx > 9 || rx < -9 || rz > 9 || rz < -9) continue;
      const d = Math.hypot(rx, rz) || 0.01;
      if (o.kind === 'pedestrian') {
        if (d < 0.7 && !(partner && Math.hypot(o.x - partner.x, o.z - partner.z) < 0.2)) { ax += (rx / d) * (0.7 - d) * 3; az += (rz / d) * (0.7 - d) * 3; }
      } else if (o.kind === 'player') {
        const shove = Math.hypot(o.vx, o.vz) > 1 ? 9 : 3; // walking into someone pushes them aside
        p.lineCd -= dt;
        if (shove > 3 && d < 1.0 && p.lineCd <= 0 && rand() < 0.5) {
          const v = voiceFor(ctx);
          p.lineCd = 25;
          if (!v.busy) v.say(pickLine('ped'), () => (p.active ? { x: p.x, y: p.y, z: p.z } : undefined), 0.7);
        }
        if (d < 1.3) { ax += (rx / d) * (1.3 - d) * shove; az += (rz / d) * (1.3 - d) * shove; }
      } else {
        const sp = Math.hypot(o.vx, o.vz);
        if (sp > HIT_SPEED && d < o.radius + 0.35 && p.y < 2) {
          // run over: thrown along the vehicle's velocity, harder the faster it goes
          const k = 0.75, side = (rand() - 0.5) * 0.4;
          startKnock(p, o.vx * k - o.vz * side, Math.min(6, 2.5 + sp * 0.2), o.vz * k + o.vx * side, 3 + rand() * 2.5, Math.PI / 2 + (sp > 9 ? Math.PI * 2 : 0), o.x, o.z);
          crashSound(0.12 + sp / 45);
          if (o.kind === 'player_vehicle') impactFx.shake = Math.max(impactFx.shake, 0.25);
          scare(p.x, p.z, 14);
          return;
        }
        const reach = o.kind === 'player_vehicle' ? 6.5 : 4;
        if (sp > 2.5 && d < reach + o.radius && (o.vx * -rx + o.vz * -rz) > 0) {
          ax += (rx / d) * 2.2; az += (rz / d) * 2.2; threatened = true;
          if (o.kind === 'player_vehicle' || sp > 5) p.hurry = 1.5;
        } else if (d < o.radius + 0.4) { ax += (rx / d) * 2; az += (rz / d) * 2; }
      }
    }
    p.offx += ax * dt; p.offz += az * dt;
    const om = Math.hypot(p.offx, p.offz);
    if (om > 1.8) { p.offx *= 1.8 / om; p.offz *= 1.8 / om; }
    if (!threatened) { const dec = Math.max(0, 1 - dt * 0.6); p.offx *= dec; p.offz *= dec; }

    let tx: number, tz: number; // where we want to be this frame (before collision)
    const prevx = p.x, prevz = p.z;
    let moving = true;

    if (p.state === IDLE) {
      p.timer -= dt;
      vWant = 0; moving = false;
      if (p.stander) {
        if (p.timer < 1e8) p.heading = p.sway + Math.sin((p.swayT += dt * 3)) * 0.55; // gesturing
        if (p.timer <= 0) { despawn(i); return; }
      } else if (p.timer <= 0) { p.state = WALK; p.idleCd = 15 + rand() * 40; }
    } else if (p.state === CROSS_WAIT) {
      p.timer -= dt; vWant = 0; moving = false;
      const mx = (p.x + p.tx) / 2, mz = (p.z + p.tz) / 2;
      const ms = p.casual ? 4 : 1.2; // casual mid-block crossers walk out between slow traffic
      if (p.timer <= 0 || (!nearAnyVehicle(mx, mz, 10, ms) && !nearAnyVehicle(p.x, p.z, 6, ms))) p.state = CROSSING;
      if (p.state === CROSSING) { p.timer = 0; }
      else p.heading += angleTo(p.heading, Math.atan2(-(p.tx - p.x), -(p.tz - p.z))) * Math.min(1, dt * 4);
    }

    p.v += Math.max(-4 * dt, Math.min(2.5 * dt, vWant - p.v));
    if (p.state === CROSSING) p.v = Math.max(p.v, 0.2);

    if (p.state === WALK && p.lane) {
      const lane = p.lane;
      p.s += p.dir * p.v * dt;
      if (p.s <= 0 || p.s >= lane.total) {
        p.s = Math.max(0, Math.min(lane.total, p.s));
        continueAt(p);
      }
      if (p.state === WALK && p.lane) {
        p.hint = sampleLane(p.lane, p.s, tmp, p.hint);
        const lx = tmp.tz, lz = -tmp.tx;
        tx = tmp.x + lx * p.lat + p.offx; tz = tmp.z + lz * p.lat + p.offz;
        if (p.recover > 0) {
          // after getting up: run over to the path (never faster than a run, so nobody jumps), done once on it
          const ex = tx - p.x, ez = tz - p.z, ed = Math.hypot(ex, ez);
          if (ed < 0.05) p.recover = 0;
          else { const st = Math.min(ed, Math.max(p.v, 1.5) * 1.3 * dt); tx = p.x + (ex / ed) * st; tz = p.z + (ez / ed) * st; }
        }
        const th = Math.atan2(-tmp.tx * p.dir, -tmp.tz * p.dir);
        p.heading += angleTo(p.heading, th) * Math.min(1, dt * 6);
        // now and then cross mid-block, weaving between slow traffic
        p.crossCd -= dt;
        if (p.crossCd <= 0 && !threatened && p.lane.side !== 0) { p.crossCd = 25 + rand() * 50; if (rand() < 0.5) startMidblockCross(p); }
        // idle at shopfronts
        p.idleCd -= dt;
        if (p.idleCd <= 0 && !threatened && p.hurry <= 0) {
          p.idleCd = 8 + rand() * 20;
          if (rand() < 0.45) {
            p.state = IDLE; p.timer = 4 + rand() * 10;
            if (partner && partner.active) { partner.state = IDLE; partner.timer = p.timer; }
          }
        }
      } else { tx = p.x; tz = p.z; }
    } else if (p.state === CROSSING) {
      const dx = p.tx - p.x, dz = p.tz - p.z;
      const d = Math.hypot(dx, dz);
      const sp = Math.min(d, Math.max(p.v, 1.3) * dt);
      p.v = Math.max(p.v, 1.3);
      tx = p.x + (dx / (d || 1)) * sp + p.offx * dt; tz = p.z + (dz / (d || 1)) * sp + p.offz * dt;
      p.heading += angleTo(p.heading, Math.atan2(-dx, -dz)) * Math.min(1, dt * 8);
      if (d < 0.5 && p.crossLane) {
        p.casual = false;
        p.lane = p.crossLane; p.s = p.crossLane.cum[p.crossVertex]; p.state = WALK; p.hint = Math.max(0, p.crossVertex - 1);
        p.offx = 0; p.offz = 0;
      }
    } else {
      tx = p.x; tz = p.z;
    }
    if (!moving) { tx = p.x; tz = p.z; if (p.state === IDLE && partner?.active) p.heading += angleTo(p.heading, Math.atan2(-(partner.x - p.x), -(partner.z - p.z))) * Math.min(1, dt * 3); else if (p.state === IDLE && p.lane && p.lane.side !== 0) { sampleLane(p.lane, p.s, tmp, p.hint); p.heading += angleTo(p.heading, Math.atan2(-tmp.ox, -tmp.oz)) * Math.min(1, dt * 3); } }

    // --- static collisions (buildings)
    const rs = ctx.collision.resolveCircle(tx, tz, 0.3, p.y, 1.7);
    if (rs.hit && p.state === WALK) {
      p.stuck += dt;
      if (p.stuck > 1.2) { p.dir = -p.dir; p.stuck = 0; p.offx = 0; p.offz = 0; }
    } else p.stuck = Math.max(0, p.stuck - dt);
    p.x = rs.x; p.z = rs.z;
    p.y = ctx.collision.groundAt(p.x, p.z, p.y + 0.3);
    const inv = 1 / Math.max(dt, 1e-3);
    p.vx = (p.x - prevx) * inv; p.vz = (p.z - prevz) * inv;
  }

  function angleTo(a: number, b: number): number {
    let d = (b - a) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  /** Near people as animated characters, the rest in the far crowd (src/pedestrians/model.ts). */
  function write() {
    const cam = ctx.camera.position;
    crowd.render(peds, cam.x, cam.z, drawR, frameDt, ctx.env.rain);
  }

  function publish() {
    let n = 0;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (!p.active || (p.state === KNOCK && p.kph < 2)) continue; // people on the ground are not obstacles
      let o = obsOut[n];
      if (!o) obsOut[n] = o = { id: '', x: 0, z: 0, radius: 0.3, vx: 0, vz: 0, kind: 'pedestrian' };
      o.id = pedIds[i] ??= 'ped_' + i;
      o.x = p.x; o.z = p.z; o.vx = p.vx; o.vz = p.vz;
      n++;
    }
    obsOut.length = n;
    ctx.collision.setObstacles('pedestrians', obsOut);
  }

  return {
    name: 'pedestrians',
    init(c) {
      ctx = c;
      c.roads.forEach((r, ri) => {
        if (!eligible(r)) return;
        const seen = new Set<number>();
        for (const q of r.points) {
          const k = cellKey(Math.floor(q[0] / CELL), Math.floor(q[2] / CELL));
          if (seen.has(k)) continue;
          seen.add(k);
          let a = roadCells.get(k);
          if (!a) roadCells.set(k, (a = []));
          a.push(ri);
        }
      });
      crowd = new PedestrianCrowd(c.scene, CAP, nearCount(c.quality.name));
      crowd.onPose = (p, inst) => combatPose(p as Ped, inst);
      for (let i = 0; i < CAP; i++) peds.push(new Ped());
      c.api.pedestrians = { count: () => active, spawnEjected, scare, spawnStander, removeStander, hasStander: (key: string) => standKeys.has(key), targets, damage };
    },
    update(dt, c) {
      frame++;
      frameDt = dt;
      screamCd -= dt;
      const pl = c.player.position;
      const time = c.env.time;
      const base = Math.min(CAP - 2, c.quality.pedestrianCount);
      drawR = Math.max(115, c.quality.drawDistance * 0.9);
      despawnR = drawR + 20;
      const target = Math.round(base * (time === 'night' ? 0.45 : time === 'sunset' ? 0.8 : 1) * (c.env.rain ? 0.8 : 1));

      // despawn
      for (let i = 0; i < peds.length; i++) {
        const p = peds[i];
        if (!p.active || p.follower) continue;
        const d = Math.hypot(p.x - pl.x, p.z - pl.z);
        if (d > despawnR || (active > target + 3 && d > 70) || (p.dead && p.deadT > 90 && d > 40)) despawn(i);
      }
      let budget = frame < 60 ? 8 : 4;
      const lenient = frame < 90 || active < target * 0.4;
      while (active < target && budget-- > 0) if (!spawnOne(lenient)) break;

      if (frame % 45 === 0) {
        for (const sp of c.api.traffic?.standSpots(pl.x, pl.z, 90) ?? []) {
          if (!sp.lean || standKeys.has(sp.key)) continue;
          const bx = sp.x + Math.cos(sp.heading) * 1.3, bz = sp.z - Math.sin(sp.heading) * 1.3; // beside the auto, on its driver side
          spawnStander(bx, bz, Math.atan2(-(sp.x - bx), -(sp.z - bz)), Infinity, sp.key);
        }
      }

      obsIn.length = 0;
      for (const o of c.collision.obstaclesNear(pl.x, pl.z, despawnR)) if (!o.id.startsWith('ped_')) obsIn.push(o);
      // pedestrians see each other through their own published list
      for (const o of obsOut) obsIn.push(o);

      for (let i = 0; i < peds.length; i++) {
        const p = peds[i];
        if (!p.active) continue;
        p.accum += dt;
        const d2 = (p.x - pl.x) * (p.x - pl.x) + (p.z - pl.z) * (p.z - pl.z);
        const mask = p.state === KNOCK ? 0 : d2 > 22500 ? 3 : d2 > 3600 ? 1 : 0; // far people update every 2nd / 4th frame
        if (mask && ((frame + i) & mask)) continue;
        const d = p.accum;
        p.accum = 0;
        step(i, d);
      }
      publish();
      write();
    },
    dispose() {
      crowd.dispose();
      ctx.collision.setObstacles('pedestrians', []);
    },
  };
}
