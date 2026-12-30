// Measuring a posed character on its skinned mesh (seat contact, feet), shared by the library and the grounding test.
import * as THREE from 'three';

/** Calls `f` with every skinned vertex (in `root`'s frame) carried at least `minWeight` by `bones` (all with no bones). */
export function eachVertex(root: THREE.Object3D, bones: ReadonlySet<string> | undefined, minWeight: number, f: (v: THREE.Vector3) => void) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const v = new THREE.Vector3(), m = new THREE.Matrix4();
  root.traverse((o) => {
    const sm = o as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh) return;
    m.multiplyMatrices(inv, sm.matrixWorld);
    const si = sm.geometry.getAttribute('skinIndex'), sw = sm.geometry.getAttribute('skinWeight');
    const ids = bones ? new Set(sm.skeleton.bones.map((b, i) => (bones.has(b.name) ? i : -1)).filter((i) => i >= 0)) : undefined;
    for (let i = 0; i < si.count; i++) {
      if (ids) {
        let w = 0;
        for (let j = 0; j < 4; j++) if (ids.has(si.getComponent(i, j))) w += sw.getComponent(i, j);
        if (w < minWeight) continue;
      }
      f(sm.getVertexPosition(i, v).applyMatrix4(m));
    }
  });
}

/** Lowest skinned vertex in `root`'s frame; with `bones` only the vertices those bones carry, with `where` only those it accepts. */
export function lowestY(root: THREE.Object3D, bones?: ReadonlySet<string>, where?: (p: THREE.Vector3) => boolean): number {
  let min = Infinity;
  eachVertex(root, bones, 0.9, (v) => { if (v.y < min && (!where || where(v))) min = v.y; });
  return min;
}

/** Bones whose skin touches a seat, and the feet. */
export const SEAT_BONES: ReadonlySet<string> = new Set(['Bip01_Pelvis', 'Bip01_L_Thigh', 'Bip01_R_Thigh', 'Bip01_Spine']);
export const FOOT_BONES: ReadonlySet<string> = new Set(['Bip01_L_Foot', 'Bip01_R_Foot', 'Bip01_L_Toe0', 'Bip01_R_Toe0']);

/**
 * seat: where the body rests on a flat seat: over the seat pan (0.4 m square around the root, rear two thirds: the thighs'
 * front ends hang over the seat's front edge), the second lowest of the lowest points of 4 cm wide strips across the body,
 * so one narrow hanging strip of cloth (a kurta hem) does not lift the body off the seat; sole: lowest point of the feet;
 * hip: lower hip joint (tracks the clip's leaning frame by frame).
 */
export interface SitMeasure { seat: number; sole: number; hip: number }

/** Seat-pan region in root space (metres, -Z forward). */
export const inSeatPan = (p: THREE.Vector3) => Math.abs(p.x) < 0.2 && p.z > -0.12 && p.z < 0.2;

/** The `seat` of SitMeasure for the current pose. */
export function seatContact(root: THREE.Object3D): number {
  const strips = new Array<number>(10).fill(Infinity);
  eachVertex(root, SEAT_BONES, 0.5, (v) => {
    if (!inSeatPan(v)) return;
    const k = Math.min(9, Math.floor((v.x + 0.2) / 0.04));
    if (v.y < strips[k]) strips[k] = v.y;
  });
  strips.sort((a, b) => a - b);
  return strips[1];
}

/** `clip` at its start on `model` (a template clone, feet at its origin). */
export function sitMeasureOf(model: THREE.Object3D, clip: THREE.AnimationClip): SitMeasure {
  const root = new THREE.Group();
  root.add(model);
  const mixer = new THREE.AnimationMixer(model);
  mixer.clipAction(clip).play();
  mixer.update(0);
  const r = { seat: seatContact(root), sole: lowestY(root, FOOT_BONES), hip: hipY(root, model.getObjectByName('Bip01_L_Thigh')!, model.getObjectByName('Bip01_R_Thigh')!) };
  mixer.stopAllAction();
  mixer.uncacheRoot(model);
  return r;
}

const _h = new THREE.Vector3(), _k = new THREE.Vector3();
/** Horizontal distance from the hip joints to the front of the seat-pan region, metres: a thigh pivoting down at the hip
 * (seated feet IK) lowers its underside there by this times the change of slope. */
export const SEAT_PAN_REACH = 0.13;

/** Each thigh's rise per metre forward (-Z) in `space`'s frame: [left, right]. legs: [L thigh, L calf, R thigh, R calf]. */
export function thighSlopes(space: THREE.Object3D, legs: THREE.Object3D[], out: number[] = [0, 0]): number[] {
  space.updateWorldMatrix(true, true);
  for (let i = 0; i < 2; i++) {
    space.worldToLocal(legs[i * 2].getWorldPosition(_h));
    space.worldToLocal(legs[i * 2 + 1].getWorldPosition(_k));
    out[i] = (_k.y - _h.y) / Math.max(0.05, Math.hypot(_k.x - _h.x, _k.z - _h.z));
  }
  return out;
}

/** Lower of the two hip joints (thigh bones), in `space`'s frame. */
export function hipY(space: THREE.Object3D, thighL: THREE.Object3D, thighR: THREE.Object3D): number {
  space.updateWorldMatrix(true, true);
  return Math.min(space.worldToLocal(thighL.getWorldPosition(_h)).y, space.worldToLocal(thighR.getWorldPosition(_k)).y);
}
