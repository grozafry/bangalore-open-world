import * as THREE from 'three';
import type { GameContext } from '../core/context';
import { impactFx } from '../core/impact';
import { vehicleBridge } from '../vehicles/bridge';
import { angleDiff, clamp, cameraRelativeYawToward, damp, dampAngle, headingOf, lerp } from './math';

type Cat = 'foot' | 'seated' | 'vehicle';

const SENS = 0.0028;
const FOOT_DIST = 4.5;
const INTERIOR_DIST = 3.0;
const SEAT_DIST = 3.0;
const BLEND_TIME = 0.5;
const DEFAULT_PITCH_FOOT = 0.2;
const DEFAULT_PITCH_CAR = 0.24;

const _v = new THREE.Vector3();

/** Owns ctx.camera in every mode: on foot, seated, driving, and the blends between them. */
export class CameraRig {
  yaw = 0;
  pitch = DEFAULT_PITCH_FOOT;
  /** Distance from the focus point to the camera after collision (hide the character when tiny). */
  distance = FOOT_DIST;
  private goalDist = FOOT_DIST;
  private fov = 60;
  private focus = new THREE.Vector3();
  private focusInit = false;
  private sinceOrbit = 99;
  private cat: Cat = 'foot';
  private blend = 1;
  private fromPos = new THREE.Vector3();
  private fromTarget = new THREE.Vector3();
  private fromFov = 60;
  private curPos = new THREE.Vector3();
  private curTarget = new THREE.Vector3();
  private seeded = false;
  private smoothPitch = DEFAULT_PITCH_FOOT;
  /** 0..1 over-the-shoulder aiming on foot (set by the combat controller): closer, narrower, offset to the right. */
  aim = 0;
  /** 0..1 gun drawn (set by the combat controller): the camera sits over the right shoulder so the aim point clears the body. */
  gunOut = 0;

  /** Snap behind a heading (spawn / teleport). */
  snapTo(heading: number) { this.yaw = heading; this.pitch = this.smoothPitch = DEFAULT_PITCH_FOOT; this.focusInit = false; this.sinceOrbit = 99; }

  update(dt: number, ctx: GameContext, moveSpeed: number, moveHeading: number) {
    const inp = ctx.input;
    const p = ctx.player;
    const car = vehicleBridge.car;
    const cat: Cat = (p.mode === 'driving' || p.mode === 'entering_vehicle') && car ? 'vehicle' : p.mode === 'seated' ? 'seated' : 'foot';
    if (!this.seeded) { this.yaw = p.heading; this.seeded = true; }
    if (cat !== this.cat) {
      this.cat = cat;
      this.blend = 0;
      this.fromPos.copy(this.curPos);
      this.fromTarget.copy(this.curTarget);
      this.fromFov = this.fov;
      this.sinceOrbit = 99; // let the chase/foot camera align straight away
      if (cat === 'vehicle') this.pitch = DEFAULT_PITCH_CAR;
      else if (cat === 'foot') this.pitch = clamp(this.pitch, -0.2, 0.9);
    }

    // ---- orbit input
    const lx = inp.look.x, ly = inp.look.y;
    const orbiting = lx !== 0 || ly !== 0;
    if (orbiting) {
      this.yaw -= lx * SENS * (1 - 0.35 * this.aim);
      this.pitch = clamp(this.pitch + ly * SENS * (1 - 0.35 * this.aim), cat === 'vehicle' ? -0.1 : -0.3 - 0.45 * this.aim, cat === 'vehicle' ? 0.9 : 1.25);
      this.sinceOrbit = 0;
    } else this.sinceOrbit += dt;

    // ---- per-category focus / distance / fov / auto-align
    let focusTarget: THREE.Vector3;
    let fovGoal = 60;
    let alignYaw: number | undefined;
    let alignRate = 0;
    if (cat === 'vehicle' && car) {
      focusTarget = _v.set(car.x, car.y + 1.25, car.z);
      const sp = Math.max(0, car.speed);
      this.goalDist = 6.2 + clamp(sp * 0.11, 0, 3) + Math.max(0, car.halfLength - 1.9) * 1.1;
      fovGoal = 60 + 14 * clamp(sp / 25, 0, 1);
      const velH = sp > 1 ? headingOf(car.vx, car.vz) : car.heading;
      // Reversing keeps the camera behind the car instead of swinging round.
      const travel = car.vf < -0.5 || sp < 3 ? car.heading : car.heading + 0.55 * angleDiff(car.heading, velH);
      if (inp.lookBack) {
        alignYaw = travel + Math.PI; alignRate = 9; this.sinceOrbit = 99;
      } else if (this.sinceOrbit > 2) {
        alignYaw = travel - car.steer * 0.14 * clamp(sp / 8, 0, 1);
        alignRate = sp > 2 ? 2.6 : 0.9;
      }
      if (inp.cameraReset) { this.yaw = car.heading; this.pitch = DEFAULT_PITCH_CAR; this.sinceOrbit = 99; }
    } else if (cat === 'seated') {
      focusTarget = _v.set(p.position.x, p.position.y + 1.15, p.position.z);
      this.goalDist = SEAT_DIST;
      fovGoal = 56;
      if (inp.cameraReset) { this.yaw = p.heading; this.pitch = DEFAULT_PITCH_FOOT; this.sinceOrbit = 99; }
    } else {
      const la = clamp(moveSpeed * 0.1, 0, 0.7);
      focusTarget = _v.set(p.position.x - Math.sin(moveHeading) * la, p.position.y + 1.5, p.position.z - Math.cos(moveHeading) * la);
      this.goalDist = p.venueId ? INTERIOR_DIST : FOOT_DIST;
      fovGoal = p.venueId ? 56 : 60;
      const side = Math.max(this.aim, this.gunOut);
      if (side > 0) {
        // over the right shoulder: focus moves right of the body (clear of the gun arm) and a little up, camera comes in when aiming
        const a = this.aim, rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
        focusTarget.set(p.position.x + rx * 0.78 * side, p.position.y + 1.5 + 0.1 * side, p.position.z + rz * 0.78 * side);
        this.goalDist = lerp(this.goalDist, 1.75, a);
        fovGoal = lerp(fovGoal, 47, a);
        if (a > 0) this.sinceOrbit = Math.min(this.sinceOrbit, 0);
      }
      if (inp.cameraReset) { this.yaw = p.heading; this.pitch = DEFAULT_PITCH_FOOT; this.sinceOrbit = 99; }
      else if (moveSpeed > 1.2 && this.sinceOrbit > 1.5) {
        const w = cameraRelativeYawToward(this.yaw, moveHeading);
        alignYaw = this.yaw + w.diff;
        alignRate = w.weight * 1.4;
      }
    }
    if (alignYaw !== undefined && alignRate > 0) this.yaw = dampAngle(this.yaw, alignYaw, alignRate, dt);
    // Pitch eases back to the default when idle in the chase cam
    if (cat === 'vehicle' && this.sinceOrbit > 2.5) this.pitch = damp(this.pitch, DEFAULT_PITCH_CAR, 1.2, dt);
    this.smoothPitch = damp(this.smoothPitch, this.pitch, 30, dt);

    if (!this.focusInit || this.focus.distanceToSquared(focusTarget) > 36) { this.focus.copy(focusTarget); this.focusInit = true; }
    else {
      const rxz = cat === 'vehicle' ? 11 : 15;
      this.focus.x = damp(this.focus.x, focusTarget.x, rxz, dt);
      this.focus.z = damp(this.focus.z, focusTarget.z, rxz, dt);
      this.focus.y = damp(this.focus.y, focusTarget.y, 7, dt);
    }
    this.fov = damp(this.fov, fovGoal, this.aim > 0 ? 9 : 3.5, dt);

    // ---- desired position from the orbit
    const cp = Math.cos(this.smoothPitch), sp2 = Math.sin(this.smoothPitch);
    const dx = Math.sin(this.yaw) * cp, dy = sp2, dz = Math.cos(this.yaw) * cp;
    const f = this.focus;
    const want = this.goalDist;
    // Collision: three rays (centre + 0.3 m either side) from the head to the ideal position.
    const rx = Math.cos(this.yaw) * 0.3, rz = -Math.sin(this.yaw) * 0.3;
    let frac = 1;
    const col = ctx.collision;
    const ex = f.x + dx * want, ey = f.y + dy * want, ez = f.z + dz * want;
    frac = Math.min(frac, col.raycast(f.x, f.y, f.z, ex, ey, ez));
    frac = Math.min(frac, col.raycast(f.x + rx, f.y, f.z + rz, ex + rx, ey, ez + rz));
    frac = Math.min(frac, col.raycast(f.x - rx, f.y, f.z - rz, ex - rx, ey, ez - rz));
    const allowed = clamp(want * frac - 0.3, 0.45, want);
    this.distance = allowed < this.distance ? damp(this.distance, allowed, 40, dt) : damp(this.distance, allowed, 2.5, dt);
    if (this.distance > allowed) this.distance = allowed;

    let px = f.x + dx * this.distance, py = f.y + dy * this.distance, pz = f.z + dz * this.distance;
    // Never under the ground / flyover deck, never above the current floor's ceiling.
    const ground = col.groundAt(px, pz, f.y, 1.0);
    if (p.venueId) {
      const floorY = p.position.y;
      py = clamp(py, floorY + 0.35, floorY + 2.7);
    } else {
      py = Math.max(py, ground + 0.4);
      py = Math.min(py, f.y + 3.4);
    }

    // ---- target to look at: slightly above the focus
    const tx = f.x, ty = f.y + (cat === 'vehicle' ? 0.15 : 0.0), tz = f.z;

    let fovOut = this.fov;
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt / BLEND_TIME);
      const k = this.blend * this.blend * (3 - 2 * this.blend);
      px = lerp(this.fromPos.x, px, k); py = lerp(this.fromPos.y, py, k); pz = lerp(this.fromPos.z, pz, k);
      const tx2 = lerp(this.fromTarget.x, tx, k), ty2 = lerp(this.fromTarget.y, ty, k), tz2 = lerp(this.fromTarget.z, tz, k);
      this.curTarget.set(tx2, ty2, tz2);
      fovOut = lerp(this.fromFov, this.fov, k);
    } else this.curTarget.set(tx, ty, tz);
    this.curPos.set(px, py, pz);

    const cam = ctx.camera;
    cam.position.copy(this.curPos);
    if (impactFx.shake > 0.003) {
      const k = impactFx.shake * 0.5;
      cam.position.x += (Math.random() - 0.5) * k; cam.position.y += (Math.random() - 0.5) * k; cam.position.z += (Math.random() - 0.5) * k;
      impactFx.shake *= Math.exp(-5 * dt);
    } else impactFx.shake = 0;
    cam.lookAt(this.curTarget);
    if (Math.abs(cam.fov - fovOut) > 0.02) { cam.fov = fovOut; cam.updateProjectionMatrix(); }
  }
}
