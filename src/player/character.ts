import * as THREE from 'three';
import { characters, CharacterInstance, PLAYER_CHARACTER } from '../characters';
import { bonesOf, curl } from '../combat/poses';
import { blobShadow } from './geo';
import { clamp, damp } from './math';

// The protagonist: a young Bengaluru local in a hoodie (Rocketbox Male_Adult_17), scaled to ~1.75 m.
// Clips: walk / run / sprint blended by speed, idle, sit_chair (sitting, driving, riding). Procedural layers on top:
// jump (a held sprint stride), arms reaching the wheel / handlebar, a foot down when the bike stops, reaching for a
// door, and the knocked-down tumble (body tipped onto its back, limbs limp).

const SCALE = 0.97;
/** Clip measurements from data/generated/characters/manifest.json (anims.m): standing root height. */
const STAND_HIP = 0.8952 * SCALE;
/** Lowest point of the seated body (buttocks / thighs) above the feet in sit_chair. */
const SIT_SEAT = 0.42 * SCALE;

/**
 * Height of the hip joint above the character root (ground) for each posture, metres. Use these to place the rig on a
 * seat: root.y = seatSurfaceY - POSE_HIP_HEIGHT.drive. Vehicle seat points sit ~0.07 m above the cushion, so the
 * seated values put the body's underside on the cushion.
 */
export const POSE_HIP_HEIGHT = {
  stand: STAND_HIP,
  sit: SIT_SEAT + 0.07,
  drive: SIT_SEAT + 0.07,
  ride: SIT_SEAT + 0.06,
  tumble: 0.2,
} as const;

/** Right wrist on the handlebar grip from the seat point (vehicle-local; the left hand mirrored), per vehicle type with
 * a handlebar: measured on the Pulsar, Jupiter and auto models, the wrist a few cm behind the grip's middle. */
export const GRIP: Record<string, readonly [number, number, number]> = { bike: [0.33, 0.11, -0.45], scooter: [0.33, 0.21, -0.46], auto: [0.3, 0.42, -0.33] };
/** Hands on a car / bus steering wheel, from the seat point. */
const WHEEL = [0.17, 0.37, -0.43] as const;

export interface PoseParams {
  /** Actual horizontal speed, m/s. */
  speed: number;
  /** True while airborne. */
  air: boolean;
  /** Vertical speed (for jump vs fall arms). */
  vy: number;
  /** 0..1 target sit amount. */
  sit: number;
  /** Forward acceleration, m/s^2 (lean). */
  accel: number;
  /** 0..1 seated driving a car, auto-rickshaw or bus: both hands on the wheel, feet on pedals. */
  drive?: number;
  /** 0..1 riding a scooter or bike astride, hands on the handlebar. */
  ride?: number;
  /** With drive / ride: where the hands hold the handlebar (GRIP of the vehicle type; default a steering wheel, or the
   * bike's grips when riding). */
  grip?: readonly [number, number, number];
  /** 0..1 (with ride) one foot planted on the ground because the bike is stopped. */
  footDown?: number;
  /** 0..1 knocked down: lies on the back, limbs flung out. */
  tumble?: number;
  /** 0..1 reaching forward with the right arm to grab and pull someone out of a vehicle. */
  reach?: number;
  /** Seated on a chair / stool (sit > 0.5): seat surface height above the floor, metres (default 0.45, a chair). */
  seatHeight?: number;
  /** Walking surface at a world (x, z) near height y: plants each foot on stairs and kerbs. Omit on flat ground. */
  groundAt?: (x: number, z: number, y: number) => number;
}

export class CharacterRig {
  readonly root = new THREE.Group();
  readonly shadow = blobShadow(0.9, 0.9);
  /** The animated character (undefined only if the character assets failed to load). */
  readonly person: CharacterInstance | undefined;
  private holder = new THREE.Group();
  private t = 0;
  private seated = false;
  private airAmt = 0;
  private lean = 0;
  private driveAmt = 0;
  private rideAmt = 0;
  private footAmt = 0;
  private tumbleAmt = 0;
  private reachAmt = 0;
  private handL = new THREE.Vector3();
  private handR = new THREE.Vector3();
  private foot = new THREE.Vector3();

  /** Loads the character assets (call once before constructing). */
  static preload(): Promise<void> { return characters.load(); }

  /** `who`: a Rocketbox character name (default the protagonist). */
  constructor(who = PLAYER_CHARACTER) {
    this.root.add(this.holder);
    this.person = characters.spawn(who);
    if (this.person) {
      this.person.setScale(SCALE);
      this.person.play('move', { fade: 0 });
      this.holder.add(this.person.root);
    } else console.error('[player] character assets not loaded');
    this.root.add(this.shadow);
  }

  setVisible(v: boolean) { this.root.visible = v; }

  update(dt: number, p: PoseParams) {
    this.t += dt;
    this.airAmt = damp(this.airAmt, p.air ? 1 : 0, p.air ? 18 : 14, dt);
    this.lean = damp(this.lean, clamp(p.accel * 0.006, -0.1, 0.1), 8, dt);
    this.driveAmt = damp(this.driveAmt, p.drive ?? 0, 10, dt);
    this.rideAmt = damp(this.rideAmt, p.ride ?? 0, 10, dt);
    this.footAmt = damp(this.footAmt, p.footDown ?? 0, 10, dt);
    this.tumbleAmt = damp(this.tumbleAmt, p.tumble ?? 0, 7, dt);
    this.reachAmt = damp(this.reachAmt, p.reach ?? 0, 12, dt);
    const a = this.airAmt;
    const sh = 1 - 0.3 * a;
    this.shadow.scale.set(sh, 1, sh);
    this.shadow.position.y = 0.03;
    const c = this.person;
    if (!c) return;

    const tm = this.tumbleAmt, d = this.driveAmt, r = this.rideAmt, rc = this.reachAmt;
    // seated on a chair / stool (interiors): the player's position is the seat surface, and it jumps there (and back to
    // the floor on standing up) in one frame, so the pose switches in the same frame: no standing body above the seat.
    const seated = p.sit > 0.5 && (p.drive ?? 0) <= 0.5 && (p.ride ?? 0) <= 0.5 && (p.tumble ?? 0) <= 0.5;
    const flip = seated !== this.seated;
    this.seated = seated;
    if ((p.tumble ?? 0) > 0.5) c.play('idle', { fade: 0.2 });
    else if (seated) c.play('sit_chair', { fade: flip ? 0 : 0.25, at: 0 });
    else if ((p.drive ?? 0) > 0.5 || (p.ride ?? 0) > 0.5) c.play('sit_chair', { fade: 0.25, at: 0 });
    else if (p.air) { c.play('jump', { fade: 0.12 }); c.setJumpFrame(p.vy > 0 ? 0.12 : 0.3); }
    else c.play('move', { fade: flip ? 0 : p.speed > 0.5 ? 0.15 : 0.25 });
    c.setSpeed(p.speed);
    const seatH = p.seatHeight ?? 0.45;
    this.holder.position.y = seated ? -seatH : 0; // character root on the floor under the seat
    c.setSeat(seated ? seatH : null);
    c.pose.ground = !seated && !p.air && d < 0.01 && r < 0.01 && tm < 0.01 ? p.groundAt ?? null : null;

    const pose = c.pose;
    pose.tilt = tm;
    pose.limp = tm;
    pose.lean = this.lean * (1 - Math.max(d, r, tm)) + 0.06 * d + (0.32 + clamp(p.speed * 0.012, 0, 0.12)) * r + 0.3 * rc;
    // hands: wheel (drive), handlebar (ride), door handle (reach), all in root-local metres
    pose.handL = pose.handR = null;
    pose.handW = Math.max(d, r, rc) * (1 - tm);
    if (d > 0.01 || r > 0.01) {
      const wob = Math.sin(this.t * 0.9) * 0.01, riding = r > d;
      // the root sits the pose's hip height below the seat point
      const g = p.grip ?? (riding ? GRIP.bike : WHEEL), up = POSE_HIP_HEIGHT[riding ? 'ride' : 'drive'] + g[1];
      pose.handL = this.handL.set(-g[0], up + wob, g[2]);
      pose.handR = this.handR.set(g[0], up - wob, g[2]);
    }
    if (rc > 0.01) {
      const tug = Math.sin(this.t * 7) * 0.06;
      pose.handR = this.handR.set(0.18, 1.25, -0.72 - tug);
    }
    // stopped bike: left foot planted on the ground beside it (the root sits at the seat, the ground is at -root.y)
    pose.footW = r * this.footAmt * (1 - tm);
    pose.footL = pose.footW > 0 ? this.foot.set(-0.34, -this.root.position.y + 0.09, -0.12) : null;
    c.update(dt);
    // fingers closed round the handlebar / wheel
    const grip = Math.max(d, r) * (1 - tm);
    if (grip > 0.01) { const bn = bonesOf(c); curl(bn, 'L', grip); curl(bn, 'R', grip); }
  }

  dispose() {
    this.person?.dispose();
    (this.shadow.material as THREE.Material).dispose();
    this.shadow.geometry.dispose();
  }
}
