import { audio, noiseBuffer } from '../core/audio';
import { startMusic, type MusicHandle, type MusicStyle } from '../audio/music';
import { isMuted } from '../environment/ambience';
import { clamp } from '../player/math';

/**
 * In-vehicle radio: original procedural stations (see audio/music.ts), tuning static between them,
 * ducking under the engine, and a rare radio-jockey line via speechSynthesis (en-IN voice, if the browser has one).
 */
interface Station { name: string; style: MusicStyle }
const STATIONS: Station[] = [
  { name: 'Filmi Hits', style: 'radio_filmi' },
  { name: 'Namma Folk FM', style: 'radio_kannada_folk' },
  { name: 'Carnatic Classics', style: 'radio_carnatic' },
  { name: 'Night Drive Beats', style: 'radio_edm' },
  { name: 'Highway Rock', style: 'radio_classic_rock' },
  { name: 'Lo-fi Lane', style: 'cafe_lofi' },
  { name: 'Pop Express', style: 'fastfood_pop' },
];
const JOCKEY_LINES = [
  'You are listening to {n}, keeping Indiranagar company.',
  'This is {n}. Stay tuned, more music coming right up.',
  'That was a good one. You are tuned to {n}.',
  'Drive safe out there. {n}, all day, all night.',
];

export function createRadio(toast: (msg: string) => void) {
  let bus: GainNode | undefined;
  let music: MusicHandle | undefined;
  let on = false;
  let idx = 0;
  let base = 0.8; // per-vehicle level (bus drivers keep it low)
  let duck = 1;
  let speaking = false;
  let jockeyIn = 0;
  let switchTimer: ReturnType<typeof setTimeout> | undefined;

  function ensureBus() {
    if (bus) return bus;
    const a = audio();
    if (!a) return undefined;
    const { ctx, master } = a;
    // car-speaker band limiting
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 130;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5200;
    bus = ctx.createGain(); bus.gain.value = 0;
    bus.connect(hp); hp.connect(lp); lp.connect(master);
    return bus;
  }

  /** Short burst of tuning static with a sweeping whistle. */
  function static_() {
    const a = audio(), nb = noiseBuffer(), b = ensureBus();
    if (!a || !nb || !b) return;
    const { ctx } = a, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = nb;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.8;
    bp.frequency.setValueAtTime(1200, t); bp.frequency.linearRampToValueAtTime(4200, t + 0.2); bp.frequency.linearRampToValueAtTime(1800, t + 0.38);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.16 * base, t + 0.04); g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    src.connect(bp); bp.connect(g); g.connect(b); src.start(t, Math.random(), 0.45);
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(700, t); o.frequency.exponentialRampToValueAtTime(1900, t + 0.25);
    const og = ctx.createGain(); og.gain.setValueAtTime(0.012, t); og.gain.exponentialRampToValueAtTime(0.0005, t + 0.3);
    o.connect(og); og.connect(b); o.start(t); o.stop(t + 0.32);
  }

  function play(first: boolean) {
    const b = ensureBus();
    if (!b) return;
    music?.stop(0.15);
    music = undefined;
    if (switchTimer) clearTimeout(switchTimer);
    if (!first) static_();
    switchTimer = setTimeout(() => {
      if (!on) return;
      music = startMusic(STATIONS[idx].style, { out: b, seed: 1000 + idx * 7919, gain: 0.0001 });
      music?.setGain(1);
    }, first ? 0 : 320);
  }

  function announce() { toast(`Radio ${idx + 1}: ${STATIONS[idx].name}`); }

  function speak() {
    const ss = window.speechSynthesis;
    if (!ss || isMuted()) return;
    const voice = ss.getVoices().find((v) => /en[-_]IN/i.test(v.lang));
    if (!voice) return; // no Indian-English voice: stay silent
    const u = new SpeechSynthesisUtterance(JOCKEY_LINES[Math.floor(Math.random() * JOCKEY_LINES.length)].replace('{n}', STATIONS[idx].name));
    u.voice = voice; u.lang = voice.lang; u.volume = 0.5 * base; u.rate = 1;
    u.onstart = () => { speaking = true; };
    u.onend = u.onerror = () => { speaking = false; };
    ss.speak(u);
  }

  return {
    /** Player got into a vehicle (traffic model id: hatch, sedan, suv, van, scooter, bike, auto, bus). */
    enter(modelId: string) {
      if (modelId === 'scooter' || modelId === 'bike') return;
      if (modelId === 'auto') { idx = Math.random() < 0.5 ? 0 : 1; base = 0.8; }
      else if (modelId === 'bus') { idx = 0; base = 0.35; }
      else { idx = Math.floor(Math.random() * STATIONS.length); base = 0.8; }
      on = true; jockeyIn = 40 + Math.random() * 40;
      play(true);
      announce();
    },
    exit() {
      if (!on) return;
      on = false;
      if (switchTimer) clearTimeout(switchTimer);
      music?.stop(0.8);
      music = undefined;
      window.speechSynthesis?.cancel();
      speaking = false;
    },
    next() {
      if (!on) return;
      idx = (idx + 1) % STATIONS.length;
      play(false);
      announce();
    },
    /** Every frame while driving: speed in m/s, throttle 0..1. */
    update(dt: number, speed: number, throttle: number) {
      const a = audio();
      if (!on || !bus || !a) return;
      const engine = clamp(0.25 + Math.abs(speed) / 22 + throttle * 0.15, 0, 1);
      duck = 1 - 0.3 * engine;
      bus.gain.setTargetAtTime(base * duck * (speaking ? 0.45 : 1), a.ctx.currentTime, 0.15);
      jockeyIn -= dt;
      if (jockeyIn <= 0) { jockeyIn = 120 + Math.random() * 60; speak(); }
    },
    dispose() { this.exit(); },
  };
}
