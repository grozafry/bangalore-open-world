import * as THREE from 'three';
import { audio, noiseBuffer } from '../core/audio';
import { MeshBuilder, type RGB } from './mesh';
import { boardGeometry, canvasTexture, fitText, LATIN_FONT, signMaterial, structureMaterial } from './gfx';
import { METRO, sampleAt, type MetroPlan } from './metroPlan';

// Original six-coach metro train: brushed stainless body with a purple band, four sliding doors a side, cab cars at both ends.
// Coach frame: origin on top of rail, -Z = front, +X right.
const COACH = 21.6; // coupled length
const BODY_L = 20.8, BODY_W = 2.88;
const SILVER: RGB = [0.76, 0.78, 0.8];
const SILVER_D: RGB = [0.6, 0.62, 0.65];
const PURPLE: RGB = [0.42, 0.15, 0.56];
const GLASS: RGB = [0.07, 0.09, 0.12];
const DARK: RGB = [0.08, 0.08, 0.09];
const UNDER: RGB = [0.16, 0.16, 0.17];
const INTERIOR_GLOW: RGB = [0.75, 0.75, 0.68];
const HEAD: RGB = [1.6, 1.5, 1.2];
const DOORS_Z = [-7.2, -2.4, 2.4, 7.2];

function coachGeometry(cab: boolean): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const hl = BODY_L / 2, yb = 0.95, yt = 4.0, w = BODY_W;
  const front = cab ? -hl + 1.6 : -hl;
  // body shell
  b.loft([{ z: front, w, yb, yt, c: 0.3, wt: w - 0.3 }, { z: hl, w, yb, yt, c: 0.3, wt: w - 0.3 }], SILVER, 0, undefined, !cab, true);
  if (cab) {
    // sloped nose: purple mask, big windscreen, headlights
    b.loft([
      { z: -hl - 0.05, w: w - 0.25, yb: yb + 0.05, yt: 3.0, c: 0.4, wt: w - 0.6 },
      { z: -hl + 0.6, w: w - 0.05, yb, yt: 3.65, c: 0.35, wt: w - 0.4 },
      { z: front, w, yb, yt, c: 0.3, wt: w - 0.3 },
    ], PURPLE, 0, undefined, true, false);
    b.quad([-1.15, 2.3, -hl + 0.12], [1.15, 2.3, -hl + 0.12], [1.12, 3.55, -hl + 0.72], [-1.12, 3.55, -hl + 0.72], GLASS, 0, undefined, [0, 0.5, -1]);
    for (const s of [-1, 1]) {
      b.box(s * 0.95, 1.55, -hl - 0.03, 0.42, 0.16, 0.08, [0.9, 0.9, 0.85], 0, HEAD);
      b.box(s * 1.2, 1.3, -hl, 0.14, 0.1, 0.08, [0.6, 0.05, 0.05], 0, [0.8, 0.05, 0.03]);
    }
    b.box(0, 1.05, -hl - 0.1, w - 0.4, 0.35, 0.3, DARK); // coupler / skirt
  } else {
    for (const z of [-hl - 0.15, hl + 0.15]) b.box(0, 2.3, z, 1.5, 2.6, 0.3, DARK); // gangway bellows
  }
  b.box(0, 2.3, hl + 0.15, 1.5, 2.6, 0.3, DARK);
  for (const s of [-1, 1]) {
    const x = s * (w / 2 + 0.004);
    // purple band under the windows and a thin one at the cantrail
    b.box(x, 1.55, (front + hl) / 2, 0.01, 0.42, hl - front - 0.2, PURPLE);
    b.box(x, 3.55, (front + hl) / 2, 0.01, 0.1, hl - front - 0.2, PURPLE);
    // windows between the doors (lit at night from inside)
    const bays: [number, number][] = [[front + 0.5, DOORS_Z[0] - 0.9], [DOORS_Z[0] + 0.9, DOORS_Z[1] - 0.9], [DOORS_Z[1] + 0.9, DOORS_Z[2] - 0.9], [DOORS_Z[2] + 0.9, DOORS_Z[3] - 0.9], [DOORS_Z[3] + 0.9, hl - 0.5]];
    for (const [z0, z1] of bays) if (z1 - z0 > 0.6) b.box(x + s * 0.003, 2.55, (z0 + z1) / 2, 0.01, 1.0, z1 - z0, GLASS, 0, INTERIOR_GLOW);
    for (const dz of DOORS_Z) {
      b.box(x + s * 0.004, 2.15, dz, 0.012, 2.05, 1.42, SILVER_D);
      b.box(x + s * 0.008, 2.15, dz, 0.012, 2.05, 0.03, DARK); // door split
      for (const k of [-1, 1]) b.box(x + s * 0.009, 2.55, dz + k * 0.35, 0.012, 0.9, 0.5, GLASS, 0, INTERIOR_GLOW);
      b.box(x + s * 0.01, 3.32, dz, 0.012, 0.07, 0.22, [0.6, 0.3, 0.05], 0, [0.9, 0.4, 0.05]); // door light
    }
  }
  // roof: AC pods
  for (const z of [-hl * 0.55, hl * 0.55]) b.taper(yt, yt + 0.32, 0, z, 2.0, 2.6, 0, z, 1.7, 2.3, SILVER_D);
  // underframe, equipment, bogies
  b.box(0, 0.78, 0, w - 0.5, 0.35, BODY_L - 1, UNDER);
  for (const z of [-3.5, 0, 3.5]) b.box(0, 0.5, z, 1.8, 0.4, 2.0, DARK);
  for (const bz of [-hl + 3.2, hl - 3.2]) {
    b.box(0, 0.55, bz, 2.2, 0.3, 2.6, UNDER);
    for (const az of [-1.05, 1.05]) for (const s of [-1, 1]) {
      b.limb([s * 0.62, 0.43, bz + az], [s * 0.78, 0.43, bz + az], 0.43, 0.43, 12, [0.25, 0.25, 0.26]);
      b.box(s * 1.05, 0.48, bz + az, 0.2, 0.3, 0.45, [0.3, 0.3, 0.32]);
    }
  }
  return b.build();
}

function destTexture(text: string): THREE.Texture {
  return canvasTexture(512, 64, (c) => {
    c.fillStyle = '#050505'; c.fillRect(0, 0, 512, 64);
    c.fillStyle = '#ffb21e'; c.textAlign = 'center'; c.textBaseline = 'middle';
    fitText(c, text, 256, 34, 490, 40, LATIN_FONT, '700');
  });
}

interface Train { side: number; dir: number; s: number; v: number; dwell: number; hidden: number; stop: number; departed: boolean }

const VMAX = 16.5, ACC = 0.9, DEC = 1.0;

/** Two trains per track running the mapped line end to end, stopping 20 s at every station. */
export class Trains {
  group = new THREE.Group();
  private cab: THREE.InstancedMesh;
  private mid: THREE.InstancedMesh;
  private dest: THREE.InstancedMesh[] = [];
  private trains: Train[] = [];
  private stops: { s: number; half: number }[];
  private audio = new TrainAudio();
  constructor(private plan: MetroPlan) {
    const mat = structureMaterial(true);
    this.cab = new THREE.InstancedMesh(coachGeometry(true), mat, 8);
    this.mid = new THREE.InstancedMesh(coachGeometry(false), mat, 16);
    for (const m of [this.cab, this.mid]) { m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; m.castShadow = true; this.group.add(m); }
    // front destination displays (upper windscreen), one mesh per direction
    const dg = boardGeometry([{ c: [0, 3.25, -BODY_L / 2 + 0.5], nx: 0, nz: -1, w: 1.5, h: 0.19 }]);
    for (const t of ['WHITEFIELD (KADUGODI)', 'CHALLAGHATTA']) {
      const m = new THREE.InstancedMesh(dg, signMaterial(destTexture(t)), 4);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false;
      this.dest.push(m); this.group.add(m);
    }
    this.stops = plan.stations.map((st) => ({ s: st.s, half: Math.max(st.st.platformLength, 135) / 2 }));
    const L = plan.length;
    for (const [dir, f] of [[1, 0.15], [1, 0.62], [-1, 0.4], [-1, 0.9]] as [number, number][]) {
      this.trains.push({ side: dir > 0 ? 1 : -1, dir, s: L * f, v: VMAX * 0.7, dwell: 0, hidden: 0, stop: NaN, departed: true });
    }
  }

  private nextStop(t: Train): number {
    const len = COACH * 6;
    let best = t.dir > 0 ? this.plan.length - 4 : 4;
    for (const st of this.stops) {
      // the head stops near the platform end so the whole train sits on the platform
      const pos = st.s + t.dir * (len / 2 + 1);
      if ((pos - t.s) * t.dir > 0.5 && Math.abs(pos - t.s) < Math.abs(best - t.s)) best = pos;
    }
    return best;
  }

  update(dt: number, cam: THREE.Vector3, listener: { x: number; z: number }) {
    const L = this.plan.length;
    let nearD = Infinity, nearV = 0;
    let chime = false;
    for (const t of this.trains) {
      if (t.hidden > 0) {
        t.hidden -= dt;
        if (t.hidden <= 0) { t.s = t.dir > 0 ? 2 : L - 2; t.v = 4; }
        continue;
      }
      if (t.dwell > 0) {
        t.dwell -= dt;
        if (t.dwell <= 0) { t.stop = t.s; chime = chime || this.near(t, listener) < 90; }
        continue;
      }
      const target = this.nextStop(t);
      const d = (target - t.s) * t.dir;
      const vStop = Math.sqrt(Math.max(0, 2 * DEC * (d - 0.3)));
      const vt = Math.min(VMAX, vStop);
      t.v = t.v < vt ? Math.min(vt, t.v + ACC * dt) : Math.max(vt, t.v - DEC * 1.6 * dt);
      t.s += t.dir * t.v * dt;
      if (d < 0.6 && t.v < 0.3) {
        t.v = 0;
        const atEnd = t.dir > 0 ? t.s > L - 10 : t.s < 10;
        if (atEnd) t.hidden = 25;
        else if (Math.abs(t.stop - t.s) > 5) t.dwell = 20;
        else t.s += t.dir * 1; // already served this stop
      }
      const dd = this.near(t, listener);
      if (dd < nearD) { nearD = dd; nearV = t.v; }
    }
    this.audio.update(dt, nearD, nearV, chime);
    this.write(cam);
  }

  private near(t: Train, p: { x: number; z: number }): number {
    const c = sampleAt(this.plan.path, t.s - t.dir * COACH * 3);
    return Math.max(0, Math.hypot(c.x - p.x, c.z - p.z) - COACH * 3);
  }

  private write(cam: THREE.Vector3) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
    let nc = 0, nm = 0;
    const nd = [0, 0];
    for (const t of this.trains) {
      if (t.hidden > 0) continue;
      const head = sampleAt(this.plan.path, t.s);
      if (Math.hypot(head.x - cam.x, head.z - cam.z) > 1200) continue;
      for (let k = 0; k < 6; k++) {
        const sc = t.s - t.dir * (COACH / 2 + k * COACH);
        // average the two bogie points so coaches chord the curve
        const a = sampleAt(this.plan.path, sc - t.dir * 7.2), b = sampleAt(this.plan.path, sc + t.dir * 7.2);
        const off = t.side * METRO.track;
        const ax = a.x + a.lx * off, az = a.z + a.lz * off, bx = b.x + b.lx * off, bz = b.z + b.lz * off;
        const fx = bx - ax, fz = bz - az; // a is the rear bogie, b the front one
        const rear = k === 5;
        const h = Math.atan2(-fx, -fz) + (rear ? Math.PI : 0);
        q.setFromAxisAngle(up, h);
        pos.set((ax + bx) / 2, METRO.rail, (az + bz) / 2);
        m.compose(pos, q, one);
        if (k === 0 || rear) {
          this.cab.setMatrixAt(nc++, m);
          const di = t.dir > 0 ? 0 : 1;
          this.dest[di].setMatrixAt(nd[di]++, m);
        } else this.mid.setMatrixAt(nm++, m);
      }
    }
    this.cab.count = nc; this.mid.count = nm;
    this.dest[0].count = nd[0]; this.dest[1].count = nd[1];
    for (const x of [this.cab, this.mid, ...this.dest]) x.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.audio.dispose();
    for (const x of [this.cab, this.mid, ...this.dest]) { x.geometry.dispose(); x.dispose(); }
  }
}

/** Rolling rumble (filtered noise) + traction motor whine of the nearest train, and the door chime on departure. */
class TrainAudio {
  private g?: GainNode;
  private f?: BiquadFilterNode;
  private motor?: OscillatorNode;
  private mg?: GainNode;
  private ensure(): boolean {
    if (this.g) return true;
    const a = audio(), nb = noiseBuffer();
    if (!a || !nb) return false;
    const src = a.ctx.createBufferSource();
    src.buffer = nb; src.loop = true;
    this.f = a.ctx.createBiquadFilter(); this.f.type = 'lowpass'; this.f.frequency.value = 300;
    this.g = a.ctx.createGain(); this.g.gain.value = 0;
    src.connect(this.f); this.f.connect(this.g); this.g.connect(a.master);
    src.start();
    this.motor = a.ctx.createOscillator(); this.motor.type = 'sawtooth'; this.motor.frequency.value = 80;
    const lp = a.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
    this.mg = a.ctx.createGain(); this.mg.gain.value = 0;
    this.motor.connect(lp); lp.connect(this.mg); this.mg.connect(a.master);
    this.motor.start();
    return true;
  }
  update(dt: number, dist: number, v: number, chime: boolean) {
    if (!this.ensure() || !this.g || !this.f || !this.mg || !this.motor) return;
    const a = audio()!;
    const near = 1 / (1 + Math.max(0, dist) / 25);
    const level = dist < 400 ? Math.min(0.22, (0.04 + v * 0.012) * near) : 0;
    this.g.gain.value += (level - this.g.gain.value) * Math.min(1, dt * 3);
    this.f.frequency.value = 180 + v * 40;
    const ml = dist < 250 && v > 0.5 ? Math.min(0.03, (0.006 + (v < 8 ? 0.02 : 0.008)) * near) : 0;
    this.mg.gain.value += (ml - this.mg.gain.value) * Math.min(1, dt * 3);
    this.motor.frequency.value = 60 + v * 22;
    if (chime && a.ctx.state === 'running') {
      const t0 = a.ctx.currentTime;
      [[659, 0], [523, 0.45]].forEach(([hz, d]) => {
        const o = a.ctx.createOscillator(), g = a.ctx.createGain();
        o.type = 'sine'; o.frequency.value = hz;
        g.gain.setValueAtTime(0, t0 + d); g.gain.linearRampToValueAtTime(0.06, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t0 + d + 0.9);
        o.connect(g); g.connect(a.master); o.start(t0 + d); o.stop(t0 + d + 1);
      });
    }
  }
  dispose() {
    try { this.motor?.stop(); } catch { /* not started */ }
    this.g?.disconnect(); this.mg?.disconnect();
  }
}
