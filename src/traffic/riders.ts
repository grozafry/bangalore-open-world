// Traffic drivers and riders: the driver cast's realistic people, frozen in the player's own seated poses (the
// CharacterRig drive / ride pose with hands on that vehicle type's wheel or grips). Each person is posed once at load,
// skinned on the CPU into a static mesh (hip at the origin, facing -Z, vehicle-local axes) and drawn instanced.
// Two-wheeler riders but one wear an open-face helmet (characters/helmet.glb), merged into their mesh on the head bone.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRIVER_CAST } from '../characters';
import { CharacterRig, GRIP, POSE_HIP_HEIGHT } from '../player/character';

export type RiderSeat = 'car' | 'auto' | 'bike' | 'scooter';
export const RIDER_SEATS: RiderSeat[] = ['car', 'auto', 'bike', 'scooter'];
export const riderSeatOf = (type: string): RiderSeat => (type === 'auto' || type === 'bike' || type === 'scooter' ? type : 'car');

export interface Rider { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[] }

/** riders[seat]: one seated person per driver-cast avatar, body, hair and helmet in one mesh (pick one by a per-vehicle seed). */
export async function loadRiders(): Promise<Record<RiderSeat, Rider[]>> {
  const [, gltf] = await Promise.all([CharacterRig.preload(), new GLTFLoader().loadAsync('/characters/helmet.glb')]);
  let helmet!: THREE.Mesh;
  gltf.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) helmet = o as THREE.Mesh; });
  const out = {} as Record<RiderSeat, Rider[]>;
  for (const seat of RIDER_SEATS) out[seat] = DRIVER_CAST.flatMap((name) => pose(name, seat, seat !== 'car' && seat !== 'auto' && name !== BARE_HEADED ? helmet : null));
  return out;
}

/** The one cast member who rides without a helmet. */
const BARE_HEADED = 'Wood_Male_01';
/** Helmet shell centre from the head bone: along the top of the head and along the face (metres); tilt back (radians). */
const HELMET_UP = 0.145, HELMET_FWD = -0.03, HELMET_TILT = 0.25;

function pose(name: string, seat: RiderSeat, helmet: THREE.Mesh | null): Rider[] {
  const rig = new CharacterRig(name);
  if (!rig.person) return [];
  const ride = seat === 'bike' || seat === 'scooter';
  rig.root.position.set(0, -POSE_HIP_HEIGHT[ride ? 'ride' : 'drive'], 0);
  // settle the blends into the held pose
  for (let i = 0; i < 60; i++) {
    rig.update(1 / 30, { speed: ride ? 8 : 0, air: false, vy: 0, sit: 0, accel: 0, ride: ride ? 1 : 0, drive: ride ? 0 : 1, grip: GRIP[seat] });
  }
  rig.root.updateMatrixWorld(true);
  const parts: Rider[] = [];
  rig.person.root.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (m.isSkinnedMesh) parts.push({ geometry: freeze(m), material: m.material });
  });
  if (helmet) parts.push(helmetOn(helmet, rig.person.bone('Head')!));
  rig.dispose();
  return parts.length ? [parts.reduce(merge)] : [];
}

/** The helmet on the head bone (Bip01 Head: +X runs up through the crown, +Y out through the face). */
function helmetOn(helmet: THREE.Mesh, head: THREE.Object3D): Rider {
  const e = head.matrixWorld.elements;
  const up = new THREE.Vector3(e[0], e[1], e[2]).normalize(), face = new THREE.Vector3(e[4], e[5], e[6]).normalize();
  const at = new THREE.Vector3(e[12], e[13], e[14]).addScaledVector(up, HELMET_UP).addScaledVector(face, HELMET_FWD);
  const side = new THREE.Vector3().crossVectors(up, face).negate(), tilt = new THREE.Quaternion().setFromAxisAngle(side, HELMET_TILT);
  up.applyQuaternion(tilt); face.applyQuaternion(tilt);
  const m = new THREE.Matrix4().makeBasis(side, up, face.negate()).setPosition(at);
  return { geometry: helmet.geometry.clone().applyMatrix4(m), material: helmet.material };
}

/** One mesh of two (a person's body and hair, or person and helmet): b's material groups follow a's. Attributes are a's; b fills those it has. */
function merge(a: Rider, b: Rider): Rider {
  const ga = a.geometry, gb = b.geometry, na = ga.attributes.position.count, nb = gb.attributes.position.count;
  const out = new THREE.BufferGeometry();
  for (const [k, at] of Object.entries(ga.attributes)) {
    const w = at.itemSize, arr = new Float32Array((na + nb) * w), bt = gb.attributes[k];
    for (let i = 0; i < na; i++) for (let c = 0; c < w; c++) arr[i * w + c] = at.getComponent(i, c);
    if (bt && bt.itemSize === w) for (let i = 0; i < nb; i++) for (let c = 0; c < w; c++) arr[(na + i) * w + c] = bt.getComponent(i, c);
    out.setAttribute(k, new THREE.BufferAttribute(arr, w));
  }
  const ia = ga.index!, ib = gb.index!, idx = new Uint32Array(ia.count + ib.count);
  for (let i = 0; i < ia.count; i++) idx[i] = ia.getX(i);
  for (let i = 0; i < ib.count; i++) idx[ia.count + i] = na + ib.getX(i);
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  const ma = Array.isArray(a.material) ? a.material : [a.material], mb = Array.isArray(b.material) ? b.material : [b.material];
  for (const gr of ga.groups.length ? ga.groups : [{ start: 0, count: ia.count, materialIndex: 0 }]) out.addGroup(gr.start, gr.count, gr.materialIndex);
  for (const gr of gb.groups.length ? gb.groups : [{ start: 0, count: ib.count, materialIndex: 0 }]) out.addGroup(ia.count + gr.start, gr.count, ma.length + (gr.materialIndex ?? 0));
  out.computeBoundingSphere();
  return { geometry: out, material: [...ma, ...mb] };
}

/** The skinned mesh's current pose as plain geometry in its world frame (same maths as three's skinning shader). */
function freeze(m: THREE.SkinnedMesh): THREE.BufferGeometry {
  m.skeleton.update();
  const src = m.geometry, n = src.attributes.position.count, bm = m.skeleton.boneMatrices!;
  const si = src.attributes.skinIndex, sw = src.attributes.skinWeight, P = src.attributes.position, N = src.attributes.normal;
  const g = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(src.attributes)) if (!['position', 'normal', 'skinIndex', 'skinWeight'].includes(k)) g.setAttribute(k, a);
  g.setIndex(src.index);
  for (const gr of src.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  const S = new THREE.Matrix4(), B = new THREE.Matrix4(), T = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3();
  const pre = m.bindMatrix, post = new THREE.Matrix4().multiplyMatrices(m.matrixWorld, m.bindMatrixInverse);
  for (let i = 0; i < n; i++) {
    S.elements.fill(0);
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (!w) continue;
      B.fromArray(bm, si.getComponent(i, k) * 16);
      for (let e = 0; e < 16; e++) S.elements[e] += w * B.elements[e];
    }
    T.multiplyMatrices(post, S).multiply(pre);
    v.fromBufferAttribute(P, i).applyMatrix4(T).toArray(pos, i * 3);
    v.fromBufferAttribute(N, i).applyMatrix3(nm.getNormalMatrix(T)).normalize().toArray(nor, i * 3);
  }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.computeBoundingSphere();
  return g;
}
