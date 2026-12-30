import * as THREE from 'three';
import {
  CHILD_CAST, DRIVER_CAST, FarCrowd, STREET_CAST, characters, farFrame, pickWeighted, selectNear,
  type CharacterInstance, type ClipName,
} from '../characters';

// How street people look: the nearest ones are full Rocketbox characters (skinned, textured, real walk / run / idle /
// talk clips); everyone else out to the draw distance is the same avatar's low-poly copy in the far crowd, animated by
// a baked walk cycle (src/characters/lod.ts). People hand over between the two at the LOD distance with the same
// walk phase, so the swap does not show.

export const WALK = 0, IDLE = 1, CROSS_WAIT = 2, CROSSING = 3, KNOCK = 4;

/** Near-character budget per quality tier (skinned meshes; the rest is the far crowd). */
export function nearCount(quality: string): number { return quality === 'high' ? 32 : quality === 'low' ? 12 : 24; }
/** Enter / leave distance of the near set, metres from the camera. */
const R_IN = 32, R_OUT = 38;
/** Near characters further than this update their animation every other frame. */
const HALF_RATE_M = 16;

const IDLES: ClipName[] = ['idle', 'idle', 'look_around', 'phone', 'wait'];

/** Which avatar a street person is and how they pass time when standing. */
export class PedestrianLook {
  name = 'Male_Adult_15';
  child = false;
  idle: ClipName = 'idle';
  pick(rand: () => number, driver = false) {
    this.child = !driver && rand() < 0.08;
    this.name = driver ? DRIVER_CAST[Math.floor(rand() * DRIVER_CAST.length)] : this.child ? CHILD_CAST[Math.floor(rand() * CHILD_CAST.length)] : pickWeighted(STREET_CAST, rand());
    this.idle = IDLES[Math.floor(rand() * IDLES.length)];
  }
  /** A fixed avatar (door staff and the like). */
  set(name: string) { this.name = name; this.child = false; this.idle = 'wait'; }
}

/** The fields of a simulated pedestrian the renderer reads (src/pedestrians/index.ts owns the simulation). */
export interface PedView {
  active: boolean; x: number; y: number; z: number; heading: number; v: number; state: number;
  ktheta: number; kdx: number; kdz: number; stander: boolean; timer: number; buddy: number; hasUmb: boolean; scale: number;
  look: PedestrianLook;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qh = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _axis = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

function umbrellaGeometry(): THREE.BufferGeometry {
  const canopy = new THREE.ConeGeometry(0.55, 0.24, 10, 1, true);
  canopy.translate(0, 0.42, 0);
  const shaft = new THREE.CylinderGeometry(0.012, 0.012, 0.6, 5);
  shaft.translate(0, 0.0, 0);
  const g = new THREE.BufferGeometry();
  const merged = [canopy.toNonIndexed(), shaft.toNonIndexed()];
  const pos = merged.flatMap((x) => Array.from(x.getAttribute('position').array as Float32Array));
  const nor = merged.flatMap((x) => Array.from(x.getAttribute('normal').array as Float32Array));
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}

export class PedestrianCrowd {
  private far?: FarCrowd;
  private umbrellas?: THREE.InstancedMesh;
  private near = new Map<number, CharacterInstance>();
  private nearSet = new Set<number>();
  private pool = new Map<string, CharacterInstance[]>();
  private d2: Float64Array;
  private phase: Float32Array;
  private acc: Float32Array;
  private frame = 0;
  private group = new THREE.Group();

  constructor(private scene: THREE.Scene, private cap: number, private nearMax: number) {
    this.d2 = new Float64Array(cap);
    this.phase = new Float32Array(cap).map(() => Math.random());
    this.acc = new Float32Array(cap);
    this.group.name = 'pedestrians';
    scene.add(this.group);
  }

  /** Called after a near person's clip is applied (procedural layers on top, e.g. fighting: src/combat/poses.ts). */
  onPose?: (p: PedView, inst: CharacterInstance) => void;

  /** Skinned characters on screen now (for the debug overlay / budget checks). */
  get nearActive() { return this.near.size; }

  render(peds: PedView[], camX: number, camZ: number, drawR: number, dt: number, rain: boolean) {
    if (!characters.ready) return;
    this.frame++;
    if (!this.far) {
      this.far = new FarCrowd(this.cap);
      this.group.add(this.far.group);
      this.umbrellas = new THREE.InstancedMesh(umbrellaGeometry(), new THREE.MeshLambertMaterial({ color: 0x15161a, side: THREE.DoubleSide }), this.cap);
      this.umbrellas.frustumCulled = false;
      this.umbrellas.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(this.umbrellas);
    }
    const dr2 = drawR * drawR;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      const d = (p.x - camX) * (p.x - camX) + (p.z - camZ) * (p.z - camZ);
      this.d2[i] = p.active && d < dr2 && characters.has(p.look.name) ? d : Infinity;
    }
    const sel = selectNear(this.d2, this.nearSet, this.nearMax, R_IN, R_OUT);
    const want = new Set(sel);
    for (const [i, inst] of this.near) {
      if (want.has(i) && peds[i].active && peds[i].look.name === inst.name) continue;
      this.phase[i] = inst.getPhase();
      this.release(inst);
      this.near.delete(i);
    }
    for (const i of sel) {
      if (this.near.has(i)) continue;
      const p = peds[i];
      const inst = this.acquire(p.look.name);
      if (!inst) continue;
      inst.setScale(p.scale);
      inst.setPhase(this.phase[i]);
      this.near.set(i, inst);
      this.acc[i] = 0;
      this.drive(inst, p, peds, 0);
    }
    this.nearSet = new Set(this.near.keys());

    const far = this.far;
    far.begin();
    let nu = 0;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (!(this.d2[i] < Infinity)) continue;
      const inst = this.near.get(i);
      if (inst) {
        this.acc[i] += dt;
        const halfRate = this.d2[i] > HALF_RATE_M * HALF_RATE_M && p.state !== KNOCK;
        if (!halfRate || ((this.frame + i) & 1) === 0) { this.drive(inst, p, peds, this.acc[i]); this.acc[i] = 0; }
        else this.place(inst, p);
      } else {
        const t = characters.template(p.look.name)!;
        const stride = this.stride(t.gender, t.hipScale * p.scale);
        const moving = p.v > 0.15 && p.state !== KNOCK && p.state !== IDLE;
        if (moving) this.phase[i] = (this.phase[i] + (dt * p.v) / stride) % 1;
        // far people are drawn a little larger so they stay a visible speck at long range
        const fs = this.d2[i] > 8100 ? 1 + Math.min(1, (Math.sqrt(this.d2[i]) - 90) / 250) * 0.8 : 1;
        this.transform(p, p.scale * fs);
        far.add(t, _m, farFrame(this.phase[i], moving, t.lod.frames));
      }
      if (rain && p.hasUmb && p.state !== KNOCK && this.umbrellas) {
        const h = (characters.template(p.look.name)?.height ?? 1.7) * p.scale;
        const c = Math.cos(p.heading), s = Math.sin(p.heading);
        _m.compose(_p.set(p.x + c * 0.12, p.y + h + 0.02, p.z - s * 0.12), _q.setFromAxisAngle(_up, p.heading), _s.set(1, 1, 1));
        this.umbrellas.setMatrixAt(nu++, _m);
      }
    }
    far.end();
    if (this.umbrellas) {
      this.umbrellas.count = nu;
      this.umbrellas.visible = nu > 0;
      if (nu) this.umbrellas.instanceMatrix.needsUpdate = true;
    }
  }

  private strideCache = new Map<string, number>();
  /** Metres per walk cycle (the far crowd's phase speed), for a gender and size. */
  private stride(g: 'm' | 'f', k: number): number {
    const key = g + k.toFixed(2);
    let s = this.strideCache.get(key);
    if (s === undefined) { const w = characters.clipMeta(g, 'walk'); s = w.speed * w.duration * k; this.strideCache.set(key, s); }
    return s;
  }

  /** World transform of a person into _m (knocked down: tipped over along the fall direction). */
  private transform(p: PedView, scale: number) {
    _qh.setFromAxisAngle(_up, p.heading);
    if (p.state === KNOCK && p.ktheta !== 0) {
      _q.setFromAxisAngle(_axis.set(p.kdz, 0, -p.kdx), p.ktheta).multiply(_qh);
      _m.compose(_p.set(p.x, p.y + 0.12 * Math.sin(Math.min(p.ktheta, Math.PI / 2)), p.z), _q, _s.setScalar(scale));
    } else _m.compose(_p.set(p.x, p.y, p.z), _qh, _s.setScalar(scale));
  }

  private place(inst: CharacterInstance, p: PedView) {
    this.transform(p, 1);
    _m.decompose(inst.root.position, inst.root.quaternion, _s);
  }

  /** Picks the clip for what the person is doing, places it, advances its mixer by dt. */
  private drive(inst: CharacterInstance, p: PedView, peds: PedView[], dt: number) {
    this.place(inst, p);
    const partner = p.buddy >= 0 ? peds[p.buddy] : undefined;
    let clip: ClipName | 'move';
    if (p.state === KNOCK) clip = 'idle';
    else if (p.stander) clip = p.timer < 1e8 ? 'talk_angry' : 'wait';
    else if (p.state === IDLE) clip = partner?.active ? 'talk' : p.look.idle;
    else if (p.state === CROSS_WAIT && p.v < 0.3) clip = 'idle';
    else clip = 'move';
    inst.play(clip, { fade: 0.35 });
    inst.setSpeed(p.v);
    inst.pose.limp = p.state === KNOCK ? Math.min(1, Math.abs(p.ktheta) / (Math.PI / 2)) : 0;
    inst.update(dt);
    this.onPose?.(p, inst);
  }

  private acquire(name: string): CharacterInstance | undefined {
    const inst = this.pool.get(name)?.pop() ?? characters.spawn(name);
    if (inst) this.group.add(inst.root);
    return inst;
  }

  private release(inst: CharacterInstance) {
    inst.root.removeFromParent();
    inst.pose.limp = 0;
    let l = this.pool.get(inst.name);
    if (!l) this.pool.set(inst.name, (l = []));
    l.push(inst);
  }

  dispose() {
    for (const inst of this.near.values()) inst.dispose();
    for (const l of this.pool.values()) for (const inst of l) inst.dispose();
    this.near.clear(); this.pool.clear();
    this.far?.dispose();
    if (this.umbrellas) { this.umbrellas.geometry.dispose(); (this.umbrellas.material as THREE.Material).dispose(); }
    this.scene.remove(this.group);
  }
}
