// Small procedural bone tools applied on top of the animation mixer: aim one bone, two-bone IK, bend about an axis.
// All targets and directions are world space; bones' world matrices must be current (updateMatrixWorld) before a call.
import * as THREE from 'three';

const _p0 = new THREE.Vector3(), _p1 = new THREE.Vector3(), _p2 = new THREE.Vector3(), _d = new THREE.Vector3(), _c = new THREE.Vector3();
const _q = new THREE.Quaternion(), _bq = new THREE.Quaternion(), _pq = new THREE.Quaternion(), _id = new THREE.Quaternion();
const _e = new THREE.Vector3(), _t = new THREE.Vector3(), _perp = new THREE.Vector3();

/** Rotates `bone` (by weight w) so the direction from it to `child` points along `dir` (world, any length). */
export function aimBone(bone: THREE.Object3D, child: THREE.Object3D, dir: THREE.Vector3, w: number) {
  if (w <= 0) return;
  bone.getWorldPosition(_p0);
  child.getWorldPosition(_p1);
  _c.subVectors(_p1, _p0).normalize();
  _d.copy(dir).normalize();
  _q.setFromUnitVectors(_c, _d);
  if (w < 1) _q.slerp(_id, 1 - w);
  rotateWorld(bone, _q);
}

/** Applies a world-space rotation to a bone, keeping its parent. */
export function rotateWorld(bone: THREE.Object3D, q: THREE.Quaternion) {
  bone.getWorldQuaternion(_bq);
  bone.parent!.getWorldQuaternion(_pq);
  bone.quaternion.copy(_pq.invert().multiply(_q.copy(q).multiply(_bq)));
  bone.updateMatrixWorld(true);
}

/** Rotates a bone about a world axis by `angle`. */
export function bendWorld(bone: THREE.Object3D, axis: THREE.Vector3, angle: number) {
  if (!angle) return;
  rotateWorld(bone, new THREE.Quaternion().setFromAxisAngle(axis, angle));
}

/**
 * Two-bone IK (shoulder-elbow-hand or hip-knee-foot): moves `end` toward `target`, bending the middle joint toward `pole`
 * (a world direction from the root joint). Weight w blends from the animated pose.
 */
export function twoBoneIK(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3, pole: THREE.Vector3, w: number) {
  if (w <= 0) return;
  upper.getWorldPosition(_p0);
  lower.getWorldPosition(_p1);
  end.getWorldPosition(_p2);
  const a = _p0.distanceTo(_p1), b = _p1.distanceTo(_p2);
  _t.subVectors(target, _p0);
  const dist = Math.min(a + b - 1e-3, Math.max(Math.abs(a - b) + 1e-3, _t.length()));
  _t.normalize();
  _perp.copy(pole).addScaledVector(_t, -pole.dot(_t));
  if (_perp.lengthSq() < 1e-8) _perp.subVectors(_p1, _p0).addScaledVector(_t, -_p1.clone().sub(_p0).dot(_t));
  _perp.normalize();
  const cosA = Math.min(1, Math.max(-1, (a * a + dist * dist - b * b) / (2 * a * dist)));
  _e.copy(_p0).addScaledVector(_t, a * cosA).addScaledVector(_perp, a * Math.sqrt(1 - cosA * cosA));
  aimBone(upper, lower, _d.subVectors(_e, _p0), w);
  lower.getWorldPosition(_p1);
  const goal = _c.copy(_p0).addScaledVector(_t, dist);
  aimBone(lower, end, _d.subVectors(goal, _p1), w);
}
