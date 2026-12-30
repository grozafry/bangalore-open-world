// One animated person: a SkeletonUtils clone of an avatar with its own AnimationMixer.
//   root  - positioned / turned by the caller (feet at the origin, facing -Z, like every other actor in the game)
//   body  - internal pivot for scale and the knocked-down tilt
//   model - the glTF "Character" node (centimetre skeleton, scaled 0.01)
// play(name) cross-fades to a clip ('move' = walk/run/sprint blended and phase-locked by setSpeed); `pose` adds
// procedural layers on top (lean, arm / leg IK, hand-to-mouth, limp, tilt) for the poses no clip covers.
import * as THREE from 'three';
import type { ActionName, ClipName, Gender } from './catalog';
import { aimBone, bendWorld, rotateWorld, twoBoneIK } from './ik';
import type { CharacterLibrary, CharacterTemplate } from './library';
import { SEAT_PAN_REACH, hipY, thighSlopes } from './measure';

const LOCO = ['idle', 'walk', 'run', 'sprint'] as const;
const ONCE = new Set<ActionName>(['wave', 'shrug']);
const SIT = new Set<ActionName>(['sit_chair', 'sit_table', 'sit_relaxed']);
/** Seats higher than this are bar stools: the feet go on the stool's footrest ring instead of the floor. */
export const HIGH_SEAT = 0.6;
/** Bar stool footrest ring (src/interiors/builders.ts bar_stool): top surface height and radius, metres. */
const FOOTREST_Y = 0.2725, FOOTREST_R = 0.15;
/** Seated feet reach down to the floor by at most this much below where the clip puts them (more: legs hang). */
const SEAT_REACH = 0.06;

export interface PlayOptions {
  /** Cross-fade time, seconds (default 0.3). */
  fade?: number;
  /** Start at this fraction of the clip (default: random, so crowds are out of step). */
  at?: number;
  /** Playback rate (default 1). */
  timeScale?: number;
}

/** Procedural layers, in root-local metres. Set what you need each frame; zero / null = off. */
export interface PoseLayers {
  /** Forward bend of the spine, radians. */
  lean: number;
  /** 0..1 lying on the back (whole body pivots about the hips onto the ground). */
  tilt: number;
  /** 0..1 limbs flung out, limp (knocked down). */
  limp: number;
  /** Hand targets (root-local) and their weights. */
  handL: THREE.Vector3 | null; handR: THREE.Vector3 | null; handW: number;
  /** Left foot target (root-local) and weight. */
  footL: THREE.Vector3 | null; footW: number;
  /** 0..1 right hand raised to the mouth (eating / drinking while seated). */
  mouth: number;
  /**
   * Walking surface height at a world (x, z) near height y, or null. When set (standing / walking), each foot is planted
   * on the surface under it and the hips drop as needed: stairs, kerbs.
   */
  ground?: ((x: number, z: number, y: number) => number) | null;
}

type Layer = { w: number; actions: THREE.AnimationAction[] };

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _ax = new THREE.Vector3(), _pole = new THREE.Vector3();
const _fq = new THREE.Quaternion(), _fq2 = new THREE.Quaternion(), _id = new THREE.Quaternion();
const _slopes = [0, 0], _slopes0 = [0, 0], _targets = [new THREE.Vector3(), new THREE.Vector3()];
const _footRot = [new THREE.Quaternion(), new THREE.Quaternion()];

export class CharacterInstance {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  readonly model: THREE.Object3D;
  readonly mixer: THREE.AnimationMixer;
  readonly name: string;
  readonly gender: Gender;
  readonly pose: PoseLayers = { lean: 0, tilt: 0, limp: 0, handL: null, handR: null, handW: 0, footL: null, footW: 0, mouth: 0 };
  /** Extra user data for the owner (e.g. which pedestrian uses it). */
  owner = -1;
  private layers = new Map<ActionName, Layer>();
  private target: ActionName = 'idle';
  private fade = 0.3;
  private speed = 0;
  private phase = 0;
  private jumpT = 0.3;
  private scaleV = 1;
  private seatH: number | null = null;
  private bones: Record<string, THREE.Object3D> = {};
  private template: CharacterTemplate;

  constructor(t: CharacterTemplate, model: THREE.Object3D, private lib: CharacterLibrary) {
    this.template = t;
    this.name = t.name;
    this.gender = t.gender;
    this.model = model;
    this.root.add(this.body);
    this.body.add(model);
    this.mixer = new THREE.AnimationMixer(model);
    for (const n of ['Pelvis', 'Spine1', 'Spine2', 'Head', 'L_UpperArm', 'L_Forearm', 'L_Hand', 'R_UpperArm', 'R_Forearm', 'R_Hand', 'L_Thigh', 'L_Calf', 'L_Foot', 'L_Toe0', 'R_Thigh', 'R_Calf', 'R_Foot', 'R_Toe0'])
      this.bones[n] = model.getObjectByName('Bip01_' + n)!;
    this.play('idle', { fade: 0 });
    this.mixer.update(0); // never shown in the bind pose
  }

  /** Standing height in metres, with the scale applied. */
  get height() { return this.template.height * this.scaleV; }
  get hipScale() { return this.template.hipScale; }
  get scale() { return this.scaleV; }
  setScale(s: number) { this.scaleV = s; this.body.scale.setScalar(s); }

  /**
   * Sit on a seat whose surface is `height` m above the root (root at the floor under the seat, at the seat's centre,
   * facing the way the seat faces); null = not seated. With a sit clip playing, the body is raised so the buttocks and
   * thighs rest on the seat, and the feet go on the floor (or on the footrest ring of a bar stool above HIGH_SEAT;
   * legs hang when the floor is out of reach, e.g. a child).
   */
  setSeat(height: number | null) { this.seatH = height; }
  get seatHeight() { return this.seatH; }

  /** The hand bone (for props and, later, weapons). */
  handBone(side: 'left' | 'right'): THREE.Object3D { return this.bones[side === 'left' ? 'L_Hand' : 'R_Hand']; }
  bone(name: string): THREE.Object3D | undefined { return this.bones[name] ?? this.model.getObjectByName('Bip01_' + name) ?? undefined; }

  get current(): ActionName { return this.target; }

  /** Cross-fades to an action. Playing the current action again does nothing. */
  play(name: ActionName, o: PlayOptions = {}) {
    if (name === this.target && this.layers.has(name)) return;
    this.target = name;
    this.fade = o.fade ?? 0.3;
    let l = this.layers.get(name);
    if (!l) {
      l = { w: 0, actions: [] };
      const names = name === 'move' ? LOCO : [name];
      for (const n of names) {
        const clip = this.lib.clip(this.gender, this.template.hipScale, n);
        if (!clip) continue;
        const a = this.mixer.clipAction(clip);
        a.enabled = true;
        a.setEffectiveWeight(0);
        if (ONCE.has(name)) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
        if (!a.isRunning()) {
          a.reset(); a.play();
          if (name !== 'jump') a.time = (o.at ?? Math.random()) * clip.duration;
          a.timeScale = name === 'jump' ? 0 : o.timeScale ?? 1;
        }
        l.actions.push(a);
      }
      this.layers.set(name, l);
    }
    if (this.fade <= 0) for (const [k, x] of this.layers) x.w = k === name ? 1 : 0;
  }

  /** Ground speed for 'move', m/s (with the character's scale: strides are scaled too). */
  setSpeed(mps: number) { this.speed = Math.max(0, mps); }
  /** Locomotion cycle position 0..1 (0 = left foot forward-most), for hand-over with the far crowd. */
  getPhase() { return this.phase; }
  setPhase(p: number) { this.phase = ((p % 1) + 1) % 1; }
  /** Which frame of the sprint stride the jump pose holds (0..1). */
  setJumpFrame(t: number) { this.jumpT = t; }

  private meta(n: ClipName) { return this.lib.clipMeta(this.gender, n); }

  /** Walk / run / sprint weights and blended stride for a speed. Exposed for the far crowd's phase. */
  locomotion(s: number): { idle: number; walk: number; run: number; sprint: number; stride: number } {
    const k = this.template.hipScale * this.scaleV;
    const w = this.meta('walk'), r = this.meta('run'), p = this.meta('sprint');
    const vw = w.speed * k, vr = r.speed * k, vs = p.speed * k;
    const moving = smooth(0.06, 0.5, s);
    const toRun = smooth(vw * 1.4, vr, s), toSprint = smooth(vr * 1.15, vs, s);
    const walk = (1 - toRun) * moving, run = toRun * (1 - toSprint) * moving, sprint = toRun * toSprint * moving;
    const stride = ((1 - toRun) * vw * w.duration + toRun * (1 - toSprint) * vr * r.duration + toRun * toSprint * vs * p.duration);
    return { idle: 1 - moving, walk, run, sprint, stride };
  }

  update(dt: number) {
    // layer fades
    const rate = this.fade > 0 ? dt / this.fade : 1;
    for (const [k, l] of this.layers) {
      l.w = k === this.target ? Math.min(1, l.w + rate) : Math.max(0, l.w - rate);
      if (l.w <= 0 && k !== this.target) { for (const a of l.actions) if (!this.usedElsewhere(a, k)) a.stop(); this.layers.delete(k); }
    }
    // effective weight per action (an action can be in two layers, e.g. idle alone and inside 'move')
    const weights = new Map<THREE.AnimationAction, number>();
    let total = 0;
    for (const [k, l] of this.layers) {
      if (k === 'move') {
        const lw = this.locomotion(this.speed);
        if (lw.stride > 0.01 && lw.idle < 1) this.phase = (this.phase + (dt * this.speed) / lw.stride) % 1;
        l.actions.forEach((a, i) => {
          const sub = lw[LOCO[i]];
          if (i > 0) { a.time = this.phase * a.getClip().duration; a.timeScale = 0; }
          weights.set(a, (weights.get(a) ?? 0) + sub * l.w);
          total += sub * l.w;
        });
      } else {
        for (const a of l.actions) {
          if (k === 'jump') a.time = this.jumpT * a.getClip().duration;
          weights.set(a, (weights.get(a) ?? 0) + l.w);
          total += l.w;
        }
      }
    }
    if (total < 1e-4) { const l = this.layers.get(this.target); if (l?.actions[0]) { weights.set(l.actions[0], 1); total = 1; } }
    for (const [a, w] of weights) a.setEffectiveWeight(w / total);
    this.mixer.update(dt);
    this.applyLayers();
  }

  private usedElsewhere(a: THREE.AnimationAction, except: ActionName) {
    for (const [k, l] of this.layers) if (k !== except && l.actions.includes(a)) return true;
    return false;
  }

  private applyLayers() {
    const p = this.pose;
    const seat = this.seatLift();
    // tilt (knocked down): the body pivots about the hips onto its back, hips ~0.2 m off the ground
    if (p.tilt > 0.001) {
      const H = this.template.hipScale * 0.9 * this.scaleV;
      const th = p.tilt * (Math.PI / 2 - 0.05);
      const hipDrop = H + (0.2 - H) * p.tilt;
      this.body.rotation.set(th, 0, p.tilt * 0.18);
      this.body.position.set(0, hipDrop - H * Math.cos(th), -H * Math.sin(th));
    } else {
      this.body.rotation.set(0, 0, 0);
      this.body.position.set(0, seat.lift, 0);
      if (seat.w > 0) this.seatFeet(seat.lift, seat.sole, seat.w);
      else if (p.ground) this.plantFeet(p.ground);
    }
    if (!p.lean && !p.limp && !p.handW && !p.footW && !p.mouth) return;
    this.root.updateWorldMatrix(true, true);
    const b = this.bones;
    const toWorldDir = (x: number, y: number, z: number, out: THREE.Vector3) => out.set(x, y, z).transformDirection(this.body.matrixWorld);
    if (p.lean) {
      toWorldDir(1, 0, 0, _ax);
      bendWorld(b.Spine1, _ax, -p.lean * 0.6);
      bendWorld(b.Spine2, _ax, -p.lean * 0.4);
    }
    if (p.limp > 0.001) {
      aimBone(b.L_UpperArm, b.L_Forearm, toWorldDir(-1, 0.45, 0.1, _v), p.limp);
      aimBone(b.R_UpperArm, b.R_Forearm, toWorldDir(1, 0.7, -0.1, _v), p.limp);
      aimBone(b.L_Forearm, b.L_Hand, toWorldDir(-1, 0.7, 0.2, _v), p.limp);
      aimBone(b.R_Forearm, b.R_Hand, toWorldDir(1, 0.9, 0, _v), p.limp);
      aimBone(b.L_Thigh, b.L_Calf, toWorldDir(-0.3, -1, -0.1, _v), p.limp * 0.7);
      aimBone(b.R_Thigh, b.R_Calf, toWorldDir(0.25, -1, 0.05, _v), p.limp * 0.7);
    }
    if (p.handW > 0) {
      if (p.handL) twoBoneIK(b.L_UpperArm, b.L_Forearm, b.L_Hand, this.root.localToWorld(_v.copy(p.handL)), toWorldDir(-0.7, -1, 0.6, _pole), p.handW);
      if (p.handR) twoBoneIK(b.R_UpperArm, b.R_Forearm, b.R_Hand, this.root.localToWorld(_v.copy(p.handR)), toWorldDir(0.7, -1, 0.6, _pole), p.handW);
    }
    if (p.mouth > 0.001) {
      // right hand to just in front of the chin
      b.Head.getWorldPosition(_v);
      toWorldDir(0.02, -0.07, -0.13, _v2);
      _v.add(_v2.multiplyScalar(this.scaleV));
      twoBoneIK(b.R_UpperArm, b.R_Forearm, b.R_Hand, _v, toWorldDir(0.6, -1, 0.2, _pole), p.mouth);
    }
    if (p.footW > 0 && p.footL) twoBoneIK(b.L_Thigh, b.L_Calf, b.L_Foot, this.root.localToWorld(_v.copy(p.footL)), toWorldDir(-0.2, 0.3, -1, _pole), p.footW);
  }

  /** Body lift that puts the sit clip's seat contact on the seat, the clip's sole height, and the sit clips' weight. */
  private seatLift(): { lift: number; sole: number; w: number } {
    if (this.seatH === null) return { lift: 0, sole: 0, w: 0 };
    let w = 0, below = 0, sole = 0;
    for (const [k, l] of this.layers) {
      if (!SIT.has(k) || l.w <= 0) continue;
      const m = this.lib.sitMeasure(this.template, k);
      w += l.w; below += l.w * (m.seat - m.hip); sole += l.w * m.sole;
    }
    if (w <= 0) return { lift: 0, sole: 0, w: 0 };
    // seat contact now = the measured contact moved with the hip joints (leaning forward lifts the buttocks)
    const contact = below / w + hipY(this.body, this.bones.L_Thigh, this.bones.R_Thigh);
    const k = this.scaleV, ww = Math.min(1, w);
    return { lift: (this.seatH - contact * k) * ww, sole: (sole / w) * k, w: ww };
  }

  /**
   * Seated: soles flat on the floor where the clip puts the feet (the whole leg pivots at the hip, so the thigh stays on
   * the seat, then the knee takes up the rest), or on a bar stool's footrest ring (only the knees bend: thighs on the
   * cushion, shins angled back; a child's short shins hang above it).
   */
  private seatFeet(lift: number, sole: number, w: number) {
    const b = this.bones, high = (this.seatH ?? 0) > HIGH_SEAT;
    if (!high && lift + sole > SEAT_REACH) return; // floor too far below the clip's feet (a child on a chair): legs hang
    this.root.updateWorldMatrix(true, true);
    const before = thighSlopes(this.body, this.legBones(), _slopes0);
    const legs = [[b.L_Thigh, b.L_Calf, b.L_Foot, -1], [b.R_Thigh, b.R_Calf, b.R_Foot, 1]] as const;
    legs.forEach(([thigh, calf, foot, side], i) => {
      foot.getWorldQuaternion(_footRot[i]);
      const local = this.root.worldToLocal(foot.getWorldPosition(_v));
      const ankle = local.y - lift - sole; // ankle height above the sole in the clip
      if (high) {
        const knee = this.root.worldToLocal(calf.getWorldPosition(_v2));
        const shin = calf.getWorldPosition(_ax).distanceTo(foot.getWorldPosition(_pole));
        const dy = knee.y - (FOOTREST_Y + ankle);
        if (dy > shin + 0.06) { _targets[i].set(NaN, 0, 0); return; } // a child's short legs: they hang above the ring
        const z = dy < shin ? knee.z + Math.sqrt(shin * shin - dy * dy) : knee.z; // ankle on the shin's circle, behind the knee
        local.set(side * Math.min(Math.abs(local.x), FOOTREST_R * 0.6), FOOTREST_Y + ankle, Math.min(-0.02, Math.max(-FOOTREST_R + 0.01, z)));
      } else {
        local.y = ankle;
      }
      const target = this.root.localToWorld(_targets[i].copy(local));
      // first the big, natural move (leg pivots at the hip / shin swings at the knee), then two-bone IK closes the rest
      if (!high) aimBone(thigh, foot, _v2.subVectors(target, thigh.getWorldPosition(_v2)), w);
      else aimBone(calf, foot, _v2.subVectors(target, calf.getWorldPosition(_v2)), w);
      this.legIK(thigh, calf, foot, target, side, w, _footRot[i]);
    });
    // the thighs tipped down at the front of the seat: lift the body back onto the seat, feet stay on their targets
    const after = thighSlopes(this.body, this.legBones(), _slopes);
    const tip = Math.min(0, after[0] - before[0], after[1] - before[1]) * SEAT_PAN_REACH * this.scaleV;
    if (tip > -0.003) return;
    this.body.position.y -= tip;
    this.root.updateWorldMatrix(true, true);
    legs.forEach(([thigh, calf, foot, side], i) => { if (!Number.isNaN(_targets[i].x)) this.legIK(thigh, calf, foot, _targets[i], side, w, _footRot[i]); });
  }

  /**
   * Standing / walking on uneven ground: hips drop to the lower foot's surface, each foot rises onto the surface under it
   * (the higher of under the heel and under the toes, so on stairs the toes do not go into the next step).
   */
  private plantFeet(ground: (x: number, z: number, y: number) => number) {
    const b = this.bones;
    this.root.updateWorldMatrix(true, true);
    const ry = this.root.getWorldPosition(_v).y;
    const under = (foot: THREE.Object3D, toe: THREE.Object3D) => {
      foot.getWorldPosition(_v2); toe.getWorldPosition(_ax);
      return Math.max(ground(_v2.x, _v2.z, ry + 0.4), ground(_ax.x, _ax.z, ry + 0.4)) - ry;
    };
    const gl = under(b.L_Foot, b.L_Toe0), gr = under(b.R_Foot, b.R_Toe0);
    if (Math.max(Math.abs(gl), Math.abs(gr)) < 0.01) return;
    const drop = Math.min(0, gl, gr);
    this.body.position.y += drop;
    this.root.updateWorldMatrix(true, true);
    if (gl - drop > 0.005) this.legIK(b.L_Thigh, b.L_Calf, b.L_Foot, b.L_Foot.getWorldPosition(_v).add(_v2.set(0, gl - drop, 0)), -1, 1);
    if (gr - drop > 0.005) this.legIK(b.R_Thigh, b.R_Calf, b.R_Foot, b.R_Foot.getWorldPosition(_v).add(_v2.set(0, gr - drop, 0)), 1, 1);
  }

  private legBones() { const b = this.bones; return [b.L_Thigh, b.L_Calf, b.R_Thigh, b.R_Calf]; }

  /** Two-bone leg IK toward a world target, knee forward, the foot keeping its animated world rotation. */
  private legIK(thigh: THREE.Object3D, calf: THREE.Object3D, foot: THREE.Object3D, target: THREE.Vector3, side: number, w: number, footRot?: THREE.Quaternion) {
    if (footRot) _fq.copy(footRot); else foot.getWorldQuaternion(_fq);
    _pole.set(side * 0.15, 0.2, -1).transformDirection(this.body.matrixWorld);
    twoBoneIK(thigh, calf, foot, target, _pole, w);
    foot.getWorldQuaternion(_fq2);
    rotateWorld(foot, _fq2.invert().premultiply(_fq).slerp(_id, 1 - w));
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    this.root.removeFromParent();
  }
}

function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
