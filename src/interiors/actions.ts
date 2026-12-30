// What a person is doing (Action) and how that looks. Behaviour code only ever outputs an Action; this file is the one
// place that turns it into a look: clipFor picks the character clip (src/characters), handsFor / mouthFor add the
// procedural arm layers no clip covers, and poseFor keeps the small whole-body sway / bounce (roll, bob).
import type { ClipName } from '../characters/catalog';
// Angles in radians. Arms: fwd = swing forward from hanging, out = away from the body, elbow = forearm bend forward.

export enum Action {
  Idle, Sit, Walk, WipeCounter, Arrange, Attend, Greet, Prepare, Pour, Shake, Polish, Handover,
  CarryTray, Serve, Eat, Drink, Chat, Phone, Sway, Browse, Pay,
  /** Seated at a desk, typing (office workers). */
  Type,
}

export interface Pose {
  lf: number; lo: number; le: number; // left arm
  rf: number; ro: number; re: number; // right arm
  headYaw: number; // added to where the person looks, relative to the body
  swing: number; // 1 = normal walking arm swing, 0 = arms held by the pose
  roll: number; bob: number; // whole-body sway (rad) and vertical bounce (m)
}

export type PropKind = 'cup' | 'glass' | 'phone' | 'bag' | 'tray';
export const PROP_KINDS: PropKind[] = ['cup', 'glass', 'phone', 'bag', 'tray'];

export function newPose(): Pose {
  return { lf: 0, lo: 0, le: 0, rf: 0, ro: 0, re: 0, headYaw: 0, swing: 1, roll: 0, bob: 0 };
}

const s = Math.sin;

/** Fills `o` with the pose for an action at time t (seconds); `ph` is a per-person phase so people are out of step. */
export function poseFor(a: Action, t: number, ph: number, o: Pose): Pose {
  o.lf = o.lo = o.le = o.rf = o.ro = o.re = o.headYaw = o.roll = o.bob = 0;
  o.swing = 0;
  const u = t + ph;
  switch (a) {
    case Action.Walk: o.swing = 1; break;
    case Action.Idle: break;
    case Action.Sit: o.lf = 0.5; o.le = 0.6; o.lo = 0.08; o.rf = 0.5; o.re = 0.6; o.ro = 0.08; break;
    case Action.WipeCounter: o.lf = 0.9; o.le = 0.2; o.rf = 1.0; o.re = 0.1; o.ro = 0.15 + 0.4 * s(u * 3.2); o.roll = 0.015 * s(u * 3.2); break;
    case Action.Arrange: o.lf = 1.45 + 0.1 * s(u * 1.3); o.le = 0.3; o.rf = 1.5 + 0.12 * s(u * 1.7 + 1); o.re = 0.35; o.ro = 0.1; break;
    case Action.Attend: o.lf = 0.95; o.le = 0.15; o.lo = 0.12; o.rf = 0.95; o.re = 0.15; o.ro = 0.12; break;
    case Action.Greet: o.lf = 0.95; o.le = 0.15; o.rf = 0.75 + 0.05 * s(u * 2); o.re = 1.0; o.ro = 0.35; o.headYaw = 0; break;
    case Action.Prepare: o.lf = 0.95 + 0.25 * s(u * 3.5); o.le = 0.8; o.rf = 0.95 + 0.25 * s(u * 3.5 + 2.5); o.re = 0.8; o.roll = 0.02 * s(u * 3.5); break;
    case Action.Pour: o.rf = 1.4 + 0.1 * s(u * 1.5); o.re = 0.7; o.ro = 0.1; o.lf = 1.05; o.le = 1.0; break;
    case Action.Shake: o.lf = 1.5 + 0.2 * s(u * 14); o.le = 1.5; o.rf = 1.5 + 0.2 * s(u * 14); o.re = 1.5; o.bob = 0.01 * s(u * 14); break;
    case Action.Polish: o.lf = 0.9; o.le = 1.3 + 0.1 * s(u * 3); o.rf = 1.0; o.re = 1.2 + 0.1 * s(u * 3 + 1); o.ro = 0.1 * s(u * 3); break;
    case Action.Handover: o.rf = 1.35; o.re = 0.15; o.ro = 0.08; o.lf = 0.3; o.le = 0.3; break;
    case Action.CarryTray: o.lf = 0.95; o.le = 1.3; o.lo = 0.12; o.rf = 0.95; o.re = 1.3; o.ro = 0.12; o.swing = 0; break;
    case Action.Serve: o.lf = 1.1; o.le = 0.7; o.rf = 1.15; o.re = 0.7; o.roll = 0.01 * s(u); break;
    case Action.Eat: { const c = 0.5 + 0.5 * s(u * 2.6); o.lf = 0.5; o.le = 0.6; o.rf = 0.9; o.re = 0.7 + 1.6 * c * c; o.ro = 0.05; break; }
    case Action.Drink: { const c = 0.5 + 0.5 * s(u * 1.1); const k = c > 0.5 ? 1 : c * 2; o.lf = 0.5; o.le = 0.6; o.rf = 0.9; o.re = 0.7 + 1.5 * k; o.ro = 0.05; break; }
    case Action.Chat: o.lf = 0.5; o.le = 0.6; o.rf = 0.55 + 0.25 * s(u * 2.1); o.re = 1.1 + 0.2 * s(u * 3.1); o.ro = 0.3 + 0.12 * s(u * 1.7); break;
    case Action.Phone: o.lf = 0.8; o.le = 1.9; o.lo = 0.1; o.rf = 0.85; o.re = 1.9; o.ro = 0.1; o.bob = 0; break;
    case Action.Sway: o.lf = 0.1; o.rf = 0.75; o.re = 1.5; o.roll = 0.045 * s(u * 2.2); o.bob = 0.008 * Math.abs(s(u * 2.2)); break;
    case Action.Browse: o.rf = 1.35 + 0.1 * s(u * 0.9); o.re = 0.3; o.ro = 0.35 * s(u * 0.7); o.lf = 0.1; break;
    case Action.Pay: o.lf = 0.9; o.le = 0.2; o.rf = 0.7; o.re = 1.0; o.ro = 0.2; break;
    case Action.Type: o.lf = 0.55; o.le = 0.75 + 0.04 * s(u * 11); o.lo = 0.12; o.rf = 0.55; o.re = 0.75 + 0.04 * s(u * 13 + 1); o.ro = 0.12; o.headYaw = 0.06 * s(u * 0.3); break;
  }
  return o;
}

/**
 * Character clip for an action. Seated people always use a sit clip; 'move' is the walk cycle driven by speed.
 * On a bar stool (`high`) it is the hands-in-lap clip: the table clips rest the forearms at dining-table height, which is
 * inside a high table or in mid-air in front of a bar counter.
 */
export function clipFor(a: Action, seated: boolean, moving: boolean, role: string, ph: number, high = false): ClipName | 'move' {
  if (seated && high) return 'sit_chair';
  if (seated) {
    switch (a) {
      case Action.Eat: return 'sit_table';
      case Action.Drink: case Action.Chat: return ph % 2 < 1 ? 'sit_relaxed' : 'sit_table';
      case Action.Phone: case Action.Type: return 'sit_table';
      default: return 'sit_chair';
    }
  }
  if (moving) return 'move';
  switch (a) {
    case Action.WipeCounter: case Action.Prepare: case Action.Pour: case Action.Shake: case Action.Polish: case Action.Arrange: return 'work_table';
    case Action.Greet: return 'talk';
    case Action.Chat: return 'talk';
    case Action.Phone: return 'phone';
    case Action.Drink: case Action.Eat: return 'drink';
    case Action.Sway: return 'drink_idle';
    case Action.Browse: return 'look_around';
    case Action.Idle: return role === 'queue' ? 'wait' : 'idle';
    default: return 'idle';
  }
}

/** Arms held out by procedure: a tray in both hands, or the right hand passing something across the counter. */
export function handsFor(a: Action): 'tray' | 'give' | undefined {
  switch (a) {
    case Action.CarryTray: case Action.Serve: return 'tray';
    case Action.Handover: case Action.Pay: return 'give';
    default: return undefined;
  }
}

/** 0..1 right hand at the mouth for seated eating / drinking at time t (per-person phase ph). */
export function mouthFor(a: Action, seated: boolean, t: number, ph: number): number {
  if (!seated) return 0;
  const u = t + ph;
  if (a === Action.Eat) { const c = 0.5 + 0.5 * s(u * 1.3); return c * c * c; }
  if (a === Action.Drink) { const c = 0.5 + 0.5 * s(u * 0.45); return c > 0.8 ? 1 : c < 0.6 ? 0 : (c - 0.6) / 0.2; }
  return 0;
}

/** Which small prop (if any) a held-drink / phone action shows in the hand; tray and bag are set by the behaviour. */
export function actionProp(a: Action, drinkProp: PropKind): PropKind | undefined {
  switch (a) {
    case Action.Drink: case Action.Sway: return drinkProp;
    case Action.Phone: return 'phone';
    case Action.CarryTray: case Action.Serve: return 'tray';
    default: return undefined;
  }
}

// ---- forward kinematics of a hand, mirrors the vertex shader in figures.ts ----
const SH_Y = 1.38, EL_Y = 1.13, SH_X = 0.24;

/** Hand centre in the person's local frame (+X right, -Z forward, y up), for attaching props. */
export function handLocal(p: Pose, side: 'l' | 'r', out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const sd = side === 'l' ? -1 : 1;
  const fwd = side === 'l' ? p.lf : p.rf, out_ = side === 'l' ? p.lo : p.ro, el = side === 'l' ? p.le : p.re;
  // elbow -> hand vector, bent forward by `el`
  let y = -0.29, z = -0.045;
  const ce = Math.cos(el), se = Math.sin(el);
  let ny = y * ce - z * se, nz = y * se + z * ce;
  y = ny - 0.25; z = nz; // plus shoulder -> elbow
  let x = 0;
  const cf = Math.cos(fwd), sf = Math.sin(fwd);
  ny = y * cf - z * sf; nz = y * sf + z * cf; y = ny; z = nz;
  const co = Math.cos(out_ * sd), so = Math.sin(out_ * sd);
  const nx = x * co - y * so; ny = x * so + y * co; x = nx; y = ny;
  out[0] = sd * SH_X + x; out[1] = SH_Y + y; out[2] = z;
  return out;
}
export { EL_Y, SH_Y, SH_X };
