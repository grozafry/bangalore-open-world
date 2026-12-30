import * as THREE from 'three';
import { sharedUniforms, type GameContext, type System } from '../core/context';
import type { EnvState, TimePreset } from '../core/types';
import { setGrade } from '../renderer';
import { LANE_LAMP_Y } from '../world/props';
import { createAmbience, isMuted, setMuted } from './ambience';
import { clone, lerpParams, targetParams, type EnvParams } from './presets';
import { createRain, RAIN_COUNT } from './rain';
import { createSky } from './sky';

/** small LED lamps on lane electric poles are dimmer than the main-road lamps */
const LANE_LAMP_LEVEL = 0.45;

const TRANSITION_S = 3;
const SHADOW_BOX = 120; // metres covered by the sun shadow map, centred on the player
const SUN_DIST = 160;
const LAMP_SLOTS = 8;
const LAMP_RANGE = 90; // only lamps within this many metres compete for a light
const SODIUM = new THREE.Color(0xffa94d);
const LED = new THREE.Color(0xe6f1ff);

interface LampSlot {
  light: THREE.PointLight;
  pos: THREE.Vector3 | undefined;
  level: number;
  wanted: number;
}

/** Owns every light, the sky dome, fog/grade (via the renderer's setGrade), rain particles and ambience audio. */
export function createEnvironmentSystem(): System {
  const sky = createSky();
  const rain = createRain();
  const ambience = createAmbience();
  const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  hemi.position.set(0, 1, 0);
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -SHADOW_BOX / 2; sun.shadow.camera.right = SHADOW_BOX / 2;
  sun.shadow.camera.top = SHADOW_BOX / 2; sun.shadow.camera.bottom = -SHADOW_BOX / 2;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = SUN_DIST + 80;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.1;
  const slots: LampSlot[] = [];

  let ctxRef: GameContext | undefined;
  let current: EnvParams = clone(targetParams('day', false));
  let from: EnvParams = clone(current);
  let to: EnvParams = clone(current);
  let t = 1;
  let time: TimePreset = 'day';
  let raining = false;
  let lampTimer = 0;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const duration = reducedMotion ? TRANSITION_S * 2 : TRANSITION_S;

  const tmp = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const lightDir = new THREE.Vector3();

  function publish(ctx: GameContext) {
    ctx.env.time = time;
    ctx.env.rain = raining;
    const env: EnvState = { time, rain: raining };
    ctx.ui.set({ env });
  }

  function retarget() {
    from = clone(current);
    to = targetParams(time, raining);
    t = 0;
  }

  /** Push the current parameters into lights, shared uniforms and the post grade. */
  function apply(ctx: GameContext) {
    const p = current;
    hemi.color.setRGB(...p.hemiSky);
    hemi.groundColor.setRGB(...p.hemiGround);
    hemi.intensity = p.hemiIntensity;
    sun.color.setRGB(...p.sunColor);
    sun.intensity = p.sunIntensity;
    lightDir.set(...p.lightDir);
    sharedUniforms.uNight.value = p.night;
    sharedUniforms.uRain.value = p.rain;
    sharedUniforms.uSunDir.value.copy(lightDir);
    setGrade({
      exposure: p.exposure, saturation: p.saturation, contrast: p.contrast, lift: p.lift, gain: p.gain,
      fogColor: p.fogColor, fogDensity: p.fogDensity, glow: p.glow, vignette: p.vignette,
    });
    sun.castShadow = ctx.quality.shadows;
    const size = ctx.quality.name === 'high' ? 2048 : 1024;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
  }

  function updateLamps(dt: number, ctx: GameContext) {
    const cam = ctx.camera.position;
    const maxLights = ctx.quality.name === 'low' ? 4 : LAMP_SLOTS;
    const lampLevel = current.lamps;
    lampTimer -= dt;
    if (lampTimer <= 0 && lampLevel > 0.02) {
      lampTimer = 0.25;
      const all = ctx.api.world?.lampPositions() ?? [];
      // pick the nearest maxLights lamps (partial selection, no full sort)
      const picks: { p: THREE.Vector3; d: number }[] = [];
      for (const p of all) {
        const d = (p.x - cam.x) ** 2 + (p.z - cam.z) ** 2;
        if (d > LAMP_RANGE * LAMP_RANGE) continue;
        if (picks.length < maxLights) {
          picks.push({ p, d });
          picks.sort((a, b) => a.d - b.d);
        } else if (d < picks[picks.length - 1].d) {
          picks[picks.length - 1] = { p, d };
          picks.sort((a, b) => a.d - b.d);
        }
      }
      for (const s of slots) s.wanted = 0;
      const unplaced: THREE.Vector3[] = [];
      for (const { p } of picks) {
        const slot = slots.find((s) => s.pos && s.pos.distanceToSquared(p) < 0.01);
        if (slot) slot.wanted = 1;
        else unplaced.push(p);
      }
      // new lamps only take a slot that has faded out, so lights never visibly jump
      for (const p of unplaced) {
        const free = slots.find((s) => s.wanted === 0 && s.level < 0.03);
        if (!free) continue;
        // lampPositions are treated as light-head positions; a ground-level point is lifted to a typical pole height
        free.pos = p.clone();
        if (p.y < 1) free.pos.y = 6;
        free.light.position.copy(free.pos);
        const odd = (Math.floor(p.x * 3.1 + p.z * 7.7) & 1) === 1;
        free.light.color.copy(odd ? LED : SODIUM);
        free.wanted = 1;
      }
    }
    const k = Math.min(1, dt * 4);
    slots.forEach((s, i) => {
      if (i >= maxLights) s.wanted = 0;
      s.level += (s.wanted - s.level) * k;
      s.light.intensity = s.level * lampLevel * 70 * (s.pos && Math.abs(s.pos.y - LANE_LAMP_Y) < 0.01 ? LANE_LAMP_LEVEL : 1);
      s.light.visible = i < maxLights;
    });
  }

  function toast(ctx: GameContext, text: string) {
    ctx.ui.set({ toast: text });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (ctx.ui.state.toast === text) ctx.ui.set({ toast: undefined });
    }, 1400);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.code !== 'KeyM' || e.repeat) return;
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    setMuted(!isMuted());
    ambience.applyMute();
    if (ctxRef) toast(ctxRef, isMuted() ? 'Sound off (M)' : 'Sound on (M)');
  };

  return {
    name: 'environment',

    init(ctx) {
      ctxRef = ctx;
      ctx.scene.add(sky.mesh, hemi, sun, sun.target, rain.object);
      for (let i = 0; i < LAMP_SLOTS; i++) {
        const light = new THREE.PointLight(0xffa94d, 0, 24, 2);
        ctx.scene.add(light);
        slots.push({ light, pos: undefined, level: 0, wanted: 0 });
      }
      time = ctx.env.time;
      raining = ctx.env.rain;
      current = targetParams(time, raining);
      from = clone(current);
      to = clone(current);
      t = 1;
      apply(ctx);
      publish(ctx);
      ctx.api.environment = {
        setTime(next) {
          if (next === time) return;
          time = next;
          retarget();
          publish(ctx);
        },
        setRain(r) {
          if (r === raining) return;
          raining = r;
          retarget();
          publish(ctx);
        },
      };
      window.addEventListener('keydown', onKey);
      ambience.applyMute();
    },

    update(dt, ctx) {
      if (t < 1) {
        t = Math.min(1, t + dt / duration);
        lerpParams(from, to, t, current);
      }
      apply(ctx);
      ambience.update(dt, current, !!ctx.player.venueId);
    },

    // camera is final after all systems' update, so everything that follows it runs here
    lateUpdate(dt, ctx) {
      const cam = ctx.camera;
      sky.update(current, cam, sharedUniforms.uTime.value);

      const indoors = !!ctx.player.venueId;
      const base = RAIN_COUNT[ctx.quality.name];
      rain.update(cam, sharedUniforms.uTime.value, indoors ? 0 : current.rain, Math.round(base * (reducedMotion ? 0.4 : 1)));

      // sun/moon follows the player; shadow camera is snapped to shadow-map texels to avoid crawling edges
      const pp = ctx.player.position;
      const dirY = Math.max(lightDir.y, 0.12);
      tmp.set(lightDir.x, dirY, lightDir.z).normalize();
      right.set(0, 1, 0).cross(tmp).normalize();
      up.crossVectors(tmp, right);
      const texel = SHADOW_BOX / sun.shadow.mapSize.x;
      const px = Math.round((pp.x * right.x + pp.y * right.y + pp.z * right.z) / texel) * texel;
      const py = Math.round((pp.x * up.x + pp.y * up.y + pp.z * up.z) / texel) * texel;
      const pz = pp.x * tmp.x + pp.y * tmp.y + pp.z * tmp.z;
      sun.target.position.set(0, 0, 0).addScaledVector(right, px).addScaledVector(up, py).addScaledVector(tmp, pz);
      sun.position.copy(sun.target.position).addScaledVector(tmp, SUN_DIST);
      sun.target.updateMatrixWorld();

      updateLamps(dt, ctx);
    },

    dispose() {
      window.removeEventListener('keydown', onKey);
      ambience.dispose();
      sky.dispose();
      rain.dispose();
      if (toastTimer) clearTimeout(toastTimer);
    },
  };
}
