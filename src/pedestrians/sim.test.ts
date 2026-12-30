import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CollisionWorld } from '../core/collision';
import type { GameContext } from '../core/context';
import { createPedestriansSystem } from './index';
import { createTrafficSystem } from '../traffic';

(globalThis as unknown as { window: object }).window ??= {};
const load = (f: string) => JSON.parse(readFileSync(`data/generated/world/${f}`, 'utf8'));

describe('pedestrian smoke sim', () => {
  it('spawns, walks, crosses and stays finite alongside traffic', () => {
    const manifest = load('manifest.json'), roads = load('roads.json'), graph = load('graph.json');
    const collision = new CollisionWorld();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(manifest.spawn.x, 3, manifest.spawn.z);
    camera.updateMatrixWorld(true);
    const ctx = {
      scene: new THREE.Scene(), camera, manifest, roads, graph, collision,
      player: { mode: 'foot', position: { x: manifest.spawn.x, y: 0, z: manifest.spawn.z }, heading: 0, velocity: { x: 0, y: 0, z: 0 } },
      quality: { drawDistance: 450, trafficCount: 40, pedestrianCount: 60 }, api: {}, env: { time: 'day', rain: false },
    } as unknown as GameContext;
    const ped = createPedestriansSystem(), traffic = createTrafficSystem();
    ped.init(ctx); traffic.init(ctx);
    let moved = 0, maxCount = 0;
    const last = new Map<string, number>();
    for (let f = 0; f < 3600; f++) {
      traffic.update(1 / 30, ctx);
      ped.update(1 / 30, ctx);
      const list = (collision as unknown as { obstacleGroups: Map<string, { x: number; z: number; vx: number; vz: number; id: string }[]> }).obstacleGroups.get('pedestrians')!;
      maxCount = Math.max(maxCount, list.length);
      for (const o of list) {
        expect(Number.isFinite(o.x + o.z + o.vx + o.vz)).toBe(true);
        if (f % 30 === 0) { const k = o.id; if (last.has(k) && Math.abs(last.get(k)! - o.x) > 0.5) moved++; last.set(k, o.x); }
      }
    }
    console.log('peds', maxCount, 'moved samples', moved);
    expect(maxCount).toBeGreaterThan(40);
    expect(moved).toBeGreaterThan(100);
  });
});
