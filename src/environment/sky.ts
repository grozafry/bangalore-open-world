import * as THREE from 'three';
import type { EnvParams } from './presets';

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform vec3 uTop, uMid, uHorizon, uFog, uSunDir, uSunColor, uMoonDir, uCloudColor;
uniform float uTime, uSun, uMoon, uStars, uCloud;

float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0, w = 0.5;
  for (int i = 0; i < 5; i++) { s += vnoise(p) * w; p = p * 2.03 + vec2(7.1, 3.7); w *= 0.5; }
  return s / 0.97;
}

void main() {
  vec3 dir = normalize(vDir);
  float h = dir.y;
  float sd = dot(dir, uSunDir);

  // gradient: horizon -> mid -> zenith, with warm forward scattering around the sun
  vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.25, h));
  col = mix(col, uTop, smoothstep(0.18, 0.9, h));
  col += uSunColor * pow(max(sd, 0.0), 4.0) * 0.22 * uSun * (1.0 - smoothstep(0.0, 0.6, h));
  // haze band: the sky meets the distance fog colour exactly at the horizon
  col = mix(col, uFog, 1.0 - smoothstep(-0.02, 0.12, h));
  col = mix(col, uFog * 0.9, 1.0 - smoothstep(-0.25, 0.0, h));

  // sun: soft halo + bright disc (HDR, blooms)
  col += uSunColor * (pow(max(sd, 0.0), 64.0) * 0.6 + pow(max(sd, 0.0), 700.0) * 2.5) * uSun;
  col = mix(col, uSunColor * 12.0, smoothstep(0.99955, 0.9997, sd) * uSun);

  // moon with a crescent bite + glow
  float md = dot(dir, uMoonDir);
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), uMoonDir));
  float bite = dot(dir, normalize(uMoonDir + right * 0.03));
  float disc = smoothstep(0.99875, 0.9989, md) * (1.0 - smoothstep(0.99895, 0.9991, bite));
  col += vec3(0.5, 0.6, 0.95) * pow(max(md, 0.0), 90.0) * 0.25 * uMoon;
  col = mix(col, vec3(1.0, 0.98, 0.9) * 2.2, disc * uMoon);

  // stars
  if (uStars > 0.0) {
    vec3 cell = floor(dir * 320.0);
    float r = hash13(cell);
    vec3 f = fract(dir * 320.0) - 0.5;
    float pt = smoothstep(0.35, 0.0, length(f));
    float tw = 0.6 + 0.4 * sin(uTime * 2.5 + r * 120.0);
    col += vec3(0.85, 0.9, 1.0) * step(0.992, r) * pt * tw * uStars * 1.4 * smoothstep(0.05, 0.3, h);
  }

  // clouds: soft fbm on a flattened dome, lit from the sun side, thinning toward the horizon
  if (h > 0.0) {
    vec2 uv = dir.xz / (h + 0.22) * 1.3 + vec2(uTime * 0.004, uTime * 0.0015);
    float n = fbm(uv);
    float thr = 1.0 - uCloud * 0.95;
    float c = smoothstep(thr, thr + 0.25, n);
    float n2 = fbm(uv + normalize(uSunDir.xz + 0.0001) * 0.08);
    float lit = clamp((n - n2) * 6.0 + 0.6, 0.0, 1.0);
    vec3 cc = uCloudColor * mix(0.62, 1.1, lit) + uSunColor * pow(max(sd, 0.0), 8.0) * 0.35 * uSun;
    col = mix(col, cc, c * smoothstep(0.0, 0.15, h) * 0.92);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface Sky {
  mesh: THREE.Mesh;
  update(p: EnvParams, camera: THREE.Camera, time: number): void;
  dispose(): void;
}

export function createSky(): Sky {
  const uniforms = {
    uTop: { value: new THREE.Vector3() },
    uMid: { value: new THREE.Vector3() },
    uHorizon: { value: new THREE.Vector3() },
    uFog: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Vector3() },
    uMoonDir: { value: new THREE.Vector3(0.3, 0.65, -0.5).normalize() },
    uCloudColor: { value: new THREE.Vector3() },
    uTime: { value: 0 },
    uSun: { value: 1 },
    uMoon: { value: 0 },
    uStars: { value: 0 },
    uCloud: { value: 0.4 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(300, 48, 24), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.name = 'sky';

  return {
    mesh,
    update(p, camera, time) {
      mesh.position.copy(camera.position);
      uniforms.uTop.value.set(...p.skyTop);
      uniforms.uMid.value.set(...p.skyMid);
      uniforms.uHorizon.value.set(...p.skyHorizon);
      uniforms.uFog.value.set(...p.fogColor);
      uniforms.uSunDir.value.set(...p.sunDir);
      uniforms.uSunColor.value.set(...p.sunColor);
      uniforms.uCloudColor.value.set(...p.cloudColor);
      uniforms.uTime.value = time;
      uniforms.uSun.value = p.sun;
      uniforms.uMoon.value = p.moon;
      uniforms.uStars.value = p.stars;
      uniforms.uCloud.value = p.cloudCover;
    },
    dispose() {
      mesh.geometry.dispose();
      mat.dispose();
    },
  };
}
