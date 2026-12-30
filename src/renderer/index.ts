import * as THREE from 'three';
import type { QualityTier } from '../core/types';
import { AO_BLUR_FRAG, AO_FRAG, BLUR_FRAG, BRIGHT_FRAG, COMPOSITE_FRAG, DOWN_FRAG, QUAD_VERT } from './postShader';

/**
 * Full-resolution renderer: ACES tone mapping, distance haze (scene fog), sun shadows (enabled per tier),
 * and on medium / high a bloom + grade pass so lit windows, signs, lamps and the sun glow.
 * Low renders straight to the canvas (no post pass).
 * Contract used by Game: createGameRenderer(canvas, quality) -> GameRenderer.
 */
export interface GameRenderer {
  readonly three: THREE.WebGLRenderer;
  readonly backend: string; // "webgl2"
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void;
  resize(): void;
  setQuality(q: QualityTier): void;
  /** Drawing-buffer size in pixels (for UI/debug). */
  size(): { width: number; height: number };
}

type RGB = [number, number, number];

/** Look of the frame. Colours are LINEAR rgb (THREE.Color.r/g/b). The environment system drives this. */
export interface Grade {
  exposure: number; // ACES exposure
  saturation: number;
  contrast: number;
  lift: RGB; // added (linear)
  gain: RGB; // multiplied (white balance tint)
  fogColor: RGB;
  fogDensity: number; // 1/metres; haze = 1 - exp(-(d*density)^1.5), plus a fade to fog at the draw distance
  glow: number; // 0..1 bloom strength (medium / high only)
  vignette: number;
}

const grade: Grade = {
  exposure: 1,
  saturation: 1,
  contrast: 1,
  lift: [0, 0, 0],
  gain: [1, 1, 1],
  fogColor: [0.6, 0.7, 0.8],
  fogDensity: 0.002,
  glow: 0.2,
  vignette: 0.15,
};

/** Merge a partial grade (called by the environment every frame while transitioning). */
export function setGrade(g: Partial<Grade>) {
  Object.assign(grade, g);
}
export function getGrade(): Readonly<Grade> {
  return grade;
}

/** Fired on window when the WebGL context is lost / restored (UI may offer reload). */
export const CONTEXT_LOST_EVENT = 'renderer:contextlost';
export const CONTEXT_RESTORED_EVENT = 'renderer:contextrestored';

// Scene fog is a THREE.Fog whose `near` carries the haze density and `far` the draw distance. Every built-in
// material (ours and other systems') picks this up through the fog chunk below.
THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    float fogFactor = max( 1.0 - exp( - pow( vFogDepth * fogNear, 1.5 ) ), smoothstep( 0.8 * fogFar, fogFar, vFogDepth ) );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif
`;

const BLOOM_THRESHOLD = 1.0;
const AO_RADIUS = 1.4; // metres
const AO_INTENSITY = 2.0;
const AO_FADE = 140; // metres; occlusion fades out by this distance

function pass(frag: string, uniforms: Record<string, THREE.IUniform>, toneMapped = false) {
  return new THREE.ShaderMaterial({ uniforms, vertexShader: QUAD_VERT, fragmentShader: frag, depthTest: false, depthWrite: false, toneMapped });
}

export function createGameRenderer(canvas: HTMLCanvasElement, quality: QualityTier): GameRenderer {
  const three = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: new URLSearchParams(location.search).has('capture') }); // MSAA on high is done in the scene target
  three.toneMapping = THREE.ACESFilmicToneMapping;
  three.outputColorSpace = THREE.SRGBColorSpace;
  three.shadowMap.type = THREE.PCFShadowMap;
  let q = quality;
  three.shadowMap.enabled = q.shadows;

  const fog = new THREE.Fog(0xffffff, grade.fogDensity, q.drawDistance);

  const rtOpts = { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  let sceneRT: THREE.WebGLRenderTarget | undefined;
  const qa = new THREE.WebGLRenderTarget(2, 2, rtOpts), qb = new THREE.WebGLRenderTarget(2, 2, rtOpts);
  const ea = new THREE.WebGLRenderTarget(2, 2, rtOpts), eb = new THREE.WebGLRenderTarget(2, 2, rtOpts);
  const aoA = new THREE.WebGLRenderTarget(2, 2, rtOpts), aoB = new THREE.WebGLRenderTarget(2, 2, rtOpts);

  const brightU = { tSrc: { value: null as THREE.Texture | null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: BLOOM_THRESHOLD } };
  const downU = { tSrc: { value: null as THREE.Texture | null }, uTexel: { value: new THREE.Vector2() } };
  const blurU = { tSrc: { value: null as THREE.Texture | null }, uDir: { value: new THREE.Vector2() } };
  const aoU = {
    tDepth: { value: null as THREE.Texture | null },
    uProj: { value: new THREE.Matrix4() }, uInvProj: { value: new THREE.Matrix4() },
    uTexel: { value: new THREE.Vector2() },
    uRadius: { value: AO_RADIUS }, uIntensity: { value: AO_INTENSITY }, uFade: { value: AO_FADE },
  };
  const aoBlurU = { tSrc: { value: null as THREE.Texture | null }, uDir: { value: new THREE.Vector2() } };
  const compU = {
    tScene: { value: null as THREE.Texture | null },
    tBloomA: { value: qa.texture as THREE.Texture },
    tBloomB: { value: ea.texture as THREE.Texture },
    tAO: { value: aoA.texture as THREE.Texture },
    uGlow: { value: 0 },
    uSaturation: { value: 1 },
    uContrast: { value: 1 },
    uVignette: { value: 0 },
    uLift: { value: new THREE.Vector3() },
    uGain: { value: new THREE.Vector3(1, 1, 1) },
  };
  const brightM = pass(BRIGHT_FRAG, brightU), downM = pass(DOWN_FRAG, downU), blurM = pass(BLUR_FRAG, blurU);
  const aoM = pass(AO_FRAG, aoU), aoBlurM = pass(AO_BLUR_FRAG, aoBlurU);
  const compM = pass(COMPOSITE_FRAG, compU, true);
  const quadScene = new THREE.Scene();
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh<THREE.PlaneGeometry, THREE.Material>(new THREE.PlaneGeometry(2, 2), compM);
  quad.frustumCulled = false;
  quadScene.add(quad);

  const drawQuad = (m: THREE.Material, target: THREE.WebGLRenderTarget | null) => {
    quad.material = m;
    three.setRenderTarget(target);
    three.render(quadScene, quadCam);
  };

  let w = 2, h = 2, lastCw = 0, lastCh = 0;
  let lost = false;

  const usePost = () => q.name !== 'low';
  const ratio = () => Math.min(window.devicePixelRatio || 1, q.name === 'high' ? 1.5 : 1);

  function makeSceneRT() {
    sceneRT?.dispose();
    sceneRT = undefined;
    if (!usePost()) return;
    sceneRT = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, depthBuffer: true, generateMipmaps: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, samples: q.name === 'high' ? 4 : 0,
      depthTexture: new THREE.DepthTexture(w, h, THREE.FloatType), // 32-bit float depth: 24-bit bands on flat ground
    });
    compU.tScene.value = sceneRT.texture;
    aoU.tDepth.value = sceneRT.depthTexture;
  }

  function resize() {
    const cw = canvas.clientWidth || window.innerWidth;
    const ch = canvas.clientHeight || window.innerHeight;
    lastCw = cw;
    lastCh = ch;
    three.setPixelRatio(ratio());
    three.setSize(cw, ch, false);
    const v = three.getDrawingBufferSize(new THREE.Vector2());
    w = v.x; h = v.y;
    if (sceneRT) sceneRT.setSize(w, h);
    const qw = Math.max(1, Math.floor(w / 4)), qh = Math.max(1, Math.floor(h / 4));
    qa.setSize(qw, qh); qb.setSize(qw, qh);
    const ew = Math.max(1, Math.floor(w / 8)), eh = Math.max(1, Math.floor(h / 8));
    ea.setSize(ew, eh); eb.setSize(ew, eh);
    const hw = Math.max(1, Math.floor(w / 2)), hh = Math.max(1, Math.floor(h / 2));
    aoA.setSize(hw, hh); aoB.setSize(hw, hh);
  }
  resize();
  makeSceneRT();

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault(); // allow restore
    lost = true;
    window.dispatchEvent(new CustomEvent(CONTEXT_LOST_EVENT));
  });
  canvas.addEventListener('webglcontextrestored', () => {
    lost = false;
    resize();
    window.dispatchEvent(new CustomEvent(CONTEXT_RESTORED_EVENT));
  });

  function bloom() {
    if (!sceneRT) return;
    brightU.tSrc.value = sceneRT.texture;
    brightU.uTexel.value.set(1 / w, 1 / h);
    drawQuad(brightM, qa);
    blurU.tSrc.value = qa.texture; blurU.uDir.value.set(1 / qa.width, 0); drawQuad(blurM, qb);
    blurU.tSrc.value = qb.texture; blurU.uDir.value.set(0, 1 / qa.height); drawQuad(blurM, qa);
    downU.tSrc.value = qa.texture; downU.uTexel.value.set(0.5 / qa.width, 0.5 / qa.height); drawQuad(downM, ea);
    blurU.tSrc.value = ea.texture; blurU.uDir.value.set(1 / ea.width, 0); drawQuad(blurM, eb);
    blurU.tSrc.value = eb.texture; blurU.uDir.value.set(0, 1 / ea.height); drawQuad(blurM, ea);
  }

  function occlusion(camera: THREE.PerspectiveCamera) {
    aoU.uProj.value.copy(camera.projectionMatrix);
    aoU.uInvProj.value.copy(camera.projectionMatrixInverse);
    aoU.uTexel.value.set(1 / w, 1 / h);
    drawQuad(aoM, aoA);
    aoBlurU.tSrc.value = aoA.texture; aoBlurU.uDir.value.set(1 / aoA.width, 0); drawQuad(aoBlurM, aoB);
    aoBlurU.tSrc.value = aoB.texture; aoBlurU.uDir.value.set(0, 1 / aoA.height); drawQuad(aoBlurM, aoA);
  }

  return {
    three,
    backend: 'webgl2',
    render(scene, camera) {
      if (lost) return;
      if (canvas.clientWidth !== lastCw || canvas.clientHeight !== lastCh) resize();
      const far = q.drawDistance + 200;
      if (camera.aspect !== w / h || camera.far !== far) {
        camera.aspect = w / h;
        camera.far = far;
        camera.updateProjectionMatrix();
      }
      if (scene.fog !== fog) scene.fog = fog;
      fog.color.setRGB(...grade.fogColor);
      fog.near = grade.fogDensity;
      fog.far = q.drawDistance;
      three.toneMappingExposure = grade.exposure;

      if (!sceneRT) {
        three.setRenderTarget(null);
        three.render(scene, camera);
        return;
      }
      three.setRenderTarget(sceneRT);
      three.render(scene, camera);
      occlusion(camera);
      const glow = grade.glow;
      if (glow > 0.01) bloom();
      compU.uGlow.value = glow > 0.01 ? glow : 0;
      compU.uSaturation.value = grade.saturation;
      compU.uContrast.value = grade.contrast;
      compU.uVignette.value = grade.vignette;
      compU.uLift.value.set(...grade.lift);
      compU.uGain.value.set(...grade.gain);
      drawQuad(compM, null);
    },
    resize,
    setQuality(nq) {
      const samplesChange = (nq.name === 'high') !== (q.name === 'high') || (nq.name === 'low') !== (q.name === 'low');
      q = nq;
      three.shadowMap.enabled = q.shadows;
      resize();
      if (samplesChange || !sceneRT !== !usePost()) makeSceneRT();
    },
    size: () => ({ width: w, height: h }),
  };
}
