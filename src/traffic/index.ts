import { sharedUniforms, type GameContext, type System, type VehicleHandle, type VehicleSpec } from '../core/context';
import { yawKick } from '../core/impact';
import { Callouts, CALLOUT_RANGE, type Caller } from './callouts';
import { pickLine, type LineCat } from './lines';
import { voiceFor } from './voice';
import type { MovingObstacle } from '../core/types';
import { angleDiff, cornerSpeed, hash01, idmAccel, laneOffset, spawnWeight } from './logic';
import { LAMP, loadVehicleAssets, setVehicleDaylight, vehicleAssets as vehicleAssetsOf } from './assets';
import { buildVehicleModels, type VehicleModel } from './models';
import { Net } from './net';
import { ParkedManager } from './parked';
import { VehicleRenderer } from './render';
import { TrafficAudio } from './sound';
import { BusService, busFleetRef } from '../transit/busService';

const MAX_AGENTS = 160;
const BLEND_R = 7;
const SLOW = 5.5; // m/s = 20 km/h: slower than this a vehicle can be taken
const WRECK_DV = 9; // total speed change (m/s) after which a crashed vehicle stays where it stopped
const MASS: Record<string, number> = { hatch: 950, sedan: 1150, suv: 1700, van: 2100, truck: 2400, scooter: 190, bike: 230, auto: 450, bus: 9000 };
const NAME: Record<string, string> = { hatch: 'car', sedan: 'car', suv: 'SUV', van: 'van', truck: 'truck', scooter: 'scooter', bike: 'bike', auto: 'auto', bus: 'bus' };

class Agent {
  active = false;
  m = 0;
  mdl!: VehicleModel;
  edge = -1; prev = -1; next = -1; s = 0;
  x = 0; y = 0; z = 0; heading = 0; pitch = 0;
  v = 0; v0 = 10; aMax = 2; T = 1.2; b = 3;
  lat = 0; latTarget = 0; latR = 0.5; hw = 0.8; hl = 2;
  r = 1; g = 1; bl = 1;
  hitTimer = 0; stuck = 0; ghost = 0; blocked = 0; claim = -1; nextOnEdge = -1; filterCd = 0;
  wobPhase = 0; wobAmp = 0.1; hornCd = 0;
  /** Crashed: moves as a free body (velocity fvx/fvz, yaw rate fspin) off the road graph until it rests, then rejoins or stays as a wreck. */
  /** After a crash with the player: the driver gets out (argue 1 = pending, 2 = standing outside). */
  argue = 0; argueT = 0; standerId = -1; driverOut = false; shoutCd = 0;
  free = false; fvx = 0; fvz = 0; fspin = 0; rest = 0; dmg = 0;
  /** Drawing: wheel roll angle, front wheel angle, last heading / speed (for steering and brake lights). */
  spin = 0; steer = 0; ph = 0; pv = 0; brake = false;
}


export function createTrafficSystem(): System {
  let ctx: GameContext;
  let net: Net;
  let models: VehicleModel[] = [];
  let renderer: VehicleRenderer | undefined;
  let parked: ParkedManager | undefined;
  let buses: BusService; // bus routes / stops (src/transit)
  let sound: TrafficAudio;
  const agents: Agent[] = [];
  let active = 0;
  let edgeHead = new Int32Array(0);
  let owner = new Int32Array(0);
  let spawnW = new Float32Array(0);
  let modelWeightSum = 0;
  const obsOut: MovingObstacle[] = [];
  const obsIn: MovingObstacle[] = [];
  let frame = 0;
  let clock = 0;
  let globalHornCd = 0;
  let drawR = 175, despawnR = 200;
  let freeStart = 0;
  const callouts = new Callouts();
  let calloutT = 0;
  let callers: (Caller & { x: number; y: number; z: number; agent: number })[] = [];
  const freeFlag: boolean[] = [];
  const trIds: string[] = [];
  const idOf = (i: number, k: number) => (trIds[i * 4 + k] ??= `tr_${i}_${k}`);

  const rand = Math.random;

  function pickNext(e: number, mdl: VehicleModel, ag?: Agent): number {
    const node = net.to[e];
    const a = net.outStart[node], b = net.outStart[node + 1];
    if (a === b) return net.reverse[e];
    let total = 0;
    const w: number[] = [];
    for (let k = a; k < b; k++) {
      const o = net.outList[k];
      let wt: number;
      if (net.to[o] === net.from[e]) wt = 0.03;
      else {
        const dot = net.dx[e] * net.dx[o] + net.dz[e] * net.dz[o];
        wt = (net.road[o] === net.road[e] ? 3 : 1) * (0.35 + Math.max(0, dot + 0.4));
        if (net.width[o] < mdl.minRoad) wt *= 0.04;
        if (net.outCount(net.to[o]) === 0) wt *= 0.3;
        if (ag) wt *= buses.turnWeight(ag, o);
      }
      w.push(wt);
      total += wt;
    }
    let r = rand() * total;
    for (let k = a; k < b; k++) {
      r -= w[k - a];
      if (r <= 0) return net.outList[k];
    }
    return net.outList[b - 1];
  }

  function chooseLat(ag: Agent, e: number) {
    const lanes = net.lanes[e];
    const lane = ag.mdl.twoWheeler ? 0 : Math.floor(rand() * lanes);
    ag.latTarget = laneOffset(net.width[e], net.oneway[e] === 1, lanes, lane, ag.hw, ag.mdl.twoWheeler, ag.latR);
  }

  function enterEdge(ag: Agent, e: number, s: number) {
    ag.edge = e;
    ag.s = s;
    ag.next = pickNext(e, ag.mdl, ag);
    chooseLat(ag, e);
  }

  function placeAgent(ag: Agent, dt: number, snap: boolean) {
    const e = ag.edge;
    const len = net.len[e];
    let lx = net.lx[e], lz = net.lz[e], fx = net.dx[e], fz = net.dz[e];
    const wN = ag.next >= 0 ? Math.max(0, 0.5 * (1 - (len - ag.s) / BLEND_R)) : 0;
    const wP = ag.prev >= 0 && net.to[ag.prev] === net.from[e] ? Math.max(0, 0.5 * (1 - ag.s / BLEND_R)) : 0;
    if (wN > 0 || wP > 0) {
      const wE = 1 - wN - wP;
      let lx2 = lx * wE, lz2 = lz * wE, fx2 = fx * wE, fz2 = fz * wE;
      if (wN > 0) { lx2 += net.lx[ag.next] * wN; lz2 += net.lz[ag.next] * wN; fx2 += net.dx[ag.next] * wN; fz2 += net.dz[ag.next] * wN; }
      if (wP > 0) { lx2 += net.lx[ag.prev] * wP; lz2 += net.lz[ag.prev] * wP; fx2 += net.dx[ag.prev] * wP; fz2 += net.dz[ag.prev] * wP; }
      const ll = Math.hypot(lx2, lz2) || 1;
      lx2 /= ll; lz2 /= ll;
      const miter = Math.max(0.55, lx2 * lx + lz2 * lz);
      lx = lx2 / miter; lz = lz2 / miter;
      fx = fx2; fz = fz2;
    }
    const t = ag.s / len;
    const f = net.from[e], to = net.to[e];
    const off = ag.lat + Math.sin(clock * 0.7 + ag.wobPhase) * ag.wobAmp;
    ag.x = net.nx[f] + (net.nx[to] - net.nx[f]) * t + lx * off;
    ag.z = net.nz[f] + (net.nz[to] - net.nz[f]) * t + lz * off;
    ag.y = net.ny[f] + (net.ny[to] - net.ny[f]) * t;
    const th = Math.atan2(-fx, -fz);
    const slope = Math.atan2(net.ny[to] - net.ny[f], len);
    if (snap) { ag.heading = th; ag.pitch = slope; }
    else {
      ag.heading += angleDiff(ag.heading, th) * Math.min(1, dt * 6);
      ag.pitch += (slope - ag.pitch) * Math.min(1, dt * 4);
    }
  }

  function despawn(i: number) {
    const ag = agents[i];
    if (ag.standerId >= 0) { ctx.api.pedestrians?.removeStander(ag.standerId); ag.standerId = -1; }
    if (ag.claim >= 0 && owner[ag.claim] === i) owner[ag.claim] = -1;
    ag.claim = -1;
    ag.active = false;
    active--;
  }

  function pickModel(width: number): number {
    for (let tries = 0; tries < 6; tries++) {
      let r = rand() * modelWeightSum;
      for (let i = 0; i < models.length; i++) {
        r -= models[i].weight;
        if (r <= 0) { if (width >= models[i].minRoad) return i; break; }
      }
    }
    return 3;
  }

  function trySpawn(lenient: boolean): boolean {
    const p = ctx.player.position;
    const pv = Math.hypot(ctx.player.velocity.x, ctx.player.velocity.z);
    const dmin = lenient ? 35 : 45 + pv * 1.2;
    const dmax = despawnR - 15;
    const ce = ctx.camera.matrixWorld.elements;
    const cfx = -ce[8], cfz = -ce[10];
    const cl = Math.hypot(cfx, cfz) || 1;
    for (let tries = 0; tries < 24; tries++) {
      const ang = rand() * Math.PI * 2;
      const d = dmin + (dmax - dmin) * Math.pow(rand(), 1.6); // denser near the player, still some out to the draw distance
      const px = p.x + Math.cos(ang) * d, pz = p.z + Math.sin(ang) * d;
      const list = net.cellEdges(px, pz);
      if (!list) continue;
      const e = list[Math.floor(rand() * list.length)];
      if (rand() > spawnW[e]) continue;
      const len = net.len[e];
      const s = len * (0.1 + 0.8 * rand());
      const f = net.from[e], to = net.to[e];
      const ex = net.nx[f] + (net.nx[to] - net.nx[f]) * (s / len), ez = net.nz[f] + (net.nz[to] - net.nz[f]) * (s / len);
      const dist = Math.hypot(ex - p.x, ez - p.z);
      if (dist < dmin || dist > dmax) continue;
      if (!lenient && dist < 150 && ((ex - p.x) * cfx + (ez - p.z) * cfz) / (dist * cl) > 0.2) continue;
      let slot = -1;
      for (let i = 0; i < agents.length; i++) if (!agents[i].active) { slot = i; break; }
      if (slot < 0) return false;
      const mi = buses.pickModel(e, pickModel(net.width[e]), models, rand());
      const mdl = models[mi];
      if (net.width[e] < mdl.minRoad) continue;
      let clear = true;
      for (const o of agents) {
        if (!o.active) continue;
        if (Math.abs(o.x - ex) < 8 && Math.abs(o.z - ez) < 8 && Math.hypot(o.x - ex, o.z - ez) < 4 + mdl.halfLen + o.hl) { clear = false; break; }
      }
      if (!clear) continue;
      const ag = agents[slot];
      ag.active = true; ag.m = mi; ag.mdl = mdl;
      ag.hw = mdl.halfWid; ag.hl = mdl.halfLen;
      ag.free = false; ag.dmg = 0; ag.argue = 0; ag.standerId = -1; ag.driverOut = false; ag.shoutCd = 0;
      ag.prev = -1; ag.hitTimer = 0; ag.stuck = 0; ag.ghost = 0; ag.blocked = 0; ag.claim = -1; ag.filterCd = 0; ag.hornCd = 0;
      ag.latR = Math.pow(rand(), 0.6);
      ag.wobPhase = rand() * 6.28; ag.wobAmp = mdl.twoWheeler ? 0.22 : 0.08;
      ag.aMax = mdl.maxAccel * (0.8 + rand() * 0.4);
      ag.T = 0.9 + rand() * 0.9;
      ag.b = 3;
      buses.onSpawn(ag, e, rand());
      enterEdge(ag, e, s);
      ag.lat = ag.latTarget;
      ag.v0 = Math.max(4, Math.min(net.speed[e] * 0.85, 12.5) * mdl.topSpeedFactor * (0.78 + rand() * 0.3));
      ag.v = ag.v0 * 0.7;
      const pal = mdl.palette[Math.floor(rand() * mdl.palette.length)];
      const j = 0.92 + rand() * 0.14;
      ag.r = Math.min(1, pal[0] * j); ag.g = Math.min(1, pal[1] * j); ag.bl = Math.min(1, pal[2] * j);
      placeAgent(ag, 0, true);
      ag.ph = ag.heading; ag.pv = ag.v; ag.steer = 0; ag.spin = 0;
      active++;
      return true;
    }
    return false;
  }

  function stepAgent(i: number, dt: number, px: number, pz: number, pvehHit: { v: boolean }) {
    const a = agents[i];
    const e = a.edge;
    const len = net.len[e];
    const dEnd = len - a.s;
    const hx = -Math.sin(a.heading), hz = -Math.cos(a.heading);
    const plx = hz, plz = -hx; // left of heading
    let gap = Infinity, vl = 0;
    let blockedByPlayer = false;

    // --- other agents on this edge
    if (a.ghost <= 0) {
      for (let j = edgeHead[e]; j >= 0; j = agents[j].nextOnEdge) {
        if (j === i) continue;
        const b = agents[j];
        if (b.s < a.s || (b.s === a.s && j < i)) continue;
        if (Math.abs(a.lat - b.lat) >= a.hw + b.hw + 0.12) continue;
        const g = b.s - a.s - a.hl - b.hl;
        if (g < gap) { gap = g; vl = b.v; }
      }
      // Anyone else physically in front of me (crossing or turning paths at junctions): keep a gap. Head-on / crossing ties: the lower index goes first.
      for (let j = 0; j < agents.length; j++) {
        const b = agents[j];
        if (j === i || !b.active || b.free) continue;
        const rx = b.x - a.x, rz = b.z - a.z;
        if (rx > 12 || rx < -12 || rz > 12 || rz < -12) continue;
        const f = rx * hx + rz * hz;
        if (f < 0.3 || Math.abs(rx * plx + rz * plz) > a.hw + b.hw + 0.1) continue;
        if (-(rx * -Math.sin(b.heading) + rz * -Math.cos(b.heading)) > 0.3 && i < j) continue;
        const g = f - a.hl - b.hl;
        if (g < gap) { gap = g; vl = Math.max(0, b.v * (-Math.sin(b.heading) * hx - Math.cos(b.heading) * hz)); }
      }
      if (a.next >= 0 && dEnd < 70) {
        const turning = net.dx[e] * net.dx[a.next] + net.dz[e] * net.dz[a.next] < 0.9;
        for (let j = edgeHead[a.next]; j >= 0; j = agents[j].nextOnEdge) {
          const b = agents[j];
          if (!turning && Math.abs(a.lat - b.lat) >= a.hw + b.hw + 0.12) continue;
          const g = dEnd + b.s - a.hl - b.hl;
          if (g < gap) { gap = g; vl = b.v; }
        }
      }
      // --- junction priority
      const node = net.to[e];
      const ch = net.crossHalf(node, net.road[e]);
      if (net.junction[node] && dEnd < 16 + ch && a.next >= 0) {
        const o = owner[node];
        if (o === i) { /* mine */ }
        else if (o < 0 || !agents[o].active || agents[o].claim !== node) { owner[node] = i; a.claim = node; }
        else {
          const ob = agents[o];
          if (net.road[ob.edge] !== net.road[e]) {
            const oDist = net.to[ob.edge] === node ? net.len[ob.edge] - ob.s : -ob.s;
            if (net.rank[e] > net.rank[ob.edge] && oDist > 7) { ob.claim = -1; owner[node] = i; a.claim = node; }
            else {
              const g = dEnd - ch - a.hl - 0.8;
              if (g < gap) { gap = g; vl = 0; }
            }
          }
        }
      }
    }

    // --- obstacles (player, pedestrians) in forward cone
    const look = 3 + Math.min(25, a.v * 2.2);
    const pyDiff = Math.abs(ctx.player.position.y - a.y);
    for (let k = 0; k < obsIn.length; k++) {
      const o = obsIn[k];
      const rx = o.x - a.x, rz = o.z - a.z;
      if (rx > 40 || rx < -40 || rz > 40 || rz < -40) continue;
      const isPed = o.kind === 'pedestrian';
      const isPlayer = o.kind === 'player' || o.kind === 'player_vehicle';
      if (k >= freeStart && a.ghost > 0) continue; // ghosted cars drive past wrecks
      if (isPed && a.y > 2.5) continue;
      if (isPlayer && pyDiff > 3) continue;
      if (o.kind === 'player_vehicle' && Math.hypot(o.vx, o.vz) < 3 && Math.hypot(rx, rz) < o.radius + a.hl * 0.8 + 0.3) {
        a.hitTimer = 1.5;
        a.v = 0;
        pvehHit.v = true;
        shout(i, 'bump');
      }
      const fwd = rx * hx + rz * hz;
      if (fwd < 0 || fwd > look + a.hl + o.radius) continue;
      const lat = rx * plx + rz * plz;
      if (Math.abs(lat) > a.hw + o.radius + (isPed ? 0.3 : 0.5)) continue;
      const g = fwd - a.hl - o.radius;
      if (g < gap) {
        gap = g;
        vl = Math.max(0, o.vx * hx + o.vz * hz);
        blockedByPlayer = isPlayer;
      }
    }

    if (a.mdl.id === 'bus') { // pull in at bus stops and wait with the doors open
      const bs = buses.control(a, e, a.s, a.next, a.v, dt);
      if (bs.gap < gap) { gap = bs.gap; vl = 0; blockedByPlayer = false; }
      if (bs.lat !== undefined) a.latTarget = bs.lat;
      if (bs.hold) a.hitTimer = Math.max(a.hitTimer, dt * 1.5);
    }

    // --- speed
    let v0 = a.v0;
    if (a.next >= 0 && dEnd < 40) {
      const th = Math.acos(Math.max(-1, Math.min(1, net.dx[e] * net.dx[a.next] + net.dz[e] * net.dz[a.next])));
      const vc = cornerSpeed(th);
      if (vc < 90) v0 = Math.min(v0, Math.sqrt(vc * vc + 2 * 2.5 * Math.max(0, dEnd - 2)));
    } else if (a.next < 0) v0 = Math.min(v0, Math.sqrt(2 * 2.5 * Math.max(0, dEnd - 1.5)));
    let acc = idmAccel(a.v, v0, gap, a.v - vl, a.aMax, a.b, a.T, a.mdl.twoWheeler ? 1.2 : 2);
    if (a.hitTimer > 0) { a.hitTimer -= dt; acc = -9; }
    acc = Math.max(-9, acc);
    a.v = Math.max(0, a.v + acc * dt);
    if (gap < 0.25) a.v = 0;

    // --- blocked bookkeeping: honk and filter
    if (a.ghost > 0) a.ghost -= dt;
    if (a.v < 0.3 && gap < 9) {
      a.blocked += dt;
      a.stuck += dt;
    } else { a.blocked = Math.max(0, a.blocked - dt * 2); a.stuck = Math.max(0, a.stuck - dt); }
    a.hornCd -= dt;
    a.shoutCd -= dt;
    if (a.blocked > (blockedByPlayer ? 1.2 : 2.5) && a.hornCd < 0 && globalHornCd <= 0) {
      const d = Math.hypot(a.x - px, a.z - pz);
      sound.horn(0.16 / (1 + d / 18), hornFor(a));
      a.hornCd = blockedByPlayer ? 5 : 8; globalHornCd = 1.2; a.blocked = blockedByPlayer ? -1.5 : -3;
      if (blockedByPlayer) shout(i, 'rage');
    }
    if (a.mdl.twoWheeler) {
      a.filterCd -= dt;
      if (a.blocked > 1.2 && a.filterCd < 0 && !blockedByPlayer) {
        a.filterCd = 3;
        const half = net.width[e] / 2;
        const cand = (rand() * 2 - 1) * (net.oneway[e] ? half : half) * 0.8;
        const lo = net.oneway[e] ? -half + 0.9 : a.hw + 0.15, hi = half - 0.9;
        a.latTarget = Math.max(lo, Math.min(hi, cand));
      }
    }
    if (a.stuck > 14) {
      if (Math.hypot(a.x - px, a.z - pz) > 70) { despawn(i); return; }
      a.ghost = 5; a.stuck = 8;
    }

    // --- advance
    const dl = a.latTarget - a.lat;
    a.lat += Math.max(-1.3 * dt, Math.min(1.3 * dt, dl));
    a.s += a.v * dt;
    if (a.s >= len) {
      if (a.next < 0) { a.s = len; a.v = 0; }
      else {
        const over = a.s - len;
        const old = a.edge;
        a.prev = old;
        enterEdge(a, a.next, Math.min(over, net.len[a.next] * 0.99));
      }
    }
    if (a.claim >= 0) {
      const ce = a.edge;
      const holding = net.to[ce] === a.claim || (net.from[ce] === a.claim && a.s < net.half1[a.claim] + 3 + a.hl);
      if (!holding) { if (owner[a.claim] === i) owner[a.claim] = -1; a.claim = -1; }
    }
    placeAgent(a, dt, false);
  }

  const hornFor = (a: Agent) => (a.mdl.kind === 'bus' ? 0.55 : a.mdl.kind === 'scooter' ? 1.5 : a.mdl.kind === 'auto' ? 1.8 : 1);

  /** The driver of agent i shouts a line (rage / bump) if the player is close enough to hear and nobody else is talking. */
  function shout(i: number, cat: LineCat) {
    const a = agents[i];
    const v = voiceFor(ctx);
    if (a.shoutCd > 0 || v.busy || Math.hypot(a.x - ctx.player.position.x, a.z - ctx.player.position.z) > 25) return;
    a.shoutCd = 12;
    v.say(pickLine(cat), () => (a.active ? { x: a.x, y: a.y, z: a.z } : undefined), 0.8);
  }

  function toFree(i: number) {
    const a = agents[i];
    if (a.free) return;
    const hx = -Math.sin(a.heading), hz = -Math.cos(a.heading);
    a.free = true; a.rest = 0; a.fspin = 0;
    a.fvx = hx * a.v; a.fvz = hz * a.v;
    if (a.claim >= 0 && owner[a.claim] === i) owner[a.claim] = -1;
    a.claim = -1;
  }

  /** Crash from the vehicles system: take the new velocity, spin from the hit point, remember the damage. */
  function hitAgent(i: number, vx: number, vz: number, px: number, pz: number, dv: number) {
    const a = agents[i];
    if (!a?.active) return;
    toFree(i);
    a.fspin = Math.max(-3, Math.min(3, a.fspin + yawKick(px - a.x, pz - a.z, vx - a.fvx, vz - a.fvz, a.heading, a.hl, a.hw)));
    a.fvx = vx; a.fvz = vz; a.dmg += dv; a.rest = 0;
    if (dv >= 2 && a.argue === 0 && !a.mdl.twoWheeler) a.argue = 1;
  }

  /** Free body: slides and spins to rest, bounces off buildings; then honks and rejoins the road unless wrecked. */
  function stepFree(i: number, dt: number, px: number, pz: number) {
    const a = agents[i];
    const sp = Math.hypot(a.fvx, a.fvz);
    if (sp > 0.01) {
      const k = Math.max(0, sp - 5.5 * dt) / sp;
      a.fvx *= k; a.fvz *= k;
    }
    a.fspin *= Math.exp(-2.2 * dt);
    a.heading += a.fspin * dt;
    a.x += a.fvx * dt; a.z += a.fvz * dt;
    a.pitch *= Math.max(0, 1 - 4 * dt);
    const hx = -Math.sin(a.heading), hz = -Math.cos(a.heading);
    for (const off of a.mdl.circles) {
      const cx = a.x + hx * off, cz = a.z + hz * off;
      const r = ctx.collision.resolveCircle(cx, cz, a.mdl.radius, a.y + 0.3, 1.2);
      if (!r.hit) continue;
      a.x += r.x - cx; a.z += r.z - cz;
      const vn = a.fvx * r.nx + a.fvz * r.nz;
      if (vn < 0) { a.fvx -= 1.3 * vn * r.nx; a.fvz -= 1.3 * vn * r.nz; a.dmg += -vn * 0.5; }
    }
    a.v = Math.hypot(a.fvx, a.fvz);
    if (a.v < 0.3) { a.fvx = a.fvz = 0; a.v = 0; a.rest += dt; } else a.rest = 0;
    const far = Math.hypot(a.x - px, a.z - pz);
    if (a.argue === 1 && a.rest > 0.8) beginArgue(i);
    if (a.argue === 2) {
      a.argueT += dt;
      if (a.argueT > 1 && a.argueT - dt <= 1) argueLine(i);
      if (a.argueT > 4.5 && a.argueT - dt <= 4.5) argueLine(i);
    }
    if (a.dmg >= WRECK_DV) { if (a.rest > 40 && far > 50) despawn(i); return; }
    if (a.rest > (a.argue === 2 ? 9 : 3.5 + hash01(i, 7) * 2)) {
      if (a.standerId >= 0) { ctx.api.pedestrians?.removeStander(a.standerId); a.standerId = -1; }
      a.driverOut = false; a.argue = 0;
      if (!rejoin(a)) { if (far > 40) despawn(i); return; }
      sound.horn(0.16 / (1 + far / 18), hornFor(a));
    }
  }

  /** The driver steps out beside his vehicle and stands there gesturing. */
  function beginArgue(i: number) {
    const a = agents[i];
    a.argue = 2; a.argueT = 0; a.driverOut = true;
    const d = localToWorld(a.x, a.z, a.heading, a.mdl.driverDoor[0] + 0.5, a.mdl.driverDoor[2]);
    const pl = ctx.player.position;
    a.standerId = ctx.api.pedestrians?.spawnStander(d.x, d.z, Math.atan2(-(pl.x - d.x), -(pl.z - d.z)), 20) ?? -1;
  }

  function argueLine(i: number) {
    const a = agents[i];
    const v = voiceFor(ctx);
    if (v.busy || Math.hypot(a.x - ctx.player.position.x, a.z - ctx.player.position.z) > 30) return;
    const d = localToWorld(a.x, a.z, a.heading, a.mdl.driverDoor[0] + 0.5, a.mdl.driverDoor[2]);
    v.say(pickLine('argue'), () => ({ x: d.x, y: a.y, z: d.z }), 0.9);
  }

  /** Put a rested vehicle back on the nearest road edge heading roughly the way it points. */
  function rejoin(a: Agent): boolean {
    const hx = -Math.sin(a.heading), hz = -Math.cos(a.heading);
    let best = -1, bestScore = Infinity, bestT = 0;
    const cs = Net.CELL;
    for (let gx = -1; gx <= 1; gx++)
      for (let gz = -1; gz <= 1; gz++) {
        const list = net.cellEdges(a.x + gx * cs, a.z + gz * cs);
        if (!list) continue;
        for (const e of list) {
          if (net.width[e] < a.mdl.minRoad) continue;
          const f = net.from[e], len = net.len[e];
          const t = Math.max(0, Math.min(len, (a.x - net.nx[f]) * net.dx[e] + (a.z - net.nz[f]) * net.dz[e]));
          const d = Math.hypot(a.x - (net.nx[f] + net.dx[e] * t), a.z - (net.nz[f] + net.dz[e] * t));
          const score = d + 5 * (1 - (hx * net.dx[e] + hz * net.dz[e]));
          if (d < 14 && score < bestScore) { best = e; bestScore = score; bestT = t; }
        }
      }
    if (best < 0) return false;
    a.free = false; a.dmg = 0; a.v = 0; a.prev = -1; a.hitTimer = 0; a.stuck = 0; a.blocked = 0; a.ghost = 4;
    enterEdge(a, best, Math.min(bestT, net.len[best] * 0.99));
    const f = net.from[best];
    a.lat = (a.x - (net.nx[f] + net.dx[best] * bestT)) * net.lx[best] + (a.z - (net.nz[f] + net.dz[best] * bestT)) * net.lz[best];
    return true;
  }

  // ---- taking vehicles (car-jack / ride away)
  const labelOf = (id: string, parkedOne: boolean) => `${parkedOne ? (id === 'scooter' || id === 'bike' ? 'Ride' : 'Drive') : 'Take'} ${NAME[id] ?? 'vehicle'}`;
  /** Vehicle-local (+X right, -Z forward) to world. */
  const localToWorld = (x: number, z: number, h: number, lx: number, lz: number) => ({ x: x + Math.cos(h) * lx + Math.sin(h) * lz, z: z - Math.sin(h) * lx + Math.cos(h) * lz });
  const doorPoint = (x: number, z: number, h: number, mdl: VehicleModel) => localToWorld(x, z, h, mdl.driverDoor[0], mdl.driverDoor[2]);

  function nearestVehicle(x: number, z: number, r: number): VehicleHandle | undefined {
    let best: VehicleHandle | undefined, bestD = r;
    const py = ctx.player.position.y;
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (!a.active || a.v > SLOW || Math.abs(a.y - py) > 2.5) continue;
      const d = doorPoint(a.x, a.z, a.heading, a.mdl);
      const dist = Math.hypot(d.x - x, d.z - z);
      if (dist < bestD) { bestD = dist; best = { source: 'traffic', id: i, label: labelOf(a.mdl.id, false), doorX: d.x, doorZ: d.z, y: a.y }; }
    }
    for (const row of parked?.near(x, z, 9) ?? []) {
      const mdl = models[row.model];
      const d = doorPoint(row.x, row.z, row.h, mdl);
      const dist = Math.hypot(d.x - x, d.z - z);
      if (dist < bestD && Math.abs(row.y - py) < 2.5) { bestD = dist; best = { source: 'parked', id: row.key, label: labelOf(mdl.id, row.stand !== 0), doorX: d.x, doorZ: d.z, y: row.y }; }
    }
    return best;
  }

  function takeVehicle(h: VehicleHandle): VehicleSpec | undefined {
    if (h.source === 'traffic') {
      const a = agents[h.id as number];
      if (!a?.active) return undefined;
      const hx = -Math.sin(a.heading), hz = -Math.cos(a.heading);
      const mdl = a.mdl;
      const spec: VehicleSpec = {
        modelId: mdl.id, kind: mdl.kind, geometry: mdl.geometry, colour: [a.r, a.g, a.bl],
        x: a.x, y: a.y, z: a.z, heading: a.heading, vx: a.free ? a.fvx : hx * a.v, vz: a.free ? a.fvz : hz * a.v,
        halfLength: mdl.halfLen, halfWidth: mdl.halfWid, driverSeat: mdl.driverSeat, driverDoor: mdl.driverDoor, hasDriver: true,
      };
      despawn(h.id as number);
      return spec;
    }
    const row = parked?.near(h.doorX, h.doorZ, 9).find((r) => r.key === h.id);
    if (!row) return undefined;
    const mdl = models[row.model];
    parked!.take(row.key);
    return {
      modelId: mdl.id, kind: mdl.kind, geometry: mdl.geometry, colour: parked!.colourOf(row.model, row.x, row.z),
      x: row.x, y: row.y, z: row.z, heading: row.h, vx: 0, vz: 0, halfLength: mdl.halfLen, halfWidth: mdl.halfWid, driverSeat: mdl.driverSeat, driverDoor: mdl.driverDoor, hasDriver: row.stand === 0,
    };
  }

  /** Heading of an edge (direction of travel). */
  const edgeHeading = (e: number) => Math.atan2(net.nx[net.from[e]] - net.nx[net.to[e]], net.nz[net.from[e]] - net.nz[net.to[e]]);

  /** Wheel roll, steering and brake lights from how each vehicle moved this frame. */
  function animate(a: Agent, dt: number) {
    const v = a.free ? Math.hypot(a.fvx, a.fvz) : a.v;
    a.spin = (a.spin + (v * dt) / a.mdl.wheelR) % (Math.PI * 2);
    const yawRate = angleDiff(a.ph, a.heading) / Math.max(dt, 1e-3);
    const wb = a.mdl.halfLen * 1.2;
    const goal = v > 0.5 ? Math.max(-0.5, Math.min(0.5, Math.atan((yawRate * wb) / v))) : a.steer;
    a.steer += (goal - a.steer) * Math.min(1, dt * 8);
    a.brake = v < 0.3 || (v - a.pv) / Math.max(dt, 1e-3) < -1.2;
    a.ph = a.heading; a.pv = v;
  }

  function writeInstances() {
    if (!renderer) return;
    const cam = ctx.camera.position;
    const night = sharedUniforms.uNight.value > 0.35;
    renderer.begin(cam.x, cam.z);
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (!a.active) continue;
      const dx = a.x - cam.x, dz = a.z - cam.z;
      if (dx * dx + dz * dz > drawR * drawR) continue;
      let state = (night ? LAMP.head : 0) | (a.brake ? LAMP.brake : 0);
      if (a.free) state |= LAMP.left | LAMP.right;
      else if (a.next >= 0 && net.len[a.edge] - a.s < 30) {
        const turn = angleDiff(edgeHeading(a.edge), edgeHeading(a.next));
        if (Math.abs(turn) > 0.45) state |= turn > 0 ? LAMP.left : LAMP.right;
      }
      renderer.add(a.mdl.variant, a.x, a.y, a.z, a.heading, a.pitch, a.r, a.g, a.bl, state, !a.driverOut, i, a.spin, a.steer);
    }
    parked?.render(renderer, cam.x, cam.z, drawR);
    renderer.end();
  }

  function publish() {
    let n = 0;
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (!a.active) continue;
      const hx = -Math.sin(a.heading), hz = -Math.cos(a.heading);
      a.mdl.circles.forEach((off, k) => {
        let o = obsOut[n];
        if (!o) obsOut[n] = o = { id: '', x: 0, z: 0, radius: 0, vx: 0, vz: 0, kind: 'car' };
        o.id = idOf(i, k);
        o.x = a.x + hx * off; o.z = a.z + hz * off;
        o.radius = a.mdl.radius;
        o.vx = a.free ? a.fvx : hx * a.v; o.vz = a.free ? a.fvz : hz * a.v;
        o.kind = a.mdl.kind;
        o.mass = MASS[a.mdl.id] ?? 1000;
        freeFlag[n] = a.free;
        n++;
      });
    }
    obsOut.length = n;
    ctx.collision.setObstacles('traffic', obsOut);
  }

  return {
    name: 'traffic',
    init(c) {
      ctx = c;
      net = new Net(c.graph, c.roads);
      buses = busFleetRef.service = new BusService(net, c.roads);
      models = buildVehicleModels();
      modelWeightSum = models.reduce((s, m) => s + m.weight, 0);
      edgeHead = new Int32Array(net.edgeCount);
      owner = new Int32Array(net.nodeCount).fill(-1);
      spawnW = new Float32Array(net.edgeCount);
      for (let i = 0; i < net.edgeCount; i++) {
        const kind = c.roads[net.road[i]]?.kind ?? 'service';
        spawnW[i] = spawnWeight(kind);
      }
      for (let i = 0; i < MAX_AGENTS; i++) agents.push(new Agent());
      parked = new ParkedManager(c, models);
      sound = new TrafficAudio();
      c.api.traffic = { count: () => active, nearestVehicle, take: takeVehicle, hit: hitAgent,
        standSpots: (x, z, r) => parked?.standSpots(x, z, r).map((q) => ({ key: q.key, x: q.x, z: q.z, heading: q.h, lean: q.lean })) ?? [],
        makeSpec(modelId, x, z, heading, colour) {
          const mi = models.findIndex((m) => m.id === modelId);
          if (mi < 0) return undefined;
          const mdl = models[mi];
          return {
            modelId: mdl.id, kind: mdl.kind, geometry: mdl.geometry, colour: colour ?? parked!.colourOf(mi, x, z),
            x, y: c.collision.groundAt(x, z, 0, 0.6), z, heading, vx: 0, vz: 0, halfLength: mdl.halfLen, halfWidth: mdl.halfWid,
            driverSeat: mdl.driverSeat, driverDoor: mdl.driverDoor, hasDriver: false,
          };
        },
      };
      // vehicle models (browser only; the node smoke test runs the simulation without drawing)
      if (typeof document !== 'undefined') return loadVehicleAssets().then((a) => { renderer = new VehicleRenderer(a, c.scene); });
    },
    update(dt, c) {
      frame++;
      clock += dt;
      globalHornCd -= dt;
      const p = c.player.position;
      const target = Math.min(MAX_AGENTS, c.quality.trafficCount);
      drawR = Math.max(175, c.quality.drawDistance * 0.95);
      despawnR = drawR + 25;

      // despawn out of range / over quota
      for (let i = 0; i < agents.length; i++) {
        const a = agents[i];
        if (!a.active) continue;
        if (Math.hypot(a.x - p.x, a.z - p.z) > despawnR || (active > target + 4 && Math.hypot(a.x - p.x, a.z - p.z) > 120)) despawn(i);
      }
      // spawn
      let budget = frame < 60 ? 6 : 2;
      const lenient = frame < 90 || active < target * 0.4;
      while (active < target && budget-- > 0) if (!trySpawn(lenient)) break;

      // per-edge lists
      edgeHead.fill(-1);
      for (let i = 0; i < agents.length; i++) {
        const a = agents[i];
        if (!a.active || a.free) continue;
        a.nextOnEdge = edgeHead[a.edge];
        edgeHead[a.edge] = i;
      }

      // obstacle snapshot (once per frame)
      obsIn.length = 0;
      for (const o of c.collision.obstaclesNear(p.x, p.z, despawnR)) if (!o.id.startsWith('tr_')) obsIn.push(o);
      freeStart = obsIn.length;
      for (let n = 0; n < obsOut.length; n++) if (freeFlag[n]) obsIn.push(obsOut[n]); // crashed vehicles still block the road

      const hit = { v: false };
      let near = 0, nearSpeed = 0;
      for (let i = 0; i < agents.length; i++) {
        if (!agents[i].active) continue;
        if (agents[i].free) stepFree(i, dt, p.x, p.z); else stepAgent(i, dt, p.x, p.z, hit);
        const a = agents[i];
        if (a.active) animate(a, dt);
        if (a.active && Math.hypot(a.x - p.x, a.z - p.z) < 50) { near++; nearSpeed += a.v; }
      }
      parked?.update();
      publish();
      writeInstances();
      const assets = renderer && vehicleAssetsOf();
      if (assets) setVehicleDaylight(assets, sharedUniforms.uNight.value);
      sound.update(dt, near, near ? nearSpeed / near : 0);
      // rare ambient honk from nearby traffic
      if (near > 3 && rand() < dt * 0.12 && globalHornCd <= 0) { sound.horn(0.05 + rand() * 0.05, 0.8 + rand() * 1.0); globalHornCd = 1.5; }

      // auto drivers calling out to a player on foot: auto stands and slow / stopped autos
      const voice = voiceFor(c);
      calloutT -= dt;
      if (calloutT <= 0) {
        calloutT = 0.25;
        callers = [];
        if (c.player.mode === 'foot') {
          for (let i = 0; i < agents.length; i++) {
            const a = agents[i];
            if (!a.active || a.mdl.kind !== 'auto' || a.v > 3) continue;
            const d = Math.hypot(a.x - p.x, a.z - p.z);
            if (d < CALLOUT_RANGE) callers.push({ id: 'a' + i, dist: d, x: a.x, y: a.y, z: a.z, agent: i });
          }
          for (const row of parked?.near(p.x, p.z, CALLOUT_RANGE) ?? []) {
            if (row.stand === undefined) continue;
            const d = Math.hypot(row.x - p.x, row.z - p.z);
            if (d < CALLOUT_RANGE) callers.push({ id: row.key, dist: d, x: row.x, y: row.y, z: row.z, agent: -1 });
          }
        }
      }
      const call = callouts.update(dt, voice.busy || c.player.mode !== 'foot', callers);
      if (call) {
        const who = callers.find((q) => q.id === call.id)!;
        voice.say(call.line, who.agent >= 0 ? () => (agents[who.agent].active ? { x: agents[who.agent].x, y: agents[who.agent].y, z: agents[who.agent].z } : undefined) : () => ({ x: who.x, y: who.y, z: who.z }));
      }
      voice.update(dt);
    },
    dispose() {
      voiceFor(ctx).dispose();
      renderer?.dispose();
      models.forEach((m) => m.geometry.dispose());
      ctx.collision.setObstacles('traffic', []);
    },
  };
}
