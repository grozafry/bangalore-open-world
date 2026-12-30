import * as THREE from 'three';
import { sharedUniforms } from '../core/context';
import { DETAIL_ATLAS, FACADE_ATLAS, GROUND_ATLAS, SHOP_ATLAS, STREET_ATLAS, type AtlasInfo, type WorldTextures } from './textures';

type Shader = Parameters<THREE.Material['onBeforeCompile']>[0];

/** Ground surface ids (aSurf attribute on road / ground meshes). */
export const SURF = { asphalt: 0, slabs: 1, grass: 2, soil: 3, concrete: 4, pavers: 5, dryGrass: 6, gravel: 7, ground: 8, forecourt: 9, granite: 10, whiteTop: 11 } as const;

/**
 * Props texture code (aProp.z): 0 = vertex colour only; 1 + tile = world-mapped detail tile;
 * 17 + tile = uv-mapped detail tile (uv in the aWuv attribute, 0..1 over the tile).
 */
export const worldTex = (tile: number) => 1 + tile;
export const uvTex = (tile: number) => 17 + tile;
/** street atlas (posters, boards): 33 + tile = uv-mapped, 49 + tile = world-mapped */
export const streetUvTex = (tile: number) => 33 + tile;
export const streetWorldTex = (tile: number) => 49 + tile;

function addShared(shader: Shader) {
  shader.uniforms.uNight = sharedUniforms.uNight;
  shader.uniforms.uRain = sharedUniforms.uRain;
  shader.uniforms.uTime = sharedUniforms.uTime;
}

const GLSL_COMMON = /* glsl */ `
uniform float uNight; uniform float uRain; uniform float uTime;
varying vec3 vWP; varying vec3 vWN;
float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }
// Sample one wrapped tile of an atlas. gx/gy = screen derivatives of uv (taken in uniform control flow).
vec4 atlasTex(sampler2D t, vec3 info, float tile, vec2 uv, vec2 gx, vec2 gy) {
  vec2 grid = info.xy; float pad = info.z;
  vec2 ts = 1.0 / grid;
  vec2 org = vec2(mod(tile, grid.x), grid.y - 1.0 - floor(tile / grid.x)) * ts;
  vec2 inner = ts * (1.0 - 2.0 * pad);
  gx *= inner; gy *= inner;
  vec2 tsz = vec2(textureSize(t, 0));
  float m = max(length(gx * tsz), length(gy * tsz));
  float lim = 2.0 * pad * tsz.x / grid.x; // keep the mip footprint inside the tile pad
  if (m > lim) { gx *= lim / m; gy *= lim / m; }
  return textureGrad(t, org + ts * pad + fract(uv) * inner, gx, gy);
}
// world-space planar uv: top faces use xz, walls run along the face
vec2 worldUV(vec3 wp, vec3 n) {
  if (abs(n.y) > 0.6) return wp.xz;
  vec2 t = normalize(vec2(-n.z, n.x) + vec2(1e-5));
  return vec2(dot(wp.xz, t), wp.y);
}
`;

const VERT_WORLD = /* glsl */ `
vWN = normalize(mat3(modelMatrix) * objectNormal);
`;

function info(a: AtlasInfo): THREE.Vector3 {
  return new THREE.Vector3(a.cols, a.rows, a.pad);
}

function injectCommonVertex(shader: Shader, extraPars = '', extraBegin = '') {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\nvarying vec3 vWP; varying vec3 vWN;\nuniform float uTime; uniform float uRain;\n${extraPars}`)
    .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${VERT_WORLD}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${extraBegin}\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
}

/**
 * Ground, roads, footpaths, parks, flyover: Phong so wet roads get lamp / sun highlights.
 * aSurf picks the ground atlas tile and its size in metres.
 */
function surfaceMaterial(tex: WorldTextures, polygonOffset?: [number, number]): THREE.MeshPhongMaterial {
  const m = new THREE.MeshPhongMaterial({ vertexColors: true, specular: 0x9aa0a6, shininess: 70 });
  if (polygonOffset) {
    m.polygonOffset = true;
    m.polygonOffsetFactor = polygonOffset[0];
    m.polygonOffsetUnits = polygonOffset[1];
  }
  m.onBeforeCompile = (shader) => {
    addShared(shader);
    shader.uniforms.tGround = { value: tex.ground };
    shader.uniforms.uGroundInfo = { value: info(GROUND_ATLAS) };
    injectCommonVertex(shader, 'attribute float aSurf;\nvarying float vSurf;', 'vSurf = aSurf;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GLSL_COMMON}\nvarying float vSurf;\nuniform sampler2D tGround; uniform vec3 uGroundInfo;`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float sid = floor(vSurf + 0.5);
        // metres per tile for each surface
        float scale = sid < 0.5 ? 6.0 : sid < 1.5 ? 2.4 : sid < 2.5 ? 3.0 : sid < 3.5 ? 5.0 : sid < 4.5 ? 3.0 : sid < 5.5 ? 2.4 : sid < 6.5 ? 4.0 : sid < 7.5 ? 3.0 : sid < 8.5 ? 5.0 : sid < 9.5 ? 4.8 : sid < 10.5 ? 2.4 : 7.2;
        vec2 suv = worldUV(vWP, vWN) / scale;
        vec2 gx = dFdx(suv), gy = dFdy(suv);
        float wetMask = 1.0;
        vec3 sc;
        if (sid > 7.5 && sid < 8.5) {
          // open ground: red soil, dry grass and green patches blended by large-scale noise
          vec3 soil = atlasTex(tGround, uGroundInfo, 3.0, suv, gx, gy).rgb;
          vec3 dry = atlasTex(tGround, uGroundInfo, 6.0, suv * 1.3, gx * 1.3, gy * 1.3).rgb;
          vec3 grn = atlasTex(tGround, uGroundInfo, 2.0, suv * 1.6, gx * 1.6, gy * 1.6).rgb;
          float n1 = vnoise(vWP.xz / 23.0) * 0.65 + vnoise(vWP.xz / 7.0) * 0.35;
          float n2 = vnoise(vWP.xz / 41.0 + 17.0);
          sc = mix(soil, dry, smoothstep(0.42, 0.62, n1));
          sc = mix(sc, grn, smoothstep(0.62, 0.8, n2) * 0.8);
          wetMask = 0.4;
        } else {
          // atlas slot: 0-7 as the id, forecourt slabs in 8, granite in 9, white-topped concrete road in 10 (slot 8 of the id range is the blended ground)
          sc = atlasTex(tGround, uGroundInfo, sid > 8.5 ? sid - 1.0 : sid, suv, gx, gy).rgb;
          wetMask = (sid < 0.5 || sid > 10.5) ? 1.0 : (sid == 2.0 || sid == 6.0) ? 0.15 : sid > 9.5 ? 0.9 : 0.6;
        }
        // large-scale tonal variation so tiling does not read
        sc *= 0.9 + 0.2 * vnoise(vWP.xz / 13.0);
        diffuseColor.rgb *= sc;
        float wet = uRain * wetMask;
        diffuseColor.rgb *= 1.0 - 0.45 * wet;`
      )
      .replace('#include <specularmap_fragment>', '#include <specularmap_fragment>\n  specularStrength = 0.04 + wet * 0.9;');
  };
  m.customProgramCacheKey = () => 'world-surface';
  return m;
}

/**
 * Building facades. aWuv = (bay column, floor) in tile units; aB = (seed, kind, floor height, lit fraction).
 * kind 0 = plain (roof / parapet / tanks: world-mapped concrete & plaster), 1 = residential windows,
 * 3 = office glazing, 4 = single tile (tile = round(aB.x * 16)), 10 + n = one ground-floor shop bay showing shop-atlas tile n
 * (chosen per bay from the POI trade, see buildings.ts shopTileFor).
 * Facade tiles: 0-4 window styles, 5 blank, 6 office, 7 AC unit, 8-11 unused, 12 gate, 13 door, 14 roof, 15 plaster.
 */
function buildingMaterial(tex: WorldTextures): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (shader) => {
    addShared(shader);
    shader.uniforms.tFacade = { value: tex.facade };
    shader.uniforms.tFacadeMask = { value: tex.facadeMask };
    shader.uniforms.uFacadeInfo = { value: info(FACADE_ATLAS) };
    shader.uniforms.tShop = { value: tex.shop };
    shader.uniforms.tShopMask = { value: tex.shopMask };
    shader.uniforms.uShopInfo = { value: info(SHOP_ATLAS) };
    injectCommonVertex(shader, 'attribute vec2 aWuv;\nattribute vec4 aB;\nvarying vec2 vWuv;\nvarying vec4 vAB;', 'vWuv = aWuv; vAB = aB;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\n${GLSL_COMMON}\nvarying vec2 vWuv; varying vec4 vAB;\nuniform sampler2D tFacade; uniform sampler2D tFacadeMask; uniform vec3 uFacadeInfo;\nuniform sampler2D tShop; uniform sampler2D tShopMask; uniform vec3 uShopInfo;`
      )
      .replace('void main() {', 'void main() {\n  vec3 winGlow = vec3(0.0);')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 wallCol = diffuseColor.rgb;
        float kind = floor(vAB.y + 0.5);
        vec3 n = normalize(vWN);
        bool plain = kind < 0.5;
        vec2 fuv = plain ? worldUV(vWP, n) / (abs(n.y) > 0.6 ? 4.0 : 3.0) : vWuv;
        vec2 gx = dFdx(fuv), gy = dFdy(fuv);
        vec2 cell = floor(vWuv);
        float rnd = vAB.x;
        float hc = h21(vec2(cell.x * 1.31 + rnd * 97.0, 3.1 + rnd * 5.0));
        float hw = h21(vec2(cell.x * 1.31 + rnd * 97.0, cell.y * 2.17 + rnd * 31.0));
        float tile = 15.0;
        bool shop = false;
        if (plain) tile = abs(n.y) > 0.6 ? 14.0 : 15.0;
        else if (kind > 9.5) { tile = kind - 10.0; shop = true; }
        else if (kind > 3.5) tile = floor(rnd * 16.0 + 0.5);
        else {
          float style = floor(rnd * 4.0);
          tile = style < 0.5 ? 0.0 : style < 1.5 ? 1.0 : style < 2.5 ? 3.0 : 4.0;
          if (hc < 0.14) tile = 5.0;
          else if (hc > 0.8 && cell.y >= 1.0) tile = 2.0;
          if (kind > 2.5) tile = hc < 0.08 ? 5.0 : 6.0;
          if (cell.y < 1.0) {
            if (kind > 2.5) { tile = 14.0; shop = true; } // office lobby: plain glass shopfront
            else tile = hc < 0.3 ? 12.0 : hc < 0.55 ? 13.0 : tile;
          }
        }
        vec4 tc, tm;
        if (shop) {
          // mirror every other bay so neighbouring shops of the same trade differ
          bool flip = h21(cell + rnd * 13.0) > 0.5;
          vec2 suv = flip ? vec2(cell.x + 1.0 - fract(fuv.x), fuv.y) : fuv;
          vec2 sgx = flip ? vec2(-gx.x, gx.y) : gx, sgy = flip ? vec2(-gy.x, gy.y) : gy;
          tc = atlasTex(tShop, uShopInfo, tile, suv, sgx, sgy);
          tm = atlasTex(tShopMask, uShopInfo, tile, suv, sgx, sgy);
        } else {
          tc = atlasTex(tFacade, uFacadeInfo, tile, fuv, gx, gy);
          tm = atlasTex(tFacadeMask, uFacadeInfo, tile, fuv, gx, gy);
        }
        vec3 base;
        if (plain) base = wallCol * tc.rgb * 1.12;
        else {
          base = tc.rgb * mix(vec3(1.0), wallCol * 1.12, tm.r);
          float hm = vWuv.y * vAB.z;
          if (hm < 0.45) base *= 0.78; // plinth
          float glass = tm.g;
          float hl = h21(vec2(cell.x * 3.7 + rnd * 11.0, cell.y * 5.3 + 1.7));
          float lit = step(hl, shop ? 0.62 : vAB.w) * uNight;
          vec3 lamp = mix(vec3(1.0, 0.70, 0.40), vec3(0.80, 0.90, 1.0), step(0.62, h21(cell + rnd * 7.0)));
          base = mix(base, base * (1.0 - 0.7 * uNight), glass);
          float lum = dot(tc.rgb, vec3(0.3, 0.5, 0.2));
          float bay = shop ? 0.9 + 0.5 * h21(cell * 1.9 + rnd * 3.1) : 1.5;
          vec3 inner = shop ? mix(vec3(lum), tc.rgb, 0.6) * 1.3 + 0.15 : vec3(0.45 + lum);
          winGlow = lamp * glass * lit * bay * inner;
        }
        diffuseColor.rgb = base * (1.0 - 0.22 * uRain);`
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += winGlow;');
  };
  m.customProgramCacheKey = () => 'world-building';
  return m;
}

const SWAY = /* glsl */ `
  float sw = aProp.x * (0.06 + 0.1 * uRain) * clamp(transformed.y / 6.0, 0.0, 1.5);
  vec3 wpos = (modelMatrix * vec4(transformed, 1.0)).xyz;
  transformed.x += sin(uTime * 1.3 + wpos.x * 0.31 + wpos.z * 0.23) * sw + sin(uTime * 3.7 + wpos.y * 2.0) * sw * 0.25;
  transformed.z += cos(uTime * 1.1 + wpos.z * 0.27 + wpos.x * 0.19) * sw * 0.7;
`;

/** Trunks, poles, lamps, shelters, signs. aProp = (sway, glow, texture code). */
function propsMaterial(tex: WorldTextures): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (shader) => {
    addShared(shader);
    shader.uniforms.tDetail = { value: tex.detail };
    shader.uniforms.uDetailInfo = { value: info(DETAIL_ATLAS) };
    shader.uniforms.tStreet = { value: tex.street };
    shader.uniforms.uStreetInfo = { value: info(STREET_ATLAS) };
    injectCommonVertex(shader, 'attribute vec3 aProp;\nattribute vec2 aWuv;\nvarying vec3 vProp;\nvarying vec2 vPuv;', `vProp = aProp; vPuv = aWuv;\n${SWAY}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GLSL_COMMON}\nvarying vec3 vProp; varying vec2 vPuv;\nuniform sampler2D tDetail; uniform vec3 uDetailInfo;\nuniform sampler2D tStreet; uniform vec3 uStreetInfo;`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float code = floor(vProp.z + 0.5);
        bool street = code > 32.5;
        float lc = street ? code - 32.0 : code; // 1..16 world-mapped, 17..32 uv-mapped
        bool uvMapped = lc > 16.5;
        vec2 puv = uvMapped ? clamp(vPuv, 0.002, 0.998) : worldUV(vWP, normalize(vWN)) / 1.5;
        vec2 gx = dFdx(puv), gy = dFdy(puv);
        float tile = max(uvMapped ? lc - 17.0 : lc - 1.0, 0.0);
        vec3 dc = street ? atlasTex(tStreet, uStreetInfo, tile, puv, gx, gy).rgb : atlasTex(tDetail, uDetailInfo, tile, puv, gx, gy).rgb;
        if (code > 0.5) diffuseColor.rgb *= dc;
        diffuseColor.rgb *= 1.0 - 0.2 * uRain;`
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += vec3(1.0, 0.84, 0.55) * vProp.y * (0.1 + 3.0 * uNight);');
  };
  m.customProgramCacheKey = () => 'world-props';
  return m;
}

/** Additive light pools under street lamps; fades in with uNight. Colour = lamp colour, uv = -1..1 across the pool. */
function poolMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uNight: sharedUniforms.uNight, uRain: sharedUniforms.uRain },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      varying vec2 vUv; varying vec3 vCol; varying float vDist;
      void main() {
        vUv = uv; vCol = color;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vDist = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uNight; uniform float uRain;
      varying vec2 vUv; varying vec3 vCol; varying float vDist;
      void main() {
        float r = length(vUv);
        float f = pow(clamp(1.0 - r, 0.0, 1.0), 1.6);
        float a = f * uNight * (0.5 + 0.35 * uRain) * (1.0 - smoothstep(110.0, 180.0, vDist));
        gl_FragColor = vec4(vCol * a, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
}

export function makeSignMaterial(map: THREE.Texture): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ map });
  m.onBeforeCompile = (shader) => {
    addShared(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight; uniform float uRain;')
      // day: matte board under sun; night: backlit board that blooms
      .replace('#include <map_fragment>', '#include <map_fragment>\n  diffuseColor.rgb *= mix(0.95 - 0.25 * uRain, 1.9, uNight);');
  };
  m.customProgramCacheKey = () => 'world-sign';
  return m;
}

export interface WorldMaterials {
  textures: WorldTextures;
  ground: THREE.MeshPhongMaterial;
  farGround: THREE.MeshPhongMaterial;
  road: THREE.MeshPhongMaterial;
  mark: THREE.MeshLambertMaterial;
  /** road surface pulled in front of the road (asphalt repair patches) */
  patch: THREE.MeshPhongMaterial;
  building: THREE.MeshLambertMaterial;
  props: THREE.MeshLambertMaterial;
  pool: THREE.ShaderMaterial;
  cable: THREE.LineBasicMaterial;
  debugLine: THREE.LineBasicMaterial;
  dispose(): void;
}

export function createMaterials(textures: WorldTextures): WorldMaterials {
  const ground = surfaceMaterial(textures, [2, 2]);
  const farGround = surfaceMaterial(textures, [6, 6]);
  const road = surfaceMaterial(textures);
  const patch = surfaceMaterial(textures, [-1, -1]);
  const mark = new THREE.MeshLambertMaterial({ vertexColors: true });
  mark.polygonOffset = true;
  mark.polygonOffsetFactor = -2;
  mark.polygonOffsetUnits = -2;
  mark.onBeforeCompile = (shader) => {
    addShared(shader);
    injectCommonVertex(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GLSL_COMMON}`)
      // worn paint: thin out in blotches
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // lane paint (bright) wears away in large patches; dark decals (potholes, patches, kolam) are left alone
        float paint = step(0.45, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)));
        float wear = smoothstep(0.35, 0.8, vnoise(vWP.xz / 11.0)) * 0.8 + smoothstep(0.55, 0.9, vnoise(vWP.xz * 1.7)) * 0.3;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.085, 0.085, 0.09), paint * min(wear, 0.9));
        diffuseColor.rgb *= 0.78 + 0.22 * vnoise(vWP.xz * 3.0);
        diffuseColor.rgb *= 1.0 - 0.35 * uRain;`
      );
  };
  mark.customProgramCacheKey = () => 'world-mark';
  const building = buildingMaterial(textures);
  const props = propsMaterial(textures);
  const pool = poolMaterial();
  const cable = new THREE.LineBasicMaterial({ color: 0x101012 });
  const debugLine = new THREE.LineBasicMaterial({ color: 0xff3366, transparent: true, opacity: 0.6 });
  const all = [ground, farGround, road, patch, mark, building, props, pool, cable, debugLine];
  return {
    textures, ground, farGround, road, patch, mark, building, props, pool, cable, debugLine,
    dispose: () => { all.forEach((m) => m.dispose()); textures.dispose(); },
  };
}
