import * as THREE from 'three';
import { LAMP, loadVehicleAssets, type VehicleAssets } from '../traffic/assets';
import { riderSeatOf } from '../traffic/riders';
import { VEHICLE_CATALOG } from '../traffic/vehicle-catalog';
import type { CarModel } from './carModel';

export interface AdoptedModel extends CarModel {
  /** Show / hide the seated driver. */
  setDriver(visible: boolean): void;
}

/**
 * A player-drivable model of catalog vehicle `variant` (traffic/vehicle-catalog.ts): body in the given paint colour,
 * wheels that spin and steer (pivot / spin groups at the hubs), lamps lit through setLamps, an optional seated driver.
 * The wheel pivots exist at once; the meshes are added as soon as the vehicle models are loaded.
 */
export function buildVehicleModel(variant: number, colour: [number, number, number], driverShown: boolean): AdoptedModel {
  const e = VEHICLE_CATALOG[variant];
  const group = new THREE.Group();
  const wheels: CarModel['wheels'] = e.wheels.map((w) => {
    const pivot = new THREE.Group(), spin = new THREE.Group();
    pivot.position.set(w.x, w.y, w.z);
    pivot.add(spin);
    group.add(pivot);
    return { pivot, spin, front: w.front };
  });
  let state: THREE.InstancedBufferAttribute | undefined;
  let lamps = 0;
  let driver: THREE.Mesh | undefined;
  let driverOn = driverShown;

  const build = (a: VehicleAssets) => {
    const art = a.art[variant];
    // own copy of the near model's attribute references, plus its own lamp state
    const geo = new THREE.BufferGeometry();
    for (const [k, attr] of Object.entries(art.near.attributes)) geo.setAttribute(k, attr);
    geo.setIndex(art.near.index);
    for (const g of art.near.groups) geo.addGroup(g.start, g.count, g.materialIndex);
    state = new THREE.InstancedBufferAttribute(new Float32Array([lamps]), 1);
    geo.setAttribute('aState', state);
    const body = new THREE.InstancedMesh(geo, [art.body, art.glass], 1);
    body.setMatrixAt(0, new THREE.Matrix4());
    body.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(colour), 3);
    body.castShadow = true; body.receiveShadow = true;
    group.add(body);
    e.wheels.forEach((w, i) => {
      const m = new THREE.Mesh(art.wheel, art.body);
      if (w.x < 0) m.rotation.y = Math.PI;
      wheels[i].spin.add(m);
    });
    const set = a.riders[riderSeatOf(e.type)], r = set[variant % set.length];
    driver = new THREE.Mesh(r.geometry, r.material);
    driver.position.set(e.seat[0], e.seat[1], e.seat[2]);
    driver.visible = driverOn;
    group.add(driver);
    group.traverse((o) => { o.frustumCulled = false; });
  };
  void loadVehicleAssets().then(build);

  return {
    group, wheels, doorPivot: new THREE.Group(), shadow: new THREE.Mesh(),
    setDriver(visible) { driverOn = visible; if (driver) driver.visible = visible; },
    setLamps(headOn, brake, tailGlow) {
      const s = (headOn || tailGlow ? LAMP.head : 0) | (brake ? LAMP.brake : 0);
      if (s === lamps) return;
      lamps = s;
      if (state) { state.array[0] = s; state.needsUpdate = true; }
    },
    setDoor() {},
    dispose() { group.clear(); },
  };
}

/** A traffic / parked vehicle the player takes: same model (VehicleSpec geometry names it) and colour. */
export function buildAdoptedModel(_modelId: string, geometry: THREE.BufferGeometry, colour: [number, number, number], driverShown: boolean): AdoptedModel {
  return buildVehicleModel(geometry.userData.variant as number, colour, driverShown);
}
