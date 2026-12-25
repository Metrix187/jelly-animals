// ===== shaders.js =====
// ─────────────────────────────────────────────────────────────
//  GLSL (three.js ShaderMaterials): the studio sweep and its soft shadows,
//  everything inside the jelly (the dark layer, the eyes, the
//  crabs and their glow, the bubbles), the clear jelly with refraction /
//  Beer–Lambert / scattering and the octopus's own markings, and the
//  tone-map pass.
// ─────────────────────────────────────────────────────────────

const gf = v => (Math.round(v * 1e5) / 1e5).toFixed(5);
const g3 = a => `vec3(${a.map(gf).join(', ')})`;
// the octopus's rest-space landmarks, mirrored from geometry.js so the shaders can find the eyes, the smile, the arms
// with their suckers, the axis of the mantle, the marks on the skin and the line of the dark layer
const GLSL_SHAPE = /* glsl */`
const vec3 EYE_C = ${g3(EYE.p)}; const vec3 EYE_W = ${g3(EYE.w)}; const float EYE_R = ${gf(SHAPE.eye.a)};
const vec3 HEAD_C = ${g3([SHAPE.head.c[0], SHAPE.head.c[1], 0])};
const vec3 LIP_C = ${g3(LIP)};
const vec3 MANTLE_C = ${g3([SHAPE.mantle.c[0], SHAPE.mantle.c[1], 0])}; const vec3 MANTLE_AX = ${g3([MANTLE_D[0], MANTLE_D[1], 0])};
const vec4 ARM[4] = vec4[4](${ARMS.map(A => `vec4(${[A.U[0], A.U[1], A.out, 0].map(gf).join(', ')})`).join(', ')});   // the way it points (x, z), its reach
const vec4 ARM_Y = vec4(${[SHAPE.arm.root, SHAPE.arm.rootY, SHAPE.arm.midY, SHAPE.arm.tipY].map(gf).join(', ')});
const int N_MARK = ${MARKS.length};
const vec4 MARK[N_MARK] = vec4[N_MARK](${MARKS.map(m => `vec4(${m.map(gf).join(', ')})`).join(', ')});
// the depth range of the key light's orthographic shadow map (far − near)
const float LIGHT_DEPTH = 15.9;
// the height of the line between the clear jelly and the dark layer under it
float darkY(float x) { return 0.125 + 0.014 * sin(9.0 * x + 0.6) + 0.007 * sin(21.0 * x + 2.1); }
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
// what each octopus is wearing: its colour is on its way from coat A to coat B, and the change has run uWave.w outward
// from the rest-space point uWave.xyz
uniform vec4 uCoatA[3]; uniform vec4 uCoatB[3];   // the clear jelly's colour in transmission; w = how strongly it absorbs
uniform vec3 uDeepA[3]; uniform vec3 uDeepB[3];   // its scattering albedo
uniform vec3 uDarkA[3]; uniform vec3 uDarkB[3];   // the dark layer: the sole and the undersides of the arms
uniform vec4 uWave[3];
uniform vec4 uShow[3];    // x how far the flare's wave has run from between the eyes; y, z how hidden coats A and B are; w how far through the change is
uniform vec3 uUp[3];      // which way is up, in each octopus's own rest frame
uniform vec3 uCream;      // suckers and pale marks
uniform vec4 uPale;       // the colour a flaring octopus blanches to; w = how far
uniform vec3 uSkin;       // the line of the mouth
uniform vec4 uRing;       // the rings: rgb, w how strongly they show with the lights on
uniform vec3 uRingGlow;   // and what they give off in the dark
uniform vec4 uPat;        // which marks this colourway has: x blots, y rings, z bands, w freckles
uniform vec3 uIris;
uniform vec3 uCrab[5];    // the colours the crabs come in
uniform vec3 uSeed;       // the eyes and noses
uniform float uRough;
uniform vec4 uMisc;       // exposure, meshAlpha, floorY, how dark the room is (0 lights on … 1 lights out)
uniform vec3 uBg;
uniform vec3 uShadowTint;
uniform vec4 uGlowP[3];   // the crabs' glow, one light per octopus: xyz the middle of its stomach, w how bright
uniform vec3 uGlowC[3];    // and its colour: that of the crabs in it
uniform float uInstDepth[3];   // how far each octopus's middle is from the camera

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

// the nearest of a jittered lattice of points: x the distance to it (in cells), y a number of its own. The chromatophores.
vec2 cells(vec3 p) {
  vec3 b = floor(p - 0.5); vec2 best = vec2(9.0, 0.0);
  for (int k = 0; k < 8; k++) {
    vec3 c = b + vec3(float(k & 1), float((k >> 1) & 1), float((k >> 2) & 1));
    float h = hash3(c + 17.3);
    vec3 o = c + 0.5 + 0.55 * (vec3(h, fract(h * 57.31), fract(h * 113.7)) - 0.5) - p;
    float d = dot(o, o);
    if (d < best.x) best = vec2(d, h);
  }
  return vec2(sqrt(best.x), best.y);
}
// how far a change that has run r from the point o has come at Q: 0 not here yet … 1 done
float swept(vec3 Q, vec3 o, float r) { return clamp((r - length(Q - o)) / 0.26, 0.0, 1.0); }
vec4 coatMean(int i) { return mix(uCoatA[i], uCoatB[i], uShow[i].w); }

float linearDepth(vec3 p) { return dot(p - uCamPos.xyz, uCamFwd); }
// the crabs' light reaching a surface at P facing N
vec3 glowLight(vec3 P, vec3 N, float k) {
  // the light crosses the clear jelly on its way out, and arrives the colour of the octopus
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    vec3 d = uGlowP[i].xyz - P; float l = length(d);
    vec4 cf = coatMean(i); vec3 sJ = -log(clamp(cf.rgb, vec3(0.002), vec3(0.999))) * cf.w;
    acc += uGlowC[i] * uGlowP[i].w * clamp((dot(N, d / max(l, 1e-4)) + 0.4) / 1.4, 0.0, 1.0) / (1.0 + l * l * k) * exp(-sJ * min(l, 0.35) * 0.7);
  }
  return acc;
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
// (capped near an octopus's own thickness: for a point on the floor under a lifted octopus, most of it is air)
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
// and which octopus the vertex belongs to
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

// ── the studio sweep: soft key shadow tinted by the jelly it crossed, contact occlusion, the crabs' glow ──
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
    // translucent jelly casts a tinted shadow: pale under the arm tips, deep under the body; contact occlusion stays neutral
    // (each octopus throws a shadow of its own colour: whichever is nearest)
    vec4 cs = vec4(0.0); float cw = 0.0;
    for (int i = 0; i < 3; i++) { float d = length(P.xz - uGlowP[i].xz) + 0.05, w = 1.0 / (d * d * d * d); cs += coatMean(i) * w; cw += w; }
    cs /= cw;
    vec3 jT = clamp(cs.rgb, vec3(0.002), vec3(0.999));
    vec3 trans = jellyLight(P, -log(jT) * cs.w, 0.75);
    vec3 shadowCol = mix(vec3(1.0), max(trans, uShadowTint * 0.52) * 0.92, (1.0 - sh) * (1.0 - 0.6 * uMisc.w));
    vec3 fl = uBg * (0.9 + 0.1 * clamp(1.0 - length(P.xz - vec2(0.0, 0.8)) * 0.12, 0.0, 1.0));
    fl *= shadowCol;
    fl *= 1.0 - ao * 0.55;
    // the crabs' light, coming out through the red of each octopus
    for (int i = 0; i < 3; i++) {
      float gd = length(P - uGlowP[i].xyz);
      vec4 cg = coatMean(i);
      fl += uGlowC[i] * uGlowP[i].w * 0.1 / (1.0 + gd * gd * 3.5) * exp(log(clamp(cg.rgb, vec3(0.002), vec3(0.999))) * cg.w * 0.3) * (1.0 - ao * 0.5);
    }
    // and in the dark a little of the rings' own
    for (int i = 0; i < 3; i++) {
      float gd = length(P - uGlowP[i].xyz), hid = mix(uShow[i].y, uShow[i].z, uShow[i].w);
      fl += uRingGlow * uMisc.w * (1.0 - hid) * 0.03 * (0.6 + 0.4 * sin(uCamPos.w * 2.6 + float(i) * 2.1 - gd * 3.0)) / (1.0 + gd * gd * 4.0);
    }
    float fade = smoothstep(7.0, 22.0, t);
    col = mix(fl, col, fade);
  }
  gl_FragColor = vec4(col, dep);
}
`;

// ── inside / beside the jelly: crabs, eyes and noses, the dark layer, bubbles ──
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
  int m = int(vMat + 0.5);
  float changed = m == 3 || m == 4 ? swept(vRest, uWave[ii].xyz, uWave[ii].w) : uShow[ii].w;
  vec4 flesh = mix(uCoatA[ii], uCoatB[ii], changed);
  vec3 sigJ = -log(clamp(flesh.rgb, vec3(0.002), vec3(0.999))) * flesh.w;
  // a crab's colour comes packed with its radius
  vec3 crab = uCrab[int(clamp(floor(vCtr.w), 0.0, 4.0))];
  float t = uCamPos.w;
  vec3 col;
  if (m == 1) {
    // ── a loose crab: clear jelly in its own colour, bright where the light comes through it ──
    float sh = keyShadow(vWp, 0.0015);
    float r = max(fract(vCtr.w), 1e-3) * 0.7;
    float chord = 2.0 * r * NdV;
    vec3 sigB = -log(clamp(crab, vec3(0.002), vec3(0.999))) * 3.0;
    vec3 T = exp(-sigB * chord * 2.6);
    vec3 behind = uBg * 0.84;
    float wrap = clamp((NdL + 0.5) / 1.5, 0.0, 1.0);
    vec3 amb = uBg * mix(0.35, 0.8, N.y * 0.5 + 0.5);
    float focus = pow(clamp(-NdL * 0.5 + 0.5, 0.0, 1.0), 5.0) * key * 0.8 * sh;
    float thru = pow(clamp(dot(V, -L), 0.0, 1.0), 2.0) * 0.5 * key;
    vec3 base = behind * T + crab * (amb * 0.55 + keyC * 0.32 * wrap * mix(0.4, 1.0, sh)) * (1.0 - T)
              + crab * (focus + thru) * mix(vec3(1.0), clamp(crab, vec3(0.0), vec3(1.0)), 0.5);
    float F = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.05, uBg);
    // in the dark a crab on the table still glows a little of its own accord
    col = base * (1.0 - F) + env * F + keyC * ggx(N, V, L, 0.05) * sh + crab * uMisc.w * (0.12 + 0.3 * pow(NdV, 0.6));
  } else if (m == 2) {
    // ── an eye: a golden bead with a barred pupil. An octopus keeps its pupils level however it is turned, so the bar
    //    lies across whichever way is up just now; it opens wide in the dark and when the octopus flares ──
    float sh = keyShadow(vWp, 0.0015);
    vec3 W = vec3(EYE_W.x, EYE_W.y, EYE_W.z * sign(vRest.z));
    vec3 across = normalize(cross(uUp[ii] + W * 0.001, W)), upw = cross(W, across);
    vec3 e = (vRest - vCtr.xyz) / EYE_R;
    vec2 pe = vec2(dot(e, across), dot(e, upw));
    float wide = max(clamp(uShow[ii].x * 2.0, 0.0, 1.0), uMisc.w);
    vec2 half_ = mix(vec2(0.36, 0.05), vec2(0.24, 0.2), wide); float round_ = mix(0.27, 0.42, wide);
    float pd = length(max(abs(pe) - half_, 0.0)) - round_;
    float front = smoothstep(0.0, 0.2, dot(e, W));
    float er = length(pe);
    vec3 iris = uIris * (0.75 + 0.5 * vnoise(vec3(atan(pe.y, pe.x) * 5.0, er * 3.0, 1.0))) * mix(1.15, 0.5, smoothstep(0.62, 0.98, er));
    vec3 base = mix(iris, uSeed, front * (1.0 - smoothstep(-0.03, 0.05, pd)));
    base = mix(uSeed * 2.0, base, smoothstep(0.02, 0.16, dot(e, W)));
    float wrap = clamp((NdL + 0.5) / 1.5, 0.0, 1.0);
    vec3 amb = uBg * mix(0.5, 0.85, N.y * 0.5 + 0.5);
    float F = 0.045 + 0.955 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.06, uBg);
    // two catchlights that are always there, a large one high on the bead and a small one opposite
    vec3 cr = normalize(cross(vec3(0.0, 1.0, 0.0), V)), cu = cross(V, cr);
    vec2 cn = vec2(dot(N, cr), dot(N, cu));
    float win = 1.0 - smoothstep(0.13, 0.17, length(cn - vec2(-0.26, 0.36))) + 0.7 * (1.0 - smoothstep(0.05, 0.085, length(cn - vec2(0.26, -0.24))));
    col = base * (amb + keyC * 0.4 * wrap * mix(0.5, 1.0, sh)) + env * F * 0.9 + keyC * ggx(N, V, L, 0.06) * sh + win * mix(1.1, 0.4, uMisc.w);
  } else if (m == 3) {
    // ── the dark layer: lit by light that has crossed the clear jelly above it, and by the crabs ──
    vec3 Q = vRest;
    vec3 T = jellyLight(vWp, sigJ, 1.2);
    float onLine = 1.0 - smoothstep(0.004, 0.03, darkY(Q.x) - Q.y);
    vec3 ambT = mix(vec3(1.0), exp(-sigJ * 0.22), onLine);
    float wrap = clamp((NdL + 0.7) / 1.7, 0.0, 1.0);
    vec3 amb = uBg * mix(0.42, 0.88, N.y * 0.5 + 0.5) * ambT;
    float cloud = fbm(Q * 7.0 + vec3(3.0));
    vec3 base = mix(uDarkA[ii], uDarkB[ii], changed) * (0.9 + 0.2 * cloud);
    col = base * (amb + keyC * 0.6 * wrap * T) + base * T * key * 0.06 + base * glowLight(vWp, N, 9.0) * 1.6;
    // a hiding octopus: this layer goes the colour of the table, whatever the light
    float hid = mix(uShow[ii].y, uShow[ii].z, changed);
    col = mix(col, uBg * (0.72 + 0.1 * N.y + 0.04 * cloud) + glowLight(vWp, N, 9.0) * 0.4, hid);
  } else if (m == 4) {
    // ── a bubble: a pocket of air, bright round its rim and clear in the middle ──
    vec3 T = jellyLight(vWp, sigJ, 1.2);
    float rim = pow(1.0 - NdV, 2.0);
    vec3 env = studioEnv(reflect(-V, N), 0.08, uBg);
    vec3 clear = uBg * 0.95 * mix(vec3(1.0), T, 0.4);
    col = mix(clear, env * 0.7 + vec3(0.05), rim * 0.7) + keyC * ggx(N, V, L, 0.06) * T * 0.5 + glowLight(vWp, N, 10.0) * rim * 0.4;
  } else if (m == 5) {
    // ── a crab's eye: a black bead ──
    float F = 0.045 + 0.955 * pow(1.0 - NdV, 5.0);
    col = uSeed * uBg + studioEnv(reflect(-V, N), 0.1, uBg) * F + keyC * ggx(N, V, L, 0.1);
  } else {
    // ── a crab inside: paler, lit through the jelly round it, glowing when the lights are out ──
    vec3 T = jellyLight(vWp, sigJ, 1.2);
    float wrap = clamp((NdL + 0.6) / 1.6, 0.0, 1.0);
    vec3 amb = uBg * mix(0.4, 0.85, N.y * 0.5 + 0.5);
    float F = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
    vec3 env = studioEnv(reflect(-V, N), 0.1, uBg);
    float core = pow(NdV, 0.6);
    vec3 crabIn = mix(crab, vec3(1.0), 0.35);
    vec3 base = mix(crabIn * 0.6, crabIn, core);
    vec3 em = mix(crab, vec3(1.0), 0.18) * (0.1 + 1.7 * uMisc.w) * (0.4 + 0.8 * core);
    col = base * (amb * 0.9 + keyC * 0.5 * wrap * T) + em + keyC * ggx(N, V, L, 0.1) * T * 0.5 + env * F * 0.35;
  }
  gl_FragColor = vec4(col, linearDepth(vWp));
}
`;

// ── back faces → linear depth, for view-ray thickness: each octopus's into its own channel, farthest wins (MAX blend).
//    Depths are kept relative to that octopus's middle, so they keep their precision in a half-float target. ──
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

  // ── the skin, all from rest-space coordinates (so it rides the wobble) ──
  vec3 Q = vRest;
  float az = abs(Q.z);
  vec3 q = vec3(Q.x, Q.y, az);
  int ii = int(vInst + 0.5);
  float now = uCamPos.w;
  float fw = length(fwidth(Q));
  float aa = 1.0 - smoothstep(0.012, 0.03, fw);
  // chromatophores: a change of colour arrives as dots that grow until they meet
  vec2 cell = cells(Q * 27.0);
  float fine = 1.0 - smoothstep(0.006, 0.016, fw);
  float jit = (cell.y - 0.5) * 0.12 * fine;
  float u1 = swept(Q, uWave[ii].xyz, uWave[ii].w + jit), u2 = swept(q, HEAD_C + vec3(0.12, 0.06, 0.0), uShow[ii].x + jit);
  float changed = mix(u1, step(0.001, u1) * (1.0 - smoothstep(u1 * 1.1 - 0.09, u1 * 1.1 + 0.03, cell.x)), fine);
  float flare = mix(u2, step(0.001, u2) * (1.0 - smoothstep(u2 * 1.1 - 0.09, u2 * 1.1 + 0.03, cell.x)), fine);
  float hidden = mix(uShow[ii].y, uShow[ii].z, changed), shown = 1.0 - hidden;
  vec4 flesh = mix(uCoatA[ii], uCoatB[ii], changed);
  vec3 fleshDeep = mix(uDeepA[ii], uDeepB[ii], changed);
  // the arm this pixel is on, how far out along it (rho) and how far to its side
  float rho = length(q.xz), lat = 9.0, reach = 1.0;
  for (int k = 0; k < 4; k++) { float l = ARM[k].x * q.z - ARM[k].y * q.x; if (abs(l) < abs(lat) && dot(ARM[k].xy, q.xz) > 0.0) { lat = l; reach = ARM[k].z; } }
  float mid = reach - 0.2;
  float axisY = rho < mid ? mix(ARM_Y.y, ARM_Y.z, clamp((rho - ARM_Y.x) / (mid - ARM_Y.x), 0.0, 1.0)) : mix(ARM_Y.z, ARM_Y.w, (rho - mid) / 0.2);
  float onArm = smoothstep(0.24, 0.34, rho) * (1.0 - smoothstep(0.24, 0.3, q.y));
  // two rows of suckers under each arm
  float under = onArm * (1.0 - smoothstep(-0.035, -0.01, q.y - axisY));
  float ss = rho / 0.066, sr = 0.029 * (1.0 - 0.45 * smoothstep(0.3, reach, rho));
  float sd = length(vec2((fract(ss) - 0.5) * 0.066, abs(lat) - sr * 1.25));
  float sucker = under * (1.0 - smoothstep(sr - 0.004, sr + 0.004, sd)) * step(rho, reach + 0.05);
  float cup = under * (1.0 - smoothstep(sr * 0.35, sr * 0.6, sd));
  // the marks: the nearest of the discs scattered over the skin
  float md = 9.0, mr = 0.05, mid_ = 0.0;
  for (int k = 0; k < N_MARK; k++) { float d = length(q - MARK[k].xyz) - MARK[k].w; if (d < md) { md = d; mr = MARK[k].w; mid_ = float(k); } }
  md += (vnoise(Q * 24.0) - 0.5) * 0.014;
  float blot = 1.0 - smoothstep(-0.006, 0.006, md + 0.012);
  float ringW = 0.0085 + 0.045 * (mr - 0.03);
  float ring = 1.0 - smoothstep(ringW * 0.55, ringW, abs(md + 0.012));
  float halo = 1.0 - smoothstep(0.004, 0.032, abs(md + 0.012));
  // bands: across the arms by how far out they are, round the mantle by how far along it
  float mt = dot(q - MANTLE_C, MANTLE_AX);
  float isMantle = smoothstep(-0.2, -0.12, mt) * smoothstep(0.3, 0.36, q.y);
  float wob = (vnoise(Q * 11.0) - 0.5) * 0.9;
  float run = flare * now * 7.0;                                         // flaring, the bands run outward
  float band = max(onArm * smoothstep(0.1, 0.4, sin(rho * 44.0 - run + wob)), isMantle * smoothstep(0.15, 0.42, sin(mt * 27.0 - run + 0.6 + wob * 1.3)));
  band *= 1.0 - under;
  float freck = (1.0 - smoothstep(0.17, 0.27, cell.x)) * step(0.45, cell.y) * fine * (1.0 - under);
  // the face: a dark patch round each eye that runs back in a bar, a smile, a blush on each cheek
  vec3 ev = q - EYE_C;
  float patch_ = 1.0 - smoothstep(EYE_R * mix(1.1, 1.02, flare), EYE_R * mix(1.5, 2.1, flare), length(ev));
  float bar = (1.0 - smoothstep(0.02, 0.055, abs(ev.y + 0.02 + ev.x * 0.15))) * (1.0 - smoothstep(0.0, 0.06, ev.x + 0.06)) * smoothstep(-0.34, -0.12, ev.x) * step(0.05, q.z);
  float onFace = smoothstep(HEAD_C.x + 0.06, HEAD_C.x + 0.12, Q.x);
  float my = LIP_C.y;
  float smile = (1.0 - smoothstep(0.004, 0.0095, abs(length(vec2(az, Q.y - my - 0.022)) - 0.043))) * (1.0 - smoothstep(-0.004, 0.004, Q.y - my - 0.008)) * onFace;
  float blush = (1.0 - smoothstep(0.35, 1.05, length((q - vec3(LIP_C.x - 0.05, my + 0.01, 0.125)) / vec3(0.12, 0.034, 0.045)))) * onFace;
  float graze = smoothstep(0.05, 0.4, abs(dot(N, V)));
  // a hiding octopus raises its skin in small bumps, as the real one does
  float bumpH = (-0.0045 * smile + (vnoise(Q * 46.0) - 0.5) * 0.0009 + 0.003 * sucker + hidden * 0.0035 * (1.0 - smoothstep(0.05, 0.65, cell.x)) * (1.0 - smoothstep(0.004, 0.009, fw))) * aa * graze;
  vec3 smoothN = N;
  N = bumpNormal(N, P, bumpH);
  float NdV = max(dot(N, V), 1e-3);

  // ── thickness along the view ray: to the back faces, or to whatever sits inside (the dark layer, a bubble, a crab) ──
  vec2 uv = gl_FragCoord.xy * uScreen.zw;
  ivec2 pix = ivec2(gl_FragCoord.xy);
  float fz = linearDepth(P);
  // (this octopus's own back faces: another octopus behind it must not thicken it)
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
  vec3 jellyT = clamp(flesh.rgb, vec3(0.002), vec3(0.999));
  vec3 sigma = -log(jellyT) * flesh.w * dens;
  float scatK = 1.1;
  float rough = uRough;

  // ── refraction: bend the view ray into the jelly, find what it meets ──
  float ior = 1.4;
  vec3 Rr = refract(-V, normalize(mix(N, smoothN, hidden)), 1.0 / ior);
  vec3 exitP = P + Rr * min(thick, 0.9) * 0.5;
  // (close to an eye the view goes straight through, or the mound would show a second eye beside the first)
  vec2 ruv = mix(uv, toUV(exitP), 0.85 * smoothstep(EYE_R * 1.2, EYE_R * 2.8, length(q - EYE_C)));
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
  vec3 inner = fleshDeep * (amb + vec3(1.0, 0.97, 0.92) * key * 0.45 * wrap);
  // the crabs' light, caught in the jelly round them
  vec3 sq = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float gd = length(P - uGlowP[i].xyz);
    sq += uGlowC[i] * uGlowP[i].w * exp(-gd * 3.4) * (1.0 - exp(-pathL * 1.6)) * exp(-sigma * min(gd, 0.35) * 0.7) * 1.3;
  }

  // thin parts (the tips of the arms) glow when the key light is behind them
  float back = pow(clamp(dot(V, -L), 0.0, 1.0), 3.0) * 1.4 + 0.25;
  vec3 thinK = exp(-sigma * (pathL * 0.6 + 0.04));
  vec3 glow = jellyT * thinK * back * key * 0.38 * clamp(1.0 - NdL * 0.6, 0.0, 1.0);

  vec3 body = transmitted * (1.0 - scat) + inner * scat + glow + sq;
  // hiding: what little is left takes the light the way the table does
  body = mix(body, uBg * (0.8 + 0.1 * N.y) + (transmitted - uBg * 0.85) * 0.5, hidden * 0.7);
  // the markings
  vec3 keyC = vec3(1.0, 0.97, 0.92) * key;
  vec3 milk = amb * 1.15 + keyC * 0.5 * wrap + glowLight(P, N, 9.0) * 0.5;
  // chromatophores at rest: a faint grain of darker dots that swells and shrinks in slow clouds
  float cloud = vnoise(Q * 4.0 + vec3(0.0, now * 0.35, now * 0.2));
  float grainDot = (1.0 - smoothstep(0.16 + 0.24 * cloud, 0.24 + 0.24 * cloud, cell.x)) * fine * shown;
  body *= mix(vec3(1.0), mix(jellyT, vec3(1.0), 0.35), grainDot * 0.42);
  // the leading edge of a change is darker: every chromatophore opens before it settles
  float edge1 = step(0.001, u1) * step(u1, 0.999) * sin(PI * u1), edge2 = step(0.001, u2) * step(u2, 0.999) * sin(PI * u2);
  // flaring: the body blanches, the eyes stand in dark patches, and dark clouds run out over the skin
  body = mix(body, uPale.rgb * milk + body * 0.15, flare * uPale.w * shown * (1.0 - 0.85 * under));
  float pass = flare * pow(0.5 + 0.5 * sin(length(q - HEAD_C) * 13.0 - now * 11.0), 5.0);
  vec3 darkInk = fleshDeep * 0.22 * milk;
  body = mix(body, darkInk, (max(edge1, edge2) * 0.4 + pass * 0.4 * (1.0 - uPat.z)) * shown);
  float show_ = shown * (1.0 - under);
  body = mix(body, uCream * milk + body * 0.1, max(blot * uPat.x, freck * uPat.w) * 0.85 * show_ * (1.0 - flare * 0.7));
  body = mix(body, uCream * milk + body * 0.1, band * uPat.z * 0.9 * shown);
  float ringOn = max(uPat.y, 0.0) * show_;
  body = mix(body, darkInk, halo * ringOn * 0.55);
  body = mix(body, uRing.rgb * milk * (1.0 + 0.7 * flare), ring * ringOn * uRing.w);
  body = mix(body, darkInk, clamp(patch_ * mix(0.72, 0.95, flare) + bar * mix(0.25, 0.85, flare), 0.0, 1.0) * shown);
  body = mix(body, uCream * milk * mix(vec3(1.0), jellyT, 0.25) + body * 0.1, sucker * 0.9 * mix(0.35, 1.0, shown));
  body *= 1.0 - 0.45 * cup;
  body = mix(body, body * vec3(1.0, 0.55, 0.5) + vec3(0.12, 0.015, 0.02) * milk, blush * 0.55 * shown);
  body = mix(body, uSkin, smile * 0.9);
  // the rings are always there; in the dark they light up, and the light runs over the skin
  float beat = pow(0.5 + 0.5 * sin(now * 2.6 - length(q - HEAD_C) * 7.0 + float(ii) * 2.1), 3.0);
  float night = uMisc.w * uMisc.w * shown * (1.0 - under);
  body += uRingGlow * night * (ring * (0.5 + 1.9 * beat) + (halo * 0.22 + 0.05) * beat) * (1.0 + flare);

  // ── surface: Fresnel reflection of the studio + key highlight ──
  vec3 R = reflect(-V, N);
  float F0 = 0.04;
  float F = F0 + (1.0 - F0) * pow(1.0 - NdV, 5.0);
  vec3 env = studioEnv(R, rough, uBg);
  vec3 spec = ggx(N, V, L, rough) * key * vec3(1.0, 0.97, 0.93);
  float gloss = 0.8 * (1.0 - smile * 0.4) * (1.0 - 0.6 * hidden);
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
