// Procedural combat animation on the Rocketbox (Bip01) skeleton, applied after the animation mixer each frame (a layer
// on top of whatever clip plays): fists and guard, jab / cross / hook with shoulder and torso twist, holding and aiming
// the SMG (two-hand IK onto the gun, chest follows the aim pitch, recoil), the reload, a hit flinch, and a dead head.
//
// Hand frames (Bip01, from the avatar files): +X runs from the wrist to the fingers, +Y is the palm normal, +Z = X x Y
// (thumb side on the right hand). Fingers curl about their own +Z toward the palm.
import * as THREE from 'three';
import type { CharacterInstance } from '../characters';
import { twoBoneIK } from '../characters/ik';
import { GUN, type GunModel } from './gun';

const NAMES = ['Pelvis', 'Spine1', 'Spine2', 'Neck', 'Head', 'L_UpperArm', 'L_Forearm', 'L_Hand', 'R_UpperArm', 'R_Forearm', 'R_Hand'] as const;
type BoneName = (typeof NAMES)[number];
export interface Bones { b: Record<BoneName, THREE.Object3D>; fingersL: THREE.Object3D[][]; fingersR: THREE.Object3D[][] }

const cache = new WeakMap<CharacterInstance, Bones>();
export function bonesOf(inst: CharacterInstance): Bones {
  let r = cache.get(inst);
  if (r) return r;
  const b = {} as Record<BoneName, THREE.Object3D>;
  for (const n of NAMES) b[n] = inst.bone(n)!;
  const fing = (s: 'L' | 'R') => [0, 1, 2, 3, 4].map((f) => ['', '1', '2'].map((j) => inst.bone(`${s}_Finger${f}${j}`)).filter((x): x is THREE.Object3D => !!x));
  r = { b, fingersL: fing('L'), fingersR: fing('R') };
  cache.set(inst, r);
  return r;
}

const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _pq = new THREE.Quaternion(), _bq = new THREE.Quaternion(), _id = new THREE.Quaternion();
const _m = new THREE.Matrix4(), _x = new THREE.Vector3(), _y = new THREE.Vector3(), _zz = new THREE.Vector3();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _t = new THREE.Vector3(), _pole = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0), _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _axZ = new THREE.Vector3(0, 0, 1);
const _gq = new THREE.Quaternion(), _hq = new THREE.Quaternion(), _gp = new THREE.Vector3(), _hp = new THREE.Vector3(), _d = new THREE.Vector3();
const _inv = new THREE.Matrix4();

/** Rotates a bone by world rotation q (weight w), keeping its parent. */
function rotWorld(bone: THREE.Object3D, q: THREE.Quaternion, w = 1) {
  if (w < 1) q = _q2.slerpQuaternions(_id, q, w);
  bone.getWorldQuaternion(_bq);
  bone.parent!.getWorldQuaternion(_pq);
  bone.quaternion.copy(_pq.invert().multiply(_q.copy(q).multiply(_bq)));
  bone.updateMatrixWorld(true);
}
const _tq = new THREE.Quaternion();
function turnQ(bone: THREE.Object3D, axis: THREE.Vector3, angle: number) {
  if (Math.abs(angle) < 1e-5) return;
  _tq.setFromAxisAngle(axis, angle);
  rotWorld(bone, _tq);
}

/** Sets a bone's world orientation from its wanted +X and +Y directions (world), blended by w. */
function orient(bone: THREE.Object3D, xDir: THREE.Vector3, yDir: THREE.Vector3, w: number) {
  if (w <= 0) return;
  _x.copy(xDir).normalize();
  _zz.crossVectors(_x, yDir).normalize();
  _y.crossVectors(_zz, _x);
  _m.makeBasis(_x, _y, _zz);
  _hq.setFromRotationMatrix(_m);
  orientQ(bone, _hq, w);
}
function orientQ(bone: THREE.Object3D, worldQ: THREE.Quaternion, w: number) {
  bone.parent!.getWorldQuaternion(_pq);
  _q.copy(_pq).invert().multiply(worldQ);
  if (w >= 1) bone.quaternion.copy(_q); else bone.quaternion.slerp(_q, w);
  bone.updateMatrixWorld(true);
}

const FIST = [1.25, 1.5, 1.05];
/** Curls the fingers of one hand toward the palm (0 = clip pose, 1 = a closed fist); index finger separately (trigger). */
export function curl(bn: Bones, side: 'L' | 'R', amount: number, index = amount) {
  if (amount <= 0 && index <= 0) return;
  const fingers = side === 'L' ? bn.fingersL : bn.fingersR;
  for (let f = 1; f < 5; f++) {
    const a = f === 1 ? index : amount;
    fingers[f].forEach((j, k) => { _tq.setFromAxisAngle(_axZ, FIST[k] * a * 0.85); j.quaternion.multiply(_tq); });
  }
  fingers[0].forEach((j, k) => { _tq.setFromAxisAngle(_axZ, (k ? 0.45 : 0.15) * amount); j.quaternion.multiply(_tq); });
  const hand = side === 'L' ? bn.b.L_Hand : bn.b.R_Hand;
  hand.updateMatrixWorld(true);
}

function localToWorld(inst: CharacterInstance, x: number, y: number, z: number, out: THREE.Vector3) {
  return inst.root.localToWorld(out.set(x, y, z));
}
function rootDir(inst: CharacterInstance, x: number, y: number, z: number, out: THREE.Vector3) {
  return out.set(x, y, z).transformDirection(inst.root.matrixWorld);
}

// ---------------------------------------------------------------- fists

/** Wrist positions (root-local metres for a 1.75 m person; -Z forward, +X right). */
const GUARD_L = [-0.13, 1.4, -0.3], GUARD_R = [0.15, 1.36, -0.24];
const JAB_L = [-0.05, 1.43, -0.64], CROSS_R = [0.03, 1.43, -0.64];
const HOOK = [[-0.44, 1.36, -0.26], [-0.3, 1.44, -0.56], [0.06, 1.41, -0.5]];
/** Punch kinds: 0 jab (left), 1 cross (right), 2 hook (left). */
export const PUNCH_TIME = [0.34, 0.36, 0.46];
/** Fraction of the punch when the fist lands. */
export const PUNCH_HIT = 0.42;

const ss = (e: number) => e * e * (3 - 2 * e);
const out3 = (e: number) => 1 - (1 - e) ** 3;

/**
 * Guard and punch: guard 0..1 raises both fists; kind / phase (0..1) throws a punch (phase < 0 = none).
 * Rotates the spine to drive the shoulder through, IKs the arms, closes the fists.
 */
export function fistPose(inst: CharacterInstance, guard: number, kind: number, phase: number) {
  if (guard <= 0.001 && phase < 0) return;
  const bn = bonesOf(inst), b = bn.b;
  inst.root.updateWorldMatrix(true, true);
  const k = inst.height / 1.75;
  let twist = 0, ext = 0; // ext: 0 guard .. 1 full extension
  if (phase >= 0) {
    if (phase < 0.22) { ext = -0.12 * ss(phase / 0.22); twist = -0.18 * ss(phase / 0.22); }
    else if (phase < 0.5) { const e = out3((phase - 0.22) / 0.28); ext = -0.12 + 1.12 * e; twist = -0.18 + (kind === 2 ? 1.0 : 0.75) * e; }
    else if (phase < 0.6) { ext = 1; twist = kind === 2 ? 0.82 : 0.57; }
    else { const e = ss((phase - 0.6) / 0.4); ext = 1 - e; twist = (kind === 2 ? 0.82 : 0.57) * (1 - e); }
  }
  const side = kind === 1 ? 1 : -1;
  // torso: twist the punching shoulder forward, lean into it, keep the head on the target
  if (twist) {
    rootDir(inst, 0, 1, 0, _a);
    turnQ(b.Spine1, _a, side * twist * 0.4);
    turnQ(b.Spine2, _a, side * twist * 0.5);
    turnQ(b.Head, _a, -side * twist * 0.7);
    rootDir(inst, 1, 0, 0, _b);
    turnQ(b.Spine2, _b, -Math.max(0, ext) * 0.12);
  }
  const g = Math.max(guard, phase >= 0 ? 1 : 0);
  for (const s of ['L', 'R'] as const) {
    const punching = phase >= 0 && ((s === 'L') === (side < 0));
    const gp = s === 'L' ? GUARD_L : GUARD_R;
    let tx = gp[0], ty = gp[1], tz = gp[2];
    const wob = Math.sin(performance.now() / 600 + (s === 'L' ? 0 : 1.7)) * 0.012;
    ty += wob;
    if (punching) {
      if (kind === 2) {
        const e = Math.max(0, ext), u = 1 - e;
        const P = ext < 0 ? HOOK[0] : null;
        if (P) { tx = gp[0] + (P[0] - gp[0]) * -ext * 8; ty = gp[1]; tz = gp[2] + (P[2] - gp[2]) * -ext * 8; }
        else {
          // quadratic curve guard-side start -> mid -> end
          const s0 = HOOK[0], s1 = HOOK[1], s2 = HOOK[2];
          tx = u * u * s0[0] + 2 * u * e * s1[0] + e * e * s2[0];
          ty = u * u * s0[1] + 2 * u * e * s1[1] + e * e * s2[1];
          tz = u * u * s0[2] + 2 * u * e * s1[2] + e * e * s2[2];
          if (phase > 0.6) { const r = ss((phase - 0.6) / 0.4); tx = s2[0] + (gp[0] - s2[0]) * r; ty = s2[1] + (gp[1] - s2[1]) * r; tz = s2[2] + (gp[2] - s2[2]) * r; }
        }
      } else {
        const S = s === 'L' ? JAB_L : CROSS_R;
        tx = gp[0] + (S[0] - gp[0]) * ext; ty = gp[1] + (S[1] - gp[1]) * ext; tz = gp[2] + (S[2] - gp[2]) * ext;
      }
    }
    localToWorld(inst, tx * k, ty * k, tz * k, _t);
    const up = s === 'L' ? b.L_UpperArm : b.R_UpperArm, lo = s === 'L' ? b.L_Forearm : b.R_Forearm, hd = s === 'L' ? b.L_Hand : b.R_Hand;
    const sx = s === 'L' ? -1 : 1;
    const hookArm = punching && kind === 2;
    rootDir(inst, sx * (hookArm ? 0.9 : 0.7), hookArm ? 0.5 : -0.9, 0.25, _pole);
    twoBoneIK(up, lo, hd, _t, _pole, g);
    // fist orientation: knuckles up in guard, palm down when extended
    const e = punching ? Math.max(0, ext) : 0;
    rootDir(inst, 0, 0.75 * (1 - e), -0.66 - 0.34 * e, _a); // fingers direction
    if (hookArm) rootDir(inst, 0.55 * e, 0.75 * (1 - e), -0.66 - 0.2 * e, _a);
    rootDir(inst, -sx * (1 - e), -e, 0, _b); // palm: inward in guard, down when extended
    orient(hd, _a, _b, g * 0.9);
    curl(bn, s, g);
  }
}

// ---------------------------------------------------------------- the gun

/** Palm point in hand space (metres, before the character's scale), where the grip sits. */
const PALM_R = new THREE.Vector3(0.068, 0.03, -0.012);
const PALM_L = new THREE.Vector3(0.062, 0.03, 0);
/** Gun axes in the right hand's frame: gun +X = -hand Y, gun +Y = hand Z, gun +Z = -hand X. */
const HAND_TO_GUN = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(-1, 0, 0)));
const GUN_TO_HAND = HAND_TO_GUN.clone().invert();

export interface GunPoseInput {
  /** World aim direction (unit). */
  aim: THREE.Vector3;
  /** 0 = low ready (muzzle down in front), 1 = shouldered on the aim. */
  aimW: number;
  /** 0..1 recoil kick (decays in the caller). */
  recoil: number;
  /** Seconds into a reload, or -1. */
  reloadT: number;
  /** 0..1 how much the pose is on (blend in when drawing the gun). */
  w: number;
}

const _gPos = new THREE.Vector3(), _gDir = new THREE.Vector3(), _gR = new THREE.Vector3(), _gU = new THREE.Vector3();
const _lt = new THREE.Vector3(), _lx = new THREE.Vector3(), _ly = new THREE.Vector3(), _hip = new THREE.Vector3();

/**
 * Two-handed SMG pose. Places gun.root (in world space, parent must be the scene) in the right hand and moves the
 * magazine / cocking knob during a reload. Returns the left palm world point (for a held magazine) in `palmL`.
 */
export function gunPose(inst: CharacterInstance, gun: GunModel, o: GunPoseInput, palmL: THREE.Vector3) {
  const bn = bonesOf(inst), b = bn.b;
  inst.root.updateWorldMatrix(true, true);
  const k = inst.scale;
  const w = o.w;
  rootDir(inst, 0, 0, -1, _fwd);
  rootDir(inst, 1, 0, 0, _right);
  const pitch = Math.asin(Math.max(-1, Math.min(1, o.aim.y)));
  const aw = o.aimW;
  // chest follows the aim: yaw difference into the spine, pitch split between the two spine bones
  const yawDiff = Math.atan2(-(o.aim.x * _right.x + o.aim.z * _right.z), o.aim.x * _fwd.x + o.aim.z * _fwd.z) * aw * w;
  if (Math.abs(yawDiff) > 1e-3) { turnQ(b.Spine1, _up, yawDiff * 0.45); turnQ(b.Spine2, _up, yawDiff * 0.45); }
  rootDir(inst, 1, 0, 0, _right);
  turnQ(b.Spine1, _right, pitch * 0.28 * aw * w);
  turnQ(b.Spine2, _right, pitch * 0.32 * aw * w);
  turnQ(b.Head, _right, pitch * 0.25 * aw * w);
  // head leans to the sights a little
  rootDir(inst, 0, 0, -1, _a);
  turnQ(b.Head, _a, -0.12 * aw * w);

  // wanted gun pose: grip point and direction
  b.R_UpperArm.getWorldPosition(_a); // right shoulder
  rootDir(inst, 0, 0, -1, _fwd);
  // shouldered: in front of the right side of the chest, on the aim line
  _gDir.copy(o.aim);
  _gR.crossVectors(_gDir, _up).normalize();
  const sx = _a.x, sy = _a.y, sz = _a.z;
  const ax = sx + _gDir.x * 0.34 * k - _gR.x * 0.07 * k, ay = sy + _gDir.y * 0.34 * k - 0.06 * k, az = sz + _gDir.z * 0.34 * k - _gR.z * 0.07 * k;
  // low ready: muzzle down and forward at the waist
  _b.copy(_fwd).multiplyScalar(0.72).addScaledVector(_up, -0.7).normalize();
  rootDir(inst, -1, 0, 0, _c);
  const lx = sx + _fwd.x * 0.24 * k + _c.x * 0.07 * k, ly = sy - 0.27 * k, lz = sz + _fwd.z * 0.24 * k + _c.z * 0.07 * k;
  _gPos.set(lx + (ax - lx) * aw, ly + (ay - ly) * aw, lz + (az - lz) * aw);
  _gDir.lerpVectors(_b, o.aim, aw).normalize();
  // reload: gun brought in and canted so the magazine well faces the support hand
  let roll = 0;
  const rl = o.reloadT;
  if (rl >= 0) {
    const e = ss(Math.min(1, rl / 0.25)) * (1 - ss(Math.max(0, (rl - 1.6) / 0.3)));
    _gPos.addScaledVector(_up, 0.08 * e * k).addScaledVector(_fwd, -0.06 * e * k).addScaledVector(_c, 0.04 * e * k);
    _gDir.addScaledVector(_up, 0.35 * e).normalize();
    roll = -0.55 * e;
  }
  // recoil: back and muzzle up
  _gPos.addScaledVector(_gDir, -0.035 * o.recoil * k);
  _gDir.addScaledVector(_up, 0.09 * o.recoil).normalize();
  _gR.crossVectors(_gDir, _up).normalize();
  _gU.crossVectors(_gR, _gDir).normalize();
  if (roll) { _gR.applyAxisAngle(_gDir, roll); _gU.applyAxisAngle(_gDir, roll); }
  _m.makeBasis(_gR, _gU, _d.copy(_gDir).negate());
  _gq.setFromRotationMatrix(_m);

  // right hand: orientation from the gun, wrist placed so the palm closes on the grip
  _hq.copy(_gq).multiply(GUN_TO_HAND);
  _t.copy(_gPos); // grip point, world
  _hp.copy(PALM_R).multiplyScalar(k).applyQuaternion(_hq);
  _t.sub(_hp);
  rootDir(inst, 0.55, -1, 0.35, _pole);
  twoBoneIK(b.R_UpperArm, b.R_Forearm, b.R_Hand, _t, _pole, w);
  orientQ(b.R_Hand, _hq, w);
  curl(bn, 'R', 0.85 * w, 0.45 * w);

  // the gun follows the actual hand (so it stays in the hand while blending)
  b.R_Hand.getWorldPosition(_hp);
  b.R_Hand.getWorldQuaternion(_hq);
  _gq.copy(_hq).multiply(HAND_TO_GUN);
  _gp.copy(PALM_R).multiplyScalar(k).applyQuaternion(_hq).add(_hp); // palm point = grip point
  _d.copy(GUN.grip).applyQuaternion(_gq);
  gun.root.position.copy(_gp).sub(_d);
  gun.root.quaternion.copy(_gq);
  gun.root.updateMatrixWorld(true);
  const G = gun.root.matrixWorld;

  // left hand: on the handguard, or the reload sequence
  _lx.set(1, 0, -0.5).applyQuaternion(_gq).normalize(); // fingers toward the right, a little forward
  _ly.set(0, 1, 0).applyQuaternion(_gq); // palm up under the gun
  let target: THREE.Vector3 = _lt.copy(GUN.support).applyMatrix4(G);
  gun.knob.position.z = 0.03;
  let magMode: 'rest' | 'out' | 'hand' | 'in' = 'rest';
  let magDrop = 0;
  if (rl >= 0) {
    const mb = _a.copy(GUN.magBase).applyMatrix4(G);
    _hip.set(-0.21 * k, 0.98 * k, 0.04 * k);
    inst.root.localToWorld(_hip);
    const toward = (p: THREE.Vector3, q: THREE.Vector3, e: number) => target.lerpVectors(p, q, ss(Math.max(0, Math.min(1, e))));
    const sup = _b.copy(GUN.support).applyMatrix4(G);
    const below = _c.copy(GUN.magBase).add(_d.set(0, -0.13, 0.016)).applyMatrix4(G);
    if (rl < 0.25) toward(sup, mb, rl / 0.25);
    else if (rl < 0.45) { magDrop = ss((rl - 0.25) / 0.2); magMode = 'out'; target.lerpVectors(mb, below, magDrop); }
    else if (rl < 0.8) { magMode = rl > 0.6 ? 'hand' : 'out'; magDrop = 1; toward(below, _hip, (rl - 0.45) / 0.15); if (rl > 0.6) toward(_hip, below, (rl - 0.6) / 0.2); }
    else if (rl < 1.15) { magMode = 'in'; magDrop = 1 - ss((rl - 0.8) / 0.35); target.lerpVectors(below, mb, 1 - magDrop); }
    else if (rl < 1.5) {
      const kn = _c.copy(GUN.knob).add(_d.set(-0.03, 0.01, 0)).applyMatrix4(G);
      toward(mb, kn, (rl - 1.15) / 0.18);
      if (rl > 1.33) gun.knob.position.z = 0.03 + 0.05 * Math.sin(Math.PI * Math.min(1, (rl - 1.33) / 0.14));
      _ly.set(0, -1, 0).applyQuaternion(_gq);
      _lx.set(0.3, 0, 1).applyQuaternion(_gq).normalize();
    } else {
      const kn = _c.copy(GUN.knob).add(_d.set(-0.03, 0.01, 0.05)).applyMatrix4(G);
      toward(kn, sup, (rl - 1.5) / 0.3);
    }
  }
  _t.copy(target).sub(_hp.copy(PALM_L).multiplyScalar(k).applyQuaternion(_q2.setFromRotationMatrix(_m.makeBasis(_lx, _ly, _zz.crossVectors(_lx, _ly).normalize()))));
  rootDir(inst, -0.6, -1, 0.2, _pole);
  twoBoneIK(b.L_UpperArm, b.L_Forearm, b.L_Hand, _t, _pole, w);
  orient(b.L_Hand, _lx, _ly, w);
  curl(bn, 'L', 0.7 * w);
  b.L_Hand.getWorldPosition(_hp);
  b.L_Hand.getWorldQuaternion(_hq);
  palmL.copy(PALM_L).multiplyScalar(k).applyQuaternion(_hq).add(_hp);

  // magazine: in the grip, sliding out, in the left hand, sliding back in
  gun.mag.visible = !(magMode === 'out' && magDrop >= 1) && !(rl >= 0.45 && rl < 0.6);
  if (magMode === 'hand') {
    _inv.copy(G).invert();
    _a.copy(palmL).applyMatrix4(_inv).sub(GUN.magBase);
    gun.mag.position.copy(_a);
  } else if (magMode === 'out' || magMode === 'in') {
    _a.set(0, -0.14 * magDrop, 0.017 * magDrop);
    gun.mag.position.copy(_a);
  } else gun.mag.position.set(0, 0, 0);
}

// ---------------------------------------------------------------- reactions

/** Flinch from a hit travelling along (dx, dz): the torso and head snap away, k 0..1. */
export function flinchPose(inst: CharacterInstance, dx: number, dz: number, k: number) {
  if (k <= 0.001) return;
  const b = bonesOf(inst).b;
  inst.root.updateWorldMatrix(true, true);
  const l = Math.hypot(dx, dz) || 1;
  _a.set(dz / l, 0, -dx / l); // up x dir
  turnQ(b.Spine1, _a, 0.22 * k);
  turnQ(b.Spine2, _a, 0.2 * k);
  turnQ(b.Head, _a, 0.35 * k);
}

/** A body on the ground: the head rolls to one side. */
export function deadPose(inst: CharacterInstance, side: number, k: number) {
  if (k <= 0.001) return;
  const b = bonesOf(inst).b;
  inst.root.updateWorldMatrix(true, true);
  b.Neck.getWorldPosition(_a); b.Head.getWorldPosition(_b);
  _c.subVectors(_b, _a).normalize();
  turnQ(b.Head, _c, side * 0.6 * k);
  rootDir(inst, 1, 0, 0, _a);
  turnQ(b.Head, _a, -0.25 * k);
}
