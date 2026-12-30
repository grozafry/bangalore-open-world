// Every avatar, measured on its real skinned mesh (data/generated/characters): feet on the ground while walking, near
// (skinned) and far (baked vertex-animation frames); seated on a chair and a bar stool: buttocks and thighs on the seat,
// soles on the floor or the stool's footrest.
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CharactersManifest, Gender } from './catalog';
import { CharacterLibrary } from './library';
import { FOOT_BONES, SEAT_BONES, eachVertex, inSeatPan, lowestY, seatContact } from './measure';
import { PLAYER_CHARACTER } from './catalog';

const DIR = path.resolve(__dirname, '../../data/generated/characters');
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'manifest.json'), 'utf8')) as CharactersManifest;
const NAMES = Object.keys(manifest.characters);
const TOL = 0.02;
/** Seated: the body may press this far into the seat (cushion; one sit clip's leg move dips a thigh 3 cm). */
const SINK = 0.03;
/** Avatars whose long garment hangs under the thighs and presses into the seat further: kurta, dress. */
const GARMENT_SINK: Record<string, number> = { Male_Adult_15: 0.07, Female_Adult_06: 0.07 };
/** Staff-only avatars that never sit (the doctor's long coat lifts him off a chair): no chair test. */
const STANDING_ONLY = new Set(['Medical_Male_01']);

async function parse(file: string) {
  const b = fs.readFileSync(path.join(DIR, file));
  const loader = new GLTFLoader();
  // no images in node: every texture is a blank placeholder (geometry, skeleton and clips are what is measured)
  loader.register((parser) => { parser.loadTexture = () => Promise.resolve(new THREE.Texture()); return { name: 'no_textures' }; });
  return loader.parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, '');
}

const lib = new CharacterLibrary();
beforeAll(async () => {
  const [m, f, ...chars] = await Promise.all([parse(manifest.anims.m.file), parse(manifest.anims.f.file), ...NAMES.map((n) => parse(manifest.characters[n].file))]);
  lib.ingest(manifest, { m: m.animations, f: f.animations } as Record<Gender, THREE.AnimationClip[]>, NAMES.map((n, i) => [n, chars[i].scene]));
}, 60_000);

describe.each(NAMES)('%s', (name) => {
  it('walks with the lowest foot on the ground all through the cycle (near, skinned)', () => {
    const c = lib.spawn(name)!;
    const t = lib.template(name)!;
    const walk = lib.clipMeta(t.gender, 'walk');
    const v = walk.speed * t.hipScale;
    c.play('move', { fade: 0 });
    c.setSpeed(v);
    c.update(0);
    const lows: number[] = [];
    for (let k = 0; k < 16; k++) { c.update(walk.duration / 16); lows.push(lowestY(c.root)); }
    expect(Math.min(...lows)).toBeGreaterThan(-TOL);
    expect(Math.max(...lows)).toBeLessThan(TOL);
    c.dispose();
  });

  it('walks with the lowest foot on the ground in every far-crowd frame (baked)', () => {
    const { vat, frames } = lib.template(name)!.lod;
    const data = vat.image.data as Float32Array, n = vat.image.width;
    for (let f = 0; f <= frames; f++) {
      let min = Infinity;
      for (let i = 0; i < n; i++) min = Math.min(min, data[(f * 2 * n + i) * 4 + 1]);
      expect(min, `frame ${f}`).toBeGreaterThan(-TOL);
      expect(min, `frame ${f}`).toBeLessThan(TOL);
    }
  });

  const child = manifest.characters[name].hipScale < 0.95;
  if (!STANDING_ONLY.has(name)) for (const clip of ['sit_chair', 'sit_table', 'sit_relaxed'] as const) {
    it(`sits on a 0.45 m chair with ${clip}: on the seat, soles on the floor${child ? ' (or hanging)' : ''}`, () => {
      for (const at of [0, 0.35, 0.7]) {
        const c = lib.spawn(name)!;
        c.setSeat(0.45);
        c.play(clip, { fade: 0, at });
        c.update(1 / 60);
        const seat = seatContact(c.root);
        expect(seat, `seat at ${at}`).toBeGreaterThan(0.45 - (GARMENT_SINK[name] ?? SINK));
        expect(seat, `seat at ${at}`).toBeLessThan(0.45 + TOL);
        // nothing but a narrow strip of hanging cloth goes deeper into the seat
        expect(lowestY(c.root, SEAT_BONES, inSeatPan), `deepest at ${at}`).toBeGreaterThan(0.45 - 0.09);
        const sole = lowestY(c.root, FOOT_BONES);
        expect(sole, `feet at ${at}`).toBeGreaterThan(-TOL);
        if (!child) expect(sole, `feet at ${at}`).toBeLessThan(TOL);
        c.dispose();
      }
    });
  }

  it('sits on a 0.65 m bar stool: on the cushion, feet on the footrest ring', () => {
    const c = lib.spawn(name)!;
    c.setSeat(0.65);
    c.play('sit_chair', { fade: 0, at: 0 });
    c.update(1 / 60);
    const seat = seatContact(c.root);
    expect(seat).toBeGreaterThan(0.65 - (GARMENT_SINK[name] ?? SINK));
    expect(seat).toBeLessThan(0.65 + TOL);
    // ring top 0.2725 m, radius 0.15 m: the soles rest on it, not through it and not in the air
    const sole = lowestY(c.root, FOOT_BONES, (p) => Math.hypot(p.x, p.z) < 0.15);
    expect(sole).toBeGreaterThan(0.2725 - TOL);
    if (!child) expect(sole).toBeLessThan(0.2725 + TOL); // a child's shins are too short: feet hang above the ring
    expect(lowestY(c.root, FOOT_BONES)).toBeGreaterThan(0.2725 - 0.06); // toes beyond the ring tilt down a little at most
    c.dispose();
  });
});

describe('walking up interior stairs (player avatar)', () => {
  // Bob's Bar flight: 20 steps, 0.18 m rise, 0.33 m run; the game's walking surface is the ramp through the tread middles
  const rise = 0.18, run = 0.33;
  for (const [dir, label] of [[1, 'up'], [-1, 'down']] as const) {
    // There is no stair-climbing clip (Rocketbox has none): the flat walk's stance foot can straddle a tread edge. Planting
    // each foot on the surface under heel and toes keeps it from floating and roughly halves how deep it goes into a step.
    it(`plants the stance foot on the treads: never floating, at most 13 cm into a step edge (${label})`, () => {
      const worst: Record<string, [number, number]> = {};
      for (const ik of [false, true]) {
        const res: number[] = [];
        for (const start of [0, 0.25, 0.5, 0.75]) {
          const c = lib.spawn(PLAYER_CHARACTER)!;
          const z0 = start * run; // where on a tread the walk starts
          const ramp = (_x: number, z: number) => (-z / run) * rise * dir; // root on the ramp at y 0, facing -Z
          const tread = (z: number) => ramp(0, z0 - Math.round((z0 - z) / run) * run); // flat treads, ramp at their middles
          if (ik) c.pose.ground = ramp;
          const walk = lib.clipMeta(c.gender, 'walk');
          c.play('move', { fade: 0 });
          c.setSpeed(walk.speed);
          c.update(0);
          for (let k = 0; k < 16; k++) {
            c.update(walk.duration / 16);
            // the stance foot (the lower one over the ramp): its lowest point against the tread under each vertex
            const per = (['L', 'R'] as const).map((sd) => {
              let low = Infinity, ramped = Infinity;
              eachVertex(c.root, new Set([`Bip01_${sd}_Foot`, `Bip01_${sd}_Toe0`]), 0.9, (v) => { low = Math.min(low, v.y - tread(v.z)); ramped = Math.min(ramped, v.y - ramp(0, v.z)); });
              return { low, ramped };
            });
            res.push((per[0].ramped < per[1].ramped ? per[0] : per[1]).low);
          }
          c.dispose();
        }
        worst[String(ik)] = [Math.min(...res), Math.max(...res)];
      }
      expect(worst.true[1]).toBeLessThan(0.05);
      expect(worst.true[0]).toBeGreaterThan(-0.13);
      expect(worst.true[0]).toBeGreaterThan(worst.false[0] + 0.08);
    });
  }
});
