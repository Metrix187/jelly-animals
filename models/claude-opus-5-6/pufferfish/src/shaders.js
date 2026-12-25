// ===== shaders.js =====
// ─────────────────────────────────────────────────────────────
//  GLSL (three.js ShaderMaterials): the studio sweep and its soft shadows, with
//  the spots of light a lit fish throws on it; everything inside the jelly (the
//  milk layer, the eyes and teeth, the pearls and their glow, the bubbles); the
//  clear jelly with refraction / Beer–Lambert / scattering, thinned as the fish
//  swells, and the pufferfish's own markings; and the tone-map pass.
// ─────────────────────────────────────────────────────────────

const gf = v => (Math.round(v * 1e5) / 1e5).toFixed(5);
const g3 = a => `vec3(${a.map(gf).join(', ')})`;
// the fish's rest-space landmarks, mirrored from geometry.js so the shaders can find the eyes, the lips, the fins, the
// line of the milk layer, and every spot (each has a spine standing in the middle of it)
const GLSL_SHAPE = /* glsl */`
const vec3 EYE_C = ${g3(EYE.p)}; const vec3 EYE_W = ${g3(EYE.w)}; const float EYE_R = ${gf(SHAPE.eye.a)};
const vec3 LIP_C = ${g3([SHAPE.lips.x, SHAPE.lips.y, 0])}; const vec3 LIP_R = ${g3([SHAPE.lips.ry, SHAPE.lips.rz, SHAPE.lips.r])};
const vec3 BODY_C = ${g3([SHAPE.torso.c[0], SHAPE.torso.c[1], 0])}; const vec3 BODY_R = ${g3(SHAPE.torso.r)};
const vec3 TUM_C = ${g3(SHAPE.tummy)};
const vec3 FINP_B = ${g3(SHAPE.finP.base)}; const vec3 FINP_D = ${g3(FRAME_P.D)}; const vec3 FINP_C = ${g3(FRAME_P.C)};
const vec3 FIND_B = ${g3(SHAPE.finD.base)}; const vec3 FIND_D = ${g3(FRAME_D.D)}; const vec3 FIND_C = ${g3(FRAME_D.C)};
const vec3 FINT_B = ${g3(SHAPE.finT.base)}; const vec3 FINT_D = ${g3(FRAME_T.D)}; const vec3 FINT_C = ${g3(FRAME_T.C)};
// how much longer a ball is than the fish it was, along each axis
const vec3 SWELL = ${g3([POSE.sx, POSE.sy, POSE.sz])};
// the spots: the middle of each (z ≥ 0 half), w its size
const int NSPOT = ${SPINES.length};
const vec4 SPOT[${SPINES.length}] = vec4[${SPINES.length}](${SPINES.map(K => `vec4(${[...K.p, K.size].map(gf).join(', ')})`).join(', ')});
// distance from q (z ≥ 0) to the nearest spot, as a share of that spot's size, and how much further the next one is
vec2 spots(vec3 q) {
  float a = 9.0, b = 9.0;
  for (int i = 0; i < NSPOT; i++) {
    vec3 e = q - SPOT[i].xyz; float d = dot(e, e) / (SPOT[i].w * SPOT[i].w);
    if (d < a) { b = a; a = d; } else if (d < b) b = d;
  }
  a = sqrt(a);
  return vec2(a, sqrt(b) - a);
}
// the depth range of the key light's orthographic shadow map (far − near)
const float LIGHT_DEPTH = 15.9;
// the height of the line between the clear jelly and the milk layer under it
float darkY(float x) {
  float yb = 0.192 + 0.014 * sin(9.0 * x + 0.6) + 0.006 * sin(21.0 * x + 2.1) + 0.03 * smoothstep(0.2, 0.42, x);
  return yb - 0.5 * (1.0 - smoothstep(-0.5, -0.36, x));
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
uniform vec3 uDark;       // the milk layer: the belly
uniform vec3 uCream;      // the ring round the eye, the teeth
uniform vec3 uSkin;       // the dark of the mouth, the rings round the spots
uniform vec3 uLip;        // the lips and the cheeks
uniform vec3 uIris;
uniform vec4 uPat;        // how each colourway is marked: x dark rings round the spots, y a net between them, z a dusting of fine specks, w a dark back
uniform vec4 uRing;       // the spots and the spines: rgb their tint, w how strong
uniform vec3 uBerryIn;    // a pearl inside
uniform vec3 uSeed;       // the pupils
uniform float uRough;
uniform vec4 uMisc;       // exposure, meshAlpha, floorY, how dark the room is (0 lights on … 1 lights out)
uniform vec3 uBg;
uniform vec3 uShadowTint;
uniform vec3 uBerry;      // a loose pearl
uniform vec4 uGlowP[3];   // the pearls' glow, one light per fish: xyz the middle of its stomach, w how bright
uniform vec3 uGlowC;
uniform float uInstDepth[3];   // how far each fish's middle is from the camera
uniform vec2 uPuff[3];    // x how round each fish is (0 … 1), y what is left of its colour's strength: the dye in it does
                          // not grow with it, so it thins as one over the volume
uniform mat3 uTurn[3];    // the way each fish is turned (rest → world)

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
// the pearls' light reaching a surface at P facing N
vec3 glowLight(vec3 P, vec3 N, float k) {
  // the light crosses the clear jelly on its way out, so it leaves the pearls pale and arrives tinted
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
// (capped near a fish's own thickness: for a point on the floor under a lifted fish, most of it is air)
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
// and which fish the vertex belongs to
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

// ── the studio sweep: soft key shadow tinted by the jelly it crossed, contact occlusion, the pearls' glow, and in the dark
//    the spots: a fish with pearls in it is a lantern, and what is clear in its skin is thrown on the table ──
const GLSL_FLOOR_FS = GLSL_COMMON + GLSL_SHADOW_FNS + /* glsl */`
varying vec2 vNdc;
// the light of lantern i at P on the table: follow it back to the stomach, undo the turn and the swelling, and see
// whether it came out through a spot
float lantern(int i, vec3 P) {
  vec3 d = P - uGlowP[i].xyz;
  float l = length(d);
  vec3 rd = normalize((transpose(uTurn[i]) * d) / mix(vec3(1.0), SWELL, uPuff[i].x));
  vec3 o = (TUM_C - BODY_C) / BODY_R, u = rd / BODY_R;
  float A = dot(u, u), B = dot(o, u), C = dot(o, o) - 1.0;
  vec3 h = TUM_C + rd * ((-B + sqrt(max(B * B - A * C, 0.0))) / A);
  h.z = abs(h.z);
  float soft = 0.004 + 0.006 * l;
  float open = 1.0 - smoothstep(0.034 - soft, 0.034 + soft, spots(h).x);
  // none gets through the milk; the fins and the face are in the way in front
  open *= smoothstep(-0.02, 0.05, h.y - darkY(h.x) + 0.03);
  return open * (0.35 + 0.65 * uPuff[i].x) / (0.6 + l * l * 0.55) * (1.0 - smoothstep(1.7, 3.2, l));
}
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
    // translucent jelly casts a tinted shadow: pale under the fins and the tail, deeper under the body, pale again under a ball; contact occlusion stays neutral
    vec3 jT = clamp(uFlesh.rgb, vec3(0.002), vec3(0.999));
    // (how strong the colour is of whichever fish this shadow belongs to: the one it lies down-light of)
    float thin = 0.0, tw = 1e-6;
    for (int i = 0; i < 3; i++) { vec2 e = P.xz - uGlowP[i].xz + uKeyDir.xz / uKeyDir.y * uGlowP[i].y; float w = exp(-dot(e, e) * 9.0) + 1e-6; thin += w * uPuff[i].y; tw += w; }
    thin = mix(thin / tw, 1.0, 0.4);
    vec3 trans = jellyLight(P, -log(jT) * uFlesh.w * thin, 0.75);
    vec3 shadowCol = mix(vec3(1.0), max(trans, uShadowTint * 0.52) * 0.92, (1.0 - sh) * (1.0 - 0.6 * uMisc.w));
    vec3 fl = uBg * (0.9 + 0.1 * clamp(1.0 - length(P.xz - vec2(0.0, 0.8)) * 0.12, 0.0, 1.0));
    fl *= shadowCol;
    fl *= 1.0 - ao * 0.55;
    // the pearls' light, coming out through the colour of each fish
    for (int i = 0; i < 3; i++) {
      float gd = length(P - uGlowP[i].xyz);
      fl += uGlowC * uGlowP[i].w * 0.1 / (1.0 + gd * gd * 3.5) * exp(log(jT) * uFlesh.w * 0.3 * uPuff[i].y) * (1.0 - ao * 0.5);
      if (uGlowP[i].w * uMisc.w > 0.004 && gd < 3.2) fl += uGlowC * uGlowP[i].w * uMisc.w * 0.85 * lantern(i, P) * (1.0 - ao * 0.6);
    }
    float fade = smoothstep(7.0, 22.0, t);
    col = mix(fl, col, fade);
  }
  gl_FragColor = vec4(col, dep);
}
`;

// ── inside / beside the jelly: pearls, eyes and teeth, the milk layer, bubbles ──
const GLSL_PROPS_FS = GLSL_COMMON + GLSL_SHADOW_FNS + /* glsl */`
varying vec3 vWp;
varying vec3 vN;
varying vec3 vRest;
varying float vMat;
varying vec4 vCtr;
varying float vInst;
void main() {
  int ii = int(vInst + 0.5);
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos.xyz - vWp);
  float NdV = max(dot(N, V), 1e-3);
  vec3 L = uKeyDir.xyz;
  float key = uKeyDir.w;
  vec3 keyC = vec3(1.0, 0.97, 0.92) * key;
  float NdL = dot(N, L);
  vec3 jellyT = clamp(uFlesh.rgb, vec3(0.002), vec3(0.999));
  vec3 sigJ = -log(jellyT) * uFlesh.w * uPuff[ii].y;
  int m = int(vMat + 0.5);
  float t = uCamPos.w;
  vec3 col;
  if (m == 1) {
    // ── a loose pearl: nacre, so the colour is in the angle and not in the stuff ──
    float sh = keyShadow(vWp, 0.0015);
    float wrap = clamp((NdL + 0.5) / 1.5, 0.0, 1.0);
    vec3 amb = uBg * mix(0.42, 0.95, N.y * 0.5 + 0.5);
    vec3 film = 0.5 + 0.5 * cos(6.28318 * (NdV * 1.15 + N.y * 0.18 + vec3(0.0, 0.33, 0.67)));
    vec3 base = uBerry * mix(vec3(1.0), 0.72 + 0.5 * film, 0.55 * (1.0 - NdV * 0.45));
    float F = 0.06 + 0.94 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.12, uBg);
    // in the dark a pearl on the table still glows a little of its own accord
    col = base * (amb + keyC * 0.42 * wrap * mix(0.4, 1.0, sh)) * (1.0 - F) + env * F + keyC * ggx(N, V, L, 0.16) * sh
        + uGlowC * uMisc.w * (0.25 + 0.5 * pow(NdV, 0.6)) * (0.8 + 0.3 * film);
  } else if (m == 2) {
    // ── an eye: a wide pupil in a bright iris under a wet dome. The pupil shuts to a dot when the fish is startled ──
    float sh = keyShadow(vWp, 0.0015);
    vec3 W = vec3(EYE_W.x, EYE_W.y, EYE_W.z * sign(vRest.z));
    vec3 e = vRest - vCtr.xyz;
    vec3 side = e - W * dot(e, W);
    float ro = length(side) / EYE_R;
    float pupil = mix(0.64, 0.25, uPuff[ii].x);
    float streak = vnoise(vec3(normalize(side + 1e-5) * 9.0));
    vec3 iris = uIris * mix(0.55, 1.35, smoothstep(pupil, 0.86, ro)) * (0.8 + 0.4 * streak);
    vec3 base = mix(uSeed, iris, smoothstep(pupil - 0.03, pupil + 0.04, ro));
    base = mix(base, uSeed, smoothstep(0.82, 0.92, ro));
    float wrap = clamp((NdL + 0.5) / 1.5, 0.0, 1.0);
    vec3 amb = uBg * mix(0.45, 0.9, N.y * 0.5 + 0.5);
    float F = 0.045 + 0.955 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.06, uBg);
    float gl1 = smoothstep(0.965, 0.978, dot(N, normalize(V + vec3(-0.12, 0.62, -0.05))));
    float gl2 = smoothstep(0.991, 0.995, dot(N, normalize(V + vec3(0.2, -0.42, 0.1))));
    float room = 1.0 - 0.72 * uMisc.w;
    col = base * (amb + keyC * 0.4 * wrap * mix(0.5, 1.0, sh)) + env * F * 0.9 + vec3(1.0, 0.99, 0.96) * (gl1 * 0.95 + gl2 * 0.35) * room
        + iris * smoothstep(pupil, pupil + 0.06, ro) * (1.0 - smoothstep(0.8, 0.9, ro)) * uMisc.w * 0.35;
  } else if (m == 3) {
    // ── the milk layer: set milk, lit by light that has crossed the clear jelly above it, and by the pearls ──
    vec3 Q = vRest;
    vec3 T = jellyLight(vWp, sigJ, 1.2);
    float onLine = 1.0 - smoothstep(0.004, 0.03, darkY(Q.x) - Q.y);
    vec3 ambT = mix(vec3(1.0), exp(-sigJ * 0.22), onLine);
    float wrap = clamp((NdL + 0.7) / 1.7, 0.0, 1.0);
    vec3 amb = uBg * mix(0.42, 0.88, N.y * 0.5 + 0.5) * ambT;
    float cloud = fbm(Q * 7.0 + vec3(3.0));
    vec3 base = uDark * (0.9 + 0.2 * cloud);
    col = base * (amb + keyC * 0.6 * wrap * T) + base * T * key * 0.06 + base * glowLight(vWp, N, 9.0) * 0.75;
  } else if (m == 4) {
    // ── a bubble: a pocket of air, bright round its rim and clear in the middle ──
    vec3 T = jellyLight(vWp, sigJ, 1.2);
    float rim = pow(1.0 - NdV, 2.0);
    vec3 env = studioEnv(reflect(-V, N), 0.08, uBg);
    vec3 clear = uBg * 0.95 * mix(vec3(1.0), T, 0.4);
    col = mix(clear, env * 0.7 + vec3(0.05), rim * 0.7) + keyC * ggx(N, V, L, 0.06) * T * 0.5 + glowLight(vWp, N, 10.0) * rim * 0.4;
  } else if (m == 5) {
    // ── a tooth ──
    float sh = keyShadow(vWp, 0.0015);
    float wrap = clamp((NdL + 0.7) / 1.7, 0.0, 1.0);
    vec3 amb = uBg * mix(0.5, 0.9, N.y * 0.5 + 0.5);
    float F = 0.045 + 0.955 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.1, uBg);
    col = vec3(0.96, 0.92, 0.82) * (amb + keyC * 0.4 * wrap * mix(0.6, 1.0, sh)) + env * F * 0.8 + uGlowC * uMisc.w * 0.12;
  } else {
    // ── a pearl inside: pale, lit through the jelly round it, glowing when the lights are out ──
    vec3 T = jellyLight(vWp, sigJ, 1.2);
    float wrap = clamp((NdL + 0.6) / 1.6, 0.0, 1.0);
    vec3 amb = uBg * mix(0.4, 0.85, N.y * 0.5 + 0.5);
    float F = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.1, uBg);
    float core = pow(NdV, 0.6);
    vec3 base = mix(uBerryIn * 0.6, uBerryIn, core);
    vec3 em = uGlowC * (0.22 + 1.9 * uMisc.w) * (0.4 + 0.8 * core);
    col = base * (amb * 0.9 + keyC * 0.5 * wrap * T) + em + keyC * ggx(N, V, L, 0.1) * T * 0.5 + env * F * 0.35;
  }
  gl_FragColor = vec4(col, linearDepth(vWp));
}
`;

// ── back faces → linear depth, for view-ray thickness: each fish's into its own channel, farthest wins (MAX blend).
//    Depths are kept relative to that fish's middle, so they keep their precision in a half-float target. ──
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
varying vec4 vCtr;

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

  // ── a pufferfish's markings, all from rest-space coordinates (so they ride the wobble, and swell with the skin) ──
  int ii = int(vInst + 0.5);
  float round1 = clamp(uPuff[ii].x, 0.0, 1.0);
  vec3 Q = vRest;
  float az = abs(Q.z);
  vec3 q = vec3(Q.x, Q.y, az);
  float spine = vCtr.w;                                          // how far up a spine (0 on the body)
  // the upper side, where the pattern is; it stops short of the milk, and of the face
  float upper = smoothstep(0.0, 0.05, Q.y - darkY(Q.x) + 0.02);
  float eyeD = length(q - EYE_C) / EYE_R;
  float skinOn = upper * smoothstep(1.35, 1.6, eyeD) * (1.0 - smoothstep(0.36, 0.46, Q.x)) * smoothstep(-0.62, -0.52, Q.x);
  vec2 sp = spots(q);
  float spot = 1.0 - smoothstep(0.029, 0.035, sp.x);
  spot = max(spot, step(0.0005, spine));
  float halo = smoothstep(0.029, 0.034, sp.x) * (1.0 - smoothstep(0.041, 0.054, sp.x)) * uPat.x * step(spine, 0.0005);
  float net = (1.0 - smoothstep(0.006, 0.017, sp.y)) * smoothstep(0.036, 0.046, sp.x) * (1.0 - smoothstep(0.11, 0.17, sp.x)) * skinOn * uPat.y;
  float speck = smoothstep(0.73, 0.79, vnoise(Q * 58.0)) * smoothstep(0.045, 0.06, sp.x) * skinOn * uPat.z;
  float nape = smoothstep(0.34, 0.56, Q.y + 0.03 * sin(Q.x * 13.0)) * smoothstep(-0.6, -0.45, Q.x) * uPat.w;
  // the eye sits in a pale ring with a dark edge
  float lid = 1.0 - smoothstep(1.2, 1.28, eyeD);
  // the face: lips, the dark between them, a blush on each cheek
  float lk = length(vec2((Q.y - LIP_C.y) / LIP_R.x, Q.z / LIP_R.y));
  float lips = smoothstep(LIP_C.x - 0.022, LIP_C.x - 0.008, Q.x) * (1.0 - smoothstep(1.3, 1.52, lk));
  float mouth = smoothstep(LIP_C.x - 0.03, LIP_C.x - 0.018, Q.x) * (1.0 - smoothstep(0.42, 0.62, lk));
  float blush = 1.0 - smoothstep(0.25, 1.0, length((q - vec3(0.385, 0.29, 0.205)) / vec3(0.075, 0.05, 0.075)));
  // the fins: paler toward the edge, with rays
  vec3 fp = q - FINP_B, fd = Q - FIND_B, ft = Q - FINT_B;
  float sP = dot(fp, FINP_D), sD = dot(fd, FIND_D), sT = dot(ft, FINT_D);
  float onP = smoothstep(0.03, 0.09, sP) * (1.0 - smoothstep(0.2, 0.26, length(fp)));
  float onD = smoothstep(0.03, 0.08, sD) * (1.0 - smoothstep(0.24, 0.3, length(fd)));
  float onT = smoothstep(0.0, 0.06, sT) * (1.0 - smoothstep(0.34, 0.4, length(ft)));
  float fin = max(onP, max(onD, onT));
  float ray = onP * sin(dot(fp, FINP_C) / (sP + 0.16) * 24.0) + onD * sin(dot(fd, FIND_C) / (sD + 0.16) * 24.0) + onT * sin(dot(ft, FINT_C) / (sT + 0.14) * 22.0);
  float fw = length(fwidth(Q));
  float aa = 1.0 - smoothstep(0.012, 0.03, fw);
  float graze = smoothstep(0.05, 0.4, abs(dot(N, V)));
  float bumpH = (0.0016 * ray + (vnoise(Q * 46.0) - 0.5) * 0.0009) * aa * graze;
  N = bumpNormal(N, P, bumpH);
  float NdV = max(dot(N, V), 1e-3);

  // ── thickness along the view ray: to the back faces, or to whatever sits inside (the milk layer, a bubble, a pearl) ──
  vec2 uv = gl_FragCoord.xy * uScreen.zw;
  ivec2 pix = ivec2(gl_FragCoord.xy);
  float fz = linearDepth(P);
  // (this fish's own back faces: another fish behind it must not thicken it)
  vec4 bk = texelFetch(uBackTex, pix, 0);
  float bv = ii == 0 ? bk.r : (ii == 1 ? bk.g : bk.b);
  float bz = bv > 0.005 ? bv - 2.0 + uInstDepth[ii] : fz;
  float sz = texelFetch(uSceneTex, pix, 0).a;
  float cosv = max(dot(-V, uCamFwd), 0.35);
  float thick = clamp((min(bz, sz) - fz) / cosv, 0.0, 3.0);
  float thickBack = clamp((bz - fz) / cosv, 0.0, 3.0);

  // ── the clear jelly: Beer–Lambert absorption in its own colour, a faint cloud.
  //    A ball holds the dye of a fish in three times the room, so its colour is that much weaker, and it goes pale ──
  float grain = fbm(Q * 9.0);
  float dens = 1.0 + (grain - 0.5) * 0.18;
  vec3 jellyT = clamp(uFlesh.rgb, vec3(0.002), vec3(0.999));
  float thin = uPuff[ii].y;
  vec3 sigma = -log(jellyT) * uFlesh.w * dens * thin * (1.0 + 0.9 * nape);
  float scatK = 1.1 * sqrt(thin);
  float rough = uRough * (1.0 - 0.3 * round1);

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
  // the pearls' light, caught in the jelly round them
  vec3 sq = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float gd = length(P - uGlowP[i].xyz);
    sq += uGlowC * uGlowP[i].w * exp(-gd * 3.4) * (1.0 - exp(-pathL * 1.6)) * exp(-sigma * min(gd, 0.35) * 0.7) * 1.3;
  }

  // thin parts (the fins, the spines) glow when the key light is behind them
  float back = pow(clamp(dot(V, -L), 0.0, 1.0), 3.0) * 1.4 + 0.25;
  vec3 thinK = exp(-sigma * (pathL * 0.6 + 0.04));
  vec3 glow = jellyT * thinK * back * key * 0.38 * clamp(1.0 - NdL * 0.6, 0.0, 1.0);

  vec3 body = transmitted * (1.0 - scat) + inner * scat + glow + sq;
  // the markings
  vec3 keyC = vec3(1.0, 0.97, 0.92) * key;
  vec3 milk = amb * 1.15 + keyC * 0.5 * wrap + glowLight(P, N, 9.0) * 0.5;
  body = mix(body, body * mix(vec3(1.0), uSkin * 3.0 + 0.1, 0.55), nape * 0.6);
  // the belly shows white through the skin over it
  float belly = 1.0 - smoothstep(-0.03, 0.004, Q.y - darkY(Q.x));
  body = mix(body, uDark * milk + body * 0.1, belly * 0.55 * step(spine, 0.0005));
  body = mix(body, uSkin * milk * 1.3 + body * 0.22, max(halo, net * 0.8) * 0.85);
  body = mix(body, uRing.rgb * milk + body * 0.15, speck * 0.75);
  body = mix(body, uRing.rgb * milk * 0.75 + body * 0.35, fin * (0.34 + 0.2 * ray));
  vec3 spineC = mix(uRing.rgb, uCream, smoothstep(0.1, 0.9, spine));
  body = mix(body, spineC * milk * (1.0 + 0.12 * spine) + body * 0.16, spot * uRing.w);
  body = mix(body, uLip * milk + body * 0.2, blush * 0.5);
  body = mix(body, uSkin * milk + body * 0.2, lid * smoothstep(1.12, 1.18, eyeD) * 0.8);
  body = mix(body, uCream * milk, (1.0 - smoothstep(1.12, 1.18, eyeD)) * 0.9);
  body = mix(body, uLip * milk + body * 0.12, lips * 0.88);
  body = mix(body, uSkin * 0.6, mouth * 0.92);
  // lights out: the spots are where the light gets out
  float lit = 0.0;
  for (int i = 0; i < 3; i++) if (i == ii) lit = uGlowP[i].w;
  body += uGlowC * uRing.rgb * uMisc.w * spot * (0.07 + 0.6 * lit) * pow(1.0 - 0.92 * spine, 1.6) * mix(1.0, 0.3 + 0.7 * NdV, step(0.0005, spine));
  body += uGlowC * uLip * uMisc.w * lips * (1.0 - mouth) * 0.22 * lit;
  body += uGlowC * uDark * uMisc.w * belly * (0.02 + 0.13 * lit) * (0.35 + 0.65 * NdV);

  // ── surface: Fresnel reflection of the studio + key highlight ──
  vec3 R = reflect(-V, N);
  float F0 = 0.04;
  float F = F0 + (1.0 - F0) * pow(1.0 - NdV, 5.0);
  vec3 env = studioEnv(R, rough, uBg);
  vec3 spec = ggx(N, V, L, rough) * key * vec3(1.0, 0.97, 0.93);
  float gloss = 0.8 * (1.0 - mouth * 0.7);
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
