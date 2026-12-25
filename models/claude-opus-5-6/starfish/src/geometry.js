// ===== geometry.js =====
// ─────────────────────────────────────────────────────────────
//  Geometry: a starfish cast in jelly, lying flat on its feet.
//  A signed distance field gives the body: a domed disc with the
//  face on its front slope, and five fat arms, 72° apart, joined
//  with smooth unions and cut flat by the floor. One arm points
//  straight back and two reach forward either side of the face,
//  so that stood on those two it is the right way up. Inside: a
//  second, darker star along the floor of the first, a few
//  bubbles, and room for one pearl in every arm.
//  A snapped hex lattice (5 tets per cell) for the simulation,
//  surface-nets render surfaces for the clear jelly and the dark
//  star, and the barycentric embedding that ties every vertex
//  to a tetrahedron. One starfish is built; the table holds copies.
// ─────────────────────────────────────────────────────────────

// rest frame: the face looks toward +x, the odd arm lies along −x, the soles on the floor (y = 0), z across
// (the starfish is mirrored in z)
const SHAPE = {
  disc: { c: [0.0, 0.1], r: [0.335, 0.295, 0.335] },
  arm: { s0: 0.1, y0: 0.095, r0: 0.172, s1: 0.625, y1: 0.082, r1: 0.094 },   // from the middle of the disc out to the tip
  root: 0.25,                        // how far out an arm begins to bend, to stretch, and to come off
  reach: 0.719,                      // the middle to the end of an arm
  inset: 0.034,                      // the dark star is drawn in by this much
  eye: { el: 0.95, az: 0.6, a: 0.06, b: 0.05, c: 0.032 },
  smile: 0.64,                       // the smile's height up the front of the dome (radians)
  spot: { y: 0.08, r: 0.025 },       // the eyespot at the end of each arm
  mouth: [0, 0.015, 0],              // where a pearl goes in: underneath, in the middle
  tummy: [0, 0.17, 0],               // the middle of the stomach
};

// seeded PRNG so the specimen is identical on each load
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smax = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const clamp01 = v => Math.min(1, Math.max(0, v));
const sstep = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const vnorm3 = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

function sdEllipsoid(px, py, pz, a, b, c) {
  const k0 = Math.hypot(px / a, py / b, pz / c);
  if (k0 < 1) return (k0 - 1) * Math.min(a, b, c);
  const k1 = Math.hypot(px / (a * a), py / (b * b), pz / (c * c));
  return k0 * (k0 - 1) / k1;
}
// iq's round cone: a sphere of radius r1 at A joined to one of radius r2 at B
function sdRoundCone(px, py, pz, A, B, r1, r2) {
  const bx = B[0] - A[0], by = B[1] - A[1], bz = B[2] - A[2];
  const l2 = bx * bx + by * by + bz * bz, rr = r1 - r2, a2 = l2 - rr * rr, il2 = 1 / l2;
  const ax = px - A[0], ay = py - A[1], az = pz - A[2];
  const y = ax * bx + ay * by + az * bz, z = y - l2;
  const cx = ax * l2 - bx * y, cy = ay * l2 - by * y, cz = az * l2 - bz * y;
  const x2 = cx * cx + cy * cy + cz * cz, y2 = y * y * l2, z2 = z * z * l2;
  const k = Math.sign(rr) * rr * rr * x2;
  if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
  if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
  return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
}

// ── the arms ──
// numbered round the disc from the front one on the +z side: 0 and 1 are front and side on that side, 2 points
// straight back, 3 and 4 are side and front on the other
const ARMS = 5;
const ARM_DIR = Array.from({ length: ARMS }, (_, k) => { const a = (36 + 72 * k) * Math.PI / 180; return [Math.cos(a), Math.sin(a)]; });
const armOf = (x, z) => { let a = Math.atan2(z, x); if (a < 0) a += 2 * Math.PI; return Math.min(ARMS - 1, Math.floor(a / (2 * Math.PI / ARMS))); };
// one arm in its own frame: s out along it, t across it
const armSD1 = (() => { const A = SHAPE.arm, a = [A.s0, A.y0, 0], b = [A.s1, A.y1, 0]; return (s, y, t) => sdRoundCone(s, y, t, a, b, A.r0, A.r1); })();
function discSD(x, y, z) { const D = SHAPE.disc; return sdEllipsoid(x - D.c[0], y - D.c[1], z, D.r[0], D.r[1], D.r[2]); }
function armsSD(x, y, z) {
  // (the nearest arm and its two neighbours, so that the webs between them are smooth)
  z = Math.abs(z);
  let d = 9;
  for (let k = 0; k < 3; k++) { const D = ARM_DIR[k]; d = d === 9 ? armSD1(x * D[0] + z * D[1], y, z * D[0] - x * D[1]) : smin(d, armSD1(x * D[0] + z * D[1], y, z * D[0] - x * D[1]), 0.06); }
  { const D = ARM_DIR[4]; d = smin(d, armSD1(x * D[0] + z * D[1], y, z * D[0] - x * D[1]), 0.06); }
  return d;
}
function animalSD(x, y, z) {
  const d = smin(armsSD(x, y, z), discSD(x, y, Math.abs(z)), 0.1);
  return Math.max(d, -y);
}
// the top of the dark star that lies along the floor of the clear one: a little higher under the disc
const darkY = r => 0.062 + 0.03 * (1 - sstep(0.12, 0.34, r)) - 0.012 * sstep(0.45, 0.62, r);
function coreSD(x, y, z) { return smax(animalSD(x, y, z) + SHAPE.inset, y - darkY(Math.hypot(x, z)), 0.03); }
// which part a rest-space point belongs to: 4 the end of an arm, 3 an arm, 2 the skin, 1 the clear jelly, 0 the dark star
function partOf(x, y, z) {
  const D = ARM_DIR[armOf(x, z)], s = x * D[0] + z * D[1];
  if (s > 0.5) return 4;
  if (s > 0.27) return 3;
  if (-animalSD(x, y, z) < 0.06) return 2;
  return coreSD(x, y, z) < 0 ? 0 : 1;
}

// ── the shapes a starfish can be pulled into ──
// Everything it does with itself is one map from its rest shape: each arm bends up off the table or down into it (curl), or sideways
// in its own plane (swirl), as an arc of a circle, and can be any length from a stub to a little over full; and the
// disc can hump up off the table (over something to eat).
//   E: { curl: [5], swirl: [5], len: [5], hump }
// a: 0 as it lies … 1 stood up as a star, its arms a little longer; wave: −1 … 1, the side arms waving up and down
const POSE = { longer: 0.07, wave: 0.42, y0: 0.085, hump: 0.13 };
const REST_E = { curl: [0, 0, 0, 0, 0], swirl: [0, 0, 0, 0, 0], len: [1, 1, 1, 1, 1], hump: 0 };
function posePoint(x, y, z, a, wave, out, E = REST_E) {
  const k = armOf(x, z), D = ARM_DIR[k], s = x * D[0] + z * D[1], r2 = x * x + z * z;
  let u = s - SHAPE.root;
  if (u > 0) {
    let t = z * D[0] - x * D[1], h = y - POSE.y0;
    const L = SHAPE.reach - SHAPE.root, g = E.len[k] * (1 + POSE.longer * a);
    // a short arm is a thin one, but a stub stays as broad as the wound it closes
    if (E.len[k] < 0.999) { const f = 1 - (1 - E.len[k]) * 0.62 * sstep(0, 0.5, u / L); t *= f; h = (h + POSE.y0) * f - POSE.y0; }
    u *= g;
    const q = u / L;
    // sideways
    const cs = E.swirl[k] + a * wave * POSE.wave * (k === 1 ? -1 : k === 3 ? 1 : 0);
    if (Math.abs(cs) > 1e-4) {
      const w = cs / L, th = w * u, S = Math.sin(th), C = Math.cos(th);
      // (the bend comes in over the first of its length, so the web between two arms is not creased)
      u = S / w - t * S; t = (1 - C) / w + t * C;
    }
    const cc = E.curl[k];
    if (Math.abs(cc) > 1e-4) {
      const w = cc / L, th = w * u, S = Math.sin(th), C = Math.cos(th);
      u = S / w - h * S; h = (1 - C) / w + h * C;
    }
    const s1 = SHAPE.root + u;
    out[0] = s1 * D[0] - t * D[1]; out[1] = h + POSE.y0; out[2] = s1 * D[1] + t * D[0];
  } else { out[0] = x; out[1] = y; out[2] = z; }
  if (E.hump > 1e-4) { const w = Math.max(0, 1 - r2 / 0.2); out[1] += E.hump * POSE.hump * w * w * (3 - 2 * w); }
  return out;
}

function sdGrad(sd, x, y, z, e = 1e-3) {
  const gx = sd(x + e, y, z) - sd(x - e, y, z), gy = sd(x, y + e, z) - sd(x, y - e, z), gz = sd(x, y, z + e) - sd(x, y, z - e);
  const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
  return [gx / l, gy / l, gz / l, l / (2 * e)];
}
// Newton steps onto the zero set
function project(sd, p, iters = 4) {
  for (let it = 0; it < iters; it++) {
    const d = sd(p[0], p[1], p[2]);
    if (Math.abs(d) < 1e-5) break;
    const g = sdGrad(sd, p[0], p[1], p[2]);
    const s = d / Math.max(0.3, g[3]);
    p[0] -= g[0] * s; p[1] -= g[1] * s; p[2] -= g[2] * s;
  }
  return p;
}

// ── surface nets: one vertex per sign-changing cell, projected onto the surface ──
function surfaceNets(sd, box, s) {
  const x0 = box[0] - s, y0 = box[1] - s, z0 = box[2] - s;
  const nx = Math.ceil((box[3] - box[0]) / s) + 3, ny = Math.ceil((box[4] - box[1]) / s) + 3, nz = Math.ceil((box[5] - box[2]) / s) + 3;
  const nxy = nx * ny;
  const val = new Float32Array(nxy * nz);
  for (let k = 0; k < nz; k++) { const z = z0 + k * s; for (let j = 0; j < ny; j++) { const y = y0 + j * s, o = nx * j + nxy * k; for (let i = 0; i < nx; i++) val[o + i] = sd(x0 + i * s, y, z); } }
  const cellV = new Int32Array(nxy * nz).fill(-1);
  const pos = [], nrm = [];
  const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const off = [0, 1, nx, nx + 1, nxy, nxy + 1, nxy + nx, nxy + nx + 1];
  const cv = new Float64Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const base = i + nx * j + nxy * k;
    let neg = 0;
    for (let c = 0; c < 8; c++) { cv[c] = val[base + off[c]]; if (cv[c] < 0) neg++; }
    if (neg === 0 || neg === 8) continue;
    let ax = 0, ay = 0, az = 0, n = 0;
    for (const [a, b] of E) {
      if ((cv[a] < 0) === (cv[b] < 0)) continue;
      const t = cv[a] / (cv[a] - cv[b]);
      ax += (a & 1) + (((b & 1) - (a & 1)) * t); ay += ((a >> 1) & 1) + ((((b >> 1) & 1) - ((a >> 1) & 1)) * t); az += ((a >> 2) & 1) + ((((b >> 2) & 1) - ((a >> 2) & 1)) * t);
      n++;
    }
    const p = project(sd, [x0 + (i + ax / n) * s, y0 + (j + ay / n) * s, z0 + (k + az / n) * s], 3);
    const g = sdGrad(sd, p[0], p[1], p[2]);
    cellV[base] = pos.length / 3;
    pos.push(p[0], p[1], p[2]); nrm.push(g[0], g[1], g[2]);
  }
  const idx = [];
  const quad = (a, b, c, d) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const dAC = (pos[3 * a] - pos[3 * c]) ** 2 + (pos[3 * a + 1] - pos[3 * c + 1]) ** 2 + (pos[3 * a + 2] - pos[3 * c + 2]) ** 2;
    const dBD = (pos[3 * b] - pos[3 * d]) ** 2 + (pos[3 * b + 1] - pos[3 * d + 1]) ** 2 + (pos[3 * b + 2] - pos[3 * d + 2]) ** 2;
    if (dAC < dBD) idx.push(a, b, c, a, c, d); else idx.push(a, b, d, b, c, d);
  };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const base = i + nx * j + nxy * k, in0 = val[base] < 0;
    if (in0 !== (val[base + 1] < 0)) quad(cellV[base - nx - nxy], cellV[base - nxy], cellV[base], cellV[base - nx]);
    if (in0 !== (val[base + nx] < 0)) quad(cellV[base - 1 - nxy], cellV[base - 1], cellV[base], cellV[base - nxy]);
    if (in0 !== (val[base + nxy] < 0)) quad(cellV[base - 1 - nx], cellV[base - nx], cellV[base], cellV[base - 1]);
  }
  return { pos, nrm, idx };
}

// ── simulation lattice: hex cells, 5 tets each, boundary nodes snapped onto the surface ──
// a node layer lands exactly on the floor (y = 0), so the soles of the feet stay flat
function buildSimMesh(h = 0.118) {
  const sd = animalSD;
  const hh = [h, h * 0.85, h];
  const ext = [[-0.8, 0.7], [-0.78, 0.78]];
  const n = [Math.ceil((ext[0][1] - ext[0][0]) / hh[0]), Math.ceil(0.5 / hh[1]), Math.ceil((ext[1][1] - ext[1][0]) / hh[2])];
  const o = [(ext[0][0] + ext[0][1]) / 2 - n[0] * hh[0] / 2, 0, -n[2] * hh[2] / 2];
  const S = [n[0] + 1, n[1] + 1, n[2] + 1];
  const nodeAt = (i, j, k) => [o[0] + i * hh[0], o[1] + j * hh[1], o[2] + k * hh[2]];
  const hm = Math.min(...hh);
  const keep = new Uint8Array(n[0] * n[1] * n[2]);
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) {
    const x = o[0] + (i + 0.5) * hh[0], y = o[1] + (j + 0.5) * hh[1], z = o[2] + (k + 0.5) * hh[2];
    // generous, so the ends of the arms keep a connected run of cells
    if (sd(x, y, z) < 0.4 * hm) keep[i + n[0] * (j + n[1] * k)] = 1;
  }
  const kept = (i, j, k) => i >= 0 && j >= 0 && k >= 0 && i < n[0] && j < n[1] && k < n[2] && keep[i + n[0] * (j + n[1] * k)] === 1;
  const nodeId = new Int32Array(S[0] * S[1] * S[2]).fill(-1);
  const rest = [], boundary = [];
  const nid = (i, j, k) => {
    const key = i + S[0] * (j + S[1] * k);
    if (nodeId[key] >= 0) return nodeId[key];
    const p = nodeAt(i, j, k);
    nodeId[key] = rest.length / 3;
    rest.push(p[0], p[1], p[2]);
    let all = true;
    for (let a = 0; a < 8; a++) if (!kept(i - 1 + (a & 1), j - 1 + ((a >> 1) & 1), k - 1 + ((a >> 2) & 1))) { all = false; break; }
    boundary.push(all ? 0 : 1);
    return nodeId[key];
  };
  const tets = [];
  const T0 = [[0, 1, 3, 5], [0, 3, 2, 6], [0, 5, 4, 6], [3, 5, 6, 7], [0, 3, 5, 6]];
  const T1 = [[0, 1, 2, 4], [3, 1, 2, 7], [5, 1, 4, 7], [6, 2, 4, 7], [1, 2, 4, 7]];
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) {
    if (!kept(i, j, k)) continue;
    const cn = [];
    for (let a = 0; a < 8; a++) cn.push(nid(i + (a & 1), j + ((a >> 1) & 1), k + ((a >> 2) & 1)));
    for (const t of ((i + j + k) & 1 ? T1 : T0)) tets.push(cn[t[0]], cn[t[1]], cn[t[2]], cn[t[3]]);
  }
  const nN = rest.length / 3;
  const R = new Float64Array(rest);
  const volOf = (P, t) => tetVolume(P, tets[4 * t], tets[4 * t + 1], tets[4 * t + 2], tets[4 * t + 3]);
  for (let t = 0; t < tets.length / 4; t++) if (volOf(R, t) < 0) { const q = tets[4 * t + 2]; tets[4 * t + 2] = tets[4 * t + 3]; tets[4 * t + 3] = q; }
  const v0 = hh[0] * hh[1] * hh[2] / 6;
  // snap boundary nodes onto the surface (in or out), then back off wherever that would crush a tet
  const snapped = new Float64Array(nN * 3);
  for (let i = 0; i < nN; i++) {
    const p = [R[3 * i], R[3 * i + 1], R[3 * i + 2]];
    if (boundary[i] && p[1] > 1e-6 && sd(p[0], p[1], p[2]) > -0.95 * hm) project(sd, p, 6);
    if (boundary[i] && p[1] <= 1e-6) {                    // floor nodes slide along the floor only
      // (only where the starfish does lie on the floor: just outside it, such a node goes up onto its side instead)
      const q = [p[0], 0.002, p[2]];
      if (animalSD(q[0], q[1], q[2]) < 0.03) { project((x, y, z) => animalSD(x, 0.002, z), q, 6); p[0] = q[0]; p[2] = q[2]; p[1] = 0; }
      else { p[1] = 0.004; project(sd, p, 6); }
    }
    snapped.set(p, 3 * i);
  }
  const P = new Float64Array(snapped);
  const blend = new Float32Array(nN).fill(1);
  for (let pass = 0; pass < 6; pass++) {
    let bad = 0;
    for (let t = 0; t < tets.length / 4; t++) {
      if (volOf(P, t) > 0.12 * v0) continue;
      bad++;
      for (let q = 0; q < 4; q++) {
        const v = tets[4 * t + q];
        if (!boundary[v] || blend[v] <= 0) continue;
        blend[v] = Math.max(0, blend[v] - 0.34);
        for (let k = 0; k < 3; k++) P[3 * v + k] = R[3 * v + k] + (snapped[3 * v + k] - R[3 * v + k]) * blend[v];
      }
    }
    if (!bad) break;
  }
  const keepT = [];
  for (let t = 0; t < tets.length / 4; t++) if (volOf(P, t) > 0.03 * v0) keepT.push(tets[4 * t], tets[4 * t + 1], tets[4 * t + 2], tets[4 * t + 3]);
  // drop nodes no surviving tet uses
  const used = new Int32Array(nN).fill(-1); let nu = 0;
  for (const v of keepT) if (used[v] < 0) used[v] = nu++;
  const restOut = new Float32Array(nu * 3);
  for (let i = 0; i < nN; i++) if (used[i] >= 0) restOut.set([P[3 * i], P[3 * i + 1], P[3 * i + 2]], 3 * used[i]);
  const tetsOut = new Uint32Array(keepT.map(v => used[v]));
  const region = new Uint8Array(nu);
  for (let i = 0; i < nu; i++) region[i] = partOf(restOut[3 * i], restOut[3 * i + 1], restOut[3 * i + 2]);
  return { rest: restOut, tets: tetsOut, region, h: hh };
}

function tetVolume(p, a, b, c, d) {
  const ax = p[3 * a], ay = p[3 * a + 1], az = p[3 * a + 2];
  const b0 = p[3 * b] - ax, b1 = p[3 * b + 1] - ay, b2 = p[3 * b + 2] - az;
  const c0 = p[3 * c] - ax, c1 = p[3 * c + 1] - ay, c2 = p[3 * c + 2] - az;
  const d0 = p[3 * d] - ax, d1 = p[3 * d + 1] - ay, d2 = p[3 * d + 2] - az;
  return (b0 * (c1 * d2 - c2 * d1) - b1 * (c0 * d2 - c2 * d0) + b2 * (c0 * d1 - c1 * d0)) / 6;
}

// a point on the outer surface: out from p along the unit direction d
function surfaceAlong(p, d) {
  let lo = 0, hi = 0.9;
  for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (animalSD(p[0] + d[0] * m, p[1] + d[1] * m, p[2] + d[2] * m) < 0) lo = m; else hi = m; }
  return [p[0] + d[0] * lo, p[1] + d[1] * lo, p[2] + d[2] * lo];
}

// a place on the front of the dome: up by the angle el, round toward +z by az
const onFace = (el, az) => surfaceAlong([0, SHAPE.disc.c[1], 0], [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)]);
// an eye (z > 0 side; mirrored for the other): a dark bead set into the front of the dome. u points down the slope,
// v out to the side, w out of the surface
const EYE = (() => {
  const E = SHAPE.eye, s = onFace(E.el, E.az), g = sdGrad(animalSD, s[0], s[1], s[2]);
  const w = [g[0], g[1], g[2]];
  const u = vnorm3([1 - w[0] * w[0], -w[0] * w[1], -w[0] * w[2]]);
  const v = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
  const p = [s[0] - w[0] * E.c * 0.3, s[1] - w[1] * E.c * 0.3, s[2] - w[2] * E.c * 0.3];
  return { p, u, v, w, s };
})();
// the smile: its middle, and the way up the slope there
const SMILE = (() => {
  const s = onFace(SHAPE.smile, 0), g = sdGrad(animalSD, s[0], s[1], 0), w = vnorm3([g[0], g[1], 0]);
  return { s, w, up: [-w[1], w[0], 0] };
})();
// the eyespots: where the end of arm k comes to the surface
const SPOT = ARM_DIR.map(D => { const s = surfaceAlong([0, SHAPE.spot.y, 0], [D[0], 0, D[1]]); return s; });

// the stomach reaches out into the arms, as a real starfish's does: a pearl goes in underneath, up into the disc, and
// along into an arm, one to each (the path's points are embedded in the tetrahedra, so a pearl rides the jelly)
const SLOTS = 5, KP = 6;
const TUMMY = (() => {
  const R = rng(4242), out = [], M = SHAPE.mouth;
  for (const k of [0, 4, 2, 1, 3]) {
    const D = ARM_DIR[k], r = 0.047 + 0.005 * R(), s = 0.37 + 0.05 * R(), t = 0.03 * (R() - 0.5);
    const spot = [s * D[0] - t * D[1], 0.137, s * D[1] + t * D[0]], mid = [0.02 * D[0], 0.25, 0.02 * D[1]], path = [];
    for (let j = 0; j < KP; j++) { const q = j / (KP - 1), a = (1 - q) * (1 - q), b = 2 * q * (1 - q), c = q * q; path.push([0, 1, 2].map(d => a * M[d] + b * mid[d] + c * spot[d])); }
    out.push({ spot, path, r, arm: k });
  }
  return out;
})();
// points that ride the jelly, the same for every starfish: the mouth, the stomach, the face, every pearl's path, and
// then, for each eye, its middle and a point just down the slope and just to the side of it; and the five eyespots
const A_MOUTH = 0, A_TUM = 1, A_HEAD = 2, A_PATH = 3, A_EYE = A_PATH + SLOTS * KP, A_SPOT = A_EYE + 6;
const ANCHORS = (() => {
  const out = [SHAPE.mouth, SHAPE.tummy, [0.12, 0.27, 0]];
  for (const K of TUMMY) for (const p of K.path) out.push(p);
  for (const sg of [1, -1]) for (const [a, b] of [[0, 0], [0.03, 0], [0, 0.03]]) out.push([0, 1, 2].map(d => (EYE.p[d] + EYE.u[d] * a + EYE.v[d] * b) * (d === 2 ? sg : 1)));
  for (const p of SPOT) out.push(p);
  return out;
})();

// ── render mesh ──
// material ids: 0 body (clear jelly), 1 a cockle's shell, 2 eye, 3 the dark star, 4 bubble, 5 the pearl in a cockle,
// 6 a pearl inside, 7 a loose arm, 8 an eyespot
function meshBuilder() {
  const pos = [], nrm = [], mat = [], ctr = [];
  const add = (x, y, z, m, nx, ny, nz, c = null) => { pos.push(x, y, z); nrm.push(nx, ny, nz); mat.push(m); if (c) ctr.push(c[0], c[1], c[2], c[3]); else ctr.push(0, 0, 0, 0); return pos.length / 3 - 1; };
  // a little ellipsoid of rings × segs, in a frame (u, w, v) about p, semi-axes (a along u, c along w, b along v)
  const ovoid = (idx, p, u, w, v, a, b, c, m, rings, segs, cv) => {
    const base = pos.length / 3;
    const local = (t, ph) => [-Math.cos(t) * a, Math.cos(ph) * Math.sin(t) * c, Math.sin(ph) * Math.sin(t) * b];
    const toW = q => [p[0] + u[0] * q[0] + w[0] * q[1] + v[0] * q[2], p[1] + u[1] * q[0] + w[1] * q[1] + v[1] * q[2], p[2] + u[2] * q[0] + w[2] * q[1] + v[2] * q[2]];
    const vtx = q => {
      const P = toW(q);
      const nq = [q[0] / (a * a), q[1] / (c * c), q[2] / (b * b)], n = toW(nq).map((x, k) => x - p[k]); const l = Math.hypot(n[0], n[1], n[2]) || 1;
      return add(P[0], P[1], P[2], m, n[0] / l, n[1] / l, n[2] / l, cv);
    };
    const top = vtx(local(0, 0));
    for (let i = 1; i < rings; i++) for (let j = 0; j < segs; j++) vtx(local(Math.PI * i / rings, 2 * Math.PI * j / segs + (i & 1) * Math.PI / segs));
    const bot = vtx(local(Math.PI, 0));
    const ring = i => base + 1 + (i - 1) * segs;
    for (let j = 0; j < segs; j++) idx.push(top, ring(1) + j, ring(1) + (j + 1) % segs);
    for (let i = 1; i < rings - 1; i++) for (let j = 0; j < segs; j++) {
      const p0 = ring(i) + j, p1 = ring(i) + (j + 1) % segs, p2 = ring(i + 1) + j, p3 = ring(i + 1) + (j + 1) % segs;
      idx.push(p0, p2, p3, p0, p3, p1);
    }
    for (let j = 0; j < segs; j++) idx.push(ring(rings - 1) + j, bot, ring(rings - 1) + (j + 1) % segs);
    return { v0: base, nv: pos.length / 3 - base };
  };
  return { pos, nrm, mat, ctr, add, ovoid, count: () => pos.length / 3 };
}
// make every triangle's winding agree with its analytic outward normal (CCW = front)
function fixWinding(idx, pos, nrm) {
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b1 = idx[i + 1], c = idx[i + 2];
    const e1 = [pos[3 * b1] - pos[3 * a], pos[3 * b1 + 1] - pos[3 * a + 1], pos[3 * b1 + 2] - pos[3 * a + 2]];
    const e2 = [pos[3 * c] - pos[3 * a], pos[3 * c + 1] - pos[3 * a + 1], pos[3 * c + 2] - pos[3 * a + 2]];
    const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    let d = 0;
    for (const v of [a, b1, c]) d += fn[0] * nrm[3 * v] + fn[1] * nrm[3 * v + 1] + fn[2] * nrm[3 * v + 2];
    if (d < 0) { idx[i + 1] = c; idx[i + 2] = b1; }
  }
}

// one starfish: the clear jelly, the dark star, the eyes and eyespots, the bubbles, and the places for pearls
function buildAnimalMesh() {
  const M = meshBuilder(), E = SHAPE.eye, X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];
  const nets = surfaceNets(animalSD, [-0.76, -0.02, -0.74, 0.66, 0.44, 0.74], 0.025);
  for (let v = 0; v < nets.pos.length / 3; v++) M.add(nets.pos[3 * v], nets.pos[3 * v + 1], nets.pos[3 * v + 2], 0, nets.nrm[3 * v], nets.nrm[3 * v + 1], nets.nrm[3 * v + 2]);
  const body = nets.idx.slice(), bodyVerts = M.count();

  // ── the dark star: its own surface, under the skin ──
  const cn = surfaceNets(coreSD, [-0.74, -0.02, -0.72, 0.64, 0.14, 0.72], 0.026);
  for (let v = 0; v < cn.pos.length / 3; v++) M.add(cn.pos[3 * v], cn.pos[3 * v + 1], cn.pos[3 * v + 2], 3, cn.nrm[3 * v], cn.nrm[3 * v + 1], cn.nrm[3 * v + 2]);
  const core = cn.idx.map(i => i + bodyVerts);

  const misc = [], eyes = [];
  // ── the eyes, and an eyespot at the end of every arm ──
  for (const sgn of [1, -1]) {
    const m = q => [q[0], q[1], q[2] * sgn];
    eyes.push(M.ovoid(misc, m(EYE.p), m(EYE.u), m(EYE.w), m(EYE.v), E.a, E.b, E.c, 2, 9, 18, [...m(EYE.p), E.a]));
  }
  SPOT.forEach((p, k) => {
    const D = ARM_DIR[k], r = SHAPE.spot.r, c = [p[0] - D[0] * r * 0.75, p[1], p[2] - D[1] * r * 0.75];
    M.ovoid(misc, c, X, Y, Z, r, r, r, 8, 6, 10, [k, 0, 0, r]);
  });

  // ── bubbles trapped in the clear jelly as it set (most of them small), kept out of the face and the stomach ──
  const R = rng(5858), bubbles = [];
  let tries = 0;
  while (bubbles.length < 14 && tries++ < 40000) {
    const x = -0.7 + R() * 1.3, y = 0.09 + R() * 0.28, z = (R() - 0.5) * 1.4;
    const r = 0.007 + 0.013 * Math.pow(R(), 2);
    if (animalSD(x, y, z) > -(0.03 + r) || y < darkY(Math.hypot(x, z)) + 0.025 + r) continue;
    if (x > 0.02 && Math.abs(z) < 0.24 && x < 0.4) continue;
    if (TUMMY.some(K => Math.hypot(K.spot[0] - x, K.spot[1] - y, K.spot[2] - z) < K.r + r + 0.02)) continue;
    if (bubbles.some(b => Math.hypot(b[0] - x, b[1] - y, b[2] - z) < b[3] + r + 0.05)) continue;
    bubbles.push([x, y, z, r]);
  }
  for (const b of bubbles) M.ovoid(misc, [b[0], b[1], b[2]], X, Y, Z, b[3], b[3], b[3] * 0.92, 4, b[3] > 0.013 ? 5 : 4, b[3] > 0.013 ? 9 : 6, b);
  const fixedVerts = M.count();

  // ── the pearls inside: hidden until a cockle is eaten, then carried along the path ──
  const tummy = [];
  for (const K of TUMMY) {
    const c = K.path[0], o = M.ovoid(misc, c, X, Y, Z, K.r, K.r, K.r, 6, 7, 12, [c[0], c[1], c[2], K.r]);
    tummy.push({ p: c.slice(), r: K.r, v0: o.v0, nv: o.nv });
  }
  for (const I of [body, core, misc]) fixWinding(I, M.pos, M.nrm);
  return { pos: M.pos, nrm: M.nrm, mat: M.mat, ctr: M.ctr, body, core, misc, bodyVerts, fixedVerts, nV: M.count(), tummy, eyes, bubbleCount: bubbles.length };
}

// ── a cockle: two ribbed valves hinged at the back, and a pearl between them ──
// in its own frame, for a cockle of radius 1: the hinge at −x, the lips at +x, the valves above and below y = 0
const COCKLE = { hinge: [-0.86, 0], tall: 0.8, rings: 6, segs: 18 };
function cockleMesh(M, idx, r, home) {
  const v0 = M.count(), valve = [], C = COCKLE;
  const P = (u, a) => {                              // u: 0 the beak by the hinge … 1 the lip; a: round the lip
    const R = 1 + 0.03 * Math.cos(a * 9) * u;        // the lip is scalloped by the ribs
    const lx = Math.cos(a) * R, lz = Math.sin(a) * R * 1.04;
    const bx = -0.62, k = Math.pow(u, 0.8);
    const h = C.tall * Math.pow(Math.max(0, 1 - Math.pow(u, 2.1)), 0.62) * (1 + 0.05 * Math.cos(a * 9) * Math.sin(Math.PI * Math.min(1, u * 1.1)));
    return [bx + (lx - bx) * k, h, lz * k];
  };
  for (const sg of [1, -1]) {
    const base = M.count(), at = [];
    for (let i = 0; i <= C.rings; i++) for (let j = 0; j < (i ? C.segs * 2 : 1); j++) {
      const u = i / C.rings, a = Math.PI * j / C.segs, p = P(u, a), e = 1e-3;
      const q = i ? P(Math.min(1, u + e), a) : null, w = i ? P(u, a + e) : null;
      let n = [0, 1, 0];
      if (i) { const A = q.map((k, d) => k - p[d]), B = w.map((k, d) => k - p[d]); n = vnorm3([A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]]); if (n[1] < 0) n = n.map(k => -k); }
      at.push(M.add(home[0] + p[0] * r, home[1] + p[1] * r * sg, home[2] + p[2] * r, 1, n[0], n[1] * sg, n[2], [0, 0, 0, r]));
      valve.push(sg);
    }
    const id = (i, j) => (i ? 1 + (i - 1) * C.segs * 2 + (j % (C.segs * 2)) : 0) + base;
    const tri = (a, b, c) => { if (sg > 0) idx.push(a, b, c); else idx.push(a, c, b); };
    for (let j = 0; j < C.segs * 2; j++) tri(id(0, 0), id(1, j + 1), id(1, j));
    for (let i = 1; i < C.rings; i++) for (let j = 0; j < C.segs * 2; j++) { tri(id(i, j), id(i, j + 1), id(i + 1, j)); tri(id(i, j + 1), id(i + 1, j + 1), id(i + 1, j)); }
    // the inside of the valve: the same dish a little smaller, seen when it gapes
    const inn = M.count();
    for (let i = 0; i <= 3; i++) for (let j = 0; j < (i ? C.segs * 2 : 1); j++) {
      const p = P(i / 3, Math.PI * j / C.segs);
      const c = [p[0] * 0.97, p[1] * 0.8, p[2] * 0.97], n = vnorm3([-c[0], -0.9, -c[2]]);
      M.add(home[0] + c[0] * r, home[1] + c[1] * r * sg, home[2] + c[2] * r, 1, n[0], n[1] * sg, n[2], [1, 0, 0, r]);
      valve.push(sg);
    }
    const jd = (i, j) => (i ? 1 + (i - 1) * C.segs * 2 + (j % (C.segs * 2)) : 0) + inn;
    for (let j = 0; j < C.segs * 2; j++) tri(jd(0, 0), jd(1, j), jd(1, j + 1));
    for (let i = 1; i < 3; i++) for (let j = 0; j < C.segs * 2; j++) { tri(jd(i, j), jd(i + 1, j), jd(i, j + 1)); tri(jd(i, j + 1), jd(i + 1, j), jd(i + 1, j + 1)); }
  }
  const o = M.ovoid(idx, home, [1, 0, 0], [0, 1, 0], [0, 0, 1], r * 0.5, r * 0.5, r * 0.5, 5, 5, 8, [0, 0, 0, r * 0.5]);
  for (let k = 0; k < o.nv; k++) valve.push(0);
  return { v0, nv: M.count() - v0, valve };
}

// ── an arm that has come off: a tube along s, with the arm's own cross-section, closed at the wound ──
// each vertex is kept as (along, up, across) in the arm's frame, to be laid along whatever curve the arm lies in
const LOOSE = { rings: 15, segs: 14 };
function looseArmMesh(M, idx) {
  const v0 = M.count(), at = [], L = LOOSE, s0 = SHAPE.root + 0.02, s1 = SHAPE.reach, y0 = POSE.y0, D = ARM_DIR[0];
  const sd = (s, y, t) => Math.max(armSD1(s, y, t), -y);
  for (let i = 0; i <= L.rings; i++) for (let j = 0; j < L.segs; j++) {
    const q = i / L.rings, s = s0 + (s1 - 0.004 - s0) * (1 - Math.pow(1 - q, 1.5)), a = 2 * Math.PI * j / L.segs, dy = Math.sin(a), dt = Math.cos(a);
    let lo = 0, hi = 0.3; for (let k = 0; k < 26; k++) { const m = (lo + hi) / 2; if (sd(s, y0 + dy * m, dt * m) < 0) lo = m; else hi = m; }
    const m = lo * (i === 0 ? 0.72 : i === 1 ? 0.95 : 1), y = y0 + dy * m, t = dt * m;
    at.push([s - s0, y - y0, t]);
    M.add(s * D[0] - t * D[1], y, s * D[1] + t * D[0], 7, 0, 1, 0, [i / L.rings, 0, 0, 1]);
  }
  for (const s of [s0 - 0.012, s1]) { at.push([s - s0, s > s0 ? SHAPE.spot.y - y0 : 0, 0]); M.add(s * D[0], y0, s * D[1], 7, 0, 1, 0, [s > s0 ? 1 : 0, 0, 0, 1]); }
  const n = (L.rings + 1) * L.segs, tri = (a, b, c) => idx.push(v0 + a, v0 + b, v0 + c);
  for (let i = 0; i < L.rings; i++) for (let j = 0; j < L.segs; j++) { const a = i * L.segs + j, b = i * L.segs + (j + 1) % L.segs; tri(a, a + L.segs, b); tri(b, a + L.segs, b + L.segs); }
  for (let j = 0; j < L.segs; j++) { tri(n, j, (j + 1) % L.segs); tri(n + 1, L.rings * L.segs + (j + 1) % L.segs, L.rings * L.segs + j); }
  return { v0, nv: M.count() - v0, at, len: s1 - s0 };
}

// the whole table: N copies of the starfish, then a pool of cockles, then an arm for each starfish to lose. Vertices run
// starfish by starfish; triangles run [every body | every dark star | everything else | the cockles | the loose arms],
// so each kind is one draw range.
const BERRY_POOL = 30;
function buildScene(N) {
  const P = buildAnimalMesh(), nV1 = P.nV;
  const D = meshBuilder(), dIdx = [], drops = [], loose = [], RD = rng(77), home = [0, -4, 0];
  for (let i = 0; i < BERRY_POOL; i++) {
    const r = 0.062 + 0.014 * RD(), o = cockleMesh(D, dIdx, r, home);
    drops.push({ p: home.slice(), r, v0: N * nV1 + o.v0, nv: o.nv, valve: o.valve });
  }
  fixWinding(dIdx, D.pos, D.nrm);
  const dropEnd = N * nV1 + D.count();
  for (let b = 0; b < N; b++) { const o = looseArmMesh(D, dIdx); loose.push({ ...o, v0: N * nV1 + o.v0 }); }
  const nV = N * nV1 + D.count();
  const rest = new Float32Array(nV * 3), mat = new Float32Array(nV), ctr = new Float32Array(nV * 4), inst = new Float32Array(nV);
  for (let b = 0; b < N; b++) { rest.set(P.pos, 3 * b * nV1); mat.set(P.mat, b * nV1); ctr.set(P.ctr, 4 * b * nV1); inst.fill(b, b * nV1, (b + 1) * nV1); }
  rest.set(D.pos, 3 * N * nV1); mat.set(D.mat, N * nV1); ctr.set(D.ctr, 4 * N * nV1);
  loose.forEach((A, b) => inst.fill(b, A.v0, A.v0 + A.nv));
  // a cockle's vertices know their own place in the shell, for its ribs and bands
  for (const A of drops) for (let v = A.v0; v < A.v0 + A.nv; v++) for (let k = 0; k < 3; k++) rest[3 * v + k] = (rest[3 * v + k] - A.p[k]) / A.r;
  const index = new Uint32Array(N * (P.body.length + P.core.length + P.misc.length) + dIdx.length);
  let o = 0;
  for (const seg of [P.body, P.core, P.misc]) for (let b = 0; b < N; b++) { const base = b * nV1; for (let k = 0; k < seg.length; k++) index[o++] = seg[k] + base; }
  for (let k = 0; k < dIdx.length; k++) index[o++] = dIdx[k] + N * nV1;
  const nb = N * P.body.length, nc = N * P.core.length;
  return {
    rest, mat, ctr, inst, index, N, nV1, animal: P, drops, loose, dropEnd, home,
    body: { first: 0, count: nb }, core: { first: nb, count: nc }, props: { first: nb, count: index.length - nb },
  };
}

// ── barycentric embedding of points into tets (nearest tet when a point lies outside) ──
// `skip` = [first, count] of vertices to leave out
function embed(simRest, tets, verts, skip = [0, 0]) {
  const nT = tets.length / 4, nV = verts.length / 3;
  const cell = 0.25;
  const grid = new Map();
  const key = (i, j, k) => (i + 512) * 1048576 + (j + 512) * 1024 + (k + 512);
  const inv = new Float64Array(nT * 9);
  for (let t = 0; t < nT; t++) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    const id = [tets[4 * t], tets[4 * t + 1], tets[4 * t + 2], tets[4 * t + 3]];
    for (const v of id) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], simRest[3 * v + c]); mx[c] = Math.max(mx[c], simRest[3 * v + c]); }
    for (let i = Math.floor(mn[0] / cell); i <= Math.floor(mx[0] / cell); i++)
      for (let j = Math.floor(mn[1] / cell); j <= Math.floor(mx[1] / cell); j++)
        for (let k = Math.floor(mn[2] / cell); k <= Math.floor(mx[2] / cell); k++) {
          const K = key(i, j, k); let l = grid.get(K); if (!l) grid.set(K, l = []); l.push(t);
        }
    const a = id[0], m = [];
    for (let c = 1; c < 4; c++) for (let r = 0; r < 3; r++) m.push(simRest[3 * id[c] + r] - simRest[3 * a + r]);
    const M = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
    const det = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
    const id2 = 1 / det;
    inv[9 * t + 0] = (M[4] * M[8] - M[5] * M[7]) * id2; inv[9 * t + 1] = (M[2] * M[7] - M[1] * M[8]) * id2; inv[9 * t + 2] = (M[1] * M[5] - M[2] * M[4]) * id2;
    inv[9 * t + 3] = (M[5] * M[6] - M[3] * M[8]) * id2; inv[9 * t + 4] = (M[0] * M[8] - M[2] * M[6]) * id2; inv[9 * t + 5] = (M[2] * M[3] - M[0] * M[5]) * id2;
    inv[9 * t + 6] = (M[3] * M[7] - M[4] * M[6]) * id2; inv[9 * t + 7] = (M[1] * M[6] - M[0] * M[7]) * id2; inv[9 * t + 8] = (M[0] * M[4] - M[1] * M[3]) * id2;
  }
  const tetOf = new Uint32Array(nV);
  const w = new Float32Array(nV * 4);
  for (let v = 0; v < nV; v++) {
    if (v >= skip[0] && v < skip[0] + skip[1]) continue;
    const x = verts[3 * v], y = verts[3 * v + 1], z = verts[3 * v + 2];
    let best = -1, bestScore = -Infinity, b0 = 0, b1 = 0, b2 = 0, b3 = 0;
    const tryT = t => {
      const a = tets[4 * t];
      const dx = x - simRest[3 * a], dy = y - simRest[3 * a + 1], dz = z - simRest[3 * a + 2], I = 9 * t;
      const q1 = inv[I] * dx + inv[I + 1] * dy + inv[I + 2] * dz;
      const q2 = inv[I + 3] * dx + inv[I + 4] * dy + inv[I + 5] * dz;
      const q3 = inv[I + 6] * dx + inv[I + 7] * dy + inv[I + 8] * dz;
      const q0 = 1 - q1 - q2 - q3;
      const s = Math.min(q0, q1, q2, q3);
      if (s > bestScore) { bestScore = s; best = t; b0 = q0; b1 = q1; b2 = q2; b3 = q3; }
    };
    const ci = Math.floor(x / cell), cj = Math.floor(y / cell), ck = Math.floor(z / cell);
    for (let r = 0; r <= 4; r++) {
      for (let i = ci - r; i <= ci + r; i++) for (let j = cj - r; j <= cj + r; j++) for (let k = ck - r; k <= ck + r; k++) {
        if (Math.max(Math.abs(i - ci), Math.abs(j - cj), Math.abs(k - ck)) !== r) continue;
        const l = grid.get(key(i, j, k)); if (l) for (const t of l) tryT(t);
      }
      if (bestScore >= -1e-4 || (r >= 1 && best >= 0 && bestScore > -0.45)) break;
    }
    if (best < 0) for (let t = 0; t < nT; t++) tryT(t);
    tetOf[v] = best; w[4 * v] = b0; w[4 * v + 1] = b1; w[4 * v + 2] = b2; w[4 * v + 3] = b3;
  }
  return { tetOf, w };
}
