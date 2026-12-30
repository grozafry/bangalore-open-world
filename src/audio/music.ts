/**
 * Original procedural music, generated at runtime (no samples, no recordings, no real songs).
 * startMusic(style, { out, seed, gain, muffled }) plays a looping, seeded song into `out` (default: shared master,
 * so the M key mute applies). Songs come from sequencer.ts; sounds from voices.ts.
 * Cost: ~15 persistent nodes + a few short-lived nodes per note; scheduled one bar ahead from a 100 ms timer.
 */
import { audio, noiseBuffer } from '../core/audio';
import { BAR_STEPS, generateSong, type MusicStyle } from './sequencer';
import { drum, mtof, note, type VoiceEnv } from './voices';

export type { MusicStyle } from './sequencer';
export interface MusicHandle { stop(fadeS?: number): void; setGain(g: number): void; readonly style: MusicStyle }

const LEVEL = 0.5; // headroom vs the other game sounds
const LOOKAHEAD = 0.7; // seconds

/** Starts original procedurally generated music into `out` (defaults to the shared master). seed varies the tune. */
export function startMusic(style: MusicStyle, opts: { out?: AudioNode; seed?: number; gain?: number; muffled?: boolean } = {}): MusicHandle | undefined {
  const a = audio();
  const nb = noiseBuffer();
  if (!a || !nb) return undefined;
  const noise: AudioBuffer = nb;
  const { ctx } = a;
  const out = opts.out ?? a.master;
  const song = generateSong(style, opts.seed ?? 1);
  const stepDur = 60 / song.bpm / 4;
  const barDur = stepDur * BAR_STEPS;
  let level = (opts.gain ?? 1) * LEVEL * (opts.muffled ? 0.8 : 1);

  // ---- persistent graph: voices -> mix -> compressor -> bus -> [muffle lowpass] -> out
  const mix = ctx.createGain();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16; comp.ratio.value = 4; comp.attack.value = 0.01; comp.release.value = 0.2;
  const bus = ctx.createGain(); bus.gain.value = level;
  mix.connect(comp); comp.connect(bus);
  let tail: AudioNode = bus;
  let muffle: BiquadFilterNode | undefined;
  if (opts.muffled) {
    muffle = ctx.createBiquadFilter(); muffle.type = 'lowpass'; muffle.frequency.value = 520; muffle.Q.value = 0.6;
    bus.connect(muffle); tail = muffle;
  }
  tail.connect(out);

  const pump = ctx.createGain(); pump.connect(mix);
  // dotted-eighth echo for lead / pluck voices
  const send = ctx.createGain(); send.gain.value = 0.22;
  const delay = ctx.createDelay(1.5); delay.delayTime.value = Math.min(1.4, stepDur * 3);
  const fb = ctx.createGain(); fb.gain.value = 0.34;
  const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2400;
  send.connect(delay); delay.connect(dlp); dlp.connect(fb); fb.connect(delay); dlp.connect(mix);
  // guitar distortion bus
  const dist = ctx.createGain(); dist.gain.value = 2.2;
  const shaper = ctx.createWaveShaper();
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) { const x = (i / (curve.length - 1)) * 2 - 1; curve[i] = Math.tanh(x * 3.5) * 0.8; }
  shaper.curve = curve;
  const dlp2 = ctx.createBiquadFilter(); dlp2.type = 'lowpass'; dlp2.frequency.value = 3600;
  const dout = ctx.createGain(); dout.gain.value = 0.35;
  dist.connect(shaper); shaper.connect(dlp2); dlp2.connect(dout); dout.connect(mix);
  dout.connect(send);

  const env: VoiceEnv = { ctx, mix, pump, send, dist, noise, tonicHz: mtof(song.tonic) };
  const sources: AudioScheduledSourceNode[] = [];
  if (song.crackle) { // vinyl hiss; pops are scheduled per bar
    const src = ctx.createBufferSource(); src.buffer = noise; src.loop = true;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 4500;
    const g = ctx.createGain(); g.gain.value = 0.012;
    src.connect(hp); hp.connect(g); g.connect(mix); src.start(0, Math.random() * 1.5); sources.push(src);
  }

  // ---- scheduler
  let barIdx = 0;
  let barStart = ctx.currentTime + 0.15;
  let alive = true;

  function scheduleBar(i: number, t0: number) {
    const bar = song.bars[i];
    const when = (step: number) => {
      const half = song.swingGrid / 2;
      const swung = Number.isInteger(step) && step % song.swingGrid === half ? song.swing * half : 0;
      return t0 + (step + swung) * stepDur;
    };
    for (const h of bar.drums) {
      const t = when(h.step);
      drum(env, song.kit, h.lane, t, h.vel);
      if (song.pump && h.lane === 'k') {
        pump.gain.setValueAtTime(0.28, t);
        pump.gain.linearRampToValueAtTime(1, t + stepDur * 3.2);
      }
    }
    for (const n of bar.notes) note(env, n.voice, when(n.step), n.dur * stepDur, n.midi, n.vel, n.from);
    if (song.crackle) {
      for (let k = 0; k < 4; k++) {
        const src = ctx.createBufferSource(); src.buffer = noise;
        const g = ctx.createGain(); g.gain.value = 0.02 + Math.random() * 0.05;
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1500;
        src.connect(hp); hp.connect(g); g.connect(mix);
        src.start(t0 + Math.random() * barDur, Math.random() * 1.5, 0.006 + Math.random() * 0.01);
      }
    }
  }

  function tick() {
    if (!alive) return;
    const now = ctx.currentTime;
    // tab was throttled: skip bars that are already over instead of firing them all at once
    while (barStart + barDur < now) advance();
    while (barStart < now + LOOKAHEAD) { scheduleBar(barIdx, barStart); advance(); }
  }
  function advance() {
    barStart += barDur;
    barIdx++;
    if (barIdx >= song.bars.length) barIdx = song.loopStart;
  }
  tick();
  const timer = setInterval(tick, 100);

  let stopped = false;
  return {
    style,
    setGain(g: number) {
      level = g * LEVEL * (opts.muffled ? 0.8 : 1);
      if (!stopped) bus.gain.setTargetAtTime(level, ctx.currentTime, 0.08);
    },
    stop(fadeS = 0.4) {
      if (stopped) return;
      stopped = true; alive = false;
      clearInterval(timer);
      const done = () => { try { tail.disconnect(); bus.disconnect(); } catch { /* already gone */ } for (const s of sources) { try { s.stop(); } catch { /* ended */ } } };
      if (fadeS <= 0) done();
      else {
        bus.gain.cancelScheduledValues(ctx.currentTime);
        bus.gain.setTargetAtTime(0, ctx.currentTime, fadeS / 4);
        setTimeout(done, fadeS * 1000 + 150);
      }
    },
  };
}
