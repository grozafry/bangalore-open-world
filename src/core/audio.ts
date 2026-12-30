/**
 * One shared Web Audio context for every system (ambience, engine, horn, footsteps).
 * Browsers start it suspended; it resumes on the first user gesture.
 * Usage: const a = audio(); if (a) { const osc = a.ctx.createOscillator(); osc.connect(a.master); }
 */
let shared: { ctx: AudioContext; master: GainNode } | undefined;

export function audio() {
  if (!shared) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return undefined;
    const ctx = new AC();
    const master = ctx.createGain();
    master.gain.value = 0.7;
    master.connect(ctx.destination);
    shared = { ctx, master };
    const resume = () => ctx.state !== 'running' && ctx.resume();
    window.addEventListener('pointerdown', resume);
    window.addEventListener('keydown', resume);
  }
  return shared;
}

/** Shared white-noise buffer (rain, tyre noise, wind). */
let noise: AudioBuffer | undefined;
export function noiseBuffer(): AudioBuffer | undefined {
  const a = audio();
  if (!a) return undefined;
  if (!noise) {
    noise = a.ctx.createBuffer(1, a.ctx.sampleRate * 2, a.ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return noise;
}
