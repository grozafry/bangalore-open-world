// Bloom + grade passes (medium / high only). Scene is rendered linear HDR into a half-float target;
// bright parts are extracted at 1/4 res, blurred at 1/4 and 1/8, then added back in the composite,
// which also grades and lets three apply ACES tone mapping + sRGB output (tonemapping/colorspace chunks).

export const QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** Threshold + 4-tap box downsample (each tap is a bilinear 2x2, so 4x4 source texels). */
export const BRIGHT_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel; // source texel size
uniform float uThreshold;
vec3 pick(vec2 o) {
  vec3 c = texture2D(tSrc, vUv + o * uTexel).rgb;
  float l = max(c.r, max(c.g, c.b));
  float k = max(l - uThreshold, 0.0) / max(l, 1e-4);
  return min(c * k, vec3(16.0));
}
void main() {
  vec3 c = pick(vec2(-1.0, -1.0)) + pick(vec2(1.0, -1.0)) + pick(vec2(-1.0, 1.0)) + pick(vec2(1.0, 1.0));
  gl_FragColor = vec4(c * 0.25, 1.0);
}
`;

export const DOWN_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
void main() {
  vec3 c = texture2D(tSrc, vUv + vec2(-1.0, -1.0) * uTexel).rgb + texture2D(tSrc, vUv + vec2(1.0, -1.0) * uTexel).rgb
         + texture2D(tSrc, vUv + vec2(-1.0, 1.0) * uTexel).rgb + texture2D(tSrc, vUv + vec2(1.0, 1.0) * uTexel).rgb;
  gl_FragColor = vec4(c * 0.25, 1.0);
}
`;

/** 9-tap gaussian using 5 bilinear fetches; uDir = texel step along the blur axis. */
export const BLUR_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uDir;
void main() {
  vec3 c = texture2D(tSrc, vUv).rgb * 0.2270270270;
  c += texture2D(tSrc, vUv + uDir * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(tSrc, vUv - uDir * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(tSrc, vUv + uDir * 3.2307692308).rgb * 0.0702702703;
  c += texture2D(tSrc, vUv - uDir * 3.2307692308).rgb * 0.0702702703;
  gl_FragColor = vec4(c, 1.0);
}
`;

export const COMPOSITE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tBloomA;
uniform sampler2D tBloomB;
uniform sampler2D tAO;
uniform float uGlow;
uniform float uSaturation, uContrast, uVignette;
uniform vec3 uLift, uGain;
void main() {
  vec3 col = texture2D(tScene, vUv).rgb * texture2D(tAO, vUv).r;
  col += (texture2D(tBloomA, vUv).rgb * 0.6 + texture2D(tBloomB, vUv).rgb * 0.8) * uGlow;
  col = col * uGain + uLift;
  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3(lum), col, uSaturation), 0.0);
  // contrast around mid grey in log space (before tone mapping)
  col = 0.18 * pow(col / 0.18 + 1e-5, vec3(uContrast));
  vec2 q = vUv - 0.5;
  col *= 1.0 - uVignette * dot(q, q) * 2.0;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Ambient occlusion at half resolution from the scene depth: 16 spiral taps in a world-space radius around each
 * pixel, normals rebuilt from neighbouring depths. Writes occlusion (1 = open) in r and view distance in g.
 */
export const AO_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform highp sampler2D tDepth;
uniform mat4 uProj, uInvProj;
uniform vec2 uTexel; // full-res texel
uniform float uRadius, uIntensity, uFade;
vec3 viewPos(vec2 uv) {
  float d = texture2D(tDepth, uv).x;
  vec4 p = uInvProj * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
void main() {
  // half-res pixel centres sit on full-res texel corners: snap to a texel centre so the ±1 texel neighbours are distinct
  vec2 uv = (floor(vUv / uTexel) + 0.5) * uTexel;
  float d = texture2D(tDepth, uv).x;
  if (d >= 1.0) { gl_FragColor = vec4(1.0, 1e5, 0.0, 1.0); return; }
  vec3 P = viewPos(uv);
  float dist = -P.z;
  vec3 r = viewPos(uv + vec2(uTexel.x, 0.0)), l = viewPos(uv - vec2(uTexel.x, 0.0));
  vec3 u = viewPos(uv + vec2(0.0, uTexel.y)), b = viewPos(uv - vec2(0.0, uTexel.y));
  vec3 dx = abs(r.z - P.z) < abs(P.z - l.z) ? r - P : P - l;
  vec3 dy = abs(u.z - P.z) < abs(P.z - b.z) ? u - P : P - b;
  vec3 N = normalize(cross(dx, dy));
  vec2 rs = vec2(uProj[0][0], uProj[1][1]) * 0.5 * uRadius / dist;
  rs *= min(1.0, 0.12 / max(rs.y, 1e-5)); // cap the screen radius close to the camera
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float ang = noise * 6.2831853;
  float sum = 0.0;
  for (int i = 0; i < 16; i++) {
    float f = (float(i) + noise) / 16.0;
    float a = ang + float(i) * 2.3999632;
    vec3 v = viewPos(uv + vec2(cos(a), sin(a)) * rs * f) - P;
    float len = length(v) + 1e-4;
    float range = 1.0 - smoothstep(uRadius * 0.7, uRadius * 1.6, len);
    sum += max(0.0, dot(v, N) / len - 0.2) * range;
  }
  float ao = 1.0 - uIntensity * sum / 16.0 / 0.8;
  ao = mix(ao, 1.0, smoothstep(uFade * 0.6, uFade, dist));
  gl_FragColor = vec4(clamp(ao, 0.0, 1.0), dist, 0.0, 1.0);
}
`;

/** Depth-aware blur of the occlusion along uDir (texel step), so it does not bleed across silhouettes. */
export const AO_BLUR_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uDir;
void main() {
  vec2 c = texture2D(tSrc, vUv).rg;
  float sum = c.r, wsum = 1.0;
  for (int i = -4; i <= 4; i++) {
    if (i == 0) continue;
    vec2 s = texture2D(tSrc, vUv + uDir * float(i)).rg;
    float w = exp(-float(i * i) / 12.0) * exp(-abs(s.g - c.g) / (0.03 * c.g + 0.05));
    sum += s.r * w; wsum += w;
  }
  gl_FragColor = vec4(sum / wsum, c.g, 0.0, 1.0);
}
`;
