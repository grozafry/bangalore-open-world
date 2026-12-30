// Draws traffic and parked vehicles with the downloaded models: per model one instanced mesh for the near body (casts
// shadows), one for the far body (wheels baked in) and one for the wheels (near only, spinning, front ones steering),
// plus one instanced mesh per seated person (riders.ts) and seat type. Callers add every vehicle each frame between begin() and end().
import * as THREE from 'three';
import type { VehicleAssets } from './assets';
import { RIDER_SEATS, riderSeatOf, type RiderSeat } from './riders';

/** Near model within this distance of the camera (metres); two-wheelers are small, so they switch earlier. */
const NEAR_R = 60, NEAR_R_TWO = 30;
/** Instances per model (traffic + parked in view). Two-wheelers park in long rows. */
const capOf = (type: string) => (type === 'scooter' || type === 'bike' ? 1500 : type === 'bus' || type === 'truck' ? 80 : 400);
const DRIVER_CAP = 600;

interface Slot {
  near: THREE.InstancedMesh; far: THREE.InstancedMesh; wheel: THREE.InstancedMesh;
  nearState: Float32Array; farState: Float32Array;
  nN: number; nF: number; nW: number; cap: number;
  two: boolean; open: boolean; rider: RiderSeat;
  hubs: { x: number; y: number; z: number; front: boolean; left: boolean }[];
  seat: [number, number, number];
}

export class VehicleRenderer {
  readonly root = new THREE.Group();
  private slots: Slot[] = [];
  private riders: Record<RiderSeat, { mesh: THREE.InstancedMesh; n: number }[]>;
  private camX = 0; private camZ = 0;
  private m = new THREE.Matrix4(); private w = new THREE.Matrix4(); private t = new THREE.Matrix4();

  constructor(assets: VehicleAssets, parent: THREE.Object3D) {
    const inst = (geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], cap: number, colour: boolean) => {
      const mesh = new THREE.InstancedMesh(geo, mat, cap);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (colour) { mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3); mesh.instanceColor.setUsage(THREE.DynamicDrawUsage); }
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.visible = false;
      this.root.add(mesh);
      return mesh;
    };
    /** Own copy of a geometry's vertex data references plus a per-instance lamp-state attribute. */
    const withState = (g: THREE.BufferGeometry, cap: number) => {
      const c = new THREE.BufferGeometry();
      for (const [k, a] of Object.entries(g.attributes)) c.setAttribute(k, a);
      c.setIndex(g.index);
      for (const gr of g.groups) c.addGroup(gr.start, gr.count, gr.materialIndex);
      const st = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
      st.setUsage(THREE.DynamicDrawUsage);
      c.setAttribute('aState', st);
      return { geo: c, state: st.array as Float32Array };
    };
    for (const a of assets.art) {
      const e = a.entry, cap = capOf(e.type);
      const n = withState(a.near, cap), f = withState(a.far, cap);
      const near = inst(n.geo, [a.body, a.glass], cap, true);
      near.castShadow = true; near.receiveShadow = true;
      this.slots.push({
        near, far: inst(f.geo, a.body, cap, true), wheel: inst(a.wheel, a.body, cap * e.wheels.length, false),
        nearState: n.state, farState: f.state, nN: 0, nF: 0, nW: 0, cap,
        two: e.type === 'scooter' || e.type === 'bike', open: e.type === 'scooter' || e.type === 'bike' || e.type === 'auto', rider: riderSeatOf(e.type),
        hubs: e.wheels.map((w) => ({ x: w.x, y: w.y, z: w.z, front: w.front, left: w.x < 0 })), seat: e.seat,
      });
    }
    this.riders = {} as Record<RiderSeat, { mesh: THREE.InstancedMesh; n: number }[]>;
    for (const seat of RIDER_SEATS) this.riders[seat] = assets.riders[seat].map((r) => ({ mesh: inst(r.geometry, r.material, DRIVER_CAP, false), n: 0 }));
    parent.add(this.root);
  }

  begin(camX: number, camZ: number) {
    this.camX = camX; this.camZ = camZ;
    for (const s of this.slots) { s.nN = 0; s.nF = 0; s.nW = 0; }
    for (const seat of RIDER_SEATS) for (const r of this.riders[seat]) r.n = 0;
  }

  /**
   * One vehicle of model (catalog index) v. colour: paint; state: LAMP bits; driver: draw the seated driver (person picked
   * by seed); spin: wheel roll angle (radians, grows driving forward); steer: front wheel angle (radians, + = left).
   */
  add(v: number, x: number, y: number, z: number, heading: number, pitch: number, r: number, g: number, b: number,
    state: number, driver: boolean, seed: number, spin: number, steer: number) {
    const s = this.slots[v];
    const dx = x - this.camX, dz = z - this.camZ, d2 = dx * dx + dz * dz;
    const nr = s.two ? NEAR_R_TWO : NEAR_R;
    const near = d2 < nr * nr;
    const mesh = near ? s.near : s.far;
    const i = near ? s.nN : s.nF;
    if (i >= s.cap) return;
    if (near) s.nN++; else s.nF++;
    const c = Math.cos(heading), sn = Math.sin(heading), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const m = this.m.elements;
    m[0] = c; m[1] = 0; m[2] = -sn; m[3] = 0;
    m[4] = sn * sp; m[5] = cp; m[6] = c * sp; m[7] = 0;
    m[8] = sn * cp; m[9] = -sp; m[10] = c * cp; m[11] = 0;
    m[12] = x; m[13] = y; m[14] = z; m[15] = 1;
    (mesh.instanceMatrix.array as Float32Array).set(m, i * 16);
    const col = mesh.instanceColor!.array as Float32Array;
    col[i * 3] = r; col[i * 3 + 1] = g; col[i * 3 + 2] = b;
    (near ? s.nearState : s.farState)[i] = state;
    if (near) {
      for (const h of s.hubs) {
        const k = s.nW++;
        this.w.makeTranslation(h.x, h.y, h.z);
        if (h.front && steer) this.w.multiply(this.t.makeRotationY(steer));
        if (spin) this.w.multiply(this.t.makeRotationX(-spin));
        if (h.left) this.w.multiply(this.t.makeRotationY(Math.PI));
        this.w.premultiply(this.m);
        this.w.toArray(s.wheel.instanceMatrix.array, k * 16);
      }
    }
    if (driver && (near || s.open)) {
      const set = this.riders[s.rider], dr = set[seed % set.length];
      if (dr && dr.n < DRIVER_CAP) {
        this.w.makeTranslation(s.seat[0], s.seat[1], s.seat[2]).premultiply(this.m);
        this.w.toArray(dr.mesh.instanceMatrix.array, dr.n++ * 16);
      }
    }
  }

  end() {
    const done = (mesh: THREE.InstancedMesh, n: number, state?: THREE.BufferAttribute) => {
      mesh.count = n;
      mesh.visible = n > 0;
      if (!n) return;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, n * 16);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) { mesh.instanceColor.clearUpdateRanges(); mesh.instanceColor.addUpdateRange(0, n * 3); mesh.instanceColor.needsUpdate = true; }
      if (state) { state.clearUpdateRanges(); state.addUpdateRange(0, n); state.needsUpdate = true; }
    };
    for (const s of this.slots) {
      done(s.near, s.nN, s.near.geometry.getAttribute('aState') as THREE.BufferAttribute);
      done(s.far, s.nF, s.far.geometry.getAttribute('aState') as THREE.BufferAttribute);
      done(s.wheel, s.nW);
    }
    for (const seat of RIDER_SEATS) for (const r of this.riders[seat]) done(r.mesh, r.n);
  }

  dispose() {
    this.root.parent?.remove(this.root);
    for (const s of this.slots) for (const m of [s.near, s.far, s.wheel]) m.dispose();
    for (const seat of RIDER_SEATS) for (const r of this.riders[seat]) r.mesh.dispose();
  }
}
