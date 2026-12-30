// Procedural indoor ambience: muffled chatter + a quiet original chord bed + occasional glass clinks.
// Only Web Audio nodes from the shared context; everything is torn down on stop().
import { audio, noiseBuffer } from '../core/audio';
import type { AudioZoneDef } from './schema';

const CHORDS = [
  [110, 164.8, 220, 277.2], // A minor-ish
  [87.3, 130.8, 174.6, 220], // F
  [130.8, 196, 261.6, 329.6], // C
  [98, 146.8, 196, 246.9], // G
];

export class Ambience {
  private nodes: AudioNode[] = [];
  private sources: (AudioBufferSourceNode | OscillatorNode)[] = [];
  private out?: GainNode;
  private chatter?: GainNode;
  private musicGain?: GainNode;
  private lp?: BiquadFilterNode;
  private leak?: GainNode;
  private oscs: OscillatorNode[] = [];
  private t = 0;
  private nextClink = 2;
  private chord = 0;
  private nextChord = 0;
  private running = false;
  /** 0 when real music plays (the chord bed would clash), 1 otherwise. */
  bedScale = 1;
  private crowd = 1;
  private zone?: AudioZoneDef;
  private stopTimer?: ReturnType<typeof setTimeout>;

  get active() { return this.running; }

  start(zone: AudioZoneDef, crowd: number) {
    const a = audio();
    const nb = noiseBuffer();
    if (!a || !nb || this.running) return;
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = undefined; this.teardown(); }
    const { ctx, master } = a;
    const out = ctx.createGain();
    out.gain.value = 0;
    out.connect(master);
    this.out = out;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = zone.lowpassHz;
    lp.connect(out);
    this.lp = lp;

    // chatter: two band-passed noise layers, amplitude wobbled at syllable-ish rates
    const chatter = ctx.createGain();
    chatter.gain.value = 0;
    chatter.connect(lp);
    this.chatter = chatter;
    for (const [freq, q, rate, depth] of [[520, 0.9, 3.1, 0.5], [1250, 1.2, 4.3, 0.4]] as const) {
      const src = ctx.createBufferSource();
      src.buffer = nb;
      src.loop = true;
      src.loopStart = Math.random();
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = freq;
      bp.Q.value = q;
      const layer = ctx.createGain();
      layer.gain.value = 0.5;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = rate;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = depth * 0.5;
      lfo.connect(lfoGain).connect(layer.gain);
      src.connect(bp).connect(layer).connect(chatter);
      src.start();
      lfo.start();
      this.sources.push(src, lfo);
      this.nodes.push(bp, layer, lfoGain);
    }

    // music bed: four soft triangle voices through a low-pass
    const musicLp = ctx.createBiquadFilter();
    musicLp.type = 'lowpass';
    musicLp.frequency.value = 650;
    const music = ctx.createGain();
    music.gain.value = 0;
    musicLp.connect(music).connect(lp);
    this.musicGain = music;
    this.nodes.push(musicLp);
    for (let i = 0; i < 4; i++) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = CHORDS[0][i];
      o.detune.value = (i - 1.5) * 4;
      const g = ctx.createGain();
      g.gain.value = 0.25;
      o.connect(g).connect(musicLp);
      o.start();
      this.sources.push(o);
      this.oscs.push(o);
      this.nodes.push(g);
    }

    // street leak through the door / over the parapet (very quiet filtered noise)
    const leakSrc = ctx.createBufferSource();
    leakSrc.buffer = nb;
    leakSrc.loop = true;
    const leakLp = ctx.createBiquadFilter();
    leakLp.type = 'lowpass';
    leakLp.frequency.value = 400;
    const leak = ctx.createGain();
    leak.gain.value = 0;
    leakSrc.connect(leakLp).connect(leak).connect(out);
    leakSrc.start();
    this.sources.push(leakSrc);
    this.nodes.push(leakLp);
    this.leak = leak;

    this.nodes.push(out, lp, chatter, music, leak);
    this.running = true;
    this.crowd = crowd;
    this.zone = undefined;
    this.nextChord = this.t + 6;
    this.setZone(zone, crowd);
    out.gain.setTargetAtTime(0.5, ctx.currentTime, 0.4);
  }

  setZone(zone: AudioZoneDef, crowd: number) {
    const a = audio();
    if (!a || !this.running || !this.chatter) return;
    const now = a.ctx.currentTime;
    this.zone = zone;
    this.crowd = crowd;
    this.chatter.gain.setTargetAtTime(zone.chatter * 0.18 * (0.25 + 0.75 * crowd), now, 0.5);
    this.musicGain!.gain.setTargetAtTime(zone.music * 0.12 * this.bedScale, now, 0.5);
    this.lp!.frequency.setTargetAtTime(zone.lowpassHz, now, 0.4);
    this.leak!.gain.setTargetAtTime(zone.streetLeak * 0.1, now, 0.5);
  }

  update(dt: number) {
    const a = audio();
    if (!a || !this.running) return;
    this.t += dt;
    if (this.t >= this.nextChord) {
      this.chord = (this.chord + 1) % CHORDS.length;
      this.nextChord = this.t + 6;
      this.oscs.forEach((o, i) => o.frequency.setTargetAtTime(CHORDS[this.chord][i], a.ctx.currentTime, 0.8));
    }
    if (this.t >= this.nextClink && this.zone) {
      this.nextClink = this.t + 3 + Math.random() * 6;
      const { ctx } = a;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = 2200 + Math.random() * 1400;
      const now = ctx.currentTime;
      g.gain.setValueAtTime(0, now);
      g.gain.linearRampToValueAtTime(0.02 * this.crowd, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
      o.connect(g).connect(this.lp!);
      o.start(now);
      o.stop(now + 0.2);
      o.onended = () => { o.disconnect(); g.disconnect(); };
    }
  }

  stop() {
    const a = audio();
    if (!this.running || !a || !this.out) { this.running = false; return; }
    this.running = false;
    this.out.gain.setTargetAtTime(0, a.ctx.currentTime, 0.12);
    this.stopTimer = setTimeout(() => { this.stopTimer = undefined; this.teardown(); }, 700);
  }

  private teardown() {
    for (const s of this.sources) { try { s.stop(); } catch { /* already stopped */ } s.disconnect(); }
    for (const n of this.nodes) n.disconnect();
    this.sources = []; this.nodes = []; this.oscs = [];
    this.out = this.chatter = this.musicGain = this.lp = this.leak = undefined;
  }

  dispose() {
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = undefined; }
    this.running = false;
    this.teardown();
  }
}
