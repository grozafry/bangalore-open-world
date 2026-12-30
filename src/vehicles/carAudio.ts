import { audio, noiseBuffer } from '../core/audio';
import { clamp } from '../player/math';

// Engine (two detuned oscillators through a low-pass), tyre squeal, horn (two-tone), impact thump.

/** Engine sound parameters per vehicle type: same synth, different numbers. */
interface Engine {
  gears: number[]; // m/s at the top of each gear
  f0: number; fRange: number; // oscillator Hz at idle and added at full revs
  t1: OscillatorType; t2: OscillatorType; ratio2: number;
  lp0: number; lpRange: number; // low-pass Hz
  gain: number; // overall level
  rattle: number; // 0..1 amplitude flutter (2-stroke / diesel knock)
  rattleHz: number; // flutter rate at idle, grows with revs
}
const CAR_ENGINE: Engine = { gears: [6, 11, 16, 21, 26], f0: 28, fRange: 62, t1: 'sawtooth', t2: 'square', ratio2: 0.505, lp0: 260, lpRange: 700, gain: 1, rattle: 0, rattleHz: 20 };
const ENGINES: Record<string, Engine> = {
  hatch: CAR_ENGINE, sedan: CAR_ENGINE,
  suv: { ...CAR_ENGINE, f0: 24, fRange: 52, lp0: 220, lpRange: 560, gain: 1.15 },
  van: { ...CAR_ENGINE, gears: [5, 9, 14, 18, 22], f0: 22, fRange: 48, lp0: 200, lpRange: 500, gain: 1.2, rattle: 0.15, rattleHz: 14 },
  scooter: { gears: [9, 20], f0: 70, fRange: 140, t1: 'sawtooth', t2: 'sawtooth', ratio2: 1.5, lp0: 700, lpRange: 1400, gain: 0.8, rattle: 0.1, rattleHz: 40 },
  bike: { gears: [6, 11, 16, 22], f0: 50, fRange: 120, t1: 'sawtooth', t2: 'square', ratio2: 0.5, lp0: 500, lpRange: 1300, gain: 0.95, rattle: 0, rattleHz: 20 },
  auto: { gears: [5, 9, 14], f0: 40, fRange: 55, t1: 'square', t2: 'square', ratio2: 0.5, lp0: 450, lpRange: 900, gain: 1, rattle: 0.85, rattleHz: 22 },
  bus: { gears: [4, 8, 12, 16, 19], f0: 18, fRange: 34, t1: 'sawtooth', t2: 'sawtooth', ratio2: 0.5, lp0: 160, lpRange: 380, gain: 1.5, rattle: 0.35, rattleHz: 12 },
};

export class CarAudio {
  private nodes?: {
    osc1: OscillatorNode; osc2: OscillatorNode; lp: BiquadFilterNode; gain: GainNode;
    squealGain: GainNode; squealFilter: BiquadFilterNode;
    hornGain: GainNode; lfo: OscillatorNode; lfoDepth: GainNode;
  };
  private eng: Engine = CAR_ENGINE;
  private rpm = 0.15;
  private hornOn = false;

  private ensure() {
    if (this.nodes) return this.nodes;
    const a = audio();
    if (!a) return undefined;
    const { ctx, master } = a;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 500; lp.Q.value = 2;
    const gain = ctx.createGain(); gain.gain.value = 0;
    const osc1 = ctx.createOscillator(); osc1.type = 'sawtooth'; osc1.frequency.value = 30;
    const osc2 = ctx.createOscillator(); osc2.type = 'square'; osc2.frequency.value = 15.2;
    const g2 = ctx.createGain(); g2.gain.value = 0.5;
    osc1.connect(lp); osc2.connect(g2); g2.connect(lp); lp.connect(gain); gain.connect(master);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 20;
    const lfoDepth = ctx.createGain(); lfoDepth.gain.value = 0;
    lfo.connect(lfoDepth); lfoDepth.connect(gain.gain);
    osc1.start(); osc2.start(); lfo.start();

    const squealGain = ctx.createGain(); squealGain.gain.value = 0;
    const squealFilter = ctx.createBiquadFilter(); squealFilter.type = 'bandpass'; squealFilter.frequency.value = 1700; squealFilter.Q.value = 6;
    const nb = noiseBuffer();
    if (nb) {
      const src = ctx.createBufferSource(); src.buffer = nb; src.loop = true;
      src.connect(squealFilter); squealFilter.connect(squealGain); squealGain.connect(master); src.start();
    }

    const hornGain = ctx.createGain(); hornGain.gain.value = 0;
    const hlp = ctx.createBiquadFilter(); hlp.type = 'lowpass'; hlp.frequency.value = 1800;
    const horn1 = ctx.createOscillator(); horn1.type = 'square'; horn1.frequency.value = 410;
    const horn2 = ctx.createOscillator(); horn2.type = 'square'; horn2.frequency.value = 520;
    horn1.connect(hlp); horn2.connect(hlp); hlp.connect(hornGain); hornGain.connect(master);
    horn1.start(); horn2.start();

    this.nodes = { osc1, osc2, lp, gain, squealGain, squealFilter, hornGain, lfo, lfoDepth };
    return this.nodes;
  }

  /** Pick the engine sound for a traffic model id. */
  setProfile(modelId: string) {
    this.eng = ENGINES[modelId] ?? CAR_ENGINE;
    const n = this.nodes;
    if (n) { n.osc1.type = this.eng.t1; n.osc2.type = this.eng.t2; }
  }

  /** Call every frame while the player drives. */
  update(dt: number, speed: number, throttle: number, slip: number, horn: boolean, active: boolean) {
    const n = this.ensure();
    const a = audio();
    if (!n || !a) return;
    const t = a.ctx.currentTime;
    const sp = Math.abs(speed);
    let g = 0;
    const E = this.eng, top = E.gears;
    while (g < top.length - 1 && sp > top[g] * 0.92) g++;
    const lo = g === 0 ? 0 : top[g - 1] * 0.55;
    const target = clamp(0.18 + 0.82 * ((sp - lo) / (top[g] - lo)), 0.15, 1) + throttle * 0.08;
    this.rpm += (target - this.rpm) * Math.min(1, dt * 7);
    const f = E.f0 + this.rpm * E.fRange;
    n.osc1.frequency.setTargetAtTime(f, t, 0.04);
    n.osc2.frequency.setTargetAtTime(f * E.ratio2 * 1.01, t, 0.04);
    n.lp.frequency.setTargetAtTime(E.lp0 + this.rpm * E.lpRange + throttle * 300, t, 0.05);
    const level = active ? (0.05 + 0.07 * throttle + 0.03 * this.rpm) * E.gain : 0;
    n.gain.gain.setTargetAtTime(level, t, 0.08);
    n.lfo.frequency.setTargetAtTime(E.rattleHz * (0.6 + this.rpm), t, 0.05);
    n.lfoDepth.gain.setTargetAtTime(level * E.rattle, t, 0.05);

    n.squealGain.gain.setTargetAtTime(active ? clamp((slip - 3) / 8, 0, 1) * 0.12 * clamp(sp / 8, 0, 1) : 0, t, 0.05);
    n.squealFilter.frequency.setTargetAtTime(1400 + slip * 60, t, 0.1);

    const on = horn && active;
    if (on !== this.hornOn) {
      this.hornOn = on;
      n.hornGain.gain.setTargetAtTime(on ? 0.09 : 0, t, on ? 0.01 : 0.04);
    }
  }

  stop() {
    const a = audio();
    if (!a || !this.nodes) return;
    const t = a.ctx.currentTime;
    this.nodes.gain.gain.setTargetAtTime(0, t, 0.1);
    this.nodes.lfoDepth.gain.setTargetAtTime(0, t, 0.1);
    this.nodes.squealGain.gain.setTargetAtTime(0, t, 0.05);
    this.nodes.hornGain.gain.setTargetAtTime(0, t, 0.03);
    this.hornOn = false;
  }

  thump(strength: number) {
    const a = audio();
    if (!a) return;
    const { ctx, master } = a;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(clamp(strength / 12, 0.05, 0.4), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + 0.3);
  }

  doorSound() {
    const a = audio();
    if (!a) return;
    const { ctx, master } = a;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'square';
    o.frequency.setValueAtTime(180, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.08);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.06, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + 0.15);
  }
}
