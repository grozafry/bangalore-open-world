import * as THREE from 'three';
import type { GameContext, System } from '../core/context';
import type { TransitData } from './data';
import { BusBoards } from './busBoards';
import { busFleetRef, transitBusData } from './busService';
import { placeShelters, shelterBoards, shelterColliders, shelterGeometry, shelterMatrix, type ShelterPlan } from './busStops';
import { buildFootbridgeGeometry } from './footbridge';
import { footbridgeColliders, footbridgeHeight, planFootbridge } from './footbridgePlan';
import { structureMaterial } from './gfx';
import { buildMetro } from './metro';
import { planMetro, RoadClearance } from './metroPlan';
import { Trains } from './train';

/**
 * Public transport from OSM (data/generated/transit/transit.json): the elevated metro line with its stations and trains,
 * walkable pedestrian overbridges, and bus stop shelters with people waiting. Buses themselves are traffic vehicles
 * (model 'bus'); their route / stop behaviour lives in busService.ts and is driven from the traffic system.
 */
export function createTransitSystem(): System {
  const root = new THREE.Group();
  root.name = 'transit';
  const far: THREE.Object3D[] = []; // big pieces culled by distance (userData.cx/cz)
  let trains: Trains | undefined;
  let boards: BusBoards | undefined;
  let shelters: ShelterPlan[] = [];
  const shelterBoardsOn = new Map<number, THREE.Mesh[]>();
  let standT = 0, boardT = 0;
  let ctx: GameContext;

  return {
    name: 'transit',
    async init(c) {
      ctx = c;
      const r = await fetch('/transit/transit.json');
      if (!r.ok) throw new Error(`Failed to load /transit/transit.json: ${r.status}`);
      const data: TransitData = await r.json();
      transitBusData.stops = data.busStops;
      transitBusData.routes = data.busRoutes;

      // metro: the plain extruded station blocks from the buildings layer give way to the modelled stations
      for (const id of data.metro.stationBuildings) { c.api.world?.setBuildingVisible(id, false); c.api.world?.setBuildingSolid(id, false); }
      const plan = planMetro(data.metro.tracks, data.metro.stations, c.roads);
      const metro = buildMetro(plan, new RoadClearance(c.roads));
      for (const g of metro.chunks) { root.add(g); far.push(g); }
      root.add(metro.piers);
      metro.colliders.forEach((col) => c.collision.add(col));
      trains = new Trains(plan);
      root.add(trains.group);

      // footbridges: walkable deck, landings and stairs
      for (const fb of data.footbridges) {
        const p = planFootbridge(fb, c.roads);
        const mesh = new THREE.Mesh(buildFootbridgeGeometry(p), structureMaterial());
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.userData.cx = (p.ends[0][0] + p.ends[1][0]) / 2; mesh.userData.cz = (p.ends[0][1] + p.ends[1][1]) / 2;
        root.add(mesh); far.push(mesh);
        const cx = mesh.userData.cx as number, cz = mesh.userData.cz as number, reach = p.length / 2 + 30;
        c.collision.addGround({ id: `fob_${fb.osmId}`, heightAt: (x, z) => (Math.abs(x - cx) > reach || Math.abs(z - cz) > reach ? undefined : footbridgeHeight(p, x, z)) });
        footbridgeColliders(p).forEach((col) => c.collision.add(col));
      }

      // bus stop shelters (instanced); boards are made when the player comes near
      shelters = placeShelters(data.busStops, c.roads);
      const sm = new THREE.InstancedMesh(shelterGeometry(), structureMaterial(), Math.max(1, shelters.length));
      shelters.forEach((s, i) => { sm.setMatrixAt(i, shelterMatrix(s)); shelterColliders(s).forEach((col) => c.collision.add(col)); });
      sm.count = shelters.length;
      sm.castShadow = sm.receiveShadow = true;
      sm.computeBoundingSphere();
      root.add(sm);
      c.scene.add(root);
    },

    update(dt, c) {
      const cam = c.camera.position;
      const p = c.player.position;
      const R = c.quality.drawDistance + 250;
      for (const o of far) o.visible = Math.hypot(o.userData.cx - cam.x, o.userData.cz - cam.z) < R;
      trains?.update(dt, cam, { x: cam.x, z: cam.z });

      if (!boards && busFleetRef.service) { boards = new BusBoards(busFleetRef.service.dests); root.add(boards.mesh); }
      boards?.update(cam);

      // shelter boards near the player
      boardT -= dt;
      if (boardT <= 0) {
        boardT = 0.5;
        shelters.forEach((s, i) => {
          const d = Math.hypot(s.x - cam.x, s.z - cam.z);
          const on = shelterBoardsOn.get(i);
          if (d < 220 && !on) { const m = shelterBoards(s, i); m.forEach((x) => root.add(x)); shelterBoardsOn.set(i, m); }
          else if (d > 300 && on) {
            for (const x of on) { root.remove(x); x.geometry.dispose(); const mt = x.material as THREE.MeshBasicMaterial; mt.map?.dispose(); mt.dispose(); }
            shelterBoardsOn.delete(i);
          }
        });
      }

      // people waiting at stops near the player (removed by the pedestrians system when the player is far)
      standT -= dt;
      const peds = c.api.pedestrians;
      if (standT <= 0 && peds) {
        standT = 0.7;
        for (const s of shelters) {
          if (Math.hypot(s.x - p.x, s.z - p.z) > 75) continue;
          const h = (s.stop.osmId % 997) / 997;
          const n = 1 + Math.min(3, Math.floor(s.stop.routes.length / 3)) + (h > 0.5 ? 1 : 0);
          for (let k = 0; k < n; k++) {
            const key = `busstop:${s.stop.id}:${k}`;
            if (peds.hasStander(key)) continue;
            const ax = -s.nz, az = s.nx;
            const along = (((k * 0.37 + h) % 1) - 0.5) * 5.2, out = k % 2 ? 0.35 : -0.2; // under the roof / at the kerb
            const x = s.x + ax * along + s.nx * out, z = s.z + az * along + s.nz * out;
            peds.spawnStander(x, z, Math.atan2(-s.nx, -s.nz) + (((k * 0.61) % 1) - 0.5) * 1.2, Infinity, key);
          }
        }
      }
    },

    dispose() {
      ctx.scene.remove(root);
      trains?.dispose();
      root.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
    },
  };
}
