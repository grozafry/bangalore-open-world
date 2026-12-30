/**
 * Synth voices and drums for the procedural music. Every call creates a few short-lived nodes that
 * stop themselves (nothing to clean up). No samples: oscillators, filtered noise, simple FM.
 */
import type { Kit, Lane, VoiceName } from './sequencer';

export interface VoiceEnv {
  ctx: AudioContext;
  mix: AudioNode; // plain bus
  pump: AudioNode; // bus that ducks on every kick (sidechain feel)
  send: AudioNode; // echo send
  dist: AudioNode; // guitar distortion input
  noise: AudioBuffer;
  tonicHz: number;
}

export const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

// ------------------------------------------------------------------ helpers
function noiseHit(e: VoiceEnv, t: number, type: BiquadFilterType, freq: number, q: number, peak: number, decay: number, dest: AudioNode) {
  const src = e.ctx.createBufferSource(); src.buffer = e.noise;
  const f = e.ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = e.ctx.createGain(); g.gain.setValueAtTime(peak, t); g.gain.exponentialRampToValueAtTime(0.0008, t + decay);
  src.connect(f); f.connect(g); g.connect(dest);
  src.start(t, Math.random() * 1.5, decay + 0.03);
}
function toneHit(e: VoiceEnv, t: number, type: OscillatorType, f0: number, f1: number, fTime: number, peak: number, decay: number, dest: AudioNode) {
  const o = e.ctx.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(f0, t); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + fTime);
  const g = e.ctx.createGain(); g.gain.setValueAtTime(peak, t); g.gain.exponentialRampToValueAtTime(0.0008, t + decay);
  o.connect(g); g.connect(dest); o.start(t); o.stop(t + decay + 0.03);
}

// ------------------------------------------------------------------ drums
interface KitSpec { kick: [number, number, number, number, number]; snareHp: number; snareDec: number; snareTone: number; snareLvl: number; hatHp: number; hatLvl: number; kickType: OscillatorType }
const KITS: Record<Kit, KitSpec> = {
  rock: { kick: [140, 48, 0.1, 0.32, 0.95], snareHp: 1200, snareDec: 0.2, snareTone: 190, snareLvl: 0.5, hatHp: 7000, hatLvl: 0.13, kickType: 'sine' },
  funk: { kick: [150, 50, 0.07, 0.24, 0.9], snareHp: 1500, snareDec: 0.16, snareTone: 210, snareLvl: 0.45, hatHp: 8000, hatLvl: 0.12, kickType: 'sine' },
  house: { kick: [165, 42, 0.09, 0.36, 1], snareHp: 1100, snareDec: 0.2, snareTone: 180, snareLvl: 0.4, hatHp: 8500, hatLvl: 0.1, kickType: 'sine' },
  lofi: { kick: [120, 45, 0.08, 0.3, 0.85], snareHp: 900, snareDec: 0.16, snareTone: 180, snareLvl: 0.32, hatHp: 5500, hatLvl: 0.09, kickType: 'sine' },
  acoustic: { kick: [110, 55, 0.06, 0.2, 0.55], snareHp: 1600, snareDec: 0.1, snareTone: 230, snareLvl: 0.3, hatHp: 6500, hatLvl: 0.1, kickType: 'sine' },
  pop: { kick: [150, 48, 0.08, 0.28, 0.9], snareHp: 1400, snareDec: 0.15, snareTone: 200, snareLvl: 0.4, hatHp: 8000, hatLvl: 0.1, kickType: 'sine' },
  edm: { kick: [180, 44, 0.07, 0.3, 1], snareHp: 1300, snareDec: 0.18, snareTone: 200, snareLvl: 0.45, hatHp: 9000, hatLvl: 0.1, kickType: 'sine' },
  indian: { kick: [130, 50, 0.08, 0.3, 0.8], snareHp: 1400, snareDec: 0.12, snareTone: 220, snareLvl: 0.35, hatHp: 7000, hatLvl: 0.1, kickType: 'sine' },
};

export function drum(e: VoiceEnv, kit: Kit, lane: Lane, t: number, v: number) {
  const K = KITS[kit], d = e.mix, th = e.tonicHz;
  switch (lane) {
    case 'k': toneHit(e, t, K.kickType, K.kick[0], K.kick[1], K.kick[2], K.kick[4] * v, K.kick[3], d); noiseHit(e, t, 'bandpass', 3000, 1, 0.08 * v, 0.012, d); break;
    case 's': noiseHit(e, t, 'highpass', K.snareHp, 0.7, K.snareLvl * v, K.snareDec, d); toneHit(e, t, 'triangle', K.snareTone * 1.3, K.snareTone, 0.04, K.snareLvl * 0.7 * v, 0.1, d); break;
    case 'c': for (let i = 0; i < 3; i++) noiseHit(e, t + i * 0.011, 'bandpass', 1300, 1.2, 0.3 * v, 0.012, d); noiseHit(e, t + 0.033, 'bandpass', 1300, 1.2, 0.34 * v, 0.16, d); break;
    case 'h': noiseHit(e, t, 'highpass', K.hatHp, 0.7, K.hatLvl * v, 0.04, d); break;
    case 'o': noiseHit(e, t, 'highpass', K.hatHp, 0.7, K.hatLvl * 1.1 * v, 0.2, d); break;
    case 't': toneHit(e, t, 'sine', 200, 130, 0.12, 0.5 * v, 0.25, d); break;
    case 'T': toneHit(e, t, 'sine', 140, 85, 0.14, 0.55 * v, 0.3, d); break;
    case 'x': noiseHit(e, t, 'bandpass', 2200, 2, 0.28 * v, 0.07, d); toneHit(e, t, 'sine', 900, 600, 0.03, 0.12 * v, 0.05, d); break;
    case 'r': noiseHit(e, t, 'bandpass', 6500, 1, 0.07 * v, 0.05, d); break;
    // dholak / dhol bass stroke and treble
    case 'd': toneHit(e, t, 'sine', 120, 62, 0.1, 0.8 * v, 0.34, d); noiseHit(e, t, 'lowpass', 500, 0.7, 0.16 * v, 0.05, d); break;
    case 'n': toneHit(e, t, 'sine', 360, 300, 0.05, 0.3 * v, 0.1, d); noiseHit(e, t, 'bandpass', 2600, 4, 0.22 * v, 0.07, d); break;
    case 'D': toneHit(e, t, 'square', 560, 480, 0.03, 0.12 * v, 0.06, d); noiseHit(e, t, 'bandpass', 3500, 2, 0.32 * v, 0.07, d); break;
    // tabla: bayan (ge, pitch bends up) and dayan (na/tin, tuned to the tonic)
    case 'g': { const o = e.ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(95, t); o.frequency.linearRampToValueAtTime(135, t + 0.1); o.frequency.exponentialRampToValueAtTime(100, t + 0.4);
      const g = e.ctx.createGain(); g.gain.setValueAtTime(0.7 * v, t); g.gain.exponentialRampToValueAtTime(0.0008, t + 0.42); o.connect(g); g.connect(d); o.start(t); o.stop(t + 0.45); break; }
    case 'N': { const f = th * 2; toneHit(e, t, 'sine', f, f, 0, 0.32 * v, 0.28, d); toneHit(e, t, 'sine', f * 2.76, f * 2.76, 0, 0.1 * v, 0.1, d); noiseHit(e, t, 'bandpass', 4000, 3, 0.1 * v, 0.02, d); break; }
    // mridangam: thom (low, ringing) and chapu (high slap)
    case 'm': toneHit(e, t, 'sine', th * 0.9 * 1.5, th * 0.9, 0.12, 0.65 * v, 0.45, d); noiseHit(e, t, 'lowpass', 700, 0.7, 0.12 * v, 0.05, d); break;
    case 'M': toneHit(e, t, 'sine', th * 2.9, th * 2.7, 0.05, 0.3 * v, 0.12, d); noiseHit(e, t, 'bandpass', 3200, 3, 0.2 * v, 0.05, d); break;
  }
}

// ------------------------------------------------------------------ subtractive voices
interface Preset {
  waves: OscillatorType[]; det: number[]; mult?: number[];
  lp: [number, number, number]; q: number; // cutoff start/end as multiples of note freq, decay time constant
  peak: number; a: number; dec: number; sus: number; rel: number;
  vib?: [number, number, number]; // hz, cents, delay s
  peaking?: [number, number]; // hz, dB
  pumped?: boolean; wet?: boolean; dist?: boolean;
}
const PRESETS: Partial<Record<VoiceName, Preset>> = {
  bass_saw: { waves: ['sawtooth', 'square'], det: [0, 4], mult: [1, 0.5], lp: [9, 3, 0.12], q: 3, peak: 0.28, a: 0.005, dec: 0.3, sus: 0.8, rel: 0.08 },
  bass_sub: { waves: ['sine', 'triangle'], det: [0, 0], mult: [1, 2], lp: [6, 4, 0.2], q: 0.5, peak: 0.34, a: 0.01, dec: 0.4, sus: 0.85, rel: 0.12, pumped: true },
  bass_pluck: { waves: ['sawtooth', 'sawtooth'], det: [0, 6], lp: [14, 3, 0.07], q: 5, peak: 0.26, a: 0.003, dec: 0.15, sus: 0.45, rel: 0.05 },
  bass_sq: { waves: ['square', 'sine'], det: [0, 0], mult: [1, 0.5], lp: [7, 3, 0.1], q: 2, peak: 0.24, a: 0.004, dec: 0.2, sus: 0.7, rel: 0.06, pumped: true },
  power: { waves: ['sawtooth', 'sawtooth'], det: [-5, 6], lp: [9, 6, 0.3], q: 0.7, peak: 0.2, a: 0.004, dec: 0.5, sus: 0.7, rel: 0.05, dist: true },
  dist_lead: { waves: ['sawtooth', 'square'], det: [0, 7], lp: [7, 5, 0.2], q: 1, peak: 0.2, a: 0.02, dec: 0.3, sus: 0.85, rel: 0.12, vib: [5.5, 18, 0.15], dist: true, wet: true },
  stab: { waves: ['sawtooth', 'square'], det: [-6, 6], lp: [9, 2.5, 0.07], q: 2, peak: 0.1, a: 0.003, dec: 0.12, sus: 0.25, rel: 0.05, pumped: true },
  pad: { waves: ['sawtooth', 'sawtooth'], det: [-8, 9], lp: [4, 4, 1], q: 0.5, peak: 0.075, a: 0.5, dec: 1, sus: 1, rel: 0.6, pumped: true },
  strings: { waves: ['sawtooth', 'sawtooth'], det: [-7, 8], lp: [5, 5, 1], q: 0.6, peak: 0.07, a: 0.3, dec: 1, sus: 1, rel: 0.5, vib: [5, 8, 0.4] },
  supersaw: { waves: ['sawtooth', 'sawtooth', 'sawtooth'], det: [-14, 0, 15], lp: [8, 5, 0.3], q: 0.7, peak: 0.07, a: 0.01, dec: 0.5, sus: 0.8, rel: 0.12, pumped: true },
  gtr: { waves: ['sawtooth', 'triangle'], det: [0, 3], lp: [12, 3, 0.18], q: 1, peak: 0.2, a: 0.002, dec: 0.45, sus: 0.02, rel: 0.12, wet: true },
  sitar: { waves: ['sawtooth', 'square'], det: [0, 14], lp: [14, 3, 0.35], q: 7, peak: 0.16, a: 0.003, dec: 0.7, sus: 0.05, rel: 0.4, wet: true },
  veena: { waves: ['triangle', 'sawtooth'], det: [0, 5], lp: [10, 4, 0.4], q: 2, peak: 0.2, a: 0.004, dec: 0.9, sus: 0.1, rel: 0.5, vib: [5.5, 8, 0.2], wet: true },
  flute: { waves: ['sine', 'triangle'], det: [0, 0], mult: [1, 2], lp: [6, 6, 1], q: 0.5, peak: 0.2, a: 0.07, dec: 1, sus: 1, rel: 0.12, vib: [5, 14, 0.25], wet: true },
  shehnai: { waves: ['sawtooth', 'square'], det: [0, 9], lp: [7, 6, 1], q: 1.5, peak: 0.13, a: 0.05, dec: 1, sus: 1, rel: 0.12, vib: [5.5, 20, 0.15], peaking: [1500, 9], wet: true },
  nadaswaram: { waves: ['sawtooth', 'square'], det: [0, 11], lp: [9, 7, 1], q: 1.5, peak: 0.15, a: 0.025, dec: 1, sus: 1, rel: 0.1, vib: [6, 25, 0.1], peaking: [1100, 11], wet: true },
  violin: { waves: ['sawtooth', 'sawtooth'], det: [-6, 7], lp: [7, 7, 1], q: 0.8, peak: 0.11, a: 0.09, dec: 1, sus: 1, rel: 0.2, vib: [5.5, 14, 0.2], wet: true },
  synth_lead: { waves: ['square', 'sawtooth'], det: [-5, 6], lp: [8, 4, 0.2], q: 1, peak: 0.13, a: 0.006, dec: 0.3, sus: 0.7, rel: 0.1, wet: true, pumped: true },
  tanpura: { waves: ['sawtooth', 'triangle'], det: [0, 2], lp: [9, 3, 1.2], q: 1.5, peak: 0.13, a: 0.01, dec: 1.4, sus: 0, rel: 2.5 },
};

function connectOut(e: VoiceEnv, node: AudioNode, p: { pumped?: boolean; wet?: boolean; dist?: boolean }) {
  node.connect(p.dist ? e.dist : p.pumped ? e.pump : e.mix);
  if (p.wet) node.connect(e.send);
}

function synth(e: VoiceEnv, p: Preset, t: number, dur: number, midi: number, vel: number, from?: number) {
  const { ctx } = e;
  const f = mtof(midi);
  const end = t + dur + p.rel + 0.1;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = p.q;
  const c0 = Math.min(11000, Math.max(250, f * p.lp[0])), c1 = Math.min(11000, Math.max(250, f * p.lp[1]));
  lp.frequency.setValueAtTime(c0, t); if (c1 !== c0) lp.frequency.setTargetAtTime(c1, t, p.lp[2]);
  let tail: AudioNode = lp;
  if (p.peaking) { const pk = ctx.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = p.peaking[0]; pk.gain.value = p.peaking[1]; pk.Q.value = 1.2; lp.connect(pk); tail = pk; }
  const g = ctx.createGain(); const peak = p.peak * vel;
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + p.a);
  g.gain.setTargetAtTime(peak * p.sus, t + p.a, p.dec);
  g.gain.setTargetAtTime(0, t + Math.max(dur, p.a + 0.01), p.rel / 3);
  tail.connect(g); connectOut(e, g, p);
  let vg: GainNode | undefined;
  if (p.vib) {
    const lfo = ctx.createOscillator(); lfo.frequency.value = p.vib[0];
    vg = ctx.createGain(); vg.gain.setValueAtTime(0, t); vg.gain.setValueAtTime(0, t + p.vib[2]); vg.gain.linearRampToValueAtTime(p.vib[1], t + p.vib[2] + 0.25);
    lfo.connect(vg); lfo.start(t); lfo.stop(end);
  }
  p.waves.forEach((w, i) => {
    const o = ctx.createOscillator(); o.type = w;
    const fo = f * (p.mult?.[i] ?? 1);
    if (from !== undefined) { o.frequency.setValueAtTime(mtof(from) * (p.mult?.[i] ?? 1), t); o.frequency.exponentialRampToValueAtTime(fo, t + 0.07); } else o.frequency.value = fo;
    o.detune.value = p.det[i] ?? 0;
    if (vg) vg.connect(o.detune);
    o.connect(lp); o.start(t); o.stop(end);
  });
}

// ------------------------------------------------------------------ FM / bell voices
function fm(e: VoiceEnv, t: number, dur: number, midi: number, vel: number, o: { ratio: number; index: number; indexEnd: number; indexTc: number; peak: number; dec: number; sus: number; rel: number; lp: number; wet?: boolean; pumped?: boolean; tremolo?: boolean }) {
  const { ctx } = e;
  const f = mtof(midi), end = t + dur + o.rel + 0.1;
  const car = ctx.createOscillator(); car.frequency.value = f;
  const mod = ctx.createOscillator(); mod.frequency.value = f * o.ratio;
  const mg = ctx.createGain(); mg.gain.setValueAtTime(f * o.index * vel, t); mg.gain.setTargetAtTime(f * o.indexEnd, t, o.indexTc);
  mod.connect(mg); mg.connect(car.frequency);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = o.lp; lp.Q.value = 0.4;
  const g = ctx.createGain(); const peak = o.peak * vel;
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + 0.004);
  g.gain.setTargetAtTime(peak * o.sus, t + 0.004, o.dec);
  g.gain.setTargetAtTime(0, t + Math.max(dur, 0.05), o.rel / 3);
  car.connect(lp); lp.connect(g); connectOut(e, g, o);
  car.start(t); mod.start(t); car.stop(end); mod.stop(end);
}

export function note(e: VoiceEnv, voice: VoiceName, t: number, dur: number, midi: number, vel: number, from?: number) {
  switch (voice) {
    case 'rhodes': fm(e, t, dur, midi, vel, { ratio: 1, index: 2.2, indexEnd: 0.35, indexTc: 0.5, peak: 0.17, dec: 0.9, sus: 0.3, rel: 0.4, lp: 4200, wet: true }); return;
    case 'epiano': fm(e, t, dur, midi, vel, { ratio: 1, index: 1.4, indexEnd: 0.2, indexTc: 0.25, peak: 0.13, dec: 0.5, sus: 0.25, rel: 0.25, lp: 5500, wet: true, pumped: true }); return;
    case 'bell': fm(e, t, dur, midi, vel, { ratio: 3.5, index: 1.1, indexEnd: 0.05, indexTc: 0.08, peak: 0.16, dec: 0.25, sus: 0, rel: 0.3, lp: 7000, wet: true }); return;
    case 'riser': {
      const src = e.ctx.createBufferSource(); src.buffer = e.noise; src.loop = true;
      const f = e.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.5; f.frequency.setValueAtTime(300, t); f.frequency.exponentialRampToValueAtTime(9000, t + dur);
      const g = e.ctx.createGain(); g.gain.setValueAtTime(0.0005, t); g.gain.exponentialRampToValueAtTime(0.18, t + dur); g.gain.linearRampToValueAtTime(0, t + dur + 0.05);
      src.connect(f); f.connect(g); g.connect(e.mix); src.start(t); src.stop(t + dur + 0.1); return;
    }
  }
  const p = PRESETS[voice];
  if (p) synth(e, p, t, dur, midi, vel, from);
}
