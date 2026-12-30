// Procedural combat sounds (house style: no sample files). Each sound is synthesised once into an AudioBuffer
// (a few variants), then a shot / punch / scream only creates a buffer source, a gain and a panner, placed in the world:
// level falls off with distance, far sounds are muffled, and they pan left / right around the camera.
// The shared master bus carries the mute (M).
import { audio } from '../core/audio';

export type SoundName =
  | 'shot' | 'dry' | 'magOut' | 'magIn' | 'bolt' | 'shell' | 'punch' | 'punchHeavy' | 'whoosh' | 'flesh' | 'metal'
  | 'concrete' | 'glass' | 'fall' | 'screamM' | 'screamF' | 'groanM' | 'groanF' | 'equip';

const VARIANTS: Partial<Record<SoundName, number>> = { shot: 4, shell: 4, punch: 3, whoosh: 3, flesh: 3, metal: 3, concrete: 3, screamM: 3, screamF: 3, groanM: 2, groanF: 2 };

type Synth = (sr: number, v: number, rnd: () => number) => Float32Array;

const listener = { x: 0, y: 0, z: 0, rx: 1, rz: 0 };

/** Where the ears are (the camera) and its right vector on the ground plane. Call once a frame. */
export function setListener(x: number, y: number, z: number, yaw: number) {
  listener.x = x; listener.y = y; listener.z = z;
  listener.rx = Math.cos(yaw); listener.rz = -Math.sin(yaw);
}

const bank = new Map<SoundName, AudioBuffer[]>();
let building = false;

/** Synthesises every sound a little at a time (idle callbacks) so the first shot does not hitch. */
export function prepareSounds() {
  if (building) return;
  const a = audio();
  if (!a) return;
  building = true;
  const todo = Object.keys(SYNTHS) as SoundName[];
  const step = () => {
    const n = todo.shift();
    if (!n) return;
    build(n);
    if (todo.length) setTimeout(step, 16);
  };
  setTimeout(step, 200);
}

function build(n: SoundName): AudioBuffer[] | undefined {
  const a = audio();
  if (!a) return undefined;
  let list = bank.get(n);
  if (list) return list;
  list = [];
  const sr = a.ctx.sampleRate;
  let seed = 1234 + n.length * 77;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  for (let v = 0; v < (VARIANTS[n] ?? 1); v++) {
    const data = SYNTHS[n](sr, v, rnd);
    normalise(data, PEAK[n] ?? 0.9);
    const buf = a.ctx.createBuffer(1, data.length, sr);
    buf.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
    list.push(buf);
  }
  bank.set(n, list);
  return list;
}

/**
 * Plays a sound at a world point (undefined = at the listener, e.g. the player's own gun foley).
 * vol 0..1 at 1 m, rate = playback speed (pitch).
 */
export function play(n: SoundName, x?: number, y?: number, z?: number, vol = 1, rate = 1) {
  const a = audio();
  if (!a || a.ctx.state !== 'running') return;
  const list = build(n);
  if (!list?.length) return;
  const { ctx, master } = a;
  let g = vol, pan = 0, muffle = 0;
  if (x !== undefined && y !== undefined && z !== undefined) {
    const dx = x - listener.x, dy = y - listener.y, dz = z - listener.z;
    const d = Math.hypot(dx, dy, dz);
    g = vol * (REF / (REF + Math.max(0, d - 1)));
    if (g < 0.004) return;
    pan = d > 0.5 ? Math.max(-1, Math.min(1, (dx * listener.rx + dz * listener.rz) / d)) * 0.75 : 0;
    muffle = d > 25 ? Math.min(1, (d - 25) / 120) : 0;
  }
  const src = ctx.createBufferSource();
  src.buffer = list[Math.floor(Math.random() * list.length)];
  src.playbackRate.value = rate;
  const gain = ctx.createGain();
  gain.gain.value = g;
  let node: AudioNode = src;
  if (muffle > 0) {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 9000 - 7800 * muffle;
    src.connect(lp); node = lp;
  }
  node.connect(gain);
  if (pan) {
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    gain.connect(p); p.connect(master);
  } else gain.connect(master);
  src.start();
}

/** Reference distance: at REF metres a sound is at half level. */
const REF = 7;

const PEAK: Partial<Record<SoundName, number>> = {
  shot: 0.95, dry: 0.35, magOut: 0.4, magIn: 0.5, bolt: 0.55, shell: 0.22, punch: 0.75, punchHeavy: 0.9, whoosh: 0.3,
  flesh: 0.6, metal: 0.55, concrete: 0.5, glass: 0.5, fall: 0.6, screamM: 0.45, screamF: 0.45, groanM: 0.4, groanF: 0.4, equip: 0.35,
};

// ---------------------------------------------------------------- DSP helpers (offline)

function buf(sr: number, sec: number) { return new Float32Array(Math.ceil(sr * sec)); }

function normalise(d: Float32Array, peak: number) {
  let m = 0;
  for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i]));
  if (m < 1e-6) return;
  const k = peak / m;
  for (let i = 0; i < d.length; i++) d[i] *= k;
  // tiny fade out so nothing clicks at the end
  const f = Math.min(d.length, 64);
  for (let i = 0; i < f; i++) d[d.length - 1 - i] *= i / f;
}

/** One-pole low-pass state. */
function lp(fc: number, sr: number) {
  const a = 1 - Math.exp((-2 * Math.PI * fc) / sr);
  let y = 0;
  return (x: number) => (y += a * (x - y));
}
function hp(fc: number, sr: number) { const l = lp(fc, sr); return (x: number) => x - l(x); }

/** RBJ band-pass (constant 0 dB peak); setF retunes per sample for sweeps. */
function bp(fc: number, q: number, sr: number) {
  let b0 = 0, b2 = 0, a1 = 0, a2 = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const set = (f: number) => {
    const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr, al = Math.sin(w) / (2 * q), a0 = 1 + al;
    b0 = al / a0; b2 = -al / a0; a1 = (-2 * Math.cos(w)) / a0; a2 = (1 - al) / a0;
  };
  set(fc);
  const f = (x: number) => {
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
  f.set = set;
  return f;
}

const env = (t: number, tau: number) => (t < 0 ? 0 : Math.exp(-t / tau));
const noise = (rnd: () => number) => rnd() * 2 - 1;

/** Adds a decaying sine (optionally sweeping from f0 to f1 with time constant sw). */
function tone(d: Float32Array, sr: number, at: number, f0: number, f1: number, sw: number, tau: number, amp: number) {
  let ph = 0;
  const start = Math.floor(at * sr);
  const n = Math.min(d.length - start, Math.ceil(tau * 7 * sr));
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = f1 + (f0 - f1) * Math.exp(-t / sw);
    ph += (2 * Math.PI * f) / sr;
    d[start + i] += Math.sin(ph) * amp * env(t, tau);
  }
}

/** Adds filtered noise with an exponential envelope. */
function burst(d: Float32Array, sr: number, rnd: () => number, at: number, tau: number, amp: number, filt: (x: number) => number, attack = 0.0005) {
  const start = Math.floor(at * sr);
  const n = Math.min(d.length - start, Math.ceil((tau * 7 + attack) * sr));
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const a = t < attack ? t / attack : env(t - attack, tau);
    d[start + i] += filt(noise(rnd)) * amp * a;
  }
}

function click(d: Float32Array, sr: number, rnd: () => number, at: number, fc: number, amp: number) {
  burst(d, sr, rnd, at, 0.0025, amp, bp(fc, 1.2, sr));
  tone(d, sr, at, fc * 0.6, fc * 0.6, 1, 0.012, amp * 0.25);
}

// ---------------------------------------------------------------- the sounds

const SYNTHS: Record<SoundName, Synth> = {
  shot(sr, v, rnd) {
    const d = buf(sr, 1.0);
    const k = 1 + (v - 1.5) * 0.04;
    burst(d, sr, rnd, 0, 0.0035, 1.4, hp(1800 * k, sr), 0.0002); // supersonic crack
    burst(d, sr, rnd, 0, 0.028, 1.0, lp(2600 * k, sr), 0.0004); // muzzle blast
    tone(d, sr, 0, 170 * k, 52, 0.02, 0.055, 0.9); // chest thump
    burst(d, sr, rnd, 0.016, 0.006, 0.22, bp(3200, 2, sr)); // bolt slamming
    tone(d, sr, 0.016, 2250 * k, 2250 * k, 1, 0.02, 0.05);
    burst(d, sr, rnd, 0.002, 0.22, 0.16, lp(650, sr), 0.004); // street tail
    // slap-back from the buildings
    const echo = (delay: number, g: number, fc: number) => {
      const f = lp(fc, sr), s = Math.floor(delay * sr);
      for (let i = d.length - 1; i >= s; i--) d[i] += f(d[i - s]) * g;
    };
    echo(0.095 + v * 0.012, 0.22, 1600);
    echo(0.21 + v * 0.02, 0.1, 900);
    for (let i = 0; i < d.length; i++) d[i] = Math.tanh(d[i] * 1.5);
    return d;
  },
  dry(sr, _v, rnd) { const d = buf(sr, 0.08); click(d, sr, rnd, 0, 4200, 1); click(d, sr, rnd, 0.011, 2600, 0.6); return d; },
  magOut(sr, _v, rnd) {
    const d = buf(sr, 0.25);
    click(d, sr, rnd, 0, 3000, 1);
    burst(d, sr, rnd, 0.01, 0.05, 0.35, bp(1600, 1.5, sr), 0.02);
    return d;
  },
  magIn(sr, _v, rnd) {
    const d = buf(sr, 0.25);
    burst(d, sr, rnd, 0, 0.012, 1, bp(1300, 1.4, sr));
    tone(d, sr, 0, 420, 380, 0.05, 0.03, 0.4);
    click(d, sr, rnd, 0.045, 3600, 0.8);
    return d;
  },
  bolt(sr, _v, rnd) {
    const d = buf(sr, 0.3);
    const f = bp(1500, 1.6, sr);
    burst(d, sr, rnd, 0, 0.04, 0.35, (x) => { return f(x); }, 0.05);
    click(d, sr, rnd, 0.055, 2800, 0.7);
    burst(d, sr, rnd, 0.13, 0.01, 1, bp(2100, 1.3, sr));
    tone(d, sr, 0.13, 1900, 1900, 1, 0.03, 0.15);
    return d;
  },
  shell(sr, v, rnd) {
    const d = buf(sr, 0.3);
    const k = 1 + v * 0.07;
    tone(d, sr, 0, 3650 * k, 3650 * k, 1, 0.07, 0.5);
    tone(d, sr, 0, 5900 * k, 5900 * k, 1, 0.045, 0.35);
    tone(d, sr, 0, 8300 * k, 8300 * k, 1, 0.03, 0.25);
    tone(d, sr, 0.06, 3650 * k, 3650 * k, 1, 0.04, 0.2); // second little bounce
    burst(d, sr, rnd, 0, 0.002, 0.5, hp(3000, sr));
    return d;
  },
  punch(sr, v, rnd) {
    const d = buf(sr, 0.3);
    tone(d, sr, 0, 120 + v * 10, 48, 0.02, 0.05, 1);
    burst(d, sr, rnd, 0, 0.012, 0.9, bp(1100 + v * 200, 0.9, sr), 0.0008); // skin slap
    burst(d, sr, rnd, 0.002, 0.07, 0.25, lp(500, sr), 0.004); // cloth / body
    return d;
  },
  punchHeavy(sr, _v, rnd) {
    const d = buf(sr, 0.4);
    tone(d, sr, 0, 105, 40, 0.03, 0.08, 1);
    burst(d, sr, rnd, 0, 0.016, 1, bp(900, 0.8, sr), 0.0008);
    burst(d, sr, rnd, 0.003, 0.11, 0.35, lp(420, sr), 0.006);
    burst(d, sr, rnd, 0.006, 0.02, 0.3, bp(2400, 3, sr));
    return d;
  },
  whoosh(sr, v, rnd) {
    const len = 0.24 + v * 0.03;
    const d = buf(sr, len);
    const f = bp(600, 1.8, sr);
    for (let i = 0; i < d.length; i++) {
      const t = i / d.length;
      f.set(450 + 1400 * Math.sin(Math.PI * t) ** 2);
      d[i] = f(noise(rnd)) * Math.sin(Math.PI * t) ** 1.5;
    }
    return d;
  },
  flesh(sr, v, rnd) {
    const d = buf(sr, 0.3);
    tone(d, sr, 0, 140 + v * 15, 55, 0.02, 0.045, 0.8);
    burst(d, sr, rnd, 0, 0.03, 1, lp(900, sr), 0.0006);
    burst(d, sr, rnd, 0.004, 0.035, 0.5, bp(650 + v * 90, 4, sr)); // wet squelch
    burst(d, sr, rnd, 0, 0.004, 0.5, hp(2500, sr));
    return d;
  },
  metal(sr, v, rnd) {
    const d = buf(sr, 0.6);
    const k = 1 + v * 0.11;
    burst(d, sr, rnd, 0, 0.008, 1, bp(2600 * k, 1, sr));
    tone(d, sr, 0, 1750 * k, 1750 * k, 1, 0.22, 0.35);
    tone(d, sr, 0, 2930 * k, 2930 * k, 1, 0.14, 0.25);
    tone(d, sr, 0, 4170 * k, 4170 * k, 1, 0.09, 0.18);
    tone(d, sr, 0, 620 * k, 560 * k, 0.05, 0.08, 0.3);
    return d;
  },
  concrete(sr, v, rnd) {
    const d = buf(sr, 0.35);
    burst(d, sr, rnd, 0, 0.005, 1, hp(1500 + v * 300, sr), 0.0002);
    burst(d, sr, rnd, 0.001, 0.04, 0.4, lp(1200, sr));
    for (let k = 0; k < 7; k++) click(d, sr, rnd, 0.01 + rnd() * 0.16, 2500 + rnd() * 3500, 0.12 + rnd() * 0.12); // debris
    return d;
  },
  glass(sr, _v, rnd) {
    const d = buf(sr, 0.7);
    burst(d, sr, rnd, 0, 0.06, 0.9, hp(2800, sr), 0.0005);
    for (let k = 0; k < 22; k++) {
      const f = 3500 + rnd() * 6000, at = rnd() * 0.35;
      tone(d, sr, at, f, f, 1, 0.02 + rnd() * 0.05, 0.12 + rnd() * 0.15);
    }
    return d;
  },
  fall(sr, _v, rnd) {
    const d = buf(sr, 0.45);
    tone(d, sr, 0, 85, 42, 0.04, 0.09, 1);
    burst(d, sr, rnd, 0, 0.07, 0.6, lp(380, sr), 0.004);
    burst(d, sr, rnd, 0.09, 0.05, 0.35, lp(500, sr), 0.004); // second contact (limbs)
    return d;
  },
  screamM: (sr, v, rnd) => voice(sr, rnd, { f0: 230 + v * 25, rise: 1.45, len: 0.85 + v * 0.12, formants: [760, 1250, 2550], breath: 0.25 }),
  screamF: (sr, v, rnd) => voice(sr, rnd, { f0: 420 + v * 40, rise: 1.4, len: 0.9 + v * 0.1, formants: [900, 1420, 2900], breath: 0.22 }),
  groanM: (sr, v, rnd) => voice(sr, rnd, { f0: 118 + v * 12, rise: 0.8, len: 0.55, formants: [520, 900, 2400], breath: 0.4 }),
  groanF: (sr, v, rnd) => voice(sr, rnd, { f0: 230 + v * 20, rise: 0.8, len: 0.5, formants: [600, 1000, 2700], breath: 0.4 }),
  equip(sr, _v, rnd) { const d = buf(sr, 0.2); click(d, sr, rnd, 0, 2400, 0.8); burst(d, sr, rnd, 0.02, 0.04, 0.3, bp(1200, 1, sr), 0.02); click(d, sr, rnd, 0.09, 3400, 0.6); return d; },
};

/** A shout through three formant filters: glottal pulse train with pitch rise / fall, jitter and breath. */
function voice(sr: number, rnd: () => number, o: { f0: number; rise: number; len: number; formants: number[]; breath: number }) {
  const d = buf(sr, o.len + 0.1);
  const fs = o.formants.map((f, i) => bp(f, i === 0 ? 5 : 8, sr));
  const gains = [1, 0.7, 0.35];
  const br = bp(o.formants[1], 2, sr);
  let ph = 0, jit = 0;
  const n = Math.floor(o.len * sr);
  for (let i = 0; i < n; i++) {
    const t = i / n;
    // pitch: jumps up, wavers, falls off at the end
    const contour = 1 + (o.rise - 1) * Math.sin(Math.PI * Math.min(1, t * 1.6)) - 0.25 * Math.max(0, t - 0.7);
    if (i % 200 === 0) jit = (rnd() - 0.5) * 0.04;
    const f = o.f0 * contour * (1 + jit + 0.02 * Math.sin(i / sr * 2 * Math.PI * 6.5));
    ph += f / sr;
    if (ph >= 1) ph -= 1;
    const src = (ph < 0.6 ? Math.sin((ph / 0.6) * Math.PI) : 0) * 2 - 0.7; // glottal pulse
    const a = Math.min(1, t * 14) * Math.min(1, (1 - t) * 4);
    let y = 0;
    for (let k = 0; k < 3; k++) y += fs[k](src) * gains[k];
    y += br(noise(rnd)) * o.breath;
    d[i] = Math.tanh(y * 2.2) * a;
  }
  return d;
}
