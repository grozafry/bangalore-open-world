import type { TimePreset } from '../core/types';

// Pure data + maths (no three.js, no DOM) so it can be unit tested. Colours are LINEAR rgb.
export type RGB = [number, number, number];
export type V3 = [number, number, number];

export interface EnvParams {
  // sky + fog
  skyTop: RGB; skyMid: RGB; skyHorizon: RGB;
  fogColor: RGB; fogDensity: number;
  stars: number; moon: number; sun: number; // 0..1 visibility of stars / moon disc / sun disc
  cloudCover: number; cloudColor: RGB;
  // lights
  sunDir: V3; // where the sun disc is
  lightDir: V3; // direction TOWARD the main light (sun, or moon at night); also sharedUniforms.uSunDir
  sunColor: RGB; sunIntensity: number;
  hemiSky: RGB; hemiGround: RGB; hemiIntensity: number;
  // shared uniforms
  night: number; // sharedUniforms.uNight
  rain: number; // sharedUniforms.uRain
  lamps: number; // 0..1 street-lamp point light level
  // frame grade (renderer setGrade)
  exposure: number; saturation: number; contrast: number; lift: RGB; gain: RGB;
  glow: number; vignette: number;
  // ambience mix
  city: number; birds: number; crickets: number; rainVol: number;
}
export function srgbHex(hex: number): RGB {
  const f = (c: number) => {
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return [f((hex >> 16) & 255), f((hex >> 8) & 255), f(hex & 255)];
}

export function norm(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

// Dusty warm Bengaluru light: strong low-haze sun, saturated blue overhead, pale warm horizon.
const DAY: EnvParams = {
  skyTop: srgbHex(0x2f73c4), skyMid: srgbHex(0x6aa5dc), skyHorizon: srgbHex(0xd8d6c8),
  fogColor: srgbHex(0xcfc9b6), fogDensity: 0.0021,
  stars: 0, moon: 0, sun: 1,
  cloudCover: 0.38, cloudColor: srgbHex(0xfbf6ee),
  sunDir: norm([0.42, 0.78, 0.46]), lightDir: norm([0.42, 0.78, 0.46]),
  sunColor: srgbHex(0xffe6bd), sunIntensity: 3.4,
  hemiSky: srgbHex(0xa9c8ea), hemiGround: srgbHex(0x8a7154), hemiIntensity: 1.7,
  night: 0, rain: 0, lamps: 0,
  exposure: 0.92, saturation: 1.12, contrast: 1.06, lift: [0, 0, 0], gain: [1.03, 1.0, 0.95],
  glow: 0.12, vignette: 0.12,
  city: 1, birds: 1, crickets: 0, rainVol: 0,
};

// Low amber sun, long shadows, warm dust in the air.
const SUNSET: EnvParams = {
  skyTop: srgbHex(0x2c4a86), skyMid: srgbHex(0xc9875a), skyHorizon: srgbHex(0xffb066),
  fogColor: srgbHex(0xd69a6c), fogDensity: 0.0025,
  stars: 0.05, moon: 0, sun: 1,
  cloudCover: 0.45, cloudColor: srgbHex(0xffa66e),
  sunDir: norm([-0.88, 0.12, 0.3]), lightDir: norm([-0.88, 0.17, 0.3]),
  sunColor: srgbHex(0xff9a52), sunIntensity: 3.0,
  hemiSky: srgbHex(0x8a94bc), hemiGround: srgbHex(0x6a4630), hemiIntensity: 1.3,
  night: 0.35, rain: 0, lamps: 0.5,
  exposure: 1.0, saturation: 1.15, contrast: 1.06, lift: [0.004, 0.001, 0.004], gain: [1.06, 0.98, 0.9],
  glow: 0.3, vignette: 0.18,
  city: 0.9, birds: 0.5, crickets: 0.2, rainVol: 0,
};

// Blue moonlight, sodium-orange city glow on the horizon; windows, signs and lamps do the lighting.
const NIGHT: EnvParams = {
  skyTop: srgbHex(0x050a1c), skyMid: srgbHex(0x101a38), skyHorizon: srgbHex(0x3d3040),
  fogColor: srgbHex(0x1b1a26), fogDensity: 0.0026,
  stars: 1, moon: 1, sun: 0,
  cloudCover: 0.3, cloudColor: srgbHex(0x2c2a3c),
  sunDir: norm([-0.5, -0.4, 0.3]), lightDir: norm([0.3, 0.65, -0.5]),
  sunColor: srgbHex(0x9db2ff), sunIntensity: 0.55,
  hemiSky: srgbHex(0x2a3a6a), hemiGround: srgbHex(0x2a1e18), hemiIntensity: 0.8,
  night: 1, rain: 0, lamps: 1,
  exposure: 1.25, saturation: 1.1, contrast: 1.05, lift: [0.002, 0.002, 0.006], gain: [0.96, 0.98, 1.06],
  glow: 0.7, vignette: 0.22,
  city: 0.55, birds: 0, crickets: 1, rainVol: 0,
};

export const PRESETS: Record<TimePreset, EnvParams> = { day: DAY, sunset: SUNSET, night: NIGHT };

// Overcast grey-teal sky used when raining; scaled by how bright the time of day is.
const RAIN_TOP = srgbHex(0x5d6b72);
const RAIN_MID = srgbHex(0x7d8e92);
const RAIN_HORIZON = srgbHex(0x9aa8a6);
const RAIN_BRIGHT: Record<TimePreset, number> = { day: 1, sunset: 0.5, night: 0.22 };

const mixC = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scaleC = (a: RGB, s: number): RGB => [a[0] * s, a[1] * s, a[2] * s];

/** Final parameter set for a time preset with rain on/off. */
export function targetParams(time: TimePreset, rain: boolean): EnvParams {
  const base = PRESETS[time];
  if (!rain) return clone(base);
  const b = RAIN_BRIGHT[time];
  const p = clone(base);
  p.skyTop = mixC(base.skyTop, scaleC(RAIN_TOP, b), 0.85);
  p.skyMid = mixC(base.skyMid, scaleC(RAIN_MID, b), 0.85);
  p.skyHorizon = mixC(base.skyHorizon, scaleC(RAIN_HORIZON, b), 0.85);
  p.fogColor = mixC(base.fogColor, scaleC(RAIN_HORIZON, b), 0.8);
  p.fogDensity = base.fogDensity * 2.4;
  p.stars = 0;
  p.moon = base.moon * 0.15;
  p.sun = 0;
  p.cloudCover = 1;
  p.cloudColor = mixC(base.cloudColor, scaleC(RAIN_MID, b), 0.8);
  p.sunIntensity = base.sunIntensity * 0.25;
  p.hemiIntensity = base.hemiIntensity * 0.9;
  p.hemiSky = mixC(base.hemiSky, scaleC(RAIN_MID, Math.max(b, 0.4)), 0.5);
  p.night = Math.max(base.night, 0.25); // dark rain: signs and windows start to glow
  p.rain = 1;
  p.lamps = Math.max(base.lamps, 0.3);
  p.saturation = base.saturation * 0.78;
  p.contrast = base.contrast * 0.97;
  p.glow = base.glow + 0.15; // headlight / lamp bloom increases in rain
  p.city = base.city * 0.8;
  p.birds = 0;
  p.crickets = base.crickets * 0.2;
  p.rainVol = 1;
  return p;
}

export function clone(p: EnvParams): EnvParams {
  return JSON.parse(JSON.stringify(p)) as EnvParams;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Interpolate every field (numbers and rgb/vec3 tuples). Direction fields are renormalised. */
export function lerpParams(a: EnvParams, b: EnvParams, t: number, out: EnvParams = clone(a)): EnvParams {
  const k = smooth(Math.min(1, Math.max(0, t)));
  const o = out as unknown as Record<string, number | number[]>;
  const A = a as unknown as Record<string, number | number[]>;
  const B = b as unknown as Record<string, number | number[]>;
  for (const key of Object.keys(A)) {
    const av = A[key], bv = B[key];
    if (typeof av === 'number' && typeof bv === 'number') o[key] = av + (bv - av) * k;
    else if (Array.isArray(av) && Array.isArray(bv)) {
      const dst = o[key] as number[];
      for (let i = 0; i < av.length; i++) dst[i] = av[i] + (bv[i] - av[i]) * k;
    }
  }
  out.sunDir = norm(out.sunDir);
  out.lightDir = norm(out.lightDir);
  return out;
}
