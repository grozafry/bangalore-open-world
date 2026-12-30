import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Collects coloured primitives and merges them into ONE geometry with vertex colours (one draw call per part). */
export class PartBuilder {
  private geos: THREE.BufferGeometry[] = [];
  private static m = new THREE.Matrix4();
  private static q = new THREE.Quaternion();
  private static e = new THREE.Euler();

  add(geo: THREE.BufferGeometry, colour: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): this {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.deleteAttribute('uv');
    PartBuilder.e.set(rx, ry, rz);
    PartBuilder.q.setFromEuler(PartBuilder.e);
    PartBuilder.m.compose(new THREE.Vector3(x, y, z), PartBuilder.q, new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(PartBuilder.m);
    const c = new THREE.Color(colour);
    const n = g.getAttribute('position').count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    this.geos.push(g);
    return this;
  }

  box(w: number, h: number, d: number, colour: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): this {
    return this.add(new THREE.BoxGeometry(w, h, d), colour, x, y, z, rx, ry, rz);
  }

  build(): THREE.BufferGeometry {
    const g = mergeGeometries(this.geos.map((x) => (x.index ? x.toNonIndexed() : x)), false);
    this.geos.forEach((x) => x.dispose());
    this.geos = [];
    g.computeBoundingSphere();
    return g;
  }
}

/** Lit vertex-coloured material; the pixel post pass quantizes the result. */
export function vcMaterial(): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ vertexColors: true });
}

/** Soft dark ground blob so characters/cars stay readable at low resolution. */
export function blobShadow(w: number, d: number, opacity = 0.38): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(w, d);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const m = new THREE.Mesh(geo, mat);
  m.renderOrder = 1;
  m.frustumCulled = false;
  return m;
}
