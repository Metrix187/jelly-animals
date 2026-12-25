// ===== shaders.js =====
// ─────────────────────────────────────────────────────────────
//  GLSL (three.js ShaderMaterials): the studio sweep and its soft shadows,
//  everything inside the jelly (the dark layer, the eyes and tusks, the
//  peanuts and their glow, the bubbles), the water, the clear jelly with refraction /
//  Beer–Lambert / scattering and the elephant's own markings, and the
//  tone-map pass.
// ─────────────────────────────────────────────────────────────

const gf = v => (Math.round(v * 1e5) / 1e5).toFixed(5);
const g3 = a => `vec3(${a.map(gf).join(', ')})`;
// the elephant's rest-space landmarks, mirrored from geometry.js so the shaders can find the trunk, the ears, the eyes,
// the feet and the line of the dark layer (in rest space the trunk points straight ahead and the ears straight out)
const EYE_UP = vnorm3([-EYE.w[0] * EYE.w[1], 1 - EYE.w[1] * EYE.w[1], -EYE.w[2] * EYE.w[1]]);
const EYE_FW = [EYE_UP[1] * EYE.w[2] - EYE_UP[2] * EYE.w[1], EYE_UP[2] * EYE.w[0] - EYE_UP[0] * EYE.w[2], EYE_UP[0] * EYE.w[1] - EYE_UP[1] * EYE.w[0]];
const GLSL_SHAPE = /* glsl */`
const vec3 EYE_C = ${g3(EYE.p)}; const vec3 EYE_W = ${g3(EYE.w)}; const vec3 EYE_UP = ${g3(EYE_UP)}; const vec3 EYE_FW = ${g3(EYE_FW)};
const vec3 HEAD_C = ${g3([SHAPE.head.c[0], SHAPE.head.c[1], 0])}; const vec3 HEAD_R = ${g3(SHAPE.head.r)};
const vec3 JAW_C = ${g3([SHAPE.jaw.c[0], SHAPE.jaw.c[1], 0])};
const vec3 TORSO_C = ${g3([SHAPE.torso.c[0], SHAPE.torso.c[1], 0])}; const vec3 TORSO_R = ${g3(SHAPE.torso.r)};
const vec3 TRK = ${g3([TR.x0, TR.y, TR.len])};      // where the trunk starts, the height of its axis, its length
const vec3 EAR_B = ${g3(SHAPE.ear.base)}; const vec3 EAR_D = ${g3(EARF.D)}; const vec3 EAR_CV = ${g3(EARF.C)}; const vec3 EAR_T = ${g3(EARF.T)};
const vec3 EAR_R = ${g3([SHAPE.ear.r1, SHAPE.ear.r2, SHAPE.ear.len])};
const vec3 FOOT_F = ${g3([SHAPE.legF.x, SHAPE.legF.z, SHAPE.legF.r])}; const vec3 FOOT_H = ${g3([SHAPE.legH.x, SHAPE.legH.z, SHAPE.legH.r])};
const vec3 TAIL_B = ${g3(SHAPE.tail.b)};
// the depth range of the key light's orthographic shadow map (far − near)
const float LIGHT_DEPTH = 15.9;
// the height of the line between the clear jelly and the dark layer under it
float darkY(float x) {
  float yb = 0.27 + 0.016 * sin(7.0 * x + 0.6) + 0.008 * sin(17.0 * x + 2.1);
  yb += (0.1 - yb) * smoothstep(0.34, 0.48, x);
  return yb - 0.5 * (1.0 - smoothstep(-0.62, -0.48, x));
}
// iq's uneven capsule in 2D (the outline of an ear)
float unevenCapsule(vec2 p, float r1, float r2, float h) {
  p.x = abs(p.x);
  float b = (r1 - r2) / h, a = sqrt(1.0 - b * b), k = dot(p, vec2(-b, a));
  if (k < 0.0) return length(p) - r1;
  if (k > a * h) return length(p - vec2(0.0, h)) - r2;
  return dot(p, vec2(a, b)) - r1;
}
`;

const GLSL_COMMON = /* glsl */`
#define PI 3.14159265
uniform mat4 uViewProj;
uniform mat4 uInvViewProj;
uniform mat4 uLightVP;
uniform mat4 uTopVP;
uniform vec4 uCamPos;     // xyz, w = time
uniform vec3 uCamFwd;
uniform vec4 uKeyDir;     // xyz toward light, w = intensity
uniform vec4 uScreen;     // w, h, 1/w, 1/h
uniform vec4 uFlesh;      // the clear jelly's colour in transmission; w = how strongly it absorbs
uniform vec3 uFleshDeep;  // its scattering albedo
uniform vec3 uDark;       // the dark layer: belly and legs
uniform vec3 uCream;      // the toenails
uniform vec3 uSkin;       // the mouth, the lashes, the creases of the trunk
uniform vec4 uRing;     // inside the ears, the cheeks, the end of the trunk: rgb their tint, w how strong
uniform vec4 uChalk;    // the skin's pattern: its colour, w which (0 freckles, 1 fizz, 2 festival chalks)
uniform vec3 uChalk2;   // and its second colour
uniform vec3 uTusk;
uniform vec3 uSpark;    // the light of a peanut itself, and of the water that carries some of it
uniform vec3 uBerryIn;      // a peanut inside
uniform vec3 uSeed;       // the eyes and tusks
uniform float uRough;
uniform vec4 uMisc;       // exposure, meshAlpha, floorY, how dark the room is (0 lights on … 1 lights out)
uniform vec3 uBg;
uniform vec3 uShadowTint;
uniform vec3 uBerry;       // a loose peanut
uniform vec4 uGlowP[3];   // the peanuts' glow, one light per elephant: xyz the middle of its stomach, w how bright
uniform vec3 uGlowC;
uniform float uInstDepth[3];   // how far each elephant's middle is from the camera

float hash3(vec3 p) {
  vec3 q = fract(p * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float vnoise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(hash3(i), hash3(i + vec3(1.0, 0.0, 0.0)), u.x), mix(hash3(i + vec3(0.0, 1.0, 0.0)), hash3(i + vec3(1.0, 1.0, 0.0)), u.x), u.y);
  float b = mix(mix(hash3(i + vec3(0.0, 0.0, 1.0)), hash3(i + vec3(1.0, 0.0, 1.0)), u.x), mix(hash3(i + vec3(0.0, 1.0, 1.0)), hash3(i + vec3(1.0, 1.0, 1.0)), u.x), u.y);
  return mix(a, b, u.z);
}
float fbm(vec3 p) {
  return 0.55 * vnoise(p) + 0.3 * vnoise(p * 2.13 + 7.1) + 0.15 * vnoise(p * 4.37 + 3.3);
}

// scattered spots: x how far (0 … 1 at its edge) the nearest of them is, y a number of its own
vec2 spots(vec3 p, float fill) {
  vec3 c = floor(p); vec2 best = vec2(9.0, 0.0);
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) for (int k = -1; k <= 1; k++) {
    vec3 g = c + vec3(float(i), float(j), float(k));
    float id = hash3(g + 5.3);
    if (id > fill) continue;
    vec3 o = g + 0.5 + 0.55 * (vec3(hash3(g + 1.7), hash3(g + 9.1), hash3(g + 4.4)) - 0.5);
    float rr = 0.2 + 0.26 * hash3(g + 12.9), dd = length(p - o) / rr;
    if (dd < best.x) best = vec2(dd, id / fill);
  }
  return best;
}

// rounded rectangle softbox seen along direction d
float softbox(vec3 d, vec3 c, vec3 up, vec2 size, float blur) {
  float cd = dot(d, c);
  if (cd <= 0.0) return 0.0;
  vec3 t1 = normalize(cross(up, c));
  vec3 t2 = cross(c, t1);
  vec2 uv = vec2(dot(d, t1), dot(d, t2)) / cd;
  vec2 q = abs(uv) - size;
  float sd = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - 0.04;
  return 1.0 - smoothstep(-blur, blur, sd);
}

// procedural photo studio: pale cyclorama, overhead softbox, back-left strip, front-right fill card (dimmed with the lights)
vec3 studioEnv(vec3 d, float rough, vec3 bg) {
  float b = 0.012 + rough * 0.55;
  float y = d.y;
  float on = 1.0 - 0.9 * uMisc.w;
  vec3 col = mix(bg * 0.62, bg * 1.05, smoothstep(-0.35, 0.25, y));
  col += bg * 0.55 * (1.0 - smoothstep(0.0, 0.3, abs(y + 0.08)));
  col = mix(col, bg * 0.8, smoothstep(0.3, 1.0, y));
  col += on * vec3(1.0, 0.985, 0.96) * 3.2 * softbox(d, normalize(vec3(0.05, 1.0, -0.15)), vec3(0.0, 0.0, 1.0), vec2(0.55, 0.32), b);
  col += on * vec3(1.0, 0.98, 0.95) * 3.0 * softbox(d, normalize(vec3(-0.42, 0.34, -0.8)), vec3(0.0, 1.0, 0.0), vec2(0.7, 0.06), b);
  col += on * vec3(1.0, 0.97, 0.93) * 4.0 * softbox(d, normalize(vec3(-0.8, 0.38, -0.2)), vec3(0.0, 1.0, 0.0), vec2(0.08, 0.55), b);
  col += on * vec3(0.95, 0.97, 1.0) * 1.2 * softbox(d, normalize(vec3(0.85, 0.3, 0.55)), vec3(0.0, 1.0, 0.0), vec2(0.45, 0.5), b * 1.3);
  return col;
}

float ggx(vec3 N, vec3 V, vec3 L, float rough) {
  vec3 H = normalize(V + L);
  float a = max(rough * rough, 0.002);
  float a2 = a * a;
  float NdH = max(dot(N, H), 0.0);
  float NdL = max(dot(N, L), 0.0);
  float NdV = max(dot(N, V), 1e-3);
  float dd = NdH * NdH * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * dd * dd);
  float k = a * 0.5;
  float G = (NdL / (NdL * (1.0 - k) + k)) * (NdV / (NdV * (1.0 - k) + k));
  return D * G / max(4.0 * NdL * NdV, 1e-3) * NdL;
}

float linearDepth(vec3 p) { return dot(p - uCamPos.xyz, uCamFwd); }
// the peanuts' light reaching a surface at P facing N
vec3 glowLight(vec3 P, vec3 N, float k) {
  // the light crosses the clear jelly on its way out, so it leaves the peanuts pale and arrives the colour of the jelly
  vec3 sJ = -log(clamp(uFlesh.rgb, vec3(0.002), vec3(0.999))) * uFlesh.w;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    vec3 d = uGlowP[i].xyz - P; float l = length(d);
    acc += uGlowP[i].w * clamp((dot(N, d / max(l, 1e-4)) + 0.4) / 1.4, 0.0, 1.0) / (1.0 + l * l * k) * exp(-sJ * min(l, 0.35) * 0.7);
  }
  return uGlowC * acc;
}
` + GLSL_SHAPE;

const GLSL_SHADOW_FNS = /* glsl */`
uniform sampler2D uShadowDepth;
uniform highp sampler2DShadow uShadowCmp;
uniform sampler2D uHeight;
const vec2 POISSON[16] = vec2[16](
  vec2(-0.94201624, -0.39906216), vec2(0.94558609, -0.76890725), vec2(-0.094184101, -0.92938870), vec2(0.34495938, 0.29387760),
  vec2(-0.91588581, 0.45771432), vec2(-0.81544232, -0.87912464), vec2(-0.38277543, 0.27676845), vec2(0.97484398, 0.75648379),
  vec2(0.44323325, -0.97511554), vec2(0.53742981, -0.47373420), vec2(-0.26496911, -0.41893023), vec2(0.79197514, 0.19090188),
  vec2(-0.24188840, 0.99706507), vec2(-0.81409955, 0.91437590), vec2(0.19984126, 0.78641367), vec2(0.14383161, -0.14100790));

float keyShadow(vec3 P, float bias) {
  vec4 lp = uLightVP * vec4(P, 1.0);
  vec2 uv = lp.xy * 0.5 + 0.5;
  float z = lp.z * 0.5 + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 1.0;
  // blocker search → penumbra size (PCSS-lite)
  vec2 dims = vec2(textureSize(uShadowDepth, 0));
  float blk = 0.0; float nb = 0.0;
  for (int i = 0; i < 16; i++) {
    vec2 s = uv + POISSON[i] * 0.02;
    float d = texelFetch(uShadowDepth, ivec2(clamp(s, vec2(0.0), vec2(0.999)) * dims), 0).r;
    if (d < z - bias) { blk += d; nb += 1.0; }
  }
  if (nb < 0.5) return 1.0;
  blk /= nb;
  float pen = clamp((z - blk) * 0.45, 0.003, 0.022);
  float sum = 0.0;
  float rot = hash3(P * 91.7) * 6.2831;
  vec2 cs = vec2(cos(rot), sin(rot));
  for (int i = 0; i < 16; i++) {
    vec2 o = POISSON[i];
    vec2 r = vec2(o.x * cs.x - o.y * cs.y, o.x * cs.y + o.y * cs.x);
    sum += texture(uShadowCmp, vec3(uv + r * pen, z - bias));
  }
  return sum / 16.0;
}

float contactAO(vec3 P) {
  vec4 tp = uTopVP * vec4(P, 1.0);
  vec2 uv = tp.xy * 0.5 + 0.5;
  vec2 dims = vec2(textureSize(uHeight, 0));
  float occ = 0.0;
  // the height map holds (y + 1) / 5 of the lowest surface above each point of the floor
  for (int ring = 0; ring < 3; ring++) {
    float rad = 0.012 + float(ring) * 0.028;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.785398 + float(ring) * 0.39;
      vec2 s = uv + vec2(cos(a), sin(a)) * rad;
      if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0) continue;
      float d = texelFetch(uHeight, ivec2(s * dims), 0).r;
      float h = d * 5.0 - 1.0;
      if (d < 0.9999) {
        float dist = float(ring) * 0.028 * 5.2 + 0.05;
        occ += (1.0 - smoothstep(0.0, 0.55 + dist, h)) * (1.0 - float(ring) * 0.22);
      }
    }
  }
  return clamp(occ / 16.0, 0.0, 1.0);
}

// light from the key that has crossed the clear jelly to reach P: the shadow map holds the depth of the first
// surface toward the light, so the path inside is the difference, absorbed with the jelly's own colour
// (capped near an elephant's own thickness: for a point on the floor under a lifted elephant, most of it is air)
vec3 jellyLight(vec3 P, vec3 sigJ, float maxPath) {
  vec4 lp = uLightVP * vec4(P, 1.0);
  vec2 uv = lp.xy * 0.5 + 0.5;
  float z = lp.z * 0.5 + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec3(1.0);
  vec2 dims = vec2(textureSize(uShadowDepth, 0));
  vec3 acc = vec3(0.0);
  for (int k = 0; k < 5; k++) {
    vec2 s = uv + POISSON[k] * 0.004;
    float d = texelFetch(uShadowDepth, ivec2(clamp(s, vec2(0.0), vec2(0.999)) * dims), 0).r;
    float path = min(max(z - d - 0.0006, 0.0) * LIGHT_DEPTH, maxPath);
    acc += exp(-sigJ * path);
  }
  return acc / 5.0;
}
`;

const GLSL_FULL_VS = /* glsl */`
varying vec2 vNdc;
void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

// deforming meshes: world-space position/normal from the CPU skinning (model matrix = identity), plus rest coords
// and which elephant the vertex belongs to
const GLSL_MESH_VS = /* glsl */`
attribute vec3 rest;
attribute float mat;
attribute vec4 ctr;
attribute float inst;
varying vec3 vWp;
varying vec3 vN;
varying vec3 vRest;
varying float vMat;
varying vec4 vCtr;
varying float vInst;
void main() {
  vWp = position; vN = normal; vRest = rest; vMat = mat; vCtr = ctr; vInst = inst;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

const GLSL_POS_VS = /* glsl */`
varying vec3 vWp;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWp = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }
`;

const GLSL_SHADOW_FS = /* glsl */`
void main() { gl_FragColor = vec4(gl_FragCoord.z, 0.0, 0.0, 1.0); }
`;

// top-down height map, seen from under the floor so the lowest surface wins; stores (y + 1) / 5
const GLSL_HEIGHT_FS = /* glsl */`
varying vec3 vWp;
void main() { gl_FragColor = vec4((vWp.y + 1.0) / 5.0, 0.0, 0.0, 1.0); }
`;

// ── the studio sweep: soft key shadow tinted by the jelly it crossed, contact occlusion, the peanuts' glow ──
const GLSL_FLOOR_FS = GLSL_COMMON + GLSL_SHADOW_FNS + /* glsl */`
varying vec2 vNdc;
void main() {
  vec4 a = uInvViewProj * vec4(vNdc, -1.0, 1.0);
  vec4 b = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 ro = a.xyz / a.w;
  vec3 rd = normalize(b.xyz / b.w - ro);
  vec3 col = uBg;
  float dep = 1000.0;
  // slight falloff above the horizon, like a paper sweep lit from above
  col *= 1.0 - 0.08 * smoothstep(0.0, 0.6, rd.y);
  if (rd.y < -1e-4) {
    float t = (uMisc.z - ro.y) / rd.y;
    vec3 P = ro + rd * t;
    dep = linearDepth(P);
    float sh = keyShadow(P, 0.0015);
    float ao = contactAO(P);
    // translucent jelly casts a tinted shadow: pale under the ears and the trunk, deep under the body; contact occlusion stays neutral
    vec3 jT = clamp(uFlesh.rgb, vec3(0.002), vec3(0.999));
    vec3 trans = jellyLight(P, -log(jT) * uFlesh.w, 0.75);
    vec3 shadowCol = mix(vec3(1.0), max(trans, uShadowTint * 0.52) * 0.92, (1.0 - sh) * (1.0 - 0.6 * uMisc.w));
    vec3 fl = uBg * (0.9 + 0.1 * clamp(1.0 - length(P.xz - vec2(0.0, 0.8)) * 0.12, 0.0, 1.0));
    fl *= shadowCol;
    fl *= 1.0 - ao * 0.55;
    // the peanuts' light, coming out through the colour of each elephant
    for (int i = 0; i < 3; i++) {
      float gd = length(P - uGlowP[i].xyz);
      fl += uGlowC * uGlowP[i].w * 0.1 / (1.0 + gd * gd * 3.5) * exp(log(jT) * uFlesh.w * 0.3) * (1.0 - ao * 0.5);
    }
    float fade = smoothstep(7.0, 22.0, t);
    col = mix(fl, col, fade);
  }
  gl_FragColor = vec4(col, dep);
}
`;

// ── inside / beside the jelly: peanuts, eyes and tusks, the dark layer, bubbles ──
const GLSL_PROPS_FS = GLSL_COMMON + GLSL_SHADOW_FNS + /* glsl */`
varying vec3 vWp;
varying vec3 vN;
varying vec3 vRest;
varying float vMat;
varying vec4 vCtr;
void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos.xyz - vWp);
  float NdV = max(dot(N, V), 1e-3);
  vec3 L = uKeyDir.xyz;
  float key = uKeyDir.w;
  vec3 keyC = vec3(1.0, 0.97, 0.92) * key;
  float NdL = dot(N, L);
  vec3 jellyT = clamp(uFlesh.rgb, vec3(0.002), vec3(0.999));
  vec3 sigJ = -log(jellyT) * uFlesh.w;
  int m = int(vMat + 0.5);
  float t = uCamPos.w;
  vec3 col;
  if (m == 1) {
    // ── a loose peanut: clear golden jelly in the shape of its shell, ridged along and across ──
    vec3 so = (vRest - vec3(0.0, -4.0, 0.0)) / max(vCtr.w, 1e-3);
    float ridge = max(1.0 - smoothstep(0.05, 0.3, abs(sin(atan(so.z, so.y) * 4.0))), 1.0 - smoothstep(0.05, 0.34, abs(sin(so.x * 5.2))));
    float sh = keyShadow(vWp, 0.0015);
    float r = max(vCtr.w, 1e-3);
    float chord = 2.0 * r * NdV;
    vec3 sigB = -log(clamp(uBerry, vec3(0.002), vec3(0.999))) * (3.0 + 1.5 * ridge);
    vec3 T = exp(-sigB * chord * 2.6);
    vec3 behind = uBg * 0.84;
    float wrap = clamp((NdL + 0.5) / 1.5, 0.0, 1.0);
    vec3 amb = uBg * mix(0.35, 0.8, N.y * 0.5 + 0.5);
    float focus = pow(clamp(-NdL * 0.5 + 0.5, 0.0, 1.0), 5.0) * key * 0.8 * sh;
    float thru = pow(clamp(dot(V, -L), 0.0, 1.0), 2.0) * 0.5 * key;
    vec3 base = behind * T + uBerry * (amb * 0.55 + keyC * 0.32 * wrap * mix(0.4, 1.0, sh)) * (1.0 - T)
              + uBerry * (focus + thru) * mix(vec3(1.0), clamp(uBerry, vec3(0.0), vec3(1.0)), 0.5);
    base *= 1.0 - 0.32 * ridge;
    float F = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.05, uBg);
    // in the dark a peanut on the table still glows a little of its own accord
    col = base * (1.0 - F) + env * F + keyC * ggx(N, V, L, 0.05) * sh + uSpark * uMisc.w * (0.25 + 0.5 * pow(NdV, 0.6));
  } else if (m == 2) {
    // ── an eye: a dark glossy bead, a faint brown ring round the pupil ──
    float sh = keyShadow(vWp, 0.0015);
    vec3 W = vec3(EYE_W.x, EYE_W.y, EYE_W.z * sign(vRest.z));
    float ca = dot(normalize(vRest - vCtr.xyz), W);
    vec3 base = uSeed;
    base = mix(base, base * vec3(3.4, 2.2, 1.5) + vec3(0.012, 0.007, 0.003), (1.0 - smoothstep(0.87, 0.93, ca)) * smoothstep(0.6, 0.78, ca) * 0.8);
    vec3 sF = vec3(EYE_FW.xy, EYE_FW.z * sign(vRest.z)), sU = vec3(EYE_UP.xy, EYE_UP.z * sign(vRest.z)), eD = normalize(vRest - vCtr.xyz);
    float wrap = clamp((NdL + 0.3) / 1.3, 0.0, 1.0);
    vec3 amb = uBg * mix(0.25, 0.6, N.y * 0.5 + 0.5);
    float F = 0.045 + 0.955 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.06, uBg);
    col = base * (amb + keyC * 0.4 * wrap * mix(0.4, 1.0, sh)) + env * F * 0.9 + keyC * ggx(N, V, L, 0.06) * sh;
    // a light in the eye: a large one above, a small one below
    float gleam = max(smoothstep(0.955, 0.975, dot(eD, normalize(W + sU * 0.62 + sF * 0.34))), 0.6 * smoothstep(0.982, 0.99, dot(eD, normalize(W - sU * 0.5 - sF * 0.42))));
    col = mix(col, uBg * 1.1 + vec3(0.06), gleam * 0.92);
  } else if (m == 3) {
    // ── the dark layer: lit by light that has crossed the clear jelly above it, and by the peanuts ──
    vec3 Q = vRest;
    vec3 T = jellyLight(vWp, sigJ, 1.2);
    float onLine = 1.0 - smoothstep(0.004, 0.03, darkY(Q.x) - Q.y);
    vec3 ambT = mix(vec3(1.0), exp(-sigJ * 0.22), onLine);
    float wrap = clamp((NdL + 0.7) / 1.7, 0.0, 1.0);
    vec3 amb = uBg * mix(0.42, 0.88, N.y * 0.5 + 0.5) * ambT;
    float cloud = fbm(Q * 7.0 + vec3(3.0));
    vec3 base = uDark * (0.9 + 0.2 * cloud);
    col = base * (amb + keyC * 0.6 * wrap * T) + base * T * key * 0.06 + base * glowLight(vWp, N, 9.0) * 1.6;
  } else if (m == 4) {
    // ── a bubble: a pocket of air, bright round its rim and clear in the middle ──
    vec3 T = jellyLight(vWp, sigJ, 1.2);
    float rim = pow(1.0 - NdV, 2.0);
    vec3 env = studioEnv(reflect(-V, N), 0.08, uBg);
    vec3 clear = uBg * 0.95 * mix(vec3(1.0), T, 0.4);
    col = mix(clear, env * 0.7 + vec3(0.05), rim * 0.7) + keyC * ggx(N, V, L, 0.06) * T * 0.5 + glowLight(vWp, N, 10.0) * rim * 0.4;
  } else if (m == 5) {
    // ── a milk tusk ──
    float sh = keyShadow(vWp, 0.0015);
    float wrap = clamp((NdL + 0.6) / 1.6, 0.0, 1.0);
    vec3 amb = uBg * mix(0.5, 0.95, N.y * 0.5 + 0.5);
    float F = 0.045 + 0.955 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.1, uBg);
    col = uTusk * (amb + keyC * 0.4 * wrap * mix(0.4, 1.0, sh)) + env * F * 0.7 + keyC * ggx(N, V, L, 0.12) * sh * 0.7 + uTusk * glowLight(vWp, N, 9.0);
  } else if (m == 7) {
    // ── water: clear, dark at the top and bright at the bottom as a hanging drop is; vCtr.w is the light it carries ──
    float sh = keyShadow(vWp, 0.0015);
    vec3 tint = mix(vec3(1.0), jellyT, 0.16);
    float F = 0.03 + 0.97 * pow(1.0 - NdV, 4.0);
    vec3 env = studioEnv(reflect(-V, N), 0.04, uBg);
    float lens = 1.0 - smoothstep(-0.8, 0.7, N.y);
    vec3 clear = uBg * tint * mix(0.55, 1.12, lens) + keyC * tint * 0.35 * pow(clamp(-NdL * 0.5 + 0.5, 0.0, 1.0), 3.0) * sh;
    col = clear * (1.0 - F) + env * F + keyC * ggx(N, V, L, 0.05) * sh + uSpark * vCtr.w * (0.12 + 2.6 * uMisc.w) * (0.35 + 0.65 * pow(NdV, 0.6));
  } else {
    // ── a peanut inside: pale gold, lit through the jelly round it, glowing when the lights are out ──
    vec3 T = jellyLight(vWp, sigJ, 1.2);
    float wrap = clamp((NdL + 0.6) / 1.6, 0.0, 1.0);
    vec3 amb = uBg * mix(0.4, 0.85, N.y * 0.5 + 0.5);
    float F = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.1, uBg);
    float core = pow(NdV, 0.6);
    vec3 base = mix(uBerryIn * 0.6, uBerryIn, core);
    vec3 em = uSpark * (0.22 + 1.9 * uMisc.w) * (0.4 + 0.8 * core);
    col = base * (amb * 0.9 + keyC * 0.5 * wrap * T) + em + keyC * ggx(N, V, L, 0.1) * T * 0.5 + env * F * 0.35;
  }
  gl_FragColor = vec4(col, linearDepth(vWp));
}
`;

// ── back faces → linear depth, for view-ray thickness: each elephant's into its own channel, farthest wins (MAX blend).
//    Depths are kept relative to that elephant's middle, so they keep their precision in a half-float target. ──
const GLSL_BACK_VS = /* glsl */`
attribute float inst;
varying vec3 vWp;
varying float vInst;
void main() { vWp = position; vInst = inst; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }
`;
const GLSL_BACK_FS = GLSL_COMMON + /* glsl */`
varying vec3 vWp;
varying float vInst;
void main() {
  int i = int(vInst + 0.5);
  float d = max(linearDepth(vWp) - uInstDepth[i] + 2.0, 0.01);
  gl_FragColor = vec4(i == 0 ? d : 0.0, i == 1 ? d : 0.0, i == 2 ? d : 0.0, 0.0);
}
`;

const GLSL_COPY_FS = /* glsl */`
uniform sampler2D uSceneTex;
void main() { gl_FragColor = vec4(texelFetch(uSceneTex, ivec2(gl_FragCoord.xy), 0).rgb, 1.0); }
`;

// ── the clear jelly ──
const GLSL_JELLY_FS = GLSL_COMMON + /* glsl */`
uniform sampler2D uSceneTex;
uniform sampler2D uBackTex;
varying vec3 vWp;
varying vec3 vN;
varying vec3 vRest;
varying float vInst;

vec2 toUV(vec3 p) {
  vec4 c = uViewProj * vec4(p, 1.0);
  return c.xy / c.w * 0.5 + 0.5;
}
// bump a normal by a scalar height field using screen-space derivatives (Mikkelsen 2010): no tangents needed,
// and the pattern stays glued to the rest-space coordinates of the jelly
vec3 bumpNormal(vec3 N, vec3 P, float h) {
  vec3 dPx = dFdx(P), dPy = dFdy(P);
  float dhx = dFdx(h), dhy = dFdy(h);
  vec3 r1 = cross(dPy, N), r2 = cross(N, dPx);
  float det = dot(dPx, r1);
  vec3 g = sign(det) * (dhx * r1 + dhy * r2);
  return normalize(abs(det) * N - g);
}

void main() {
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  vec3 P = vWp;
  vec3 V = normalize(uCamPos.xyz - P);
  vec3 L = uKeyDir.xyz;
  float key = uKeyDir.w;

  // ── an elephant's markings, all from rest-space coordinates (so they ride the wobble) ──
  vec3 Q = vRest;
  float az = abs(Q.z);
  vec3 q = vec3(Q.x, Q.y, az);
  float fw = length(fwidth(Q)), lw = min(fw, 0.012);         // (a fine line is never drawn finer than a pixel)
  // the trunk: creased across, closer toward its end, all the way round; the end is pink, with two nostrils in it
  float tu = (Q.x - TRK.x) / TRK.z;
  float onTr = smoothstep(0.06, 0.16, tu) * (1.0 - smoothstep(0.9, 0.96, tu));
  float cph = tu * (62.0 + 30.0 * tu) + 0.5 * sin(atan(Q.z, Q.y - TRK.y) * 2.0);
  float crease = onTr * pow(0.5 + 0.5 * cos(cph), 6.0);
  float lipT = smoothstep(0.86, 0.95, tu);
  float tuft = 1.0 - smoothstep(0.075, 0.105, length(q - TAIL_B - vec3(-0.02, -0.01, 0.0)) + 0.012 * sin(Q.y * 160.0 + Q.z * 90.0));
  float nostril = smoothstep(0.985, 0.992, tu) * (1.0 - smoothstep(0.75, 1.05, length((vec2(az, Q.y - TRK.y) - vec2(0.031, 0.004)) / vec2(0.017, 0.024))));
  // the ears: pink on the side that faces forward, inside a rim, with darker veins fanning out from the root
  vec3 ep = q - EAR_B;
  float es = dot(ep, EAR_D), ec = dot(ep, EAR_CV), et = dot(ep, EAR_T);
  float ed = unevenCapsule(vec2(ec, es), EAR_R.x, EAR_R.y, EAR_R.z);
  float onEar = smoothstep(0.235, 0.3, az) * (1.0 - smoothstep(0.0, 0.03, ed)) * (1.0 - smoothstep(0.08, 0.11, abs(et))) * smoothstep(0.27, 0.33, Q.y + 0.4 * az);
  float earIn = onEar * (1.0 - smoothstep(-0.05, -0.03, ed)) * smoothstep(0.0, 0.03, et);
  vec2 er = vec2(az - 0.2, Q.y - 0.6); float ea = atan(er.y, er.x), el = length(er);
  float vein = earIn * (1.0 - smoothstep(0.0, 0.1 + 0.25 * el, abs(sin(ea * 4.5 + 0.5 * sin(el * 16.0))))) * smoothstep(0.05, 0.16, el);
  // the face: a blush on the cheek, three lashes over the eye, a smile that turns up under the trunk
  float blush = 1.0 - smoothstep(0.2, 1.0, length((q - (EYE_C + vec3(-0.045, -0.105, 0.045))) / vec3(0.07, 0.05, 0.09)));
  vec3 ey = q - EYE_C; float eu = dot(ey, EYE_FW), ew = dot(ey, EYE_UP), eR = length(vec2(eu, ew)), eA = atan(-eu, ew);
  float nearEye = 1.0 - smoothstep(0.05, 0.07, abs(dot(ey, EYE_W)));
  float lash = nearEye * step(0.03, eR) * (1.0 - smoothstep(0.066, 0.07, eR)) * (1.0 - smoothstep(0.003, 0.0065 + 0.4 * lw, abs(fract((eA + 0.15) / 0.42) - 0.5) * 0.42 * eR)) * step(0.06, eA) * step(eA, 1.32);
  float lid = nearEye * (1.0 - smoothstep(0.0035, 0.0075, abs(eR - 0.046))) * smoothstep(-0.95, -0.6, eA) * (1.0 - smoothstep(1.45, 1.6, eA));
  float white = nearEye * (1.0 - smoothstep(0.044, 0.05, length(vec2(eu * 0.92, ew + 0.007))));
  float smy = JAW_C.y - 0.022 + 5.0 * (Q.x - JAW_C.x - 0.05) * (Q.x - JAW_C.x - 0.05);
  float mouth = (1.0 - smoothstep(0.0035, 0.0075 + 0.7 * lw, abs(Q.y - smy))) * smoothstep(0.425, 0.445, Q.x) * (1.0 - smoothstep(0.66, 0.68, Q.x)) * step(Q.y, 0.51) * step(0.06, az);
  // three toenails on every foot
  float nails = 0.0;
  for (int i = 0; i < 2; i++) {
    vec3 ft = i == 0 ? FOOT_F : FOOT_H;
    for (int k = -1; k <= 1; k++) {
      float na = float(k) * 0.72;
      vec3 nc = vec3(ft.x + ft.z * cos(na), 0.03, ft.y + ft.z * sin(na));
      nails = max(nails, 1.0 - smoothstep(0.75, 1.0, length((q - nc) / vec3(0.034, 0.04, 0.036))));
    }
  }
  // the skin's own pattern, a different one in each colourway
  float pat = 0.0, pat2 = 0.0;
  if (uChalk.w < 0.5) {
    // freckles, as old elephants have where the grey wears off: the trunk, the brow and the edges of the ears
    vec2 sp = spots(Q * 27.0, 0.62), sp2 = spots(Q * 46.0 + 3.0, 0.5);
    float where = max(max(smoothstep(-0.06, 0.12, tu) * (1.0 - smoothstep(0.5, 0.95, tu)), smoothstep(0.74, 0.83, Q.y) * smoothstep(0.32, 0.45, Q.x)), onEar * smoothstep(-0.085, -0.03, ed) * (1.0 - earIn));
    pat = where * (1.0 - smoothstep(0.75, 1.0, sp.x)) * 0.85;
    pat2 = where * (1.0 - smoothstep(0.7, 1.0, sp2.x)) * 0.8;
  } else if (uChalk.w < 1.5) {
    // fizz: rings rising from the dark layer, large ones low down and small ones high
    float up = smoothstep(0.24, 0.3, Q.y) * (1.0 - onEar) * (1.0 - smoothstep(0.35, 0.75, tu)) * (1.0 - smoothstep(0.35, 0.5, Q.x) * smoothstep(0.36, 0.5, Q.y) * (1.0 - smoothstep(0.7, 0.76, Q.y)));
    vec2 b1 = spots(Q * vec3(11.0, 10.0, 11.0) + 2.0, 0.55 - 0.4 * smoothstep(0.35, 0.62, Q.y)), b2 = spots(Q * 23.0, 0.42);
    pat = up * max(1.0 - smoothstep(0.1, 0.2, abs(b1.x - 0.85)), 0.8 * (1.0 - smoothstep(0.12, 0.26, abs(b2.x - 0.8))) * step(1.15, b1.x));
    pat2 = up * (1.0 - smoothstep(0.1, 0.2, length(vec2(b1.x - 0.45, (b1.y - 0.5) * 0.3)))) * 0.8;
  } else {
    // festival chalks: a cloth drawn on its back, a flower on each flank, bands on the trunk, a dotted edge to the ears
    vec2 fl = (Q.xy - vec2(TORSO_C.x - 0.02, 0.47)) * step(0.12, az); float fr = length(fl), fa = atan(fl.y, fl.x);
    float petal = abs(fr - 0.075 - 0.022 * cos(fa * 8.0)), onFl = step(0.12, az) * (1.0 - smoothstep(0.24, 0.3, Q.x)) * step(0.3, Q.y);
    pat = onFl * max(1.0 - smoothstep(0.004, 0.009, petal), 1.0 - smoothstep(0.012, 0.017, abs(fr - 0.022)));
    pat2 = onFl * (1.0 - smoothstep(0.0, 0.006, fr - 0.062 - 0.02 * cos(fa * 8.0))) * smoothstep(0.036, 0.042, fr);
    float dotR = length(vec2(fr - 0.125, (fract(fa * 16.0 / 6.2832) - 0.5) * 0.049)); pat = max(pat, onFl * (1.0 - smoothstep(0.007, 0.011, dotR)));
    float bt = tu * 9.0, bf = fract(bt), bn = floor(bt), tA = atan(Q.z, Q.y - TRK.y);
    float bandOn = step(1.0, bn) * step(bn, 7.0);
    pat = max(pat, bandOn * (1.0 - smoothstep(0.05, 0.09, abs(bf - 0.5) ))  * step(0.5, mod(bn, 2.0)));
    pat = max(pat, bandOn * (1.0 - smoothstep(0.16, 0.24, length(vec2(bf - 0.5, (fract(tA * 10.0 / 6.2832) - 0.5) * 0.75)))) * step(mod(bn, 2.0), 0.5));
    pat2 = max(pat2, bandOn * (1.0 - smoothstep(0.04, 0.07, abs(abs(bf - 0.5) - 0.2))) * step(0.5, mod(bn, 2.0)));
    // the brow: a drop within a drop, and a string of dots to either side
    vec2 br = vec2(Q.z, Q.y - 0.755) * step(0.5, Q.x); float bd = length(vec2(br.x * (1.25 + 5.0 * max(br.y, 0.0)), br.y * 0.8));
    float onB = smoothstep(0.5, 0.52, Q.x) * step(tu, 0.1);
    pat = max(pat, onB * max(1.0 - smoothstep(0.005, 0.01, abs(bd - 0.055)), 1.0 - smoothstep(0.012, 0.018, bd)));
    pat2 = max(pat2, onB * (1.0 - smoothstep(0.044, 0.05, bd)) * smoothstep(0.018, 0.024, bd));
    float edot = length(vec2(ed + 0.026, (fract(atan(ec, es + 0.02) * 5.2) - 0.5) * 0.036));
    pat = max(pat, onEar * step(0.0, et) * (1.0 - smoothstep(0.007, 0.011, edot)));
  }
  float aa = 1.0 - smoothstep(0.012, 0.03, fw);
  float graze = smoothstep(0.05, 0.4, abs(dot(N, V)));
  float bumpH = ((-0.0045 * mouth - 0.0016 * vein) * (1.0 - smoothstep(0.0015, 0.0045, fw)) - 0.0042 * crease * (1.0 - smoothstep(0.004, 0.012, fw)) - 0.0035 * nostril + (vnoise(Q * 46.0) - 0.5) * 0.0009) * aa * graze;
  N = bumpNormal(N, P, bumpH);
  float NdV = max(dot(N, V), 1e-3);

  // ── thickness along the view ray: to the back faces, or to whatever sits inside (the dark layer, a bubble, a peanut) ──
  vec2 uv = gl_FragCoord.xy * uScreen.zw;
  ivec2 pix = ivec2(gl_FragCoord.xy);
  float fz = linearDepth(P);
  // (this elephant's own back faces: another elephant behind it must not thicken it)
  int ii = int(vInst + 0.5);
  vec4 bk = texelFetch(uBackTex, pix, 0);
  float bv = ii == 0 ? bk.r : (ii == 1 ? bk.g : bk.b);
  float bz = bv > 0.005 ? bv - 2.0 + uInstDepth[ii] : fz;
  float sz = texelFetch(uSceneTex, pix, 0).a;
  float cosv = max(dot(-V, uCamFwd), 0.35);
  float thick = clamp((min(bz, sz) - fz) / cosv, 0.0, 3.0);
  float thickBack = clamp((bz - fz) / cosv, 0.0, 3.0);

  // ── the clear jelly: Beer–Lambert absorption in its own colour, a faint cloud ──
  float grain = fbm(Q * 9.0);
  float dens = 1.0 + (grain - 0.5) * 0.18;
  vec3 jellyT = clamp(uFlesh.rgb, vec3(0.002), vec3(0.999));
  vec3 sigma = -log(jellyT) * uFlesh.w * dens;
  float scatK = 1.1;
  float rough = uRough;

  // ── refraction: bend the view ray into the jelly, find what it meets ──
  float ior = 1.4;
  vec3 Rr = refract(-V, N, 1.0 / ior);
  vec3 exitP = P + Rr * min(thick, 0.9) * 0.5;
  vec2 ruv = mix(uv, toUV(exitP), 0.85);
  float blurR = 0.0008 + 0.0035 * min(thick, 1.0);
  vec3 transmitted = vec3(0.0);
  float pathL = 0.0;
  for (int k = 0; k < 7; k++) {
    float a = float(k) * 0.8976 + 0.3;
    vec2 o = k == 6 ? vec2(0.0) : vec2(cos(a), sin(a)) * blurR;
    vec4 s = textureLod(uSceneTex, clamp(ruv + o, vec2(0.001), vec2(0.999)), 0.0);
    float pl = clamp(min(thickBack, max(s.a - fz, 0.0) / cosv + 0.01), 0.0, 3.0);
    transmitted += s.rgb * exp(-sigma * pl);
    pathL += pl;
  }
  transmitted /= 7.0; pathL /= 7.0;
  float scat = 1.0 - exp(-scatK * pathL * 0.5 - 0.015);

  // ── light scattered inside the body ──
  float NdL = dot(N, L);
  float wrap = clamp((NdL + 0.6) / 1.6, 0.0, 1.0);
  vec3 amb = uBg * mix(0.3, 0.75, N.y * 0.5 + 0.5);
  vec3 inner = uFleshDeep * (amb + vec3(1.0, 0.97, 0.92) * key * 0.45 * wrap);
  // the peanuts' light, caught in the jelly round them
  vec3 sq = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float gd = length(P - uGlowP[i].xyz);
    sq += uGlowC * uGlowP[i].w * exp(-gd * 3.4) * (1.0 - exp(-pathL * 1.6)) * exp(-sigma * min(gd, 0.35) * 0.7) * 1.3;
  }

  // thin parts (the ears, the trunk) glow when the key light is behind them
  float back = pow(clamp(dot(V, -L), 0.0, 1.0), 3.0) * 1.4 + 0.25;
  vec3 thinK = exp(-sigma * (pathL * 0.6 + 0.04));
  vec3 glow = jellyT * thinK * back * key * 0.38 * clamp(1.0 - NdL * 0.6, 0.0, 1.0);

  vec3 body = transmitted * (1.0 - scat) + inner * scat + glow + sq;
  // the markings: lit as paint, over the light that comes through
  vec3 keyC = vec3(1.0, 0.97, 0.92) * key;
  vec3 milk = amb * 1.15 + keyC * 0.5 * wrap + glowLight(P, N, 9.0) * 0.5;
  float rosy = max(max(earIn, lipT), blush * 0.6);
  body = mix(body, uRing.rgb * milk + body * 0.3, rosy * uRing.w * 0.86);
  body = mix(body, body * vec3(0.72, 0.6, 0.66), vein * 0.75);
  body = mix(body, uChalk2 * milk + body * 0.15, pat2 * 0.85);
  body = mix(body, uChalk.rgb * milk + body * 0.15, pat * 0.88);
  body = mix(body, body * 0.5 + uSkin * 0.06, crease * 0.6);
  body = mix(body, uDark * milk * 0.8 + body * 0.15, tuft * 0.85);
  body = mix(body, uCream * milk + body * 0.08, max(nails, white) * 0.92);
  body = mix(body, uSkin, max(max(mouth, max(lash, lid)), nostril) * 0.92);

  // ── surface: Fresnel reflection of the studio + key highlight ──
  vec3 R = reflect(-V, N);
  float F0 = 0.04;
  float F = F0 + (1.0 - F0) * pow(1.0 - NdV, 5.0);
  vec3 env = studioEnv(R, rough, uBg);
  vec3 spec = ggx(N, V, L, rough) * key * vec3(1.0, 0.97, 0.93);
  float gloss = 0.8 * (1.0 - max(mouth, nostril) * 0.4);
  vec3 col = body * (1.0 - F * gloss) + env * F * gloss + spec * gloss;
  gl_FragColor = vec4(col, 1.0);
}
`;

const GLSL_LINE_VS = /* glsl */`
uniform vec4 uCamPos;
uniform vec3 uCamFwd;
varying float vD;
void main() {
  vD = dot(position - uCamPos.xyz, uCamFwd);
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;
const GLSL_LINE_FS = /* glsl */`
uniform vec4 uMisc;
varying float vD;
void main() {
  float a = uMisc.y * mix(0.9, 0.35, clamp((vD - 5.0) * 0.5, 0.0, 1.0));
  gl_FragColor = vec4(vec3(0.04, 0.05, 0.06) * a, a);
}
`;

// ── post: three.js Khronos PBR Neutral tone mapping + sRGB output, then a 1/255 dither ──
const GLSL_POST_FS = /* glsl */`
uniform sampler2D uHdr;
float hash3(vec3 p) { vec3 q = fract(p * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {
  vec3 c = texelFetch(uHdr, ivec2(gl_FragCoord.xy), 0).rgb;
  gl_FragColor = vec4(max(c, vec3(0.0)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor.rgb += (hash3(vec3(gl_FragCoord.xy, 1.0)) - 0.5) / 255.0;
}
`;
