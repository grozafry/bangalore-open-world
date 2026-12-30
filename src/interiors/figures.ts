// Interior people as animated characters (src/characters): staff in staff looks, patrons from the street cast.
// One Figure per person; the clip comes from the person's Action (actions.ts clipFor), plus procedural arms for trays,
// hand-overs and hand-to-mouth. Seated figures stand their root on the floor at the seat's centre; the character lifts
// itself onto the seat and puts its feet on the floor or the bar stool's footrest (CharacterInstance.setSeat).
import * as THREE from 'three';
import { HIGH_SEAT, OUTFITS, STAFF_CAST, STREET_CAST, UNIFORMS, characters, pickWeighted, type CharacterInstance } from '../characters';
import { Action, clipFor, handsFor, mouthFor } from './actions';

const PATRON_CAST = STREET_CAST.filter(([n]) => !UNIFORMS.has(n));
const _v = new THREE.Vector3(), _w = new THREE.Vector3();

/** Avatar for a person, stable per id hash. */
export function figureName(role: string, staff: boolean, hash: number, outfit?: string): string {
  hash >>>= 0; // ids hashed with xor can be negative
  const r = (hash % 10007) / 10007;
  const uniform = outfit ? OUTFITS[outfit]?.cast : undefined;
  if (staff && uniform) return uniform[hash % uniform.length];
  if (staff) { const l = STAFF_CAST[role] ?? STAFF_CAST.counter; return l[hash % l.length]; }
  return pickWeighted(PATRON_CAST, r);
}

export class Figure {
  inst?: CharacterInstance;
  private lastX = NaN; private lastZ = NaN; private speed = 0;
  private trayL = new THREE.Vector3(-0.2, 1.08, -0.38);
  private trayR = new THREE.Vector3(0.2, 1.08, -0.38);
  private give = new THREE.Vector3(0.16, 1.12, -0.52);

  constructor(readonly name: string, readonly seated: boolean, readonly seatHeight: number, readonly outfit?: string) {}

  /** Creates the character under `parent` once the assets are loaded; false until then. */
  ensure(parent: THREE.Object3D): boolean {
    if (this.inst) return true;
    if (!characters.ready) return false;
    this.inst = characters.spawn(this.name, this.outfit);
    if (!this.inst) return false;
    parent.add(this.inst.root);
    return true;
  }

  setVisible(v: boolean) { if (this.inst) this.inst.root.visible = v; }

  /** Floor-local position (feet on the floor at floorY; seated: seat at floorY + seatHeight). */
  update(dt: number, x: number, floorY: number, z: number, heading: number, roll: number, bob: number, a: Action, moving: boolean, role: string, t: number, ph: number) {
    const c = this.inst;
    if (!c) return;
    if (dt > 0 && Number.isFinite(this.lastX)) {
      const v = Math.hypot(x - this.lastX, z - this.lastZ) / dt;
      this.speed += (Math.min(v, 3) - this.speed) * Math.min(1, dt * 8);
    }
    this.lastX = x; this.lastZ = z;
    const clip = clipFor(a, this.seated, moving, role, ph, this.seatHeight > HIGH_SEAT);
    c.play(clip, { fade: 0.4 });
    c.setSpeed(moving ? Math.max(this.speed, 0.6) : 0);
    c.setSeat(this.seated && clip !== 'move' ? this.seatHeight : null);
    c.root.position.set(x, floorY + bob, z);
    c.root.rotation.set(0, heading, roll, 'YXZ');
    const hands = handsFor(a);
    c.pose.handL = hands === 'tray' ? this.trayL : null;
    c.pose.handR = hands === 'tray' ? this.trayR : hands === 'give' ? this.give : null;
    c.pose.handW = hands ? 1 : 0;
    c.pose.mouth = mouthFor(a, this.seated, t, ph);
    c.update(dt);
  }

  /** Hand position in `space`'s local frame (for props); false if there is no character. */
  hand(side: 'left' | 'right' | 'both', space: THREE.Object3D, out: THREE.Vector3): boolean {
    const c = this.inst;
    if (!c) return false;
    c.root.updateWorldMatrix(true, true);
    if (side === 'both') c.handBone('left').getWorldPosition(_v).add(c.handBone('right').getWorldPosition(_w)).multiplyScalar(0.5);
    else c.handBone(side).getWorldPosition(_v);
    out.copy(space.worldToLocal(_v));
    return true;
  }

  dispose() { this.inst?.dispose(); this.inst = undefined; }
}
