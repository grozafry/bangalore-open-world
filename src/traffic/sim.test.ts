import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CollisionWorld } from '../core/collision';
import type { GameContext } from '../core/context';
import { createTrafficSystem } from './index';

(globalThis as unknown as { window: object }).window ??= {};
const load = (f: string) => JSON.parse(readFileSync(`data/generated/world/${f}`, 'utf8'));

describe('traffic smoke sim', () => {
  it('spawns, moves and keeps agents from overlapping badly', () => {
    const manifest = load('manifest.json'), roads = load('roads.json'), graph = load('graph.json');
    const collision = new CollisionWorld();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(manifest.spawn.x, 3, manifest.spawn.z);
    camera.updateMatrixWorld(true);
    const ctx = {
      scene: new THREE.Scene(), camera, manifest, roads, graph, collision,
      player: { mode: 'foot', position: { x: manifest.spawn.x, y: 0, z: manifest.spawn.z }, heading: 0, velocity: { x: 0, y: 0, z: 0 } },
      quality: { drawDistance: 450, trafficCount: 60, pedestrianCount: 40 }, api: {}, env: { time: 'day', rain: false },
    } as unknown as GameContext;
    const sys = createTrafficSystem();
    sys.init(ctx);
    let worst = 0, overlapFrames = 0, moving = 0;
    for (let f = 0; f < 1800; f++) {
      sys.update(1 / 30, ctx);
      const list = (collision as unknown as { obstacleGroups: Map<string, { x: number; z: number; radius: number; vx: number; vz: number; id: string; kind: string }[]> }).obstacleGroups.get('traffic')!;
      for (const o of list) { expect(Number.isFinite(o.x + o.z + o.vx)).toBe(true); if (Math.hypot(o.vx, o.vz) > 1) moving++; }
      if (f > 300 && f % 10 === 0) {
        let bad = 0;
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
          const a = list[i], b = list[j];
          const d = Math.hypot(a.x - b.x, a.z - b.z) - (a.radius + b.radius);
          // same-vehicle circles overlap by design (ids are sequential per vehicle) -> skip pairs closer in id than 3
          if (d < -0.6 && Math.abs(i - j) > 2 && !(a.kind === 'scooter' && b.kind === 'scooter')) { bad++; worst = Math.min(worst, d); }
        }
        if (bad) overlapFrames++;
      }
    }
    console.log('active', ctx.api.traffic!.count(), 'overlapFrames', overlapFrames, 'worst', worst.toFixed(2), 'moving samples', moving);
    expect(ctx.api.traffic!.count()).toBeGreaterThan(30);
    expect(moving).toBeGreaterThan(1000);
    expect(overlapFrames).toBeLessThan(15);
  });
});
