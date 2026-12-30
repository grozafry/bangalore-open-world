import * as THREE from 'three';
import { boardGeometry, canvasTexture, fitText, LATIN_FONT } from './gfx';
import { busFleetRef } from './busService';

const MAX = 48;
const ROW_H = 64;

/** Amber LED destination boards (front, rear, kerb side) drawn over every bus in traffic, from the bus service state. */
export class BusBoards {
  readonly mesh: THREE.InstancedMesh;
  private rows: THREE.InstancedBufferAttribute;
  private n = 0;
  private dims = { hl: 0, hw: 0 };

  constructor(dests: { ref: string; to: string }[]) {
    const N = Math.max(1, dests.length);
    const tex = canvasTexture(512, N * ROW_H, (c) => {
      c.fillStyle = '#060606'; c.fillRect(0, 0, 512, N * ROW_H);
      dests.forEach((d, r) => {
        const y = r * ROW_H + ROW_H / 2 + 2;
        c.fillStyle = '#ff9d1a'; c.textBaseline = 'middle';
        c.textAlign = 'left'; fitText(c, d.ref, 12, y, 120, 40, LATIN_FONT, '800');
        c.textAlign = 'center'; fitText(c, d.to.toUpperCase(), 320, y, 360, 36, LATIN_FONT, '700');
      });
    });
    this.n = N;
    const mat = new THREE.MeshBasicMaterial({ map: tex });
    mat.onBeforeCompile = (s) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aRow;')
        .replace('#include <uv_vertex>', `#include <uv_vertex>\nvMapUv.y = (vMapUv.y + (${N.toFixed(1)} - 1.0 - aRow)) / ${N.toFixed(1)};`);
      s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb *= 1.35;');
    };
    mat.customProgramCacheKey = () => 'transit-busboard';
    this.mesh = new THREE.InstancedMesh(new THREE.BufferGeometry(), mat, MAX);
    this.rows = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1);
    this.rows.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  private geometryFor(hl: number, hw: number) {
    if (this.dims.hl === hl && this.dims.hw === hw) return;
    this.dims = { hl, hw };
    const g = boardGeometry([
      { c: [0, 2.38, -hl - 0.1], nx: 0, nz: -1, w: Math.min(1.9, hw * 1.45), h: 0.25 },
      { c: [0, 2.25, hl + 0.08], nx: 0, nz: 1, w: 1.1, h: 0.2 },
      { c: [-hw - 0.03, 2.3, -hl + 1.6], nx: -1, nz: 0, w: 1.4, h: 0.22 },
    ]);
    g.setAttribute('aRow', this.rows);
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }

  update(cam: THREE.Vector3) {
    const svc = busFleetRef.service;
    let k = 0;
    if (svc) {
      const arr = this.mesh.instanceMatrix.array as Float32Array;
      for (const { a, dest } of svc.fleet()) {
        if (k >= MAX) break;
        const dx = a.x - cam.x, dz = a.z - cam.z;
        if (dx * dx + dz * dz > 160 * 160) continue;
        this.geometryFor(a.mdl.halfLen, a.mdl.halfWid);
        const c = Math.cos(a.heading), s = Math.sin(a.heading), cp = Math.cos(a.pitch), sp = Math.sin(a.pitch);
        const o = k * 16;
        // same rotation layout as the traffic instances (yaw then pitch)
        arr[o] = c; arr[o + 1] = 0; arr[o + 2] = -s; arr[o + 3] = 0;
        arr[o + 4] = s * sp; arr[o + 5] = cp; arr[o + 6] = c * sp; arr[o + 7] = 0;
        arr[o + 8] = s * cp; arr[o + 9] = -sp; arr[o + 10] = c * cp; arr[o + 11] = 0;
        arr[o + 12] = a.x; arr[o + 13] = a.y; arr[o + 14] = a.z; arr[o + 15] = 1;
        (this.rows.array as Float32Array)[k] = Math.min(this.n - 1, dest);
        k++;
      }
    }
    this.mesh.count = k;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.rows.needsUpdate = true;
  }
}
