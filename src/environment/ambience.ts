import { audio, noiseBuffer } from '../core/audio';

export interface AmbienceMix {
  city: number; birds: number; crickets: number; rainVol: number;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

export function isMuted(): boolean {
  const v = localStorage.getItem('muted');
  return v === '1' || v === 'true';
}
export function setMuted(m: boolean) {
  localStorage.setItem('muted', m ? '1' : '0');
}

/**
 * Procedural ambience (no files): filtered-noise city bed, rain loop, birds, crickets and a very rare
 * distant temple bell / pressure horn. Levels follow the environment preset via update(mix).
 * Mute (localStorage 'muted', key M) silences the shared master bus so every game sound is muted.
 */
export function createAmbience() {
  let built = false;
  let bus: GainNode;
  let cityGain: GainNode, rumbleGain: GainNode, rainGain: GainNode, rainLowGain: GainNode, cricketGain: GainNode;
  let masterBase = 0.7;
  let birdTimer = 2;
  let rareTimer = rand(25, 60);
  let hidden = document.hidden;

  const onVis = () => { hidden = document.hidden; };
  document.addEventListener('visibilitychange', onVis);

  function loop(a: NonNullable<ReturnType<typeof audio>>, buf: AudioBuffer) {
    const s = a.ctx.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.start(0, Math.random() * buf.duration);
    return s;
  }

  function build() {
    const a = audio();
    const buf = noiseBuffer();
    if (!a || !buf) return false;
    const c = a.ctx;
    masterBase = a.master.gain.value || 0.7;
    bus = c.createGain();
    bus.gain.value = 0;
    bus.connect(a.master);

    // city bed: low-passed noise (traffic wash) + deeper rumble, slow swell
    cityGain = c.createGain(); cityGain.gain.value = 0;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520; lp.Q.value = 0.5;
    loop(a, buf).connect(lp); lp.connect(cityGain); cityGain.connect(bus);
    rumbleGain = c.createGain(); rumbleGain.gain.value = 0;
    const lp2 = c.createBiquadFilter(); lp2.type = 'lowpass'; lp2.frequency.value = 130;
    loop(a, buf).connect(lp2); lp2.connect(rumbleGain); rumbleGain.connect(bus);
    const lfo = c.createOscillator(); lfo.frequency.value = 0.09;
    const lfoDepth = c.createGain(); lfoDepth.gain.value = 0.012;
    lfo.connect(lfoDepth); lfoDepth.connect(cityGain.gain); lfo.start();

    // rain: hiss + low patter
    rainGain = c.createGain(); rainGain.gain.value = 0;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 900;
    const lp3 = c.createBiquadFilter(); lp3.type = 'lowpass'; lp3.frequency.value = 7000;
    loop(a, buf).connect(hp); hp.connect(lp3); lp3.connect(rainGain); rainGain.connect(bus);
    rainLowGain = c.createGain(); rainLowGain.gain.value = 0;
    const lp4 = c.createBiquadFilter(); lp4.type = 'lowpass'; lp4.frequency.value = 320;
    loop(a, buf).connect(lp4); lp4.connect(rainLowGain); rainLowGain.connect(bus);

    // crickets: three detuned carriers, AM-chirped (13 Hz) and gated in slow phrases
    cricketGain = c.createGain(); cricketGain.gain.value = 0; cricketGain.connect(bus);
    [[4100, 11, 0.37], [4450, 13.5, 0.51], [4800, 15, 0.43]].forEach(([f, am, gate]) => {
      const osc = c.createOscillator(); osc.frequency.value = f;
      const amG = c.createGain(); amG.gain.value = 0.5;
      const amO = c.createOscillator(); amO.frequency.value = am;
      const amD = c.createGain(); amD.gain.value = 0.5;
      amO.connect(amD); amD.connect(amG.gain);
      const gateG = c.createGain(); gateG.gain.value = 0.5;
      const gateO = c.createOscillator(); gateO.frequency.value = gate;
      const gateD = c.createGain(); gateD.gain.value = 0.5;
      gateO.connect(gateD); gateD.connect(gateG.gain);
      osc.connect(amG); amG.connect(gateG); gateG.connect(cricketGain);
      osc.start(); amO.start(); gateO.start();
    });
    return true;
  }

  function chirp(volume: number) {
    const a = audio();
    if (!a || volume < 0.02) return;
    const c = a.ctx;
    const pan = c.createStereoPanner(); pan.pan.value = rand(-0.8, 0.8); pan.connect(bus);
    let t = c.currentTime + 0.02;
    const notes = 2 + Math.floor(Math.random() * 4);
    const base = rand(2200, 4200);
    for (let i = 0; i < notes; i++) {
      const dur = rand(0.06, 0.14);
      const osc = c.createOscillator(); osc.type = 'sine';
      const g = c.createGain();
      const f0 = base * rand(0.9, 1.15);
      osc.frequency.setValueAtTime(f0, t);
      osc.frequency.exponentialRampToValueAtTime(f0 * rand(0.7, 1.5), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.035 * volume, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g); g.connect(pan);
      osc.start(t); osc.stop(t + dur + 0.02);
      t += dur + rand(0.04, 0.09);
    }
  }

  function bell(volume: number) {
    const a = audio();
    if (!a) return;
    const c = a.ctx;
    const out = c.createGain(); out.gain.value = 0.05 * volume;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400;
    out.connect(lp); lp.connect(bus);
    const strikes = 2 + Math.floor(Math.random() * 3);
    let t = c.currentTime + 0.05;
    const base = rand(330, 460);
    for (let s = 0; s < strikes; s++) {
      [[1, 1], [2.0, 0.55], [2.76, 0.4], [5.4, 0.2], [8.9, 0.1]].forEach(([r, amp], i) => {
        const osc = c.createOscillator(); osc.frequency.value = base * r;
        const g = c.createGain();
        g.gain.setValueAtTime(amp, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 4 / (i + 1) + 0.6);
        osc.connect(g); g.connect(out);
        osc.start(t); osc.stop(t + 5);
      });
      t += rand(0.9, 2.0);
    }
  }

  function horn(volume: number) {
    const a = audio();
    if (!a) return;
    const c = a.ctx;
    const t = c.currentTime + 0.05;
    const dur = rand(0.8, 1.5);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.045 * volume, t + 0.18);
    g.gain.setValueAtTime(0.045 * volume, t + dur);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.4);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520;
    [175, 221].forEach((f) => {
      const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f * rand(0.97, 1.03);
      o.connect(lp); o.start(t); o.stop(t + dur + 0.5);
    });
    lp.connect(g); g.connect(bus);
  }

  return {
    update(dt: number, mix: AmbienceMix, indoors: boolean) {
      if (!built) {
        const a = audio();
        if (!a || a.ctx.state !== 'running') return; // wait for a user gesture
        built = build();
        if (!built) return;
        this.applyMute();
      }
      const a = audio()!;
      const c = a.ctx;
      const now = c.currentTime;
      const damp = indoors ? 0.35 : 1;
      const tc = 0.4;
      bus.gain.setTargetAtTime(hidden ? 0 : 1, now, 0.1);
      cityGain.gain.setTargetAtTime(0.16 * mix.city * (indoors ? 0.6 : 1), now, tc);
      rumbleGain.gain.setTargetAtTime(0.12 * mix.city * (indoors ? 0.6 : 1), now, tc);
      rainGain.gain.setTargetAtTime(0.2 * mix.rainVol * damp, now, tc);
      rainLowGain.gain.setTargetAtTime(0.1 * mix.rainVol * damp, now, tc);
      cricketGain.gain.setTargetAtTime(0.02 * mix.crickets * damp, now, tc);

      if (c.state !== 'running') return;
      birdTimer -= dt;
      if (birdTimer <= 0) {
        birdTimer = rand(1.5, 6);
        chirp(mix.birds * damp);
      }
      rareTimer -= dt;
      if (rareTimer <= 0) {
        rareTimer = rand(45, 120);
        if (mix.rainVol < 0.5 && !indoors) {
          if (mix.crickets < 0.6 && Math.random() < 0.5) bell(1);
          else if (mix.city > 0.3) horn(1);
        }
      }
    },
    applyMute() {
      const a = audio();
      if (!a) return;
      a.master.gain.setTargetAtTime(isMuted() ? 0 : masterBase, a.ctx.currentTime, 0.05);
    },
    dispose() {
      document.removeEventListener('visibilitychange', onVis);
    },
  };
}
