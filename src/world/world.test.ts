import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CollisionWorld } from '../core/collision';
import type { GameContext } from '../core/context';
import type { CellData, Road, WorldManifest } from '../core/types';
import { hash2, mulberry32 } from './util';
import { World } from './streamer';

const dir = 'data/generated/world/';
const read = <T,>(f: string): T => JSON.parse(readFileSync(dir + f, 'utf8'));

describe('util', () => {
  it('hash and rng are deterministic', () => {
    expect(hash2(3, 4)).toBe(hash2(3, 4));
    const a = mulberry32(5), b = mulberry32(5);
    expect(a()).toBe(b());
  });
});

describe('world cells (real data)', () => {
  it('builds spawn + flyover cells without NaN and registers colliders', async () => {
    const manifest = read<WorldManifest>('manifest.json');
    const roads = read<Road[]>('roads.json');
    const scene = new THREE.Scene();
    const ctx = {
      scene, manifest, roads, collision: new CollisionWorld(),
      player: { position: { x: manifest.spawn.x, y: 0, z: manifest.spawn.z }, velocity: { x: 0, y: 0, z: 0 } },
      quality: { drawDistance: 200 }, debug: false, ui: { set() {} }, api: {},
    } as unknown as GameContext;
    const world = new World(ctx);
    (globalThis as { fetch?: unknown }).fetch = async (url: string) => ({
      ok: true,
      json: async () => JSON.parse(readFileSync('data/generated' + url, 'utf8')) as CellData,
    });
    const t0 = performance.now();
    await world.init();
    const ms = performance.now() - t0;
    console.log('init + preload ms', Math.round(ms), 'cells', world.entries.size);
    expect(world.entries.size).toBeGreaterThan(4);
    let tris = 0, meshes = 0;
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry.index) {
        meshes++;
        tris += m.geometry.index.count / 3;
        const p = m.geometry.getAttribute('position').array as Float32Array;
        for (let i = 0; i < p.length; i += 97) if (!Number.isFinite(p[i])) throw new Error('NaN in ' + m.parent?.name);
      }
    });
    console.log('meshes', meshes, 'tris', tris, 'lamps', world.lampPositions().length);
    expect(tris).toBeGreaterThan(1000);
    expect(world.getBuilding('bld_w352617403')).toBeDefined();
    world.setBuildingVisible('bld_w352617403', false);
    world.setBuildingVisible('bld_w352617403', true);
    // collider blocks a circle in Bob's Bar footprint
    const r = ctx.collision.resolveCircle(232, 249, 0.4);
    expect(r.hit).toBe(true);
    // flyover ground provider
    expect(ctx.collision.groundAt(302.5, 950, 7.5)).toBeGreaterThan(6);
    expect(ctx.collision.groundAt(302.5, 950, 0)).toBe(0);
    // flyover cell build
    const t1 = performance.now();
    await world.preload(300, 950, 140);
    console.log('flyover preload ms', Math.round(performance.now() - t1));
    world.dispose();
  }, 60000);
});
