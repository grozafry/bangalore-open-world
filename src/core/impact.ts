import { audio, noiseBuffer } from './audio';

/** Camera shake shared between crash sources (vehicles, player) and the camera rig. 0..1, decays in the rig. */
export const impactFx = { shake: 0 };

export interface Collision2D { v1x: number; v1z: number; v2x: number; v2z: number; j: number }

/**
 * Impulse exchange between two bodies along the contact normal n (unit, pointing from body 2 to body 1).
 * e = restitution (0 = stick, 1 = bounce). j = impulse magnitude (kg m/s); 0 when they are already separating.
 */
export function collide2D(m1: number, v1x: number, v1z: number, m2: number, v2x: number, v2z: number, nx: number, nz: number, e: number): Collision2D {
  const vrel = (v1x - v2x) * nx + (v1z - v2z) * nz;
  if (vrel >= 0) return { v1x, v1z, v2x, v2z, j: 0 };
  const j = (-(1 + e) * vrel) / (1 / m1 + 1 / m2);
  return { v1x: v1x + (j / m1) * nx, v1z: v1z + (j / m1) * nz, v2x: v2x - (j / m2) * nx, v2z: v2z - (j / m2) * nz, j };
}

/**
 * Yaw rate change (rad/s, + = turning left, same sign as car heading) of a vehicle that takes velocity change (dvx,dvz)
 * at point (px,pz) relative to its centre. Rectangle of half sizes hl x hw: inertia I = m (hl^2 + hw^2) / 3.
 */
export function yawKick(px: number, pz: number, dvx: number, dvz: number, heading: number, hl: number, hw: number): number {
  const fx = -Math.sin(heading), fz = -Math.cos(heading), rx = Math.cos(heading), rz = -Math.sin(heading);
  const pf = px * fx + pz * fz, pr = px * rx + pz * rz;
  const dvf = dvx * fx + dvz * fz, dvr = dvx * rx + dvz * rz;
  const k = Math.max(-3, Math.min(3, (-(pf * dvr - pr * dvf) * 3) / (hl * hl + hw * hw)));
  return k;
}

/** Crash noise: noise burst + low thump + metal ring. strength 0..1. */
export function crashSound(strength: number) {
  const a = audio();
  if (!a) return;
  const s = Math.max(0.05, Math.min(1, strength));
  const { ctx, master } = a;
  const t = ctx.currentTime;
  const nb = noiseBuffer();
  if (nb) {
    const src = ctx.createBufferSource(); src.buffer = nb;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900 + 1500 * s; bp.Q.value = 0.7;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.5 * s, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.25 + 0.35 * s);
    src.connect(bp); bp.connect(g); g.connect(master); src.start(t, Math.random()); src.stop(t + 0.7);
  }
  const o = ctx.createOscillator(); o.type = 'sine';
  o.frequency.setValueAtTime(130, t); o.frequency.exponentialRampToValueAtTime(35, t + 0.3);
  const og = ctx.createGain(); og.gain.setValueAtTime(0.55 * s, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
  o.connect(og); og.connect(master); o.start(t); o.stop(t + 0.4);
  if (s > 0.3) {
    const m = ctx.createOscillator(); m.type = 'square'; m.frequency.value = 310 + Math.random() * 200;
    const mg = ctx.createGain(); mg.gain.setValueAtTime(0.06 * s, t); mg.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    m.connect(mg); mg.connect(master); m.start(t); m.stop(t + 0.35);
  }
}
