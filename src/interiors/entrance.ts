// The street door, drawn on the outside so it can be found: door frame, a leaf that swings open as you come near
// (glass for cafes and shops, wood for bars and restaurants), and a step and mat. The place's name board is the street sign (world/signs.ts), so the door adds none.
import * as THREE from 'three';
import type { Vec2 } from '../core/types';
import type { LightSpec } from './lighting';
import type { OpeningDef, VenueDef, VenueType } from './schema';

const FOOT_Y = 0.13; // footpath surface height (src/world/roadsBuild.ts FOOT_Y)
const OPEN_ANGLE = 1.35;
const OPEN_M = 3.4;

export const woodenDoor = (t: VenueType | undefined) => t === 'bar' || t === 'restaurant';

interface DoorRT { leaf: THREE.Group; at: Vec2; angle: number }

export class Entrance {
  readonly group = new THREE.Group();
  private doors: DoorRT[] = [];
  private own: { dispose(): void }[] = [];

  constructor(def: VenueDef, origin: Vec2, theta: number, edgeZ: number, _spec: LightSpec) {
    this.group.position.set(origin[0], 0, origin[1]);
    this.group.rotation.y = theta;
    const wood = woodenDoor(def.venueType);
    const own = <T extends { dispose(): void }>(o: T) => { this.own.push(o); return o; };
    const frameMat = own(new THREE.MeshLambertMaterial({ color: wood ? '#3a2616' : '#2d2f33', emissive: new THREE.Color('#150f0a') }));
    const leafMat = own(wood ? new THREE.MeshLambertMaterial({ color: '#5a3820', emissive: new THREE.Color('#1e130a') })
      : new THREE.MeshLambertMaterial({ color: '#a8d4e4', transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide }));
    const metal = own(new THREE.MeshLambertMaterial({ color: '#c9c3b0', emissive: new THREE.Color('#201e18') }));
    const matMat = own(new THREE.MeshLambertMaterial({ color: '#4a2a22', emissive: new THREE.Color('#1a0e0a') }));
    const unitOf = (op: OpeningDef) => def.portals.find((p) => p.openingId === op.id && !p.interior);
    const stepMat = own(new THREE.MeshLambertMaterial({ color: '#8a8478' }));
    const bx = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
      const mesh = new THREE.Mesh(own(new THREE.BoxGeometry(w, h, d)), m);
      mesh.position.set(x, y, z);
      this.group.add(mesh);
      return mesh;
    };
    for (const op of def.openings) {
      if (op.kind !== 'door' || op.edge !== 'front' || !unitOf(op)) continue;
      const w = op.width, h = op.head, x = op.along, zf = edgeZ + 0.1;
      // frame, step, mat
      for (const s of [-1, 1]) bx(0.12, h, 0.2, x + s * (w / 2 + 0.06), h / 2, zf, frameMat);
      bx(w + 0.36, 0.14, 0.2, x, h + 0.07, zf, frameMat);
      bx(w + 0.5, 0.07, 0.55, x, FOOT_Y + 0.03, edgeZ + 0.42, stepMat);
      bx(Math.min(1.3, w), 0.02, 0.7, x, FOOT_Y + 0.075, edgeZ + 0.5, matMat);
      // leaf: pivots about its left edge
      const leaf = new THREE.Group();
      leaf.position.set(x - w / 2, 0, zf + 0.02);
      const lw = w - 0.04;
      const panel = new THREE.Mesh(own(new THREE.BoxGeometry(lw, h - 0.06, wood ? 0.06 : 0.025)), leafMat);
      panel.position.set(lw / 2, (h - 0.06) / 2 + 0.02, 0);
      leaf.add(panel);
      if (!wood) for (const [ww, hh, xx, yy] of [[lw, 0.05, lw / 2, 0.04], [lw, 0.05, lw / 2, h - 0.06], [0.05, h, 0.02, h / 2], [0.05, h, lw - 0.02, h / 2]] as const) {
        const f = new THREE.Mesh(own(new THREE.BoxGeometry(ww, hh, 0.04)), frameMat);
        f.position.set(xx, yy, 0); leaf.add(f);
      }
      const handle = new THREE.Mesh(own(new THREE.BoxGeometry(0.04, 0.4, 0.05)), metal);
      handle.position.set(lw - 0.12, 1.05, 0.05);
      leaf.add(handle);
      this.group.add(leaf);
      this.doors.push({ leaf, at: [x, edgeZ + 0.8], angle: 0 });
    }
  }

  /** player: venue-local position (undefined when far); night 0..1. */
  update(dt: number, player: Vec2 | undefined, _night: number) {
    for (const d of this.doors) {
      const near = player && Math.hypot(player[0] - d.at[0], player[1] - d.at[1]) < OPEN_M;
      d.angle += ((near ? OPEN_ANGLE : 0) - d.angle) * Math.min(1, dt * 4);
      d.leaf.rotation.y = -d.angle;
    }
  }

  dispose() {
    this.own.forEach((o) => o.dispose());
    this.own = [];
    this.group.clear();
    this.doors = [];
  }
}
