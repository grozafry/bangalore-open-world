import * as THREE from 'three';
import { sharedUniforms, type GameContext, type System } from '../core/context';
import { collide2D, crashSound, impactFx, yawKick } from '../core/impact';
import type { Interactable, MovingObstacle } from '../core/types';
import type { VehicleHandle, VehicleSpec } from '../core/context';
import { clamp, damp, headingOf, smoothstep } from '../player/math';
import { vehicleBridge } from './bridge';
import { CarAudio } from './carAudio';
import { createRadio } from './radio';
import { CAR, VEHICLE_PARAMS, newCar, stepCar, type CarInput, type CarParams, type CarState, type CarStepInfo } from './carPhysics';
import { buildCar, CAR_COLOURS, CAR_DOOR_STAND_LOCAL, DRIVER_SEAT_LOCAL, type CarModel } from './carModel';
import { buildAdoptedModel, type AdoptedModel } from './adopt';
import { Smoke } from './smoke';
import { namedRoadSlots, nearSpawnSlots, type Slot } from './parking';

export { vehicleBridge } from './bridge';

type CarMode = 'parked' | 'player' | 'coasting';

interface Car {
  id: string;
  model: CarModel;
  mode: CarMode;
  s: CarState;
  vy: number;
  slopePitch: number; slopeRoll: number;
  pitch: number; pitchV: number; roll: number; rollV: number;
  wheelSpin: number;
  door: number; doorGoal: number;
  lightsOn: boolean;
  braking: boolean;
  doorPos: { x: number; y: number; z: number };
  interactable: Interactable;
  colliderId: string;
  stuckT: number;
  snapped: boolean;
  info: CarStepInfo;
  modelId: string;
  p: CarParams;
  hl: number; hw: number;
  /** Collision circles: offsets along the heading, common radius cr. */
  circ: number[]; cr: number;
  wx: number; wz: number; // wheel track / half wheelbase used to sample the ground
  /** Driver hip and the spot outside the driver door where the player stands, vehicle-local (+X right, -Z forward). */
  seat: { x: number; y: number; z: number };
  stand: { x: number; z: number };
  /** Yaw rate from crashes (rad/s), decays. */
  spin: number;
  /** Accumulated crash damage in m/s of impact; smokes past SMOKE_DMG. */
  dmg: number;
  smokeT: number;
  adopted: boolean;
}

const ENTER_TIME = 0.6;
const EXIT_TIME = 0.45;
const EXIT_MAX_SPEED = 3;
const HEAD_INTENSITY = 14;
const SMOKE_DMG = 14;
const MAX_ADOPTED = 24;
const JACK_TIME = 1.0;
const NAMES: Record<string, string> = { hatch: 'car', sedan: 'car', suv: 'SUV', van: 'van', truck: 'truck', scooter: 'scooter', bike: 'bike', auto: 'auto', bus: 'bus' };
const verb = (id: string) => (id === 'scooter' || id === 'bike' ? 'Ride' : 'Drive');

function fwd(h: number): [number, number] { return [-Math.sin(h), -Math.cos(h)]; }
function right(h: number): [number, number] { return [Math.cos(h), -Math.sin(h)]; }


/** Circles that cover a hl x hw body: common radius and offsets along the heading. */
function circlesFor(hl: number, hw: number): { cr: number; circ: number[] } {
  const cr = Math.max(hw, 0.4);
  const span = Math.max(0, hl - cr);
  const n = Math.max(1, Math.ceil((2 * span) / (cr * 1.6)) + 1);
  return { cr, circ: n === 1 ? [0] : Array.from({ length: n }, (_, i) => -span + (2 * span * i) / (n - 1)) };
}

export function createVehiclesSystem(): System {
  const cars: Car[] = [];
  let smoke: Smoke;
  let uid = 0;
  let cand: VehicleHandle | undefined;
  let jack: { car: Car; t: number; fx: number; fz: number; spec: VehicleSpec; ejected: boolean } | undefined;
  const trHit = new Set<number>();
  const audioFx = new CarAudio();
  const radio = createRadio((m) => toast(m));
  let ctx!: GameContext;
  let active: Car | undefined;
  let enter: { car: Car; t: number; fx: number; fz: number } | undefined;
  let exit: { car: Car; t: number; fx: number; fz: number; tx: number; tz: number; ty: number } | undefined;
  let headLight: THREE.SpotLight;
  let lastKmh = -1;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const obstacles: MovingObstacle[] = [];

  function toast(msg: string) {
    ctx.ui.set({ toast: msg });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (ctx.ui.state.toast === msg) ctx.ui.set({ toast: undefined }); }, 2200);
  }

  /** Parked / left vehicles have no solid footprint: they are moving obstacles (mass, shoved by crashes) like traffic. */
  function addCollider(_car: Car) {}

  function groundHeight(x: number, z: number, y: number, step = 1.2) { return ctx.collision.groundAt(x, z, y, step); }

  function placeVisual(car: Car) {
    const s = car.s;
    const m = car.model;
    m.group.position.set(s.x, s.y, s.z);
    m.group.rotation.set(car.slopePitch + car.pitch, s.heading, car.slopeRoll + car.roll, 'YXZ');
  }

  function updateDoorPos(car: Car) {
    const [rx, rz] = right(car.s.heading);
    const [fx, fz] = fwd(car.s.heading);
    car.doorPos.x = car.s.x + rx * car.stand.x - fx * car.stand.z;
    car.doorPos.z = car.s.z + rz * car.stand.x - fz * car.stand.z;
    car.doorPos.y = car.s.y + 0.5;
  }

  function makeCar(id: string, slot: Slot, model: CarModel, modelId: string, label: string, adopted = false): Car {
    const p = VEHICLE_PARAMS[modelId] ?? CAR;
    model.group.rotation.order = 'YXZ';
    ctx.scene.add(model.group);
    const s = newCar(slot.x, slot.z, slot.heading, slot.y);
    const doorPos = { x: 0, y: 0, z: 0 };
    const car: Car = {
      id, model, mode: 'parked', s, vy: 0, slopePitch: 0, slopeRoll: 0, pitch: 0, pitchV: 0, roll: 0, rollV: 0,
      wheelSpin: 0, door: 0, doorGoal: 0, lightsOn: false, braking: false, doorPos,
      colliderId: `parked_${id}`, stuckT: 0, snapped: adopted,
      modelId, p, hl: p.halfLength, hw: p.halfWidth, ...circlesFor(p.halfLength, p.halfWidth),
      wx: p.halfWidth * 0.9, wz: p.halfLength * 0.64,
      seat: { x: p.halfWidth * 0.45, y: 0.6, z: 0 }, stand: { x: p.halfWidth + 0.5, z: 0 },
      spin: 0, dmg: 0, smokeT: 0, adopted,
      info: { vf: 0, braking: false, reversing: false, longAccel: 0, slip: 0 },
      interactable: {
        id: `enter_${id}`, label, position: doorPos, radius: 2.3,
        enabled: () => ctx.player.mode === 'foot' && !enter && !exit && !jack && !active && Math.hypot(car.s.vx, car.s.vz) < 1.2,
        onInteract: () => startEnter(car),
      },
    };
    car.s.y = groundHeight(slot.x, slot.z, slot.y + 0.3, 0.6);
    placeVisual(car);
    updateDoorPos(car);
    addCollider(car);
    ctx.interactions.register(car.interactable);
    cars.push(car);
    return car;
  }

  // ---------------------------------------------------------------- entry / exit
  function startEnter(car: Car) {
    const pl = ctx.player;
    if (pl.mode !== 'foot' || enter || exit || active) return;
    ctx.collision.remove(car.colliderId);
    car.spin = 0;
    car.mode = 'player';
    active = car;
    enter = { car, t: 0, fx: pl.position.x, fz: pl.position.z };
    pl.mode = 'entering_vehicle';
    pl.vehicleId = car.id;
    car.doorGoal = 1;
    vehicleBridge.charVisible = true;
    audioFx.setProfile(car.modelId);
    radio.enter(car.modelId);
    audioFx.doorSound();
    syncBridge(car);
    ctx.ui.set({ speedKmh: 0 });
  }

  function exitPoint(car: Car): { x: number; z: number; y: number } {
    const [fx, fz] = fwd(car.s.heading), [rx, rz] = right(car.s.heading);
    const e = car.hw + 0.7, L = car.hl + 1.0;
    const cands: [number, number][] = [[e, 0.0], [-e, 0.0], [0, L], [e, 0.9], [-e, 0.9], [e, -0.9], [-e, -0.9], [0, -L]];
    for (const [a, b] of cands) {
      const x = car.s.x + rx * a - fx * b, z = car.s.z + rz * a - fz * b;
      const y = groundHeight(x, z, car.s.y, 0.6);
      if (Math.abs(y - car.s.y) > 0.7) continue;
      if (ctx.collision.resolveCircle(x, z, 0.4, y + 0.05, 1.7).hit) continue;
      if (ctx.collision.obstaclesNear(x, z, 0.5, 'player').some((o) => !o.id.startsWith('player_car'))) continue;
      return { x, z, y };
    }
    // Nowhere clean: take the driver side and let the collision push us clear.
    const x = car.s.x + rx * (car.hw + 0.7), z = car.s.z + rz * (car.hw + 0.7);
    const r = ctx.collision.resolveCircle(x, z, 0.4, car.s.y + 0.05, 1.7);
    return { x: r.x, z: r.z, y: groundHeight(r.x, r.z, car.s.y, 0.6) };
  }

  function startExit() {
    const car = active;
    const pl = ctx.player;
    if (!car || pl.mode !== 'driving') return;
    const p = exitPoint(car);
    const [rx, rz] = right(car.s.heading);
    exit = { car, t: 0, fx: car.s.x + rx * (car.hw + 0.05), fz: car.s.z + rz * (car.hw + 0.05), tx: p.x, tz: p.z, ty: p.y };
    pl.mode = 'exiting_vehicle';
    car.mode = 'coasting';
    car.doorGoal = 1;
    vehicleBridge.charVisible = true;
    audioFx.stop();
    radio.exit();
    audioFx.doorSound();
    headLight.intensity = 0;
    ctx.ui.set({ speedKmh: 0 });
    lastKmh = -1;
  }

  const exitInteractable: Interactable = {
    id: 'car_exit', label: 'Exit car', position: { x: 0, y: 0, z: 0 }, radius: 6,
    enabled: () => ctx.player.mode === 'driving' && !!active && Math.hypot(active.s.vx, active.s.vz) < EXIT_MAX_SPEED,
    onInteract: () => startExit(),
  };

  function syncBridge(car: Car) {
    const s = car.s;
    const [fx, fz] = fwd(s.heading);
    vehicleBridge.car = {
      id: car.id, x: s.x, y: s.y, z: s.z, heading: s.heading, vx: s.vx, vz: s.vz,
      speed: Math.hypot(s.vx, s.vz), vf: s.vx * fx + s.vz * fz,
      steer: clamp(-s.steerAngle / 0.6, -1, 1), radius: car.cr, halfLength: car.hl, circles: car.circ,
      seat: car.seat, pose: car.p.lean ? 'ride' : 'drive', modelId: car.modelId, object: car.model.group,
    };
  }

  // ---------------------------------------------------------------- simulation
  function collideStatic(car: Car): number {
    const s = car.s;
    const [fx, fz] = fwd(s.heading);
    let impact = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (const off of car.circ) {
        const cx = s.x + fx * off, cz = s.z + fz * off;
        const r = ctx.collision.resolveCircle(cx, cz, car.cr, s.y + 0.3, 1.2);
        if (!r.hit) continue;
        s.x += r.x - cx; s.z += r.z - cz;
        const vn = s.vx * r.nx + s.vz * r.nz;
        if (vn < 0) {
          // Inelastic: the normal part is mostly lost (12% bounce), the sideways part is scrubbed in proportion to how hard it hit.
          const tx = s.vx - vn * r.nx, tz = s.vz - vn * r.nz;
          const keep = 1 - clamp(-vn * 0.05, 0, 0.6);
          s.vx = tx * keep - 0.12 * vn * r.nx; s.vz = tz * keep - 0.12 * vn * r.nz;
          if (-vn > 6) { s.vx *= 0.55; s.vz *= 0.55; }
          if (-vn > 3) car.spin += yawKick(fx * off, fz * off, -1.12 * vn * r.nx, -1.12 * vn * r.nz, s.heading, car.hl, car.hw) * 0.5;
          impact = Math.max(impact, -vn);
        }
      }
    }
    return impact;
  }

  function collideMoving(car: Car, driven: boolean): number {
    const s = car.s;
    const [fx, fz] = fwd(s.heading);
    const speed = Math.hypot(s.vx, s.vz);
    let impact = 0;
    trHit.clear();
    for (const off of car.circ) {
      const cx = s.x + fx * off, cz = s.z + fz * off;
      for (const o of ctx.collision.obstaclesNear(cx, cz, car.cr, `x`)) {
        if (o.id.startsWith('player_car') || o.id.startsWith(`veh_${car.id}_`)) continue;
        if (o.id === 'player' && (car.mode === 'player' || exit?.car === car || jack?.car === car || speed > 2)) continue; // our occupant / the foot player is knocked down instead
        const ped = o.kind === 'pedestrian';
        if (ped && speed > 2.8) continue; // knocked down by the pedestrian system
        const dx = cx - o.x, dz = cz - o.z;
        const d = Math.hypot(dx, dz) || 1e-4;
        const minD = car.cr + o.radius;
        if (d >= minD) continue;
        const nx = dx / d, nz = dz / d;
        const push = (minD - d) * (ped ? 0.6 : 1);
        s.x += nx * push; s.z += nz * push;
        const vrel = (s.vx - o.vx) * nx + (s.vz - o.vz) * nz;
        if (vrel >= 0) continue;
        if (ped) { s.vx *= 0.9; s.vz *= 0.9; continue; }
        const other = o.id.startsWith('veh_') ? cars.find((c) => c.id === o.id.slice(4, o.id.lastIndexOf('_'))) : undefined;
        if (other && other !== car && other.mode !== 'player') {
          const key = -1 - cars.indexOf(other);
          if (trHit.has(key) || vrel > -0.3) continue;
          trHit.add(key);
          const r = collide2D(car.p.mass, s.vx, s.vz, other.p.mass, other.s.vx, other.s.vz, nx, nz, 0.3);
          const dv1x = r.v1x - s.vx, dv1z = r.v1z - s.vz;
          const dv1 = Math.hypot(dv1x, dv1z), dv2x = r.v2x - other.s.vx, dv2z = r.v2z - other.s.vz;
          const px = cx - nx * car.cr, pz = cz - nz * car.cr;
          car.spin = clamp(car.spin + yawKick(px - s.x, pz - s.z, dv1x, dv1z, s.heading, car.hl, car.hw) * 0.8, -3, 3);
          other.spin = clamp(other.spin + yawKick(px - other.s.x, pz - other.s.z, dv2x, dv2z, other.s.heading, other.hl, other.hw) * 0.8, -3, 3);
          s.vx = r.v1x; s.vz = r.v1z;
          other.s.vx = r.v2x; other.s.vz = r.v2z;
          if (other.mode === 'parked') other.mode = 'coasting'; // shoved: slides to a stop, then parks again
          other.dmg += Math.hypot(dv2x, dv2z) * 0.5;
          if (driven) ctx.api.pedestrians?.scare(px, pz, 20);
          impact = Math.max(impact, dv1, Math.hypot(dv2x, dv2z) * 0.6);
          continue;
        }
        if (o.id.startsWith('tr_')) {
          const key = parseInt(o.id.slice(3), 10);
          if (trHit.has(key) || vrel > -0.3) continue; // one exchange per vehicle per frame; nudges are left to the traffic's own braking
          trHit.add(key);
          const r = collide2D(car.p.mass, s.vx, s.vz, o.mass ?? 1000, o.vx, o.vz, nx, nz, 0.3);
          const dv1x = r.v1x - s.vx, dv1z = r.v1z - s.vz;
          const dv1 = Math.hypot(dv1x, dv1z), dv2 = Math.hypot(r.v2x - o.vx, r.v2z - o.vz);
          const px = cx - nx * car.cr, pz = cz - nz * car.cr;
          car.spin = clamp(car.spin + yawKick(px - s.x, pz - s.z, dv1x, dv1z, s.heading, car.hl, car.hw) * 0.8, -3, 3);
          s.vx = r.v1x; s.vz = r.v1z;
          ctx.api.traffic?.hit(key, r.v2x, r.v2z, px, pz, dv2);
          if (driven) ctx.api.pedestrians?.scare(px, pz, 20);
          impact = Math.max(impact, dv1, dv2 * 0.6);
        } else {
          s.vx -= 1.1 * vrel * nx; s.vz -= 1.1 * vrel * nz; s.vx *= 0.97; s.vz *= 0.97;
          impact = Math.max(impact, -vrel);
        }
      }
    }
    return impact;
  }

  function simulate(car: Car, inp: CarInput, dt: number, driven: boolean) {
    const s = car.s;
    const slopeAcc = -9.8 * Math.sin(car.slopePitch) * 0.6;
    const info = stepCar(s, inp, dt, slopeAcc, car.p);
    if (Math.abs(car.spin) > 0.01) { s.heading += car.spin * dt; car.spin *= Math.exp(-3 * dt); } else car.spin = 0;
    car.info = info;
    car.braking = info.braking;

    // Move in sub-steps so a 90 km/h car cannot tunnel through a wall.
    const speed = Math.hypot(s.vx, s.vz);
    const n = Math.max(1, Math.ceil((speed * dt) / 0.4));
    let impact = 0;
    for (let i = 0; i < n; i++) {
      s.x += (s.vx * dt) / n; s.z += (s.vz * dt) / n;
      impact = Math.max(impact, collideStatic(car));
    }
    impact = Math.max(impact, collideMoving(car, driven));
    if (impact > 2.5) {
      car.dmg += impact - 2.5;
      if (driven) { crashSound(impact / 14); impactFx.shake = Math.max(impactFx.shake, clamp(impact / 12, 0.1, 1)); }
    }

    // Ground: sample the four wheel positions, climb kerbs slowly, fall under gravity.
    const [fx, fz] = fwd(s.heading), [rx, rz] = right(s.heading);
    const WHEEL_X = car.wx, WHEEL_Z = car.wz;
    const g = (a: number, b: number) => groundHeight(s.x + fx * a + rx * b, s.z + fz * a + rz * b, s.y);
    const yFL = g(-WHEEL_Z, -WHEEL_X), yFR = g(-WHEEL_Z, WHEEL_X), yRL = g(WHEEL_Z, -WHEEL_X), yRR = g(WHEEL_Z, WHEEL_X);
    const frontY = (yFL + yFR) / 2, rearY = (yRL + yRR) / 2;
    const targetY = (frontY + rearY) / 2;
    const k = Math.min(1, dt * 10);
    car.slopePitch += (clamp(Math.atan2(frontY - rearY, WHEEL_Z * 2), -0.5, 0.5) - car.slopePitch) * k;
    car.slopeRoll += (clamp(Math.atan2(yRR + yFR - yRL - yFL, WHEEL_X * 4), -0.25, 0.25) - car.slopeRoll) * k;
    if (targetY > s.y + 0.001) {
      const climb = targetY - s.y;
      s.y = Math.min(targetY, s.y + 5 * dt);
      car.vy = 0;
      if (climb > 0.1) { s.vx *= 1 - 3 * dt; s.vz *= 1 - 3 * dt; } // kerbs slow you down
    } else if (targetY < s.y - 0.02) {
      car.vy -= 25 * dt;
      s.y += car.vy * dt;
      if (s.y <= targetY) {
        if (car.vy < -3 && driven) audioFx.thump(-car.vy);
        s.y = targetY; car.vy = 0;
      }
    } else { s.y = targetY; car.vy = 0; }

    // Suspension springs: squat/dive from acceleration, roll from cornering.
    const latR = -info.vf * s.yawRate;
    const pT = clamp(info.longAccel * 0.0055, -0.06, 0.05);
    const rT = car.p.lean ? clamp(-latR * 0.045, -0.55, 0.55) : clamp(latR * 0.006, -0.07, 0.07);
    car.pitchV += (70 * (pT - car.pitch) - 10 * car.pitchV) * dt; car.pitch += car.pitchV * dt;
    car.rollV += (70 * (rT - car.roll) - 10 * car.rollV) * dt; car.roll += car.rollV * dt;
    if (impact > 3 && !car.p.lean) car.pitchV += impact * 0.04;

    // Wheels
    const spinStep = (info.vf * dt) / 0.3;
    car.wheelSpin += spinStep;
    for (const w of car.model.wheels) {
      if (w.front) w.pivot.rotation.y = -s.steerAngle;
      w.spin.rotation.x = inp.handbrake && !w.front ? w.spin.rotation.x : -car.wheelSpin;
    }
  }

  function updateLamps(car: Car) {
    const night = sharedUniforms.uNight.value > 0.5;
    const heads = car.mode === 'player' && (car.lightsOn || night);
    car.model.setLamps(heads, car.braking && car.mode !== 'parked', car.lightsOn);
  }

  const takeI: Interactable = {
    id: 'take_vehicle', label: 'Take car', position: { x: 0, y: 0, z: 0 }, radius: 2.4,
    enabled: () => !!cand && ctx.player.mode === 'foot' && !enter && !exit && !jack && !active,
    onInteract: () => {
      const h = cand;
      const spec = h && ctx.api.traffic?.take(h);
      if (spec) board(spec);
    },
  };

  function removeCar(car: Car) {
    ctx.scene.remove(car.model.group);
    car.model.dispose();
    ctx.collision.remove(car.colliderId);
    ctx.interactions.unregister(car.interactable.id);
    cars.splice(cars.indexOf(car), 1);
  }

  /** A player-usable copy of a traffic / parked vehicle (same model + colour), standing where the spec is. */
  function adopt(spec: VehicleSpec): Car {
    const pl = ctx.player;
    const model = buildAdoptedModel(spec.modelId, spec.geometry, spec.colour, spec.hasDriver);
    const car = makeCar(`v${++uid}`, { x: spec.x, z: spec.z, heading: spec.heading, y: spec.y } as Slot, model, spec.modelId, `${verb(spec.modelId)} ${NAMES[spec.modelId] ?? spec.kind}`, true);
    car.seat = { x: spec.driverSeat[0], y: spec.driverSeat[1], z: spec.driverSeat[2] };
    car.stand = { x: spec.driverDoor[0], z: spec.driverDoor[2] };
    car.s.vx = spec.vx; car.s.vz = spec.vz;
    updateDoorPos(car);
    const old = cars.filter((c) => c.adopted && c !== car && c.mode === 'parked' && Math.hypot(c.s.x - pl.position.x, c.s.z - pl.position.z) > 30);
    for (let i = 0; i < cars.filter((c) => c.adopted).length - MAX_ADOPTED && i < old.length; i++) removeCar(old[i]);
    return car;
  }

  /** Turn a traffic / parked vehicle into a player vehicle and start using it. */
  function board(spec: VehicleSpec) {
    const pl = ctx.player;
    if (pl.mode !== 'foot' || enter || exit || jack || active) return;
    const car = adopt(spec);
    if (spec.hasDriver) {
      ctx.collision.remove(car.colliderId);
      car.mode = 'coasting';
      jack = { car, t: 0, fx: pl.position.x, fz: pl.position.z, spec, ejected: false };
      pl.mode = 'entering_vehicle';
      pl.vehicleId = undefined;
      vehicleBridge.charVisible = true;
    } else startEnter(car);
  }

  // ---------------------------------------------------------------- system
  return {
    name: 'vehicles',

    init(c) {
      ctx = c;
      const sp = ctx.manifest.spawn;
      const isFree = (slot: Slot) => {
        const [fx, fz] = fwd(slot.heading);
        return [-1.1, 0, 1.1].every((o) => !ctx.collision.resolveCircle(slot.x + fx * o, slot.z + fz * o, CAR.halfWidth + 0.1, slot.y + 0.3, 1.2).hit);
      };
      const near = nearSpawnSlots(ctx.roads, sp.x, sp.z, 3, isFree);
      const far = namedRoadSlots(ctx.roads, '100 feet', sp.x, sp.z, [140, 320], near, isFree);
      [...near, ...far].forEach((slot, i) => {
        const car = makeCar(`hatch${i + 1}`, slot, buildCar(CAR_COLOURS[i % CAR_COLOURS.length].hex), 'hatch', 'Enter car');
        car.seat = { ...DRIVER_SEAT_LOCAL }; car.stand = { ...CAR_DOOR_STAND_LOCAL };
        updateDoorPos(car);
      });
      smoke = new Smoke(ctx.scene);

      headLight = new THREE.SpotLight(0xfff0c8, 0, 40, 0.55, 0.65, 1);
      headLight.position.set(0, 0.8, -1.7);
      headLight.target.position.set(0, 0.2, -16);
      ctx.scene.add(headLight);
      ctx.scene.add(headLight.target);
      ctx.interactions.register(exitInteractable);
      ctx.interactions.register(takeI);

      ctx.api.vehicles = {
        playerVehicle() {
          if (!active || ctx.player.mode !== 'driving') return undefined;
          return { id: active.id, position: active.model.group.position, heading: active.s.heading, speed: Math.hypot(active.s.vx, active.s.vz), object: active.model.group };
        },
        board,
        park(spec, label) {
          const car = adopt({ ...spec, hasDriver: false });
          if (label) car.interactable.label = label;
          return car.id;
        },
        leave() {
          if (ctx.player.mode !== 'driving' || !active) return;
          active.s.vx = active.s.vz = 0;
          startExit();
          if (exit) exit.t = EXIT_TIME;
        },
      };
    },

    update(dt, c) {
      const pl = c.player;
      const inp = c.input;

      // ---- vehicle in reach: moving traffic (< 20 km/h) or parked
      if (pl.mode === 'foot' && !enter && !exit && !jack && !active) {
        cand = ctx.api.traffic?.nearestVehicle(pl.position.x, pl.position.z, takeI.radius);
        if (cand) { takeI.label = cand.label; takeI.position.x = cand.doorX; takeI.position.z = cand.doorZ; takeI.position.y = cand.y; }
      } else cand = undefined;

      // ---- car-jack: walk to the door, pull the driver out, then climb in
      if (jack) {
        const car = jack.car;
        jack.t += dt;
        const [rx, rz] = right(car.s.heading), [fx, fz] = fwd(car.s.heading);
        const world = (lx: number, lz: number) => ({ x: car.s.x + rx * lx - fx * lz, z: car.s.z + rz * lx - fz * lz });
        const g = world(car.stand.x, car.stand.z);
        const k = smoothstep(0, 0.45, jack.t);
        pl.position.x = jack.fx + (g.x - jack.fx) * k;
        pl.position.z = jack.fz + (g.z - jack.fz) * k;
        pl.position.y = car.s.y;
        pl.heading = headingOf(-rx, -rz);
        vehicleBridge.charVisible = true;
        vehicleBridge.reach = jack.t > 0.15;
        car.doorGoal = 1;
        if (!jack.ejected && jack.t > 0.3) {
          jack.ejected = true;
          const to = world(car.stand.x + 0.9, car.stand.z - 1.3);
          const sp = world(car.seat.x, car.seat.z);
          ctx.api.pedestrians?.spawnEjected({ x: sp.x, y: car.s.y + car.seat.y, z: sp.z }, to);
          (car.model as AdoptedModel).setDriver?.(false);
          audioFx.doorSound();
        }
        if (jack.t >= JACK_TIME) { jack = undefined; vehicleBridge.reach = false; pl.mode = 'foot'; startEnter(car); }
      }

      // ---- player's own car
      if (active) {
        const car = active;
        const s = car.s;
        if (enter) {
          enter.t += dt;
          const [rx, rz] = right(s.heading);
          const [efx, efz] = fwd(s.heading);
          const tx = s.x + rx * car.seat.x - efx * car.seat.z, tz = s.z + rz * car.seat.x - efz * car.seat.z;
          const k = smoothstep(0, 0.4, enter.t);
          pl.position.x = enter.fx + (tx - enter.fx) * k;
          pl.position.z = enter.fz + (tz - enter.fz) * k;
          pl.position.y = s.y;
          pl.heading = headingOf(-rx, -rz);
          car.doorGoal = enter.t < 0.42 ? 1 : 0;
          vehicleBridge.charVisible = true;
          vehicleBridge.transition = enter.t / ENTER_TIME;
          simulate(car, { throttle: 0, brake: 0, steer: 0, handbrake: true }, dt, false);
          if (enter.t >= ENTER_TIME) {
            enter = undefined;
            pl.mode = 'driving';
            vehicleBridge.charVisible = true;
            car.doorGoal = 0;
            car.model.setDoor(0);
            audioFx.doorSound();
          }
        } else if (pl.mode === 'driving') {
          if (inp.toggleLights) car.lightsOn = !car.lightsOn;
          const ci: CarInput = { throttle: inp.throttle, brake: inp.brake, steer: inp.steer, handbrake: inp.handbrake };
          simulate(car, ci, dt, true);
          const speed = Math.hypot(s.vx, s.vz);
          // stuck / recovery
          if (Math.abs(inp.throttle - inp.brake) > 0.5 && speed < 0.4) car.stuckT += dt; else car.stuckT = 0;
          if (car.stuckT > 3) {
            car.stuckT = 0;
            const [fx, fz] = fwd(s.heading);
            for (const d of [-2.2, 2.2, -4]) {
              const nx = s.x + fx * d, nz = s.z + fz * d;
              if (car.circ.every((o) => !c.collision.resolveCircle(nx + fx * o, nz + fz * o, car.cr, s.y + 0.3, 1.2).hit)) { s.x = nx; s.z = nz; break; }
            }
            s.vx = s.vz = 0; car.pitch = car.roll = 0; car.slopePitch = car.slopeRoll = 0;
            toast('Car recovered');
          }
          audioFx.update(dt, car.info.vf, inp.throttle, car.info.slip, inp.horn, true);
          if (inp.nextStation) radio.next();
          radio.update(dt, car.info.vf, inp.throttle);
          const kmh = Math.round(speed * 3.6);
          if (kmh !== lastKmh) { lastKmh = kmh; c.ui.set({ speedKmh: kmh }); }
        }
        pl.position.x = s.x; pl.position.y = s.y; pl.position.z = s.z;
        if (pl.mode === 'driving') { pl.heading = s.heading; }
        pl.velocity.x = s.vx; pl.velocity.z = s.vz; pl.velocity.y = 0;
        pl.vehicleId = car.id;
        exitInteractable.position.x = s.x; exitInteractable.position.y = s.y; exitInteractable.position.z = s.z;
        exitInteractable.label = /scooter|bike/.test(car.modelId) ? 'Get off' : 'Get out';
        syncBridge(car);
      } else if (vehicleBridge.car && !exit) vehicleBridge.car = undefined;

      // ---- exit transition (car coasts to a stop under handbrake)
      if (exit) {
        const car = exit.car;
        exit.t += dt;
        const k = smoothstep(0, 0.4, exit.t);
        pl.position.x = exit.fx + (exit.tx - exit.fx) * k;
        pl.position.z = exit.fz + (exit.tz - exit.fz) * k;
        pl.position.y = car.s.y + (exit.ty - car.s.y) * k;
        pl.heading = headingOf(exit.tx - exit.fx || 1e-3, exit.tz - exit.fz || 1e-3);
        car.doorGoal = exit.t < 0.35 ? 1 : 0;
        vehicleBridge.transition = exit.t / EXIT_TIME;
        if (exit.t >= EXIT_TIME) {
          pl.mode = 'foot';
          pl.vehicleId = undefined;
          pl.position.x = exit.tx; pl.position.y = exit.ty; pl.position.z = exit.tz;
          pl.velocity.x = pl.velocity.y = pl.velocity.z = 0;
          pl.heading = car.s.heading;
          vehicleBridge.car = undefined;
          vehicleBridge.charVisible = true;
          active = undefined;
          exit = undefined;
        }
      }

      // ---- every other car: coast to a stop, doors, lamps, parked bookkeeping, obstacles
      obstacles.length = 0;
      const px = pl.position.x, pz = pl.position.z;
      for (const car of cars) {
        if (car.mode === 'coasting') {
          simulate(car, { throttle: 0, brake: 0, steer: 0, handbrake: true }, dt, false);
          if (Math.hypot(car.s.vx, car.s.vz) < 0.05) {
            car.s.vx = car.s.vz = 0;
            if ((!exit || exit.car !== car) && jack?.car !== car) { car.mode = 'parked'; addCollider(car); updateDoorPos(car); if (active === car) active = undefined; }
          } else updateDoorPos(car);
        } else if (car.mode === 'parked' && !car.snapped && Math.hypot(car.s.x - px, car.s.z - pz) < 90) {
          // Colliders / ground providers stream in around the player; settle once they are likely loaded.
          car.snapped = true;
          car.s.y = groundHeight(car.s.x, car.s.z, car.s.y + 0.3, 0.6);
          placeVisual(car); updateDoorPos(car);
        }
        // door animation
        car.door = damp(car.door, car.doorGoal, 9, dt);
        car.model.setDoor(car.door);
        if (car.mode !== 'player') {
          if (car.mode === 'coasting') placeVisual(car);
          updateLamps(car);
        } else {
          placeVisual(car);
          updateLamps(car);
        }
        if (car.mode !== 'player') {
          const [fx, fz] = fwd(car.s.heading);
          car.circ.forEach((off, k) => {
            obstacles.push({ id: `veh_${car.id}_${k}`, x: car.s.x + fx * off, z: car.s.z + fz * off, radius: car.cr, vx: car.s.vx, vz: car.s.vz, kind: 'car', mass: car.p.mass });
          });
        }
      }
      c.collision.setObstacles('vehicles', obstacles);

      // ---- bonnet smoke on badly damaged cars near the player
      for (const car of cars) {
        if (car.dmg < SMOKE_DMG || Math.hypot(car.s.x - px, car.s.z - pz) > 80) continue;
        car.smokeT -= dt;
        if (car.smokeT > 0) continue;
        car.smokeT = 0.16 / clamp((car.dmg - SMOKE_DMG) / 20 + 0.4, 0.4, 1.5);
        const [fx, fz] = fwd(car.s.heading);
        smoke.emit(car.s.x + fx * (car.hl - 0.5), car.s.y + 1.0, car.s.z + fz * (car.hl - 0.5), clamp((car.dmg - SMOKE_DMG) / 30, 0, 1));
      }
      smoke.update(dt);

      // ---- headlight beam rides on the player's car
      if (active && (pl.mode === 'driving' || pl.mode === 'entering_vehicle')) {
        if (headLight.parent !== active.model.group) { active.model.group.add(headLight); active.model.group.add(headLight.target); headLight.position.set(0, 0.8, -1.7); headLight.target.position.set(0, 0.2, -16); }
        const on = active.lightsOn || sharedUniforms.uNight.value > 0.5;
        headLight.intensity = on ? HEAD_INTENSITY : 0;
      } else if (headLight.intensity !== 0) headLight.intensity = 0;
    },

    dispose() {
      audioFx.stop();
      radio.dispose();
      for (const car of cars) { car.model.dispose(); ctx.scene.remove(car.model.group); ctx.collision.remove(car.colliderId); ctx.interactions.unregister(car.interactable.id); }
      ctx.interactions.unregister(exitInteractable.id);
      ctx.interactions.unregister(takeI.id);
      smoke?.dispose();
    },
  };
}
