import { audio, noiseBuffer } from '../core/audio';

/** Ambient road hum (filtered noise scaled by nearby traffic) plus horns. */
export class TrafficAudio {
  private hum?: GainNode;
  private filter?: BiquadFilterNode;
  private level = 0;
  private distantTimer = 8 + Math.random() * 10;
  private lastHorn = -10;
  private clock = 0;

  private ensure(): boolean {
    if (this.hum) return true;
    const a = audio();
    const nb = noiseBuffer();
    if (!a || !nb) return false;
    const src = a.ctx.createBufferSource();
    src.buffer = nb;
    src.loop = true;
    const f = a.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 260;
    const g = a.ctx.createGain();
    g.gain.value = 0;
    src.connect(f); f.connect(g); g.connect(a.master);
    src.start();
    this.hum = g; this.filter = f;
    return true;
  }

  /** nearCount = vehicles within ~50 m, nearSpeed = their mean speed (m/s). */
  update(dt: number, nearCount: number, nearSpeed: number) {
    this.clock += dt;
    if (!this.ensure() || !this.hum || !this.filter) return;
    const target = Math.min(0.09, nearCount * 0.007) * (0.5 + Math.min(1, nearSpeed / 8) * 0.5);
    this.level += (target - this.level) * Math.min(1, dt * 1.5);
    this.hum.gain.value = this.level;
    this.filter.frequency.value = 200 + Math.min(1, nearSpeed / 10) * 250;
    this.distantTimer -= dt;
    if (this.distantTimer <= 0) {
      this.distantTimer = 9 + Math.random() * 16;
      if (nearCount > 2) this.horn(0.025 + Math.random() * 0.02, 0.9 + Math.random() * 0.5, true);
    }
  }

  /** volume 0..~0.2; pitch multiplier; muffled = distant. Rate-limited. */
  horn(volume: number, pitch = 1, muffled = false) {
    const a = audio();
    if (!a || a.ctx.state !== 'running' || volume < 0.004) return;
    if (this.clock - this.lastHorn < 0.4) return;
    this.lastHorn = this.clock;
    const t = a.ctx.currentTime;
    const g = a.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(volume, t + 0.03);
    g.gain.setValueAtTime(volume, t + 0.22);
    g.gain.linearRampToValueAtTime(0, t + 0.3);
    const f = a.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = muffled ? 700 : 2200;
    f.connect(g); g.connect(a.master);
    for (const hz of [370 * pitch, 466 * pitch]) {
      const o = a.ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = hz;
      o.connect(f);
      o.start(t);
      o.stop(t + 0.32);
    }
  }
}
