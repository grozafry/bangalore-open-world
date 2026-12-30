import * as THREE from 'three';

const MAX_STREAKS = 2400;
const BOX = new THREE.Vector3(30, 22, 30);

const VERT = /* glsl */ `
attribute vec3 aSeed;
attribute float aEnd;
uniform vec3 uCam;
uniform vec3 uBox;
uniform float uTime;
uniform vec3 uVel;
uniform float uLen;
varying float vFade;
void main() {
  vec3 ph = aSeed * uBox + uVel * uTime;
  vec3 rel = mod(ph - uCam + uBox * 0.5, uBox) - uBox * 0.5;
  vec3 wp = uCam + rel - normalize(uVel) * uLen * aEnd;
  vFade = 1.0 - smoothstep(7.0, 15.0, length(rel));
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp float;
uniform float uRain;
uniform vec3 uColor;
varying float vFade;
void main() {
  gl_FragColor = vec4(uColor, uRain * vFade * 0.45);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface Rain {
  object: THREE.LineSegments;
  /** amount 0..1 (fades alpha), count = streaks to draw. */
  update(camera: THREE.Camera, time: number, amount: number, count: number): void;
  dispose(): void;
}

/** Camera-local rain: thin line streaks whose positions wrap around the camera in a box. */
export function createRain(): Rain {
  const seed = new Float32Array(MAX_STREAKS * 2 * 3);
  const end = new Float32Array(MAX_STREAKS * 2);
  // deterministic pseudo-random so rain looks the same each run
  let s = 1337;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < MAX_STREAKS; i++) {
    const x = rnd(), y = rnd(), z = rnd();
    for (let v = 0; v < 2; v++) {
      seed.set([x, y, z], (i * 2 + v) * 3);
      end[i * 2 + v] = v;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_STREAKS * 2 * 3), 3)); // unused, required by three
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
  geo.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
  geo.setDrawRange(0, 0);

  const uniforms = {
    uCam: { value: new THREE.Vector3() },
    uBox: { value: BOX },
    uTime: { value: 0 },
    uVel: { value: new THREE.Vector3(2.5, -20, 1) },
    uLen: { value: 0.7 },
    uRain: { value: 0 },
    uColor: { value: new THREE.Vector3(0.62, 0.74, 0.86) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
  });
  const object = new THREE.LineSegments(geo, mat);
  object.frustumCulled = false;
  object.renderOrder = 10;
  object.visible = false;
  object.name = 'rain';

  return {
    object,
    update(camera, time, amount, count) {
      object.visible = amount > 0.01 && count > 0;
      if (!object.visible) return;
      uniforms.uCam.value.copy(camera.position);
      uniforms.uTime.value = time;
      uniforms.uRain.value = amount;
      geo.setDrawRange(0, Math.min(MAX_STREAKS, count) * 2);
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}

export const RAIN_COUNT = { low: 500, medium: 1400, high: 2400 } as const;
