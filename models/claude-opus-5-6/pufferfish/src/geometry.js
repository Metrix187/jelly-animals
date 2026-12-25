// ===== geometry.js =====
// ─────────────────────────────────────────────────────────────
//  Geometry: a pufferfish cast in jelly, sitting on its belly. A
//  signed distance field gives the body: a plump oval with a short
//  pouting snout, a bulge under each eye, two stubby side fins, one
//  on the back and a small fan of a tail, joined with smooth unions.
//  Under a wavy line the belly is a second, pale layer of set milk.
//  Inside: a few bubbles, and room in the stomach for the pearls it
//  eats. On the skin: a spot wherever there is a spine, and the
//  spines, which lie flat until it swells.
//  A snapped hex lattice (5 tets per cell) for the simulation,
//  surface-nets render surfaces for the clear jelly and the milk
//  layer, and the barycentric embedding that ties every vertex
//  to a tetrahedron. One fish is built; the table holds copies.
// ─────────────────────────────────────────────────────────────

// rest frame: nose toward +x, tail toward −x, belly on the floor (y = 0), z across (the fish is mirrored in z)
const SHAPE = {
  torso: { c: [0.0, 0.265], r: [0.46, 0.305, 0.33] },
  head: { c: [0.2, 0.3] },
  muzzle: { c: [0.44, 0.235], r: [0.12, 0.09, 0.125] },
  lips: { x: 0.54, y: 0.228, ry: 0.036, rz: 0.07, r: 0.021 },
  socket: { c: [0.285, 0.43, 0.205], r: 0.1 },
  finP: { base: [0.03, 0.2, 0.3], dir: [-0.5, -0.3, 0.81], face: [0.6, 0.35, 0.5], len: 0.1, r1: 0.065, r2: 0.082, th: 0.052 },
  finD: { base: [-0.3, 0.46, 0], dir: [-0.62, 0.78, 0], face: [0, 0, 1], len: 0.1, r1: 0.1, r2: 0.085, th: 0.052 },
  stalk: { a: [-0.4, 0.27, 0], b: [-0.6, 0.275, 0], ra: 0.13, rb: 0.075 },
  finT: { base: [-0.62, 0.28, 0], dir: [-1, 0.08, 0], face: [0, 0, 1], len: 0.14, r1: 0.075, r2: 0.135, th: 0.056 },
  skin: 0.014,                       // the milk layer sits this far under the surface
  eye: { c: [0.29, 0.43, 0.2], dir: [0.62, 0.2, 0.76], a: 0.082, c0: 0.05 },
  tooth: { y: 0.244, z: 0.0225, a: 0.0225, b: 0.03, c: 0.017 },
  mouth: [0.515, 0.232, 0],          // where a pearl goes in
  tummy: [-0.02, 0.34, 0],           // the middle of the stomach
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

// iq's uneven capsule in 2D: a circle of radius r1 at the origin joined by tangent lines to one of radius r2 at (0, h)
function sdUnevenCapsule(px, py, r1, r2, h) {
  px = Math.abs(px);
  const b = (r1 - r2) / h, a = Math.sqrt(1 - b * b), k = -b * px + a * py;
  if (k < 0) return Math.hypot(px, py) - r1;
  if (k > a * h) return Math.hypot(px, py - h) - r2;
  return a * px + b * py - r1;
}
// a 2D outline given thickness 2·th, its edges rounded with radius rr
function extrude(d2, t, th, rr) {
  const wx = d2 + rr, wy = Math.abs(t) - th + rr;
  return Math.min(Math.max(wx, wy), 0) + Math.hypot(Math.max(wx, 0), Math.max(wy, 0)) - rr;
}
function sdEllipsoid(px, py, pz, a, b, c) {
  const k0 = Math.hypot(px / a, py / b, pz / c);
  if (k0 < 1) return (k0 - 1) * Math.min(a, b, c);
  const k1 = Math.hypot(px / (a * a), py / (b * b), pz / (c * c));
  return k0 * (k0 - 1) / k1;
}
// a capsule standing upright, its axis from y0 to y1
function sdVCapsule(px, py, pz, y0, y1, r) {
  const dy = py - Math.min(Math.max(py, y0), y1);
  return Math.sqrt(px * px + dy * dy + pz * pz) - r;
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

// ── the parts (z ≥ 0: the fish is mirrored across its midline) ──
// a fin's own frame: D up its length, C across it, T through it
const finFrame = E => {
  const D = vnorm3(E.dir), k = E.face[0] * D[0] + E.face[1] * D[1] + E.face[2] * D[2];
  const T = vnorm3([E.face[0] - D[0] * k, E.face[1] - D[1] * k, E.face[2] - D[2] * k]);
  const C = [D[1] * T[2] - D[2] * T[1], D[2] * T[0] - D[0] * T[2], D[0] * T[1] - D[1] * T[0]];
  return { D, C, T };
};
const FRAME_P = finFrame(SHAPE.finP), FRAME_D = finFrame(SHAPE.finD), FRAME_T = finFrame(SHAPE.finT);
// a stubby rounded fin, thick enough to wobble
function finSD(E, { D, C, T }, x, y, z) {
  const px = x - E.base[0], py = y - E.base[1], pz = z - E.base[2];
  const s = px * D[0] + py * D[1] + pz * D[2], c = px * C[0] + py * C[1] + pz * C[2], t = px * T[0] + py * T[1] + pz * T[2];
  return extrude(sdUnevenCapsule(c, s, E.r1, E.r2, E.len), t, E.th, 0.035);
}
const sideFinSD = (x, y, z) => finSD(SHAPE.finP, FRAME_P, x, y, z);
const backFinSD = (x, y, z) => finSD(SHAPE.finD, FRAME_D, x, y, z);
// the tail: a short stalk and a fan
function tailSD(x, y, z) {
  const S = SHAPE.stalk;
  return smin(sdRoundCone(x, y, z, S.a, S.b, S.ra, S.rb), finSD(SHAPE.finT, FRAME_T, x, y, z), 0.05);
}
// body, snout and the bulge each eye sits on
function trunkSD(x, y, z) {
  const t = SHAPE.torso, m = SHAPE.muzzle, e = SHAPE.socket;
  let d = sdEllipsoid(x - t.c[0], y - t.c[1], z, t.r[0], t.r[1], t.r[2]);
  d = smin(d, sdEllipsoid(x - m.c[0], y - m.c[1], z, m.r[0], m.r[1], m.r[2]), 0.08);
  return smin(d, Math.hypot(x - e.c[0], y - e.c[1], z - e.c[2]) - e.r, 0.07);
}
// the lips: a fat ring round the end of the snout, wider than it is tall
function lipsSD(x, y, z) {
  const L = SHAPE.lips, k = Math.hypot((y - L.y) / L.ry, z / L.rz) || 1e-6;
  const q = Math.hypot((y - L.y) * (1 - 1 / k), z * (1 - 1 / k));
  return Math.hypot(q, x - L.x) - L.r;
}
function animalSD(x, y, z) {
  z = Math.abs(z);
  let d = smin(trunkSD(x, y, z), lipsSD(x, y, z), 0.022);
  d = smin(d, sideFinSD(x, y, z), 0.05);
  d = smin(d, backFinSD(x, y, z), 0.06);
  d = smin(d, tailSD(x, y, z), 0.07);
  return Math.max(d, -y);
}
// the line between the clear jelly above and the milk below: it waves along the flank, and drops away before the tail
function darkY(x) {
  const yb = 0.192 + 0.014 * Math.sin(9.0 * x + 0.6) + 0.006 * Math.sin(21.0 * x + 2.1) + 0.03 * sstep(0.2, 0.42, x);
  return yb - 0.5 * sstep(-0.36, -0.5, x);
}
// the milk layer: the body, without its fins, drawn in by the skin and cut off at the wavy line
function coreSD(x, y, z) { return smax(Math.max(trunkSD(x, y, Math.abs(z)), -y) + SHAPE.skin, y - darkY(x), 0.02); }
// which part a rest-space point belongs to: 4 the tail, 3 a fin, 2 the skin, 1 the clear jelly, 0 the milk layer
function partOf(x, y, z) {
  const az = Math.abs(z), tr = trunkSD(x, y, az);
  if (Math.min(sideFinSD(x, y, az), backFinSD(x, y, az)) < Math.min(tr, 0.03) - 0.005) return 3;
  if (tailSD(x, y, az) < Math.min(tr - 0.01, 0.03)) return 4;
  if (-animalSD(x, y, z) < 0.06) return 2;
  return coreSD(x, y, z) < 0 ? 0 : 1;
}

// ── the signature pose: a startled pufferfish swallows until it is a ball ──
// a: 0 a fish … 1 a ball; wave: −1 … 1, the fins paddling at nothing. The body is an ellipsoid, and a ball is that
// ellipsoid scaled by a different amount along each axis, so inside the body the pose is one plain stretch: no part
// of the lattice is sheared, only made larger. Heights scale from the floor, so the belly it sits on stays flat and
// gets wider. What sticks out of the body (the fins, the tail, the lips) keeps its own size and is carried out on
// the skin. A little below 0 it is a fish that has let go of too much.
const POSE = { sx: 1.13, sy: 1.78, sz: 1.62, keep: 1.0, flap: 0.5, tail: 0.09 };
function posePoint(x, y, z, a, wave, out) {
  out[0] = x; out[1] = y; out[2] = z;
  if (a === 0) return out;
  const Q = POSE, t = SHAPE.torso, kx = 1 + a * (Q.sx - 1), ky = 1 + a * (Q.sy - 1), kz = 1 + a * (Q.sz - 1);
  const px = x - t.c[0], py = y - t.c[1], s = Math.hypot(px / t.r[0], py / t.r[1], z / t.r[2]);
  const f = s > 1 ? 1 / s : 1, qx = px * f, qy = py * f, qz = z * f;           // the point itself, or the skin below it
  let X = t.c[0] + qx * kx + (px - qx), Y = (t.c[1] + qy) * ky + (py - qy), Z = qz * kz + (z - qz);
  if (y < 0.02) Y = y;                                                          // the soles of the belly stay down
  if (wave !== 0) {
    // the side fins beat up and down about where they join the body, and the tail goes from side to side
    const out1 = Math.abs(z) - 0.3, w = a * wave * sstep(-0.02, 0.1, out1) * sstep(-0.28, -0.16, x) * sstep(0.24, 0.14, x);
    Y += w * Q.flap * Math.max(0, out1 + 0.04);
    Z += a * wave * Q.tail * sstep(-0.46, -0.8, x);
  }
  out[0] = X; out[1] = Y; out[2] = Z;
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
function buildSimMesh(h = 0.13) {
  const sd = animalSD;
  const hh = [h, h * 0.85, h];
  const ext = [[-0.99, 0.64], [-0.6, 0.6]];
  const n = [Math.ceil((ext[0][1] - ext[0][0]) / hh[0]), Math.ceil(0.8 / hh[1]), Math.ceil((ext[1][1] - ext[1][0]) / hh[2])];
  const o = [(ext[0][0] + ext[0][1]) / 2 - n[0] * hh[0] / 2, 0, -n[2] * hh[2] / 2];
  const S = [n[0] + 1, n[1] + 1, n[2] + 1];
  const nodeAt = (i, j, k) => [o[0] + i * hh[0], o[1] + j * hh[1], o[2] + k * hh[2]];
  const hm = Math.min(...hh);
  const keep = new Uint8Array(n[0] * n[1] * n[2]);
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) {
    const x = o[0] + (i + 0.5) * hh[0], y = o[1] + (j + 0.5) * hh[1], z = o[2] + (k + 0.5) * hh[2];
    // generous, so the fins and the end of the tail keep a connected run of cells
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
      // (only where the fish does sit on the floor: under the tail, which hangs just clear of it, such a node
      //  goes up onto the tail's underside instead)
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

// an eye (z > 0 side; mirrored for the other): a big bead set into its bulge, looking forward and out
const EYE = (() => {
  const E = SHAPE.eye, w = vnorm3(E.dir), s = surfaceAlong(E.c, w);
  const u = vnorm3([1 - w[0] * w[0], -w[0] * w[1], -w[0] * w[2]]);
  const v = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
  return { p: [s[0] - w[0] * E.c0 * 0.55, s[1] - w[1] * E.c0 * 0.55, s[2] - w[2] * E.c0 * 0.55], u, v, w };
})();
// a tooth (and its mirror image): the beak a pufferfish bites with, showing between the lips
const TOOTH = { p: [SHAPE.lips.x + 0.014, SHAPE.tooth.y, SHAPE.tooth.z] };

// ── the spines: one in the middle of each spot ──
// [where it points from the middle of the body (a direction in the ellipsoid's own coordinates), size], the z ≥ 0 half
// only; spread evenly by a golden-angle spiral, and left out of the face, the fins, the tail and the belly
const SPINES = (() => {
  const t = SHAPE.torso, C = [t.c[0], t.c[1], 0], out = [], N = 104, R = rng(311);
  for (let i = 0; i < N; i++) {
    const v = 1 - 2 * (i + 0.5) / N, h = Math.sqrt(1 - v * v), ph = i * 2.399963 + 0.4, d = [h * Math.cos(ph), v, h * Math.sin(ph)];
    if (d[2] < -0.02) continue;
    if (d[2] < 0.13) d[2] = 0;                                                   // those near the midline go onto it
    const u = vnorm3([d[0] * t.r[0], d[1] * t.r[1], d[2] * t.r[2]]), p = surfaceAlong(C, u), [x, y, z] = p;
    if (y < 0.1 || x < -0.44) continue;
    if (x > 0.3 && y < 0.38) continue;                                           // the face
    if (Math.hypot(x - EYE.p[0], y - EYE.p[1], z - EYE.p[2]) < 0.145) continue;
    if (sideFinSD(x, y, z) < 0.035 || backFinSD(x, y, z) < 0.05 || tailSD(x, y, z) < 0.03) continue;
    if (out.some(o => Math.hypot(o.p[0] - x, o.p[1] - y, o.p[2] - z) < 0.105 || (z > 0 && z < 0.06))) continue;
    const g = sdGrad(animalSD, x, y, z), n = vnorm3([g[0], g[1], z === 0 ? 0 : g[2]]), k = n[0] * -1 + n[1] * 0.25;
    out.push({ p, n, u: vnorm3([-1 - n[0] * k, 0.25 - n[1] * k, -n[2] * k]), size: 0.82 + 0.36 * R() });
  }
  return out;
})();

// the stomach: places for the pearls a fish has eaten, each with a path in rest space from the mouth, down the
// throat and back to its place (the path's points are embedded in the tetrahedra, so a pearl rides the jelly)
const SLOTS = 8, KP = 6;
const TUMMY = (() => {
  const R = rng(4242), out = [], M = SHAPE.mouth;
  const ok = p => animalSD(p[0], p[1], p[2]) < -0.075 && coreSD(p[0], p[1], p[2]) > 0.055;
  for (let i = 0; i < SLOTS; i++) {
    const r = 0.04 + 0.01 * R();
    let spot = null;
    for (let k = 0; k < 800 && !spot; k++) {
      const p = [-0.27 + 0.46 * R(), 0.25 + 0.2 * R(), (R() - 0.5) * 0.44];
      if (ok(p) && !out.some(o => Math.hypot(o.spot[0] - p[0], o.spot[1] - p[1], o.spot[2] - p[2]) < o.r + r + 0.008)) spot = p;
    }
    if (!spot) spot = [-0.05, 0.36, 0];
    const mid = [0.3, 0.3, spot[2] * 0.4], path = [];
    for (let k = 0; k < KP; k++) { const t = k / (KP - 1), a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t; path.push([0, 1, 2].map(d => a * M[d] + b * mid[d] + c * spot[d])); }
    out.push({ spot, path, r });
  }
  return out;
})();
// points that ride the jelly, the same for every fish: the mouth, the stomach, the head, then every pearl path
const A_MOUTH = 0, A_TUM = 1, A_HEAD = 2, A_PATH = 3;
const ANCHORS = (() => {
  const out = [SHAPE.mouth, SHAPE.tummy, [0.28, 0.42, 0]];
  for (const K of TUMMY) for (const p of K.path) out.push(p);
  return out;
})();

// ── render mesh ──
// material ids: 0 body and spines (clear jelly), 1 a loose pearl, 2 eye, 3 the milk layer, 4 bubble, 5 tooth, 6 a pearl inside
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

// a spine is a lathe: rings of SPINE_SEG vertices up its height, fat at the foot and round at the tip.
// [how far up it, how wide there], as fractions of its length and of its foot
const SPINE_SEG = 9, SPINE_RINGS = [[0, 1], [0.07, 0.83], [0.2, 0.67], [0.38, 0.52], [0.58, 0.38], [0.78, 0.24], [0.93, 0.13]];
const SPINE_CS = Array.from({ length: SPINE_SEG }, (_, j) => [Math.cos(2 * Math.PI * j / SPINE_SEG), Math.sin(2 * Math.PI * j / SPINE_SEG)]).flat();

// one fish: the clear jelly, the spines, the milk layer, the eyes and teeth, the bubbles, and the places for pearls
function buildAnimalMesh() {
  const M = meshBuilder(), E = SHAPE.eye, Th = SHAPE.tooth, X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1];
  const nets = surfaceNets(animalSD, [-0.94, -0.02, -0.5, 0.6, 0.72, 0.5], 0.025);
  for (let v = 0; v < nets.pos.length / 3; v++) M.add(nets.pos[3 * v], nets.pos[3 * v + 1], nets.pos[3 * v + 2], 0, nets.nrm[3 * v], nets.nrm[3 * v + 1], nets.nrm[3 * v + 2]);
  const body = nets.idx.slice();
  // ── the spines, part of the same clear jelly. Here they are laid out at rest; the page sets them on the skin again
  //    every frame, longer and more upright the rounder the fish (ctr holds how far up its spine a vertex is) ──
  const spines = [];
  for (const K of SPINES) for (const sg of K.p[2] > 0 ? [1, -1] : [1]) {
    const m = q => [q[0], q[1], q[2] * sg], p = m(K.p), n = m(K.n), u = m(K.u), w = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const v0 = M.count(), at = (r, h, c, q) => [0, 1, 2].map(d => p[d] + (u[d] * c + w[d] * q) * r + n[d] * h);
    for (const [t, r] of SPINE_RINGS) for (let j = 0; j < SPINE_SEG; j++) {
      const a = 2 * Math.PI * j / SPINE_SEG, c = Math.cos(a), q = Math.sin(a), P = at(0.045 * r * K.size, 0.01 * t - 0.006, c, q);
      M.add(P[0], P[1], P[2], 0, u[0] * c + w[0] * q + n[0] * 0.3, u[1] * c + w[1] * q + n[1] * 0.3, u[2] * c + w[2] * q + n[2] * 0.3, [0, 0, 0, Math.max(t, 0.001)]);
    }
    const T = at(0, 0.004, 0, 0), tip = M.add(T[0], T[1], T[2], 0, n[0], n[1], n[2], [0, 0, 0, 1]), nr = SPINE_RINGS.length;
    for (let i = 0; i < nr - 1; i++) for (let j = 0; j < SPINE_SEG; j++) {
      const a = v0 + i * SPINE_SEG + j, b = v0 + i * SPINE_SEG + (j + 1) % SPINE_SEG;
      body.push(a, b, b + SPINE_SEG, a, b + SPINE_SEG, a + SPINE_SEG);
    }
    for (let j = 0; j < SPINE_SEG; j++) body.push(v0 + (nr - 1) * SPINE_SEG + j, v0 + (nr - 1) * SPINE_SEG + (j + 1) % SPINE_SEG, tip);
    spines.push({ p, n, u, size: K.size, v0 });
  }
  const bodyVerts = M.count();

  // ── the milk layer: its own surface, under the skin ──
  const cn = surfaceNets(coreSD, [-0.5, -0.02, -0.4, 0.6, 0.3, 0.4], 0.024);
  for (let v = 0; v < cn.pos.length / 3; v++) M.add(cn.pos[3 * v], cn.pos[3 * v + 1], cn.pos[3 * v + 2], 3, cn.nrm[3 * v], cn.nrm[3 * v + 1], cn.nrm[3 * v + 2]);
  const core = cn.idx.map(i => i + bodyVerts);

  const misc = [];
  // ── the eyes and the teeth ──
  for (const sgn of [1, -1]) {
    const m = q => [q[0], q[1], q[2] * sgn];
    M.ovoid(misc, m(EYE.p), m(EYE.u), m(EYE.w), m(EYE.v), E.a, E.a, E.c0, 2, 12, 20, [...m(EYE.p), E.a]);
    M.ovoid(misc, m(TOOTH.p), X, Y, Z, Th.c, Th.b, Th.a, 5, 10, 16, [...m(TOOTH.p), Th.a]);
  }

  // ── bubbles trapped in the clear jelly as it set (most of them small), kept out of the face and the stomach ──
  const R = rng(5858), bubbles = [];
  let tries = 0;
  while (bubbles.length < 12 && tries++ < 20000) {
    const x = -0.7 + R() * 1.2, y = 0.15 + R() * 0.5, z = (R() - 0.5) * 0.7;
    const r = 0.008 + 0.018 * Math.pow(R(), 2.2);
    if (animalSD(x, y, z) > -(0.035 + r) || y < darkY(x) + 0.03 + r) continue;
    if (x > 0.3) continue;
    if (TUMMY.some(K => Math.hypot(K.spot[0] - x, K.spot[1] - y, K.spot[2] - z) < K.r + r + 0.03)) continue;
    if (bubbles.some(b => Math.hypot(b[0] - x, b[1] - y, b[2] - z) < b[3] + r + 0.02)) continue;
    bubbles.push([x, y, z, r]);
  }
  for (const b of bubbles) M.ovoid(misc, [b[0], b[1], b[2]], X, Y, Z, b[3], b[3], b[3] * 0.92, 4, b[3] > 0.015 ? 5 : 4, b[3] > 0.015 ? 9 : 6, b);
  const fixedVerts = M.count();

  // ── the pearls inside: hidden until one is eaten, then carried along its path ──
  const tummy = [];
  for (const K of TUMMY) {
    const c = K.path[0], o = M.ovoid(misc, c, X, Y, Z, K.r, K.r, K.r * 0.94, 6, 5, 8, [c[0], c[1], c[2], K.r]);
    tummy.push({ p: c.slice(), r: K.r, v0: o.v0, nv: o.nv });
  }
  for (const I of [body, core, misc]) fixWinding(I, M.pos, M.nrm);
  return { pos: M.pos, nrm: M.nrm, mat: M.mat, ctr: M.ctr, body, core, misc, bodyVerts, fixedVerts, nV: M.count(), tummy, spines, bubbleCount: bubbles.length };
}

// the whole table: N copies of the fish, then a pool of loose pearls. Vertices run fish by fish; triangles run
// [every body | every milk layer | everything else | the pearls], so each kind is one draw range.
const BERRY_POOL = 30;
function buildScene(N) {
  const P = buildAnimalMesh(), nV1 = P.nV;
  const D = meshBuilder(), dIdx = [], drops = [], RD = rng(77), home = [0, -4, 0];
  for (let i = 0; i < BERRY_POOL; i++) {
    const r = 0.05 + 0.014 * RD();
    const o = D.ovoid(dIdx, home, [1, 0, 0], [0, 1, 0], [0, 0, 1], r, r * 0.96, r * 0.93, 1, 6, 10, [0, 0, 0, r]);
    drops.push({ p: home.slice(), r, v0: N * nV1 + o.v0, nv: o.nv });
  }
  fixWinding(dIdx, D.pos, D.nrm);
  const nV = N * nV1 + D.count();
  const rest = new Float32Array(nV * 3), mat = new Float32Array(nV), ctr = new Float32Array(nV * 4), inst = new Float32Array(nV);
  for (let b = 0; b < N; b++) { rest.set(P.pos, 3 * b * nV1); mat.set(P.mat, b * nV1); ctr.set(P.ctr, 4 * b * nV1); inst.fill(b, b * nV1, (b + 1) * nV1); }
  rest.set(D.pos, 3 * N * nV1); mat.set(D.mat, N * nV1); ctr.set(D.ctr, 4 * N * nV1);
  const index = new Uint32Array(N * (P.body.length + P.core.length + P.misc.length) + dIdx.length);
  let o = 0;
  for (const seg of [P.body, P.core, P.misc]) for (let b = 0; b < N; b++) { const base = b * nV1; for (let k = 0; k < seg.length; k++) index[o++] = seg[k] + base; }
  for (let k = 0; k < dIdx.length; k++) index[o++] = dIdx[k] + N * nV1;
  const nb = N * P.body.length, nc = N * P.core.length;
  return {
    rest, mat, ctr, inst, index, N, nV1, animal: P, drops, home,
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
