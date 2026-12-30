import * as THREE from 'three';
import { atlas, Billboards, TILE } from '../combat/fx';

/** Soft grey smoke from damaged bonnets: camera-facing puffs (the combat smoke sprite) that rise, spread, turn and fade. */
export class Smoke {
  private map = atlas();
  private puffs: Billboards;

  constructor(scene: THREE.Scene, size = 160) {
    this.puffs = new Billboards(scene, size, false, this.map, true);
  }

  emit(x: number, y: number, z: number, strength: number) {
    // a dense dark core and a lighter, wider wisp around it
    for (const [size, grow, a, c] of [[0.3, 0.45, 0.55, 0.07], [0.45, 0.75, 0.32, 0.16]] as const) {
      const g = Math.max(0.03, c - strength * 0.03 + (Math.random() - 0.5) * 0.02);
      this.puffs.spawn({
        x: x + (Math.random() - 0.5) * 0.3, y, z: z + (Math.random() - 0.5) * 0.3,
        vx: (Math.random() - 0.5) * 0.4, vy: 0.9 + Math.random() * 0.5 + strength * 0.4, vz: (Math.random() - 0.5) * 0.4,
        life: 1.8 + strength * 1.2 + Math.random() * 0.6, size, grow: grow * (1 + strength * 0.4),
        r: g, g, b: g * 1.04, a: a * (0.7 + strength * 0.5), tile: TILE.smoke, drag: 0.6, spin: (Math.random() - 0.5) * 0.8, fadeIn: 0.25,
      });
    }
  }

  update(dt: number) {
    this.puffs.update(dt);
  }

  dispose() {
    this.puffs.mesh.removeFromParent();
    this.puffs.mesh.geometry.dispose();
    (this.puffs.mesh.material as THREE.Material).dispose();
    this.map.dispose();
  }
}
