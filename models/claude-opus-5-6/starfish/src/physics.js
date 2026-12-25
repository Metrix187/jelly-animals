// ===== physics.js =====
// ─────────────────────────────────────────────────────────────
//  XPBD tetrahedral soft bodies: several starfish in one solver, each with firm
//  arms and a firm skin round a soft, wobbling disc
//  · co-rotational tet constraints → elasticity (each tet pulled toward its
//                                    best-fit rotated rest shape; recovers inversions)
//  · tet volume constraints        → near-incompressibility
//  · soft grab attachment, ground contact with friction
//  · the lattice nodes of different starfish push each other apart (they bump, lean and pile up)
//  · a rest shape that is re-posed all the time, arm by arm: bent, swung, humped up, cut short and grown again
//  · relative-velocity damping along edges (internal viscosity)
//  Fixed step, fixed substeps, "small steps" XPBD (1 iteration / substep).
// ─────────────────────────────────────────────────────────────

// compliance multipliers per region (0 dark star, 1 clear jelly, 2 skin, 3 the arms, 4 their ends): smaller is firmer
const FIRM_OF = [0.3, 0.42, 0.22, 0.09, 0.12];
const VOLK_OF = [2, 2.6, 1.4, 1, 1.2];

// the rotation nearest to a covariance f (row-major 3×3), from a warm start q (Müller et al. 2016): q is updated
// in place and the rotation written to R (row-major)
function fitRotation(f, q, R, iters) {
  let qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  let r00, r01, r02, r10, r11, r12, r20, r21, r22;
  for (let it = 0; it <= iters; it++) {
    r00 = 1 - 2 * (qy * qy + qz * qz); r01 = 2 * (qx * qy - qw * qz); r02 = 2 * (qx * qz + qw * qy);
    r10 = 2 * (qx * qy + qw * qz); r11 = 1 - 2 * (qx * qx + qz * qz); r12 = 2 * (qy * qz - qw * qx);
    r20 = 2 * (qx * qz - qw * qy); r21 = 2 * (qy * qz + qw * qx); r22 = 1 - 2 * (qx * qx + qy * qy);
    if (it === iters) break;
    const ox = (r10 * f[6] - r20 * f[3]) + (r11 * f[7] - r21 * f[4]) + (r12 * f[8] - r22 * f[5]);
    const oy = (r20 * f[0] - r00 * f[6]) + (r21 * f[1] - r01 * f[7]) + (r22 * f[2] - r02 * f[8]);
    const oz = (r00 * f[3] - r10 * f[0]) + (r01 * f[4] - r11 * f[1]) + (r02 * f[5] - r12 * f[2]);
    const den = Math.abs(r00 * f[0] + r10 * f[3] + r20 * f[6] + r01 * f[1] + r11 * f[4] + r21 * f[7] + r02 * f[2] + r12 * f[5] + r22 * f[8]) + 1e-12;
    const wx = ox / den, wy = oy / den, wz = oz / den;
    const w = Math.sqrt(wx * wx + wy * wy + wz * wz);
    if (w < 1e-7) continue;
    const sc = w > 1 ? 0.5 / w : 0.5, ax = wx * sc, ay = wy * sc, az = wz * sc;
    const nx = qx + ax * qw + ay * qz - az * qy;
    const ny = qy - ax * qz + ay * qw + az * qx;
    const nz = qz + ax * qy - ay * qx + az * qw;
    const nw = qw - ax * qx - ay * qy - az * qz;
    const nl = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
    qx = nx * nl; qy = ny * nl; qz = nz * nl; qw = nw * nl;
  }
  q[0] = qx; q[1] = qy; q[2] = qz; q[3] = qw;
  R[0] = r00; R[1] = r01; R[2] = r02; R[3] = r10; R[4] = r11; R[5] = r12; R[6] = r20; R[7] = r21; R[8] = r22;
}

class SoftBody {
  // mesh: one starfish (rest positions, tets, regions) · insts: where each copy stands, [{ scale, x, z, yaw }]
  constructor(mesh, insts, opts = {}) {
    const n1 = mesh.rest.length / 3, nT1 = mesh.tets.length / 4, N = insts.length;
    const n = n1 * N, nT = nT1 * N;
    this.N = N; this.n1 = n1; this.nT1 = nT1; this.n = n; this.nT = nT;
    this.tets = new Uint32Array(nT * 4);
    this.rest0 = new Float32Array(n * 3);     // the starfish's own rest coordinates (the same for every copy)
    this.shape = new Float32Array(n * 3);     // the shape each copy is pulled toward now: posed, and at its own scale
    this.x = new Float32Array(n * 3);
    this.prev = new Float32Array(n * 3);
    this.v = new Float32Array(n * 3);
    this.invMass = new Float32Array(n);
    this.mass = new Float32Array(n);
    this.restVol = new Float32Array(nT);
    this.region = new Uint8Array(n);
    this.bodyOf = new Uint8Array(n);
    this.rad = new Float32Array(n);
    this.density = 1.0;
    this.bodies = insts.map((I, b) => ({
      b, p0: b * n1, t0: b * nT1, scale: I.scale, home: [I.x, I.z], yaw: I.yaw,
      q: new Float32Array([0, 0, 0, 1]), R: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), c: [0, 0, 0], vc: [0, 0, 0],
      lo: [0, 0, 0], hi: [0, 0, 0], speed: 0, mass: 0, mu: 1, poseA: 0, poseWave: 0,
    }));
    for (const B of this.bodies) {
      const s = B.scale;
      this.rest0.set(mesh.rest, 3 * B.p0);
      this.region.set(mesh.region, B.p0);
      for (let i = B.p0; i < B.p0 + n1; i++) { this.bodyOf[i] = B.b; this.rad[i] = 0.4 * mesh.h[0] * s; }
      for (let k = 0; k < 3 * n1; k++) this.shape[3 * B.p0 + k] = mesh.rest[k] * s;
      for (let k = 0; k < 4 * nT1; k++) this.tets[4 * B.t0 + k] = mesh.tets[k] + B.p0;
    }
    const tets = this.tets;

    // masses from rest volumes
    let vol = 0;
    for (let t = 0; t < nT; t++) {
      const v = this.tetVol(this.shape, t);
      this.restVol[t] = v; vol += v;
      for (let k = 0; k < 4; k++) this.mass[tets[4 * t + k]] += v * this.density / 4;
    }
    this.totalRestVolume = vol;
    this.totalMass = 0;
    for (let i = 0; i < n; i++) { this.invMass[i] = 1 / this.mass[i]; this.totalMass += this.mass[i]; this.bodies[this.bodyOf[i]].mass += this.mass[i]; }

    // the unique edges of one starfish (shuffled a little: reduces Gauss–Seidel directional bias), copied for the others
    const set = new Map(), pairs = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
    for (let t = 0; t < nT1; t++) for (const [a, b] of pairs) {
      let i = mesh.tets[4 * t + a], j = mesh.tets[4 * t + b];
      if (i > j) [i, j] = [j, i];
      set.set(i * 65536 + j, [i, j]);
    }
    const e1 = [...set.values()];
    for (let k = e1.length - 1; k > 0; k--) { const r = (k * 2654435761) % (k + 1), q = e1[k]; e1[k] = e1[r]; e1[r] = q; }
    this.nE = e1.length * N;
    this.edges = new Uint32Array(this.nE * 2);
    for (let b = 0, e = 0; b < N; b++) for (const [i, j] of e1) { this.edges[2 * e] = i + b * n1; this.edges[2 * e + 1] = j + b * n1; e++; }

    // co-rotational tet elasticity: rest shape about the tet's centroid, warm-started rotation
    this.tetQ = new Float32Array(nT * 12);
    this.tetRot = new Float32Array(nT * 4);     // quaternion (x, y, z, w)
    this.tetFirm = new Float32Array(nT);
    this.tetVolK = new Float32Array(nT);
    for (let t = 0; t < nT; t++) {
      // the arms are firmest (so that two of them can carry the whole starfish rather than buckle), then the skin;
      // the clear jelly is the softest, and the dark star, set a little firmer, sits in between
      let fc = 0, vk = 0;
      for (let k = 0; k < 4; k++) { const r = this.region[tets[4 * t + k]]; fc += FIRM_OF[r] / 4; vk += VOLK_OF[r] / 4; }
      this.tetFirm[t] = fc; this.tetVolK[t] = vk; this.tetRot[4 * t + 3] = 1;
    }
    for (let b = 0; b < N; b++) this.setShape(b);

    // by rest position, the same for every starfish: the soles, which arm each node is in and how far out, the nodes
    // at the root and at the end of every arm, and how far forward a node is
    const G = { floor: [], root: [], tip: [], arm: [], hindL: [], hindR: [] };
    this.xi = new Float32Array(n1);
    for (let k = 0; k < ARMS; k++) { G.root.push([]); G.tip.push([]); G.arm.push([]); }
    for (let i = 0; i < n1; i++) {
      const x = mesh.rest[3 * i], y = mesh.rest[3 * i + 1], z = mesh.rest[3 * i + 2], k = armOf(x, z), s = x * ARM_DIR[k][0] + z * ARM_DIR[k][1];
      if (y < 0.004) G.floor.push(i);
      if (s > SHAPE.root) G.arm[k].push(i);
      if (s > 0.12 && s < 0.3) G.root[k].push(i);
      if (s > 0.58) { G.tip[k].push(i); if (k === 0) G.hindR.push(i); if (k === 4) G.hindL.push(i); }
      this.xi[i] = Math.max(-1, Math.min(1, x / 0.6));
    }
    this.groups = G;
    // where every node of an arm goes when that arm is cut to a stub, as a place in the whole body
    {
      const short = { curl: [0, 0, 0, 0, 0], swirl: [0, 0, 0, 0, 0], len: Array(ARMS).fill(STUB), hump: 0 }, o = [0, 0, 0], to = new Float32Array(3 * n1);
      for (let i = 0; i < n1; i++) { posePoint(mesh.rest[3 * i], mesh.rest[3 * i + 1], mesh.rest[3 * i + 2], 0, 0, o, short); to.set(o, 3 * i); }
      this.stubAt = embed(mesh.rest, mesh.tets, to);
      // and the beads of a loose arm, along the middle of each
      const pts = [];
      for (let k = 0; k < ARMS; k++) for (let j = 0; j < LINKS; j++) { const s = SHAPE.root + 0.02 + (SHAPE.reach - 0.03 - SHAPE.root - 0.02) * j / (LINKS - 1); pts.push(s * ARM_DIR[k][0], POSE.y0, s * ARM_DIR[k][1]); }
      this.beadAt = embed(mesh.rest, mesh.tets, new Float32Array(pts));
    }

    // parameters (tuned in sim units: metres-ish, seconds)
    this.gravity = -9.81;
    this.firmness = opts.firmness ?? 0.5;   // 0..1 UI value
    this.damping = opts.damping ?? 0.45;    // 0..1 UI value
    this.substeps = 10;
    this.stepDt = 1 / 60;
    this.friction = 0.55;
    this.floorY = 0;
    this.maxSpeed = 12;

    // grab state
    this.grabIdx = new Int32Array(n);
    this.grabW = new Float32Array(n);
    this.grabOff = new Float32Array(n * 3);
    this.grabN = 0;
    this.grabTarget = new Float32Array(3);
    this.grabRot = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    this.grabbing = false;
    this.grabBody = -1;

    this.pairs = [];
    this.time = 0;
    this.reset(0);
  }

  tetVol(p, t) {
    const T = this.tets;
    const a = T[4 * t], b = T[4 * t + 1], c = T[4 * t + 2], d = T[4 * t + 3];
    const ax = p[3 * a], ay = p[3 * a + 1], az = p[3 * a + 2];
    const b0 = p[3 * b] - ax, b1 = p[3 * b + 1] - ay, b2 = p[3 * b + 2] - az;
    const c0 = p[3 * c] - ax, c1 = p[3 * c + 1] - ay, c2 = p[3 * c + 2] - az;
    const d0 = p[3 * d] - ax, d1 = p[3 * d + 1] - ay, d2 = p[3 * d + 2] - az;
    return (b0 * (c1 * d2 - c2 * d1) - b1 * (c0 * d2 - c2 * d0) + b2 * (c0 * d1 - c1 * d0)) / 6;
  }

  // tetrahedra of starfish b take their rest shape and rest volume from `shape` (after it is posed)
  setShape(b) {
    const B = this.bodies[b], { tets, mass, tetQ, restVol, shape: S } = this;
    let dv = 0;
    for (let t = B.t0; t < B.t0 + this.nT1; t++) {
      let M = 0, cx = 0, cy = 0, cz = 0;
      for (let k = 0; k < 4; k++) { const v = tets[4 * t + k], m = mass[v]; M += m; cx += S[3 * v] * m; cy += S[3 * v + 1] * m; cz += S[3 * v + 2] * m; }
      cx /= M; cy /= M; cz /= M;
      for (let k = 0; k < 4; k++) { const v = 3 * tets[4 * t + k]; tetQ[12 * t + 3 * k] = S[v] - cx; tetQ[12 * t + 3 * k + 1] = S[v + 1] - cy; tetQ[12 * t + 3 * k + 2] = S[v + 2] - cz; }
      const V = this.tetVol(S, t);
      dv += V - restVol[t]; restVol[t] = V;
    }
    this.totalRestVolume += dv;
  }
  // re-pose starfish b: a = 0 as it lies … 1 stood up as a star; wave = its side arms waving; E = how each arm is bent and
  // how long it is, and how humped the disc
  pose(b, a, wave, E = REST_E, moved = true) {
    const B = this.bodies[b];
    if (!moved && Math.abs(a - B.poseA) < 1e-4 && Math.abs(wave - B.poseWave) < 1e-3) return;
    B.poseA = a; B.poseWave = wave;
    const s = B.scale, R0 = this.rest0, S = this.shape, o = [0, 0, 0];
    for (let i = B.p0; i < B.p0 + this.n1; i++) {
      posePoint(R0[3 * i], R0[3 * i + 1], R0[3 * i + 2], a, wave, o, E);
      S[3 * i] = o[0] * s; S[3 * i + 1] = o[1] * s; S[3 * i + 2] = o[2] * s;
    }
    this.setShape(b);
  }
  // how high the middle of starfish b would be if it were turned by R and its lowest part just touched the table
  support(b, R) {
    const B = this.bodies[b], { shape: S, mass } = this;
    let M = 0, cx = 0, cy = 0, cz = 0, lo = 1e9;
    for (let i = B.p0; i < B.p0 + this.n1; i++) {
      const m = mass[i], k = 3 * i; M += m; cx += S[k] * m; cy += S[k + 1] * m; cz += S[k + 2] * m;
      lo = Math.min(lo, R[3] * S[k] + R[4] * S[k + 1] + R[5] * S[k + 2]);
    }
    return (R[3] * cx + R[4] * cy + R[5] * cz) / M - lo;
  }
  // how fast starfish b is turning: the rigid spin that carries the angular momentum its particles have
  omega(b) {
    const B = this.bodies[b], { x, v, mass } = this, c = B.c;
    let hx = 0, hy = 0, hz = 0, ixx = 0, iyy = 0, izz = 0, ixy = 0, ixz = 0, iyz = 0;
    for (let i = B.p0; i < B.p0 + this.n1; i++) {
      const m = mass[i], k = 3 * i, rx = x[k] - c[0], ry = x[k + 1] - c[1], rz = x[k + 2] - c[2], vx = v[k], vy = v[k + 1], vz = v[k + 2];
      hx += m * (ry * vz - rz * vy); hy += m * (rz * vx - rx * vz); hz += m * (rx * vy - ry * vx);
      ixx += m * (ry * ry + rz * rz); iyy += m * (rx * rx + rz * rz); izz += m * (rx * rx + ry * ry); ixy -= m * rx * ry; ixz -= m * rx * rz; iyz -= m * ry * rz;
    }
    const I = inv3([ixx, ixy, ixz, ixy, iyy, iyz, ixz, iyz, izz]);
    return [I[0] * hx + I[1] * hy + I[2] * hz, I[3] * hx + I[4] * hy + I[5] * hz, I[6] * hx + I[7] * hy + I[8] * hz];
  }

  // ── arms coming off ──
  // how long each arm of starfish b is now, over how long it should be
  stretch(b, len) {
    const B = this.bodies[b], G = this.groups, x = this.x, mid = l => { const c = [0, 0, 0]; for (const i of l) for (let d = 0; d < 3; d++) c[d] += x[3 * (B.p0 + i) + d] / l.length; return c; };
    return len.map((l, k) => { if (l < 0.8) return 0; const r = mid(G.root[k]), t = mid(G.tip[k]); return Math.hypot(t[0] - r[0], t[1] - r[1], t[2] - r[2]) / (0.44 * B.scale); });
  }
  // cut arm k of starfish b to a stub where it is: its nodes are carried back to the places a stub's would have in the body as
  // it is bent now, so nothing is torn or flung. Gives back where the arm was, bead by bead.
  stub(b, k) {
    const B = this.bodies[b], { x, v, prev, tets, stubAt: E, beadAt: Q } = this, x0 = x.slice(3 * B.p0, 3 * (B.p0 + this.n1)), v0 = v.slice(3 * B.p0, 3 * (B.p0 + this.n1));
    const at = (A, i, from) => { const o = [0, 0, 0], t = 4 * A.tetOf[i]; for (let c = 0; c < 4; c++) { const q = 3 * tets[t + c], w = A.w[4 * i + c]; for (let d = 0; d < 3; d++) o[d] += from[q + d] * w; } return o; };
    const pts = [], vel = []; for (let j = 0; j < LINKS; j++) { pts.push(at(Q, k * LINKS + j, x0)); vel.push(at(Q, k * LINKS + j, v0).map(c => Math.max(-6, Math.min(6, c)))); }
    for (const i of this.groups.arm[k]) { const p = at(E, i, x0), u = at(E, i, v0); for (let d = 0; d < 3; d++) { const q = 3 * (B.p0 + i) + d; x[q] = prev[q] = p[d]; v[q] = 0.3 * u[d]; } }
    return { pts, vel };
  }

  // put starfish b down at `at` (x, z) facing `yaw`, `drop` above the table, flat and at rest
  place(b, drop = 0.35, at = null, yaw = null) {
    const B = this.bodies[b];
    this.pose(b, 0, 0); B.mu = 1;
    const psi = yaw ?? B.yaw, ox = (at ?? B.home)[0], oz = (at ?? B.home)[1], c = Math.cos(psi), s = Math.sin(psi), S = this.shape;
    for (let i = B.p0; i < B.p0 + this.n1; i++) {
      const lx = S[3 * i], ly = S[3 * i + 1], lz = S[3 * i + 2];
      this.x[3 * i] = ox + lx * c + lz * s;
      this.x[3 * i + 1] = ly + drop;
      this.x[3 * i + 2] = oz - lx * s + lz * c;
      this.prev[3 * i] = this.x[3 * i]; this.prev[3 * i + 1] = this.x[3 * i + 1]; this.prev[3 * i + 2] = this.x[3 * i + 2];
      this.v[3 * i] = 0; this.v[3 * i + 1] = 0; this.v[3 * i + 2] = 0;
    }
    const qy = Math.sin(psi / 2), qw = Math.cos(psi / 2);
    for (let t = B.t0; t < B.t0 + this.nT1; t++) { this.tetRot[4 * t] = 0; this.tetRot[4 * t + 1] = qy; this.tetRot[4 * t + 2] = 0; this.tetRot[4 * t + 3] = qw; }
    B.q[0] = 0; B.q[1] = qy; B.q[2] = 0; B.q[3] = qw;
    this.frame(b);
  }
  reset(drop = 0.35) {
    this.endGrab();
    for (let b = 0; b < this.N; b++) this.place(b, drop > 0 ? drop + 0.12 * b : 0);
    this.bounds();
  }

  // stiffness mapping: firmness 0..1 → edge compliance (log scale)
  shapeCompliance() { return Math.exp(Math.log(3.0) + (Math.log(0.05) - Math.log(3.0)) * this.firmness); }
  volCompliance() { return 1e-4 * (1 - 0.7 * this.firmness); }
  // damping 0..1 → rate (1/s) of relative-velocity decay along edges
  dampRate() { return 2 + 40 * this.damping * this.damping; }

  centroid() {
    let x = 0, y = 0, z = 0, m = 0;
    for (let i = 0; i < this.n; i++) {
      const w = this.mass[i]; m += w;
      x += this.x[3 * i] * w; y += this.x[3 * i + 1] * w; z += this.x[3 * i + 2] * w;
    }
    return [x / m, y / m, z / m];
  }

  // ── what a starfish knows of itself ──
  // its middle, how fast that is moving, and the rotation that best carries its (posed) rest shape onto its
  // particles: R's first column is the way it faces, its second the way its back points
  frame(b) {
    const B = this.bodies[b], { x, v, mass, shape: S } = this, i0 = B.p0, i1 = i0 + this.n1;
    let M = 0, cx = 0, cy = 0, cz = 0, sx = 0, sy = 0, sz = 0, vx = 0, vy = 0, vz = 0;
    for (let i = i0; i < i1; i++) {
      const m = mass[i], k = 3 * i; M += m;
      cx += x[k] * m; cy += x[k + 1] * m; cz += x[k + 2] * m;
      sx += S[k] * m; sy += S[k + 1] * m; sz += S[k + 2] * m;
      vx += v[k] * m; vy += v[k + 1] * m; vz += v[k + 2] * m;
    }
    cx /= M; cy /= M; cz /= M; sx /= M; sy /= M; sz /= M;
    B.c[0] = cx; B.c[1] = cy; B.c[2] = cz;
    B.vc[0] = vx / M; B.vc[1] = vy / M; B.vc[2] = vz / M;
    B.speed = Math.hypot(B.vc[0], B.vc[1], B.vc[2]);
    const f = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = i0; i < i1; i++) {
      const m = mass[i], k = 3 * i;
      const px = (x[k] - cx) * m, py = (x[k + 1] - cy) * m, pz = (x[k + 2] - cz) * m;
      const q0 = S[k] - sx, q1 = S[k + 1] - sy, q2 = S[k + 2] - sz;
      f[0] += px * q0; f[1] += px * q1; f[2] += px * q2; f[3] += py * q0; f[4] += py * q1; f[5] += py * q2; f[6] += pz * q0; f[7] += pz * q1; f[8] += pz * q2;
    }
    fitRotation(f, B.q, B.R, 6);
  }
  // the box round each starfish
  bounds() {
    const x = this.x;
    for (const B of this.bodies) {
      const lo = B.lo, hi = B.hi;
      lo[0] = lo[1] = lo[2] = 1e9; hi[0] = hi[1] = hi[2] = -1e9;
      for (let k = 3 * B.p0; k < 3 * (B.p0 + this.n1); k += 3) for (let d = 0; d < 3; d++) { const q = x[k + d]; if (q < lo[d]) lo[d] = q; if (q > hi[d]) hi[d] = q; }
    }
  }
  // how much of its soles is on the table (0 … 1)
  grounded(b) {
    const G = this.groups.floor, p0 = this.bodies[b].p0, x = this.x;
    let k = 0;
    for (const i of G) if (x[3 * (p0 + i) + 1] < 0.02) k++;
    return k / Math.max(1, G.length);
  }

  // ── pushes: all a jelly starfish has for muscles ──
  // every particle of starfish b gets v += lin + ang × (x − c), and `lift` more upward speed the further forward it is
  kick(b, lin, ang, lift = 0) {
    const B = this.bodies[b], { x, v, xi } = this, c = B.c;
    for (let i = 0; i < this.n1; i++) {
      const k = 3 * (B.p0 + i), rx = x[k] - c[0], ry = x[k + 1] - c[1], rz = x[k + 2] - c[2];
      v[k] += lin[0] + ang[1] * rz - ang[2] * ry;
      v[k + 1] += lin[1] + ang[2] * rx - ang[0] * rz + lift * xi[i];
      v[k + 2] += lin[2] + ang[0] * ry - ang[1] * rx;
    }
  }
  // ── grabbing (one starfish at a time: `body`, or whichever the nearest particle belongs to) ──
  beginGrab(hit, radius = 0.4, body = -1) {
    this.grabN = 0;
    let nearest = -1, nd = Infinity;
    for (let i = 0; i < this.n; i++) {
      if (body >= 0 && this.bodyOf[i] !== body) continue;
      const d = Math.hypot(this.x[3 * i] - hit[0], this.x[3 * i + 1] - hit[1], this.x[3 * i + 2] - hit[2]);
      if (d < nd) { nd = d; nearest = i; }
    }
    if (nearest < 0) return;
    const who = this.bodyOf[nearest], B = this.bodies[who];
    for (let i = B.p0; i < B.p0 + this.n1; i++) {
      const dx = this.x[3 * i] - hit[0], dy = this.x[3 * i + 1] - hit[1], dz = this.x[3 * i + 2] - hit[2];
      const d = Math.hypot(dx, dy, dz);
      if (d < radius) {
        const f = 1 - d / radius;
        const k = this.grabN++;
        this.grabIdx[k] = i; this.grabW[k] = f * f * (3 - 2 * f);
        this.grabOff[3 * k] = dx; this.grabOff[3 * k + 1] = dy; this.grabOff[3 * k + 2] = dz;
      }
    }
    if (this.grabN === 0) {
      this.grabIdx[0] = nearest; this.grabW[0] = 1;
      this.grabOff[0] = this.x[3 * nearest] - hit[0]; this.grabOff[1] = this.x[3 * nearest + 1] - hit[1]; this.grabOff[2] = this.x[3 * nearest + 2] - hit[2];
      this.grabN = 1;
    }
    this.grabTarget.set(hit);
    this.grabStart = Float32Array.from(hit);
    this.grabRot.set([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    this.grabbing = true;
    this.grabBody = who;
  }
  moveGrab(target, rot) {
    this.grabTarget.set(target);
    // bounded reach: a strong stretch, never an unbounded one
    const dx = target[0] - this.grabStart[0], dy = target[1] - this.grabStart[1], dz = target[2] - this.grabStart[2];
    const d = Math.hypot(dx, dy, dz), maxReach = 2.2;
    if (d > maxReach) { const k = maxReach / d; this.grabTarget[0] = this.grabStart[0] + dx * k; this.grabTarget[1] = this.grabStart[1] + dy * k; this.grabTarget[2] = this.grabStart[2] + dz * k; }
    if (rot) this.grabRot.set(rot);
    // never drive the held patch into the floor: lift the whole patch instead of crushing it
    const R = this.grabRot;
    let lowest = Infinity;
    for (let k = 0; k < this.grabN; k++) lowest = Math.min(lowest, R[3] * this.grabOff[3 * k] + R[4] * this.grabOff[3 * k + 1] + R[5] * this.grabOff[3 * k + 2]);
    if (Number.isFinite(lowest)) this.grabTarget[1] = Math.max(this.grabTarget[1], this.floorY + 0.004 - lowest);
  }
  endGrab() { this.grabbing = false; this.grabN = 0; this.grabBody = -1; }

  // ── starfish against each other: pairs of lattice nodes from different starfish that are near enough to touch ──
  buildContacts() {
    const P = this.pairs, x = this.x, rad = this.rad, n1 = this.n1;
    P.length = 0;
    for (let a = 0; a < this.N; a++) for (let b = a + 1; b < this.N; b++) {
      const A = this.bodies[a], B = this.bodies[b], lo = [0, 0, 0], hi = [0, 0, 0];
      let apart = false;
      for (let d = 0; d < 3; d++) { lo[d] = Math.max(A.lo[d], B.lo[d]) - 0.12; hi[d] = Math.min(A.hi[d], B.hi[d]) + 0.12; if (lo[d] > hi[d]) apart = true; }
      if (apart) continue;
      const la = [], lb = [];
      for (const [Q, l] of [[A, la], [B, lb]]) for (let i = Q.p0; i < Q.p0 + n1; i++) {
        const k = 3 * i;
        if (x[k] > lo[0] && x[k] < hi[0] && x[k + 1] > lo[1] && x[k + 1] < hi[1] && x[k + 2] > lo[2] && x[k + 2] < hi[2]) l.push(i);
      }
      for (const i of la) for (const j of lb) {
        const dx = x[3 * j] - x[3 * i], dy = x[3 * j + 1] - x[3 * i + 1], dz = x[3 * j + 2] - x[3 * i + 2], rs = rad[i] + rad[j] + 0.05;
        if (dx * dx + dy * dy + dz * dz < rs * rs) P.push(i, j);
      }
    }
  }
  solveContacts() {
    const P = this.pairs, { x, rad, invMass } = this;
    for (let k = 0; k < P.length; k += 2) {
      const i = P[k], j = P[k + 1], I = 3 * i, J = 3 * j;
      const dx = x[J] - x[I], dy = x[J + 1] - x[I + 1], dz = x[J + 2] - x[I + 2], rs = rad[i] + rad[j];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= rs * rs || d2 < 1e-12) continue;
      // a soft push, a third of the overlap each substep: jelly on jelly gives before it shoves
      const d = Math.sqrt(d2), wi = invMass[i], wj = invMass[j], s = 0.35 * (rs - d) / (d * (wi + wj));
      x[I] -= dx * s * wi; x[I + 1] -= dy * s * wi; x[I + 2] -= dz * s * wi;
      x[J] += dx * s * wj; x[J + 1] += dy * s * wj; x[J + 2] += dz * s * wj;
    }
  }

  // Each tetrahedron's rotation is tracked from one substep to the next, and trails a turning body by a hair; pulling
  // the tets toward those trailing rotations bleeds off the body's spin, as if it turned in syrup. Forces inside a
  // body cannot change its angular momentum, so each starfish's is measured before the tet solve (give = false) and
  // handed back after it (give = true) as one small rigid turn about its middle.
  spin(give) {
    const { x, prev, mass } = this;
    for (const B of this.bodies) {
      const i0 = B.p0, i1 = i0 + this.n1;
      let M = 0, cx = 0, cy = 0, cz = 0;
      for (let i = i0; i < i1; i++) { const m = mass[i], k = 3 * i; M += m; cx += x[k] * m; cy += x[k + 1] * m; cz += x[k + 2] * m; }
      cx /= M; cy /= M; cz /= M;
      let hx = 0, hy = 0, hz = 0, ixx = 0, iyy = 0, izz = 0, ixy = 0, ixz = 0, iyz = 0;
      for (let i = i0; i < i1; i++) {
        const m = mass[i], k = 3 * i, rx = x[k] - cx, ry = x[k + 1] - cy, rz = x[k + 2] - cz;
        const dx = x[k] - prev[k], dy = x[k + 1] - prev[k + 1], dz = x[k + 2] - prev[k + 2];
        hx += m * (ry * dz - rz * dy); hy += m * (rz * dx - rx * dz); hz += m * (rx * dy - ry * dx);
        if (give) { ixx += m * (ry * ry + rz * rz); iyy += m * (rx * rx + rz * rz); izz += m * (rx * rx + ry * ry); ixy -= m * rx * ry; ixz -= m * rx * rz; iyz -= m * ry * rz; }
      }
      if (!give) { B.hx = hx; B.hy = hy; B.hz = hz; continue; }
      const I = inv3([ixx, ixy, ixz, ixy, iyy, iyz, ixz, iyz, izz]);
      const ex = B.hx - hx, ey = B.hy - hy, ez = B.hz - hz;
      const px = I[0] * ex + I[1] * ey + I[2] * ez, py = I[3] * ex + I[4] * ey + I[5] * ez, pz = I[6] * ex + I[7] * ey + I[8] * ez;
      if (!Number.isFinite(px + py + pz)) continue;
      for (let i = i0; i < i1; i++) {
        const k = 3 * i, rx = x[k] - cx, ry = x[k + 1] - cy, rz = x[k + 2] - cz;
        x[k] += py * rz - pz * ry; x[k + 1] += pz * rx - px * rz; x[k + 2] += px * ry - py * rx;
      }
    }
  }

  // ── simulation ──
  step() {
    const sub = this.substeps;
    const dt = this.stepDt / sub;
    this.bounds();
    this.buildContacts();
    for (let s = 0; s < sub; s++) this.substep(dt);
    this.time += this.stepDt;
    const { v, mass, x } = this;
    for (const B of this.bodies) {
      const i0 = B.p0, i1 = i0 + this.n1;
      // settling: once a starfish is nearly still, bleed off the last residual jitter
      if (!(this.grabbing && this.grabBody === B.b)) {
        let e = 0;
        for (let i = i0; i < i1; i++) { const k = 3 * i; e += 0.5 * mass[i] * (v[k] * v[k] + v[k + 1] * v[k + 1] + v[k + 2] * v[k + 2]); }
        const ke = e / B.mass; // ≈ ½ v²
        if (ke < 2e-3) {
          const f = Math.max(0.86, 1 - 0.14 * (1 - ke / 2e-3));
          for (let k = 3 * i0; k < 3 * i1; k++) v[k] *= f;
        }
      }
      // safety: any non-finite value → put that starfish back, gently
      for (let k = 3 * i0; k < 3 * i1; k += 97) if (!Number.isFinite(x[k])) { if (this.grabBody === B.b) this.endGrab(); this.place(B.b, 0.2); break; }
    }
  }

  substep(dt) {
    const { x, prev, v, n } = this;
    const g = this.gravity * dt;
    // light air drag; while held, the hand steadies that starfish a little more
    const air = Math.exp(-0.08 * dt), held = Math.exp(-2.5 * dt), gb = this.grabbing ? this.grabBody : -1, bodyOf = this.bodyOf;
    for (let i = 0; i < n; i++) {
      const k = 3 * i, a = bodyOf[i] === gb ? held : air;
      v[k + 1] += g;
      v[k] *= a; v[k + 1] *= a; v[k + 2] *= a;
      prev[k] = x[k]; prev[k + 1] = x[k + 1]; prev[k + 2] = x[k + 2];
      x[k] += v[k] * dt; x[k + 1] += v[k + 1] * dt; x[k + 2] += v[k + 2] * dt;
    }
    if (this.grabbing) this.solveGrab(dt);
    this.spin(false);
    this.solveTets(dt);
    this.spin(true);
    this.solveVolumes(dt);
    if (this.pairs.length) this.solveContacts();
    this.solveFloor();
    const inv = 1 / dt, vmax = this.maxSpeed;
    for (let i = 0; i < 3 * n; i += 3) {
      let vx = (x[i] - prev[i]) * inv, vy = (x[i + 1] - prev[i + 1]) * inv, vz = (x[i + 2] - prev[i + 2]) * inv;
      const sp = Math.hypot(vx, vy, vz);
      if (sp > vmax) { const f = vmax / sp; vx *= f; vy *= f; vz *= f; }
      v[i] = vx; v[i + 1] = vy; v[i + 2] = vz;
    }
    this.dampEdges(dt);
  }

  solveGrab(dt) {
    const { x, invMass } = this;
    const a = 2e-6 / (dt * dt);
    const R = this.grabRot, T = this.grabTarget;
    for (let k = 0; k < this.grabN; k++) {
      const i = this.grabIdx[k], w = invMass[i];
      const ox = this.grabOff[3 * k], oy = this.grabOff[3 * k + 1], oz = this.grabOff[3 * k + 2];
      const tx = T[0] + R[0] * ox + R[1] * oy + R[2] * oz;
      const ty = Math.max(T[1] + R[3] * ox + R[4] * oy + R[5] * oz, this.floorY + 0.005);
      const tz = T[2] + R[6] * ox + R[7] * oy + R[8] * oz;
      let f = this.grabW[k] * w / (w + a);
      // pressing down near the table: yield instead of crushing the jelly underneath
      if (ty < x[3 * i + 1] && ty < 0.45) f *= Math.max(0.12, ty / 0.45);
      x[3 * i] += (tx - x[3 * i]) * f;
      x[3 * i + 1] += (ty - x[3 * i + 1]) * f;
      x[3 * i + 2] += (tz - x[3 * i + 2]) * f;
    }
  }

  // Per-tet co-rotational shape matching: find the rotation that best maps the rest tet onto the
  // current one (Müller et al. 2016, warm-started quaternion), then pull the four corners toward the
  // rotated rest shape with XPBD compliance. Inverted tets are always pushed back to a proper shape.
  solveTets(dt) {
    const { x, tets, tetQ, tetRot: Q, tetFirm, mass } = this;
    const base = this.shapeCompliance() / (dt * dt);
    for (let t = 0; t < this.nT; t++) {
      const a = 3 * tets[4 * t], b = 3 * tets[4 * t + 1], c = 3 * tets[4 * t + 2], d = 3 * tets[4 * t + 3];
      const ma = mass[a / 3], mb = mass[b / 3], mc = mass[c / 3], md = mass[d / 3];
      const M = ma + mb + mc + md;
      const cx = (x[a] * ma + x[b] * mb + x[c] * mc + x[d] * md) / M;
      const cy = (x[a + 1] * ma + x[b + 1] * mb + x[c + 1] * mc + x[d + 1] * md) / M;
      const cz = (x[a + 2] * ma + x[b + 2] * mb + x[c + 2] * mc + x[d + 2] * md) / M;
      const T = 12 * t;
      // A = Σ m p qᵀ (mass-weighted covariance of current vs rest, both about their centroids)
      let f00 = 0, f01 = 0, f02 = 0, f10 = 0, f11 = 0, f12 = 0, f20 = 0, f21 = 0, f22 = 0;
      {
        let px = (x[a] - cx) * ma, py = (x[a + 1] - cy) * ma, pz = (x[a + 2] - cz) * ma;
        let q0 = tetQ[T], q1 = tetQ[T + 1], q2 = tetQ[T + 2];
        f00 += px * q0; f01 += px * q1; f02 += px * q2; f10 += py * q0; f11 += py * q1; f12 += py * q2; f20 += pz * q0; f21 += pz * q1; f22 += pz * q2;
        px = (x[b] - cx) * mb; py = (x[b + 1] - cy) * mb; pz = (x[b + 2] - cz) * mb; q0 = tetQ[T + 3]; q1 = tetQ[T + 4]; q2 = tetQ[T + 5];
        f00 += px * q0; f01 += px * q1; f02 += px * q2; f10 += py * q0; f11 += py * q1; f12 += py * q2; f20 += pz * q0; f21 += pz * q1; f22 += pz * q2;
        px = (x[c] - cx) * mc; py = (x[c + 1] - cy) * mc; pz = (x[c + 2] - cz) * mc; q0 = tetQ[T + 6]; q1 = tetQ[T + 7]; q2 = tetQ[T + 8];
        f00 += px * q0; f01 += px * q1; f02 += px * q2; f10 += py * q0; f11 += py * q1; f12 += py * q2; f20 += pz * q0; f21 += pz * q1; f22 += pz * q2;
        px = (x[d] - cx) * md; py = (x[d + 1] - cy) * md; pz = (x[d + 2] - cz) * md; q0 = tetQ[T + 9]; q1 = tetQ[T + 10]; q2 = tetQ[T + 11];
        f00 += px * q0; f01 += px * q1; f02 += px * q2; f10 += py * q0; f11 += py * q1; f12 += py * q2; f20 += pz * q0; f21 += pz * q1; f22 += pz * q2;
      }
      let qx = Q[4 * t], qy = Q[4 * t + 1], qz = Q[4 * t + 2], qw = Q[4 * t + 3];
      let r00, r01, r02, r10, r11, r12, r20, r21, r22;
      for (let it = 0; it < 2; it++) {
        r00 = 1 - 2 * (qy * qy + qz * qz); r01 = 2 * (qx * qy - qw * qz); r02 = 2 * (qx * qz + qw * qy);
        r10 = 2 * (qx * qy + qw * qz); r11 = 1 - 2 * (qx * qx + qz * qz); r12 = 2 * (qy * qz - qw * qx);
        r20 = 2 * (qx * qz - qw * qy); r21 = 2 * (qy * qz + qw * qx); r22 = 1 - 2 * (qx * qx + qy * qy);
        const ox = (r10 * f20 - r20 * f10) + (r11 * f21 - r21 * f11) + (r12 * f22 - r22 * f12);
        const oy = (r20 * f00 - r00 * f20) + (r21 * f01 - r01 * f21) + (r22 * f02 - r02 * f22);
        const oz = (r00 * f10 - r10 * f00) + (r01 * f11 - r11 * f01) + (r02 * f12 - r12 * f02);
        const den = Math.abs(r00 * f00 + r10 * f10 + r20 * f20 + r01 * f01 + r11 * f11 + r21 * f21 + r02 * f02 + r12 * f12 + r22 * f22) + 1e-12;
        const wx = ox / den, wy = oy / den, wz = oz / den;
        const w = Math.sqrt(wx * wx + wy * wy + wz * wz);
        if (w < 1e-6) break;
        // small-angle quaternion step (renormalised below); large jumps are clamped
        const sc = w > 1 ? 0.5 / w : 0.5;
        const ax = wx * sc, ay = wy * sc, az = wz * sc, cs = 1;
        const nx = cs * qx + ax * qw + ay * qz - az * qy;
        const ny = cs * qy - ax * qz + ay * qw + az * qx;
        const nz = cs * qz + ax * qy - ay * qx + az * qw;
        const nw = cs * qw - ax * qx - ay * qy - az * qz;
        const nl = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
        qx = nx * nl; qy = ny * nl; qz = nz * nl; qw = nw * nl;
      }
      r00 = 1 - 2 * (qy * qy + qz * qz); r01 = 2 * (qx * qy - qw * qz); r02 = 2 * (qx * qz + qw * qy);
      r10 = 2 * (qx * qy + qw * qz); r11 = 1 - 2 * (qx * qx + qz * qz); r12 = 2 * (qy * qz - qw * qx);
      r20 = 2 * (qx * qz - qw * qy); r21 = 2 * (qy * qz + qw * qx); r22 = 1 - 2 * (qx * qx + qy * qy);
      Q[4 * t] = qx; Q[4 * t + 1] = qy; Q[4 * t + 2] = qz; Q[4 * t + 3] = qw;
      // the same fraction for all four corners keeps linear and angular momentum intact
      const f = 1 / (1 + base * tetFirm[t] * M * 0.25);
      let q0 = tetQ[T], q1 = tetQ[T + 1], q2 = tetQ[T + 2];
      x[a] += (cx + r00 * q0 + r01 * q1 + r02 * q2 - x[a]) * f; x[a + 1] += (cy + r10 * q0 + r11 * q1 + r12 * q2 - x[a + 1]) * f; x[a + 2] += (cz + r20 * q0 + r21 * q1 + r22 * q2 - x[a + 2]) * f;
      q0 = tetQ[T + 3]; q1 = tetQ[T + 4]; q2 = tetQ[T + 5];
      x[b] += (cx + r00 * q0 + r01 * q1 + r02 * q2 - x[b]) * f; x[b + 1] += (cy + r10 * q0 + r11 * q1 + r12 * q2 - x[b + 1]) * f; x[b + 2] += (cz + r20 * q0 + r21 * q1 + r22 * q2 - x[b + 2]) * f;
      q0 = tetQ[T + 6]; q1 = tetQ[T + 7]; q2 = tetQ[T + 8];
      x[c] += (cx + r00 * q0 + r01 * q1 + r02 * q2 - x[c]) * f; x[c + 1] += (cy + r10 * q0 + r11 * q1 + r12 * q2 - x[c + 1]) * f; x[c + 2] += (cz + r20 * q0 + r21 * q1 + r22 * q2 - x[c + 2]) * f;
      q0 = tetQ[T + 9]; q1 = tetQ[T + 10]; q2 = tetQ[T + 11];
      x[d] += (cx + r00 * q0 + r01 * q1 + r02 * q2 - x[d]) * f; x[d + 1] += (cy + r10 * q0 + r11 * q1 + r12 * q2 - x[d + 1]) * f; x[d + 2] += (cz + r20 * q0 + r21 * q1 + r22 * q2 - x[d + 2]) * f;
    }
  }

  solveVolumes(dt) {
    const { x, invMass, tets, restVol } = this;
    const alpha0 = this.volCompliance() / (dt * dt);
    for (let t = 0; t < this.nT; t++) {
      const a = tets[4 * t], b = tets[4 * t + 1], c = tets[4 * t + 2], d = tets[4 * t + 3];
      const A = 3 * a, B = 3 * b, Cc = 3 * c, D = 3 * d;
      // gradients (Müller): g_a = (d-b)×(c-b), g_b = (c-a)×(d-a), g_c = (d-a)×(b-a), g_d = (b-a)×(c-a)
      const bax = x[B] - x[A], bay = x[B + 1] - x[A + 1], baz = x[B + 2] - x[A + 2];
      const cax = x[Cc] - x[A], cay = x[Cc + 1] - x[A + 1], caz = x[Cc + 2] - x[A + 2];
      const dax = x[D] - x[A], day = x[D + 1] - x[A + 1], daz = x[D + 2] - x[A + 2];
      const dbx = x[D] - x[B], dby = x[D + 1] - x[B + 1], dbz = x[D + 2] - x[B + 2];
      const cbx = x[Cc] - x[B], cby = x[Cc + 1] - x[B + 1], cbz = x[Cc + 2] - x[B + 2];
      const gax = dby * cbz - dbz * cby, gay = dbz * cbx - dbx * cbz, gaz = dbx * cby - dby * cbx;
      const gbx = cay * daz - caz * day, gby = caz * dax - cax * daz, gbz = cax * day - cay * dax;
      const gcx = day * baz - daz * bay, gcy = daz * bax - dax * baz, gcz = dax * bay - day * bax;
      const gdx = bay * caz - baz * cay, gdy = baz * cax - bax * caz, gdz = bax * cay - bay * cax;
      const V = (dax * gdx + day * gdy + daz * gdz) / 6;
      const wa = invMass[a], wb = invMass[b], wc = invMass[c], wd = invMass[d];
      const wsum = wa * (gax * gax + gay * gay + gaz * gaz) + wb * (gbx * gbx + gby * gby + gbz * gbz)
                 + wc * (gcx * gcx + gcy * gcy + gcz * gcz) + wd * (gdx * gdx + gdy * gdy + gdz * gdz);
      if (wsum < 1e-12) continue;
      const r0 = restVol[t];
      // anti-inversion: elements far below rest volume get a rigid (compliance-free) correction
      const alpha = V < 0.25 * r0 ? 0 : alpha0 * this.tetVolK[t];
      const C = 6 * (V - r0);
      let s = -C / (wsum + alpha);
      x[A] += gax * s * wa; x[A + 1] += gay * s * wa; x[A + 2] += gaz * s * wa;
      x[B] += gbx * s * wb; x[B + 1] += gby * s * wb; x[B + 2] += gbz * s * wb;
      x[Cc] += gcx * s * wc; x[Cc + 1] += gcy * s * wc; x[Cc + 2] += gcz * s * wc;
      x[D] += gdx * s * wd; x[D + 1] += gdy * s * wd; x[D + 2] += gdz * s * wd;
    }
  }

  solveFloor() {
    const { x, prev, n, bodyOf, bodies } = this;
    const fy = this.floorY;
    for (let i = 0; i < n; i++) {
      const k = 3 * i;
      const pen = fy - x[k + 1];
      if (pen <= 0) continue;
      x[k + 1] = fy;
      // Coulomb-style positional friction
      const dx = x[k] - prev[k], dz = x[k + 2] - prev[k + 2];
      const dl = Math.hypot(dx, dz);
      if (dl < 1e-12) continue;
      const mu = this.friction * bodies[bodyOf[i]].mu;
      // static friction for micro-slip, kinetic friction otherwise (never locks in large strain)
      const f = dl < mu * pen ? 1 : mu * pen / dl;
      x[k] -= dx * f; x[k + 2] -= dz * f;
    }
  }

  dampEdges(dt) {
    const { x, v, invMass, edges } = this;
    const k = 1 - Math.exp(-this.dampRate() * dt);
    for (let e = 0; e < this.nE; e++) {
      const i = edges[2 * e], j = edges[2 * e + 1];
      const I = 3 * i, J = 3 * j;
      let nx = x[J] - x[I], ny = x[J + 1] - x[I + 1], nz = x[J + 2] - x[I + 2];
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (l < 1e-9) continue;
      nx /= l; ny /= l; nz /= l;
      const rv = (v[J] - v[I]) * nx + (v[J + 1] - v[I + 1]) * ny + (v[J + 2] - v[I + 2]) * nz;
      const wi = invMass[i], wj = invMass[j], ws = wi + wj;
      const imp = rv * k / ws;
      v[I] += nx * imp * wi; v[I + 1] += ny * imp * wi; v[I + 2] += nz * imp * wi;
      v[J] -= nx * imp * wj; v[J + 1] -= ny * imp * wj; v[J + 2] -= nz * imp * wj;
    }
  }

  // ── diagnostics ──
  volumeRatio() {
    let s = 0;
    for (let t = 0; t < this.nT; t++) s += this.tetVol(this.x, t);
    return s / this.totalRestVolume;
  }
  minVolumeRatio() {
    let m = Infinity;
    for (let t = 0; t < this.nT; t++) m = Math.min(m, this.tetVol(this.x, t) / this.restVol[t]);
    return m;
  }
}

function inv3(m) { // row-major 3x3
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C, k = 1 / det;
  return [A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k];
}


// ─────────────────────────────────────────────────────────────
//  Cockles: small rigid balls, as far as the physics goes, kept out of sight until they are tossed onto the table. Each has an
//  orientation: it falls, lands, bounces, rolls and knocks into the others, and meets the starfish themselves, so
//  one can land on a starfish's back and roll down its flank, or be nosed along the table.
// ─────────────────────────────────────────────────────────────
class DropSet {
  constructor(list, sim) {
    this.sim = sim;
    this.n = list.length;
    this.list = list.map(A => ({
      home: A.p.slice(), r: A.r, mass: A.r * A.r * A.r * 4.19 * 1.3,
      hidden: true, free: false, held: false, x: A.p.slice(), v: [0, 0, 0], R: new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), w: [0, 0, 0],
      target: [0, 0, 0], sleep: 0, ghost: 0, touch: false, age: 0, shell: null,
    }));
    this.stamp = new Int32Array(sim.nT); this.stampN = 0;
    this.floorY = 0;
    this.freeCount = 0;
    this.box = [[0, 0, 0], [0, 0, 0]];
  }
  reset() {
    for (const A of this.list) { A.free = false; A.hidden = true; A.held = false; A.v = [0, 0, 0]; A.w = [0, 0, 0]; A.sleep = 0; }
    this.freeCount = 0;
  }
  count() { this.freeCount = this.list.reduce((s, q) => s + (q.free ? 1 : 0), 0); }

  // blow a drop out from x with velocity v and spin w
  release(i, x, v, w) {
    const A = this.list[i];
    A.free = true; A.hidden = false; A.held = false; A.shell = null;
    A.x = x.slice(); A.R.set([1, 0, 0, 0, 1, 0, 0, 0, 1]); A.v = v.slice(); A.w = w.slice();
    A.sleep = 0; A.ghost = 0.16; A.age = 0;
    this.count();
  }

  step(dt, subs = 3) {
    const h = dt / subs;
    // is any loose drop near a starfish? then the starfish' tetrahedra are binned for contact tests this step
    const x = this.sim.x, mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (let i = 0; i < x.length; i += 3) for (let d = 0; d < 3; d++) { mn[d] = Math.min(mn[d], x[i + d]); mx[d] = Math.max(mx[d], x[i + d]); }
    this.box = [mn, mx];
    // a cockle lying still is woken when a starfish on the move comes over it
    for (const A of this.list) if (A.free && !A.held && A.sleep > 0.6) for (const B of this.sim.bodies) {
      const m = A.r + 0.04;
      if (B.speed > 0.12 && A.x[0] > B.lo[0] - m && A.x[0] < B.hi[0] + m && A.x[1] < B.hi[1] + m && A.x[2] > B.lo[2] - m && A.x[2] < B.hi[2] + m) { A.sleep = 0; break; }
    }
    let near = false;
    for (const A of this.list) if (A.free && !(A.sleep > 0.6 && !A.held) && A.ghost <= 0.05 && this.nearBox(A)) { near = true; break; }
    if (near) this.binTets();
    for (let s = 0; s < subs; s++) this.substep(h, near);
  }
  nearBox(A) {
    const [mn, mx] = this.box, m = A.r + 0.05;
    return A.x[0] > mn[0] - m && A.x[0] < mx[0] + m && A.x[1] > mn[1] - m && A.x[1] < mx[1] + m && A.x[2] > mn[2] - m && A.x[2] < mx[2] + m;
  }
  // a uniform grid of the deformed tetrahedra's bounding boxes
  binTets() {
    const sim = this.sim, x = sim.x, T = sim.tets, cell = 0.2, g = new Map();
    for (let t = 0; t < sim.nT; t++) {
      let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
      for (let k = 0; k < 4; k++) { const v = 3 * T[4 * t + k]; x0 = Math.min(x0, x[v]); x1 = Math.max(x1, x[v]); y0 = Math.min(y0, x[v + 1]); y1 = Math.max(y1, x[v + 1]); z0 = Math.min(z0, x[v + 2]); z1 = Math.max(z1, x[v + 2]); }
      for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i++) for (let j = Math.floor(y0 / cell); j <= Math.floor(y1 / cell); j++) for (let k = Math.floor(z0 / cell); k <= Math.floor(z1 / cell); k++) {
        const K = (i + 512) * 1048576 + (j + 512) * 1024 + (k + 512); let l = g.get(K); if (!l) g.set(K, l = []); l.push(t);
      }
    }
    this.grid = g;
  }
  // where a ball (centre P, radius r) presses into a deformed starfish: carry its centre back to rest space through
  // the tetrahedron it is in (or nearest), ask the starfish's signed distance there, push out along the deformed normal
  bodyQuery(P, r) {
    const sim = this.sim, x = sim.x, X = sim.rest0, T = sim.tets, cell = 0.2;
    this.stampN++;
    let best = -1, bs = -1e9, bb = null;
    for (let i = Math.floor((P[0] - r) / cell); i <= Math.floor((P[0] + r) / cell); i++)
      for (let j = Math.floor((P[1] - r) / cell); j <= Math.floor((P[1] + r) / cell); j++)
        for (let k = Math.floor((P[2] - r) / cell); k <= Math.floor((P[2] + r) / cell); k++) {
          const l = this.grid.get((i + 512) * 1048576 + (j + 512) * 1024 + (k + 512)); if (!l) continue;
          for (const t of l) {
            if (this.stamp[t] === this.stampN) continue; this.stamp[t] = this.stampN;
            const a = 3 * T[4 * t];
            const m = [];
            for (let c = 1; c < 4; c++) { const v = 3 * T[4 * t + c]; m.push(x[v] - x[a], x[v + 1] - x[a + 1], x[v + 2] - x[a + 2]); }
            const Ds = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
            const I = inv3(Ds);
            const dx = P[0] - x[a], dy = P[1] - x[a + 1], dz = P[2] - x[a + 2];
            const b1 = I[0] * dx + I[1] * dy + I[2] * dz, b2 = I[3] * dx + I[4] * dy + I[5] * dz, b3 = I[6] * dx + I[7] * dy + I[8] * dz;
            const sc = Math.min(1 - b1 - b2 - b3, b1, b2, b3);
            if (sc > bs) { bs = sc; best = t; bb = [b1, b2, b3, Ds, I]; }
          }
        }
    if (best < 0 || bs < -0.8) return null;
    const t = best, a = 3 * T[4 * t], [b1, b2, b3, , I] = bb;
    const Dm = [];
    for (let c = 1; c < 4; c++) { const v = 3 * T[4 * t + c]; Dm.push(X[v] - X[a], X[v + 1] - X[a + 1], X[v + 2] - X[a + 2]); }
    const Q = [X[a] + Dm[0] * b1 + Dm[3] * b2 + Dm[6] * b3, X[a + 1] + Dm[1] * b1 + Dm[4] * b2 + Dm[7] * b3, X[a + 2] + Dm[2] * b1 + Dm[5] * b2 + Dm[8] * b3];
    const sd = animalSD(Q[0], Q[1], Q[2]) * sim.bodies[sim.bodyOf[T[4 * t]]].scale;
    if (sd >= r) return null;
    const g = sdGrad(animalSD, Q[0], Q[1], Q[2], 2e-3);
    const dg = [Dm[0] * g[0] + Dm[1] * g[1] + Dm[2] * g[2], Dm[3] * g[0] + Dm[4] * g[1] + Dm[5] * g[2], Dm[6] * g[0] + Dm[7] * g[1] + Dm[8] * g[2]];
    let n = [I[0] * dg[0] + I[3] * dg[1] + I[6] * dg[2], I[1] * dg[0] + I[4] * dg[1] + I[7] * dg[2], I[2] * dg[0] + I[5] * dg[1] + I[8] * dg[2]];
    const nl = Math.hypot(...n) || 1; n = n.map(q => q / nl);
    const w = [Math.max(0, 1 - b1 - b2 - b3), Math.max(0, b1), Math.max(0, b2), Math.max(0, b3)];
    return { n, pen: Math.min(r - sd, 0.08), t, w };
  }
  bodyContact(A, h) {
    const sim = this.sim, T = sim.tets, P = A.x, r = A.r;
    A.touch = false;
    const c = this.bodyQuery(P, r);
    if (!c) return;
    const { n, pen, t, w } = c;
    P[0] += n[0] * pen; P[1] += n[1] * pen; P[2] += n[2] * pen;
    A.touch = true;
    // the jelly's velocity there, and an exchange of momentum with its four corners
    const ws = w[0] + w[1] + w[2] + w[3] || 1;
    const vb = [0, 0, 0];
    for (let c = 0; c < 4; c++) { const v = 3 * T[4 * t + c]; for (let d = 0; d < 3; d++) vb[d] += sim.v[v + d] * w[c] / ws; }
    const rv = [A.v[0] - vb[0], A.v[1] - vb[1], A.v[2] - vb[2]], vn = rv[0] * n[0] + rv[1] * n[1] + rv[2] * n[2];
    if (vn < 0) {
      let mb = 0; for (let c = 0; c < 4; c++) mb += sim.mass[T[4 * t + c]] * w[c] / ws;
      // jelly on jelly: a soft, slightly sticky bounce
      const j0 = -(1 + (vn < -1.2 ? 0.3 : 0.08)) * vn / (1 / A.mass + 1 / mb);
      for (let d = 0; d < 3; d++) A.v[d] += n[d] * j0 / A.mass;
      for (let c = 0; c < 4; c++) { const v = 3 * T[4 * t + c], f = w[c] / ws; for (let d = 0; d < 3; d++) sim.v[v + d] -= n[d] * j0 / mb * f; }
    }
    // friction: slide less, roll more
    const tv = [A.v[0] - vb[0], A.v[1] - vb[1], A.v[2] - vb[2]], tn = tv[0] * n[0] + tv[1] * n[1] + tv[2] * n[2];
    const k = 1 - Math.exp(-5 * h);
    for (let d = 0; d < 3; d++) A.v[d] -= (tv[d] - tn * n[d]) * k;
    const rw = [n[1] * tv[2] - n[2] * tv[1], n[2] * tv[0] - n[0] * tv[2], n[0] * tv[1] - n[1] * tv[0]];
    for (let d = 0; d < 3; d++) A.w[d] += (-rw[d] / r - A.w[d]) * k;
  }
  substep(h, near) {
    const L = this.list, g = this.sim.gravity;
    for (const A of L) if (A.free && A.ghost > 0) A.ghost -= h;
    for (const A of L) {
      if (!A.free) continue;
      A.age += h;
      if (A.held) {
        // a soft spring to the finger: quick, but it still swings and lags
        const k = 260, c = 26;
        for (let d = 0; d < 3; d++) A.v[d] += ((A.target[d] - A.x[d]) * k - A.v[d] * c) * h;
        for (let d = 0; d < 3; d++) A.w[d] *= Math.exp(-4 * h);
      } else {
        if (A.sleep > 0.6) continue;
        A.v[1] += g * h;
        const air = Math.exp(-0.3 * h);
        for (let d = 0; d < 3; d++) A.v[d] *= air;
      }
      for (let d = 0; d < 3; d++) A.x[d] += A.v[d] * h;
      const wl = Math.hypot(A.w[0], A.w[1], A.w[2]);
      if (wl > 1e-6) rotateBy(A.R, A.w[0] / wl, A.w[1] / wl, A.w[2] / wl, wl * h);
      // the table: a gummy drop lands with a small bounce, then rolls and slows
      const r = A.r;
      if (A.x[1] < this.floorY + r) {
        A.x[1] = this.floorY + r;
        if (A.v[1] < 0) A.v[1] = A.v[1] < -0.9 ? -A.v[1] * 0.26 : 0;
        const rw = [A.v[2] / r, 0, -A.v[0] / r];
        const k = 1 - Math.exp(-14 * h);
        for (let d = 0; d < 3; d++) A.w[d] += (rw[d] - A.w[d]) * k;
        const roll = Math.exp(-3.6 * h);
        A.v[0] *= roll; A.v[2] *= roll;
      }
    }
    // knocks between loose drops
    for (let i = 0; i < L.length; i++) {
      const A = L[i]; if (!A.free) continue;
      for (let j = i + 1; j < L.length; j++) {
        const B = L[j]; if (!B.free) continue;
        const dx = B.x[0] - A.x[0], dy = B.x[1] - A.x[1], dz = B.x[2] - A.x[2], rr = A.r + B.r;
        if (Math.abs(dx) > rr || Math.abs(dy) > rr || Math.abs(dz) > rr) continue;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= rr * rr || d2 < 1e-12) continue;
        const d = Math.sqrt(d2), nx = dx / d, ny = dy / d, nz = dz / d, pen = rr - d;
        const wa = A.held ? 0 : 1 / A.mass, wb = B.held ? 0 : 1 / B.mass, ws = wa + wb || 1;
        A.x[0] -= nx * pen * wa / ws; A.x[1] -= ny * pen * wa / ws; A.x[2] -= nz * pen * wa / ws;
        B.x[0] += nx * pen * wb / ws; B.x[1] += ny * pen * wb / ws; B.x[2] += nz * pen * wb / ws;
        const rv = (B.v[0] - A.v[0]) * nx + (B.v[1] - A.v[1]) * ny + (B.v[2] - A.v[2]) * nz;
        if (rv < 0) {
          const j0 = -(1 + 0.25) * rv / ws;
          A.v[0] -= nx * j0 * wa; A.v[1] -= ny * j0 * wa; A.v[2] -= nz * j0 * wa;
          B.v[0] += nx * j0 * wb; B.v[1] += ny * j0 * wb; B.v[2] += nz * j0 * wb;
          if (Math.abs(rv) > 0.3) { A.sleep = 0; B.sleep = 0; }
        }
      }
    }
    // the starfish themselves
    for (const A of L) {
      if (!A.free || (A.sleep > 0.6 && !A.held) || A.ghost > 0) continue;
      if (near && this.nearBox(A)) this.bodyContact(A, h); else A.touch = false;
    }
    // put still drops to sleep (and wake any a starfish moves under)
    for (const A of L) {
      if (!A.free || A.held) { A.sleep = 0; continue; }
      const sp = Math.hypot(A.v[0], A.v[1], A.v[2]);
      const still = sp < 0.05 && A.x[1] < this.floorY + A.r + 0.002 && !A.touch;
      // on the table a cockle settles onto the flat of one valve
      if (A.x[1] < this.floorY + A.r + 0.004 && sp < 1.2) { const u = A.R[4] < 0 ? -1 : 1, ex = -A.R[7] * u, ez = A.R[1] * u, k = Math.min(1, 9 * h * (1.2 - sp)), l = Math.hypot(ex, ez); if (l > 1e-4) rotateBy(A.R, ex / l, 0, ez / l, Math.asin(Math.min(1, l)) * k); }
      if (still) { A.sleep += h; if (A.sleep > 0.6) { A.v = [0, 0, 0]; A.w = [0, 0, 0]; } }
      else A.sleep = 0;
    }
  }
}

// rotate the 3×3 (row-major) R by angle a about unit axis (x, y, z), in world space: R ← Rot · R
function rotateBy(R, x, y, z, a) {
  const c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  const M = [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
  const o = new Float64Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[3 * i + j] = M[3 * i] * R[j] + M[3 * i + 1] * R[3 + j] + M[3 * i + 2] * R[6 + j];
  R.set(o);
}


// ─────────────────────────────────────────────────────────────
//  An arm that has come off: a chain of beads that falls, lies on the table, wriggles off on its own for a while and
//  dissolves. It is drawn as a tube laid along the chain. There is one for each starfish.
// ─────────────────────────────────────────────────────────────
const LINKS = 7;
class LooseArm {
  constructor(b) { this.b = b; this.on = false; this.held = false; this.target = [0, 0, 0]; this.x = Array.from({ length: LINKS }, () => [0, -4, 0]); this.v = this.x.map(() => [0, 0, 0]); this.up = [0, 1, 0]; this.age = 0; this.size = 1; this.scale = 1; }
  // pts: where its beads were in the body when it came off; up: which way its back pointed
  start(pts, vel, up, scale, len, life) {
    this.on = true; this.age = 0; this.size = 1; this.scale = scale; this.life = life; this.link = len * scale / (LINKS - 1); this.held = false; this.up = up.slice();
    pts.forEach((p, j) => { this.x[j] = p.slice(); this.v[j] = vel[j].slice(); });
  }
  step(dt, away) {
    if (!this.on) return;
    this.age += dt;
    const { x, v } = this, n = LINKS, s = this.scale * this.size, r0 = 0.085 * s, H = 4, h = dt / H, left = this.life - this.age;
    this.size = Math.min(1, Math.max(0, left / 2.2));
    if (left <= 0) { this.on = false; return; }
    for (let q = 0; q < H; q++) {
      const p = x.map(a => a.slice()), low = x.filter(a => a[1] < r0 + 0.02).length / n;
      for (let j = 0; j < n; j++) { v[j][1] -= 9.81 * h; for (let d = 0; d < 3; d++) x[j][d] += v[j][d] * h; }
      if (this.held) for (let j = n - 3; j < n; j++) for (let d = 0; d < 3; d++) x[j][d] += (this.target[d] + (j - n + 2) * (x[n - 1][d] - x[0][d]) / (n - 1) - x[j][d]) * 0.12;
      // a wave of bending runs down it from the wound to the tip: thrashing in the hand, crawling on the table
      let tx = x[n - 1][0] - x[0][0], tz = x[n - 1][2] - x[0][2]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const live = Math.min(1, left / 3) * Math.min(1, this.age * 3), A = (this.held ? 26 : 17) * live * s;
      for (let j = 0; j < n; j++) {
        const w = A * Math.sin(this.age * 11 - j * 1.25) * h * h * 4;
        x[j][0] += -tz * w; x[j][2] += tx * w;
        if (!this.held && low > 0.6) { const f = 0.42 * live * h; x[j][0] += (tx + 0.8 * away[0]) * f * 0.6; x[j][2] += (tz + 0.8 * away[1]) * f * 0.6; }
      }
      for (let it = 0; it < 3; it++) for (const [gap, k] of [[1, 0.5], [2, 0.16], [3, 0.08]]) for (let j = 0; j + gap < n; j++) {
        const a = x[j], b = x[j + gap], dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = Math.hypot(dx, dy, dz) || 1e-6, c = k * (l - gap * this.link * Math.max(0.3, this.size)) / l;
        a[0] += dx * c; a[1] += dy * c; a[2] += dz * c; b[0] -= dx * c; b[1] -= dy * c; b[2] -= dz * c;
      }
      for (let j = 0; j < n; j++) {
        const pen = r0 - x[j][1];
        if (pen > 0) { x[j][1] = r0; const k = Math.min(1, 9 * h); x[j][0] += (p[j][0] - x[j][0]) * k; x[j][2] += (p[j][2] - x[j][2]) * k; }
        for (let d = 0; d < 3; d++) v[j][d] = Math.max(-9, Math.min(9, (x[j][d] - p[j][d]) / h));
      }
    }
    // lying on the table it turns its back up again
    if (!this.held) { const k = Math.min(1, dt * 7); this.up[0] *= 1 - k; this.up[2] *= 1 - k; this.up[1] += (1 - this.up[1]) * k; }
  }
}

// ─────────────────────────────────────────────────────────────
//  The troupe: what each starfish does with itself. It glides about the table on its feet, pounces on cockles and
//  humps up over them until they give in, folds itself back the right way up when it has been turned over, grows
//  back an arm that has been pulled off, and stands up on two of its arms and cartwheels.
// ─────────────────────────────────────────────────────────────
const ease = t => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u); };
const wrapPi = a => a - 2 * Math.PI * Math.floor((a + Math.PI) / (2 * Math.PI));
const FIFTH = 2 * Math.PI / 5;
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
// 3×3 rotations, row-major
const mul3 = (A, B) => { const o = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]; return o; };
const about = (n, a) => { const c = Math.cos(a), s = Math.sin(a), t = 1 - c, [x, y, z] = n; return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]; };
// the one turn that carries A onto B, as a vector (its axis times its angle)
function turnBetween(A, B) {
  const D = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) D[3 * i + j] = B[3 * i] * A[3 * j] + B[3 * i + 1] * A[3 * j + 1] + B[3 * i + 2] * A[3 * j + 2];
  const v = [D[7] - D[5], D[2] - D[6], D[3] - D[1]], s = Math.hypot(...v) / 2, c = (D[0] + D[4] + D[8] - 1) / 2, a = Math.atan2(s, c);
  if (s > 1e-4) return v.map(q => q / (2 * s) * a);
  if (c > 0) return [0, 0, 0];
  const ax = [Math.sqrt(Math.max(0, (D[0] + 1) / 2)), Math.sqrt(Math.max(0, (D[4] + 1) / 2)), Math.sqrt(Math.max(0, (D[8] + 1) / 2))];
  return ax.map(q => q * a);
}
const WHEEL = {
  crouch: 0.14, rise: 0.4, hold: 0.42, drop: 0.36,   // seconds: gathering itself, standing up, showing off, falling back flat
  rate: 3.9,                                    // radians a second, across the table
  lean: 0.3, back: 0.62,                        // it leans back this much as it goes, and this much at the end, to look up at you
  step: 0.55,                                   // how far forward its middle comes as it stands: its feet stay put
  grip: 0.82,                                   // how much of a true roll it travels (it springs from arm to arm)
  swirl: 0.34,                                  // how far its arms trail
};

class Troupe {
  // opts.anchor(b, i, out): where point i of ANCHORS is now, on starfish b
  constructor(sim, drops, opts = {}) {
    this.sim = sim; this.drops = drops; this.anchor = opts.anchor;
    this.R = rng(opts.seed ?? 9117);
    this.arena = opts.arena ?? 1.5;        // they keep to a disc of this radius about `centre`
    this.centre = [0, 0];
    this.view = [Math.sin(0.62), Math.cos(0.62)];     // the way to whoever is watching: they cartwheel facing you
    this.calm = !!opts.calm;               // reduced motion: slower, and smaller waves
    this.tmp = [0, 0, 0];
    this.loose = sim.bodies.map((B, b) => new LooseArm(b));
    this.list = sim.bodies.map((B, b) => ({ b, head: [1, 0], goal: [B.home[0], B.home[1]], slots: Array.from({ length: SLOTS }, () => ({ t: -1, grow: 0, age: 0, life: 50 })) }));
    this.reset();
  }
  reset() {
    this.hops = 0; this.eaten = 0; this.rawrs = 0; this.turns = 0; this.lost = 0; this.snapped = null;
    for (const P of this.list) {
      Object.assign(P, {
        mode: 'idle', wait: 1.1 + 0.5 * P.b, berry: -1, hopT: 0, walkT: 0, cad: 0.6, tumbleT: 0, rawrT: -1, rawrDue: Infinity, wagT: 0, wagClock: 0, upright: true, grounded: false,
        act: null, lane: null, gait: 0, beat: 0, blinkT: 1.5 + 1.1 * P.b, shut: 0, joy: 0, tug: 0,
        curl: [0, 0, 0, 0, 0], swirl: [0, 0, 0, 0, 0], hump: 0, len: [1, 1, 1, 1, 1], lenT: 0,      // its shape now …
        toCurl: [0, 0, 0, 0, 0], toSwirl: [0, 0, 0, 0, 0], toHump: 0, a: 0, wave: 0, quick: 9,      // … and the shape it is going to
      });
      for (const S of P.slots) { S.t = -1; S.grow = 0; S.age = 0; }
    }
    for (const L of this.loose) L.on = false;
    for (const A of this.drops.list) A.shell = null;
  }
  // every starfish that can will cartwheel, one after another
  rawrAll() { this.lanes(); this.list.forEach((P, k) => { if (P.rawrT < 0) P.rawrDue = 0.02 + 0.14 * k; }); }
  released(b) {
    const P = this.list[b], B = this.sim.bodies[b]; if (!P) return;
    // flung, it spins, flat, like a plate
    const v = Math.hypot(B.vc[0], B.vc[2]);
    if (v > 1.3) { const w = Math.min(7, 2.2 * v) * (this.R() < 0.5 ? -1 : 1), R = B.R; this.sim.kick(b, [0, 0, 0], [R[1] * w, R[4] * w, R[7] * w]); }
  }
  inside() { let n = 0; for (const P of this.list) for (const S of P.slots) if (S.t >= 0) n++; return n; }
  arms() { let n = 0; for (const P of this.list) for (const l of P.len) if (l > 0.9) n++; return n; }
  // a pearl goes only into an arm that is there
  hungry(P) { return P.slots.some((S, i) => S.t < 0 && P.len[TUMMY[i].arm] > 0.8); }
  nearestBerry(B) {
    let best = -1, bd = Infinity;
    this.drops.list.forEach((A, i) => {
      if (!A.free || A.held || A.age < 0.5 || A.x[1] > 0.3) return;
      if (Math.hypot(A.x[0] - this.centre[0], A.x[2] - this.centre[1]) > this.arena + 1.3) return;
      let d = Math.hypot(A.x[0] - B.c[0], A.x[2] - B.c[2]);
      // (one that somebody else is already on its way to comes last)
      for (const O of this.list) if (O.berry === i && O.b !== B.b) d += 2;
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }

  step(dt) {
    const sim = this.sim, R = this.R;
    this.shells(dt);
    for (const P of this.list) sim.frame(P.b);
    for (const P of this.list) {
      const B = sim.bodies[P.b], Rm = B.R;
      P.toCurl.fill(0); P.toSwirl.fill(0); P.toHump = 0; P.a = 0; P.wave = 0; P.quick = 9; P.joy = 0; B.mu = 1; B.free = 0;
      // the pearls inside: in underneath, up and along into an arm, and after a while digested
      P.slots.forEach((S, i) => { if (S.t >= 0) {
        S.age += dt; S.t = Math.min(1, S.t + dt / 1.5);
        if (S.age > S.life || P.len[TUMMY[i].arm] < 0.8) { S.grow -= dt * 0.8; if (S.grow <= 0) { S.grow = 0; S.t = -1; } } else S.grow = Math.min(1, S.grow + dt * 5);
      } });
      if (!P.act) { const fl = Math.hypot(Rm[0], Rm[6]); if (fl > 0.3) { P.head[0] = Rm[0] / fl; P.head[1] = Rm[6] / fl; } }
      P.grounded = sim.grounded(P.b) > 0.3 && Math.abs(B.vc[1]) < 0.7;
      P.upright = Rm[4] > 0.8;
      P.hopT += dt; P.wait -= dt;
      this.decide(P, B, dt);
      this.eyes(P, dt);
      this.settle(P, B, dt);
    }
    for (const L of this.loose) {
      const dx = L.x[3][0] - this.centre[0], dz = L.x[3][2] - this.centre[1], d = Math.hypot(dx, dz) || 1, k = d > this.arena + 0.2 ? -1.5 : 1;
      L.step(dt, [dx / d * k, dz / d * k]);
    }
  }

  decide(P, B, dt) {
    const sim = this.sim, R = this.R, s = B.scale, Rm = B.R;
    P.wagT = Math.max(0, P.wagT - dt); if (P.wagT > 0) P.wagClock += dt;

    // in the hand: it squirms, and an arm that is pulled too hard comes off
    if (sim.grabbing && sim.grabBody === P.b) {
      P.act = null; P.rawrT = -1; P.rawrDue = Infinity; P.berry = -1; P.mode = 'held'; P.lane = null;
      P.gait += dt;
      for (let k = 0; k < ARMS; k++) { P.toCurl[k] = 0.42 * Math.sin(P.gait * 5.3 + k * 2.4) * (this.calm ? 0.5 : 1); P.toSwirl[k] = 0.3 * Math.sin(P.gait * 4.1 + k * 1.7) * (this.calm ? 0.5 : 1); }
      this.tugged(P, B, dt);
      return;
    }
    if (P.mode === 'held') { P.hand = null; P.pull = P.snatch = P.cling = 0; P.mode = 'idle'; P.wait = 0.5; P.tumbleT = 0; }

    if (P.act) { this[P.act.kind](P, B, dt, P.act); return; }

    // the wrong way up, or on edge: it gets a grip with the ends of its arms and folds itself over
    if (!P.upright) {
      P.tumbleT += dt;
      for (let k = 0; k < ARMS; k++) P.toCurl[k] = 0.25 * Math.sin(P.tumbleT * 7 + k * 2.5);
      if (P.tumbleT > 0.4 && B.lo[1] < 0.06 && B.speed < 0.9) this.startRight(P, B);
      return;
    }
    P.tumbleT = 0;

    if (P.rawrDue < 1e8) {
      P.rawrDue -= dt;
      if (P.rawrDue <= 0 && P.grounded) { this.startRawr(P, B); return; }
      if (P.rawrDue < -6) P.rawrDue = Infinity;
    }

    if (P.mode === 'idle') {
      // lying about: its arms are never quite still; now and then it lifts one and waves
      const t = sim.time * 0.9 + P.b * 2;
      for (let k = 0; k < ARMS; k++) P.toCurl[k] = 0.1 * Math.max(0, Math.sin(t + k * 2 * FIFTH)) * (this.calm ? 0.4 : 1);
      if (P.wagT > 0) { const k = P.waver; P.toCurl[k] = 1.25 * Math.min(1, P.wagT * 4); P.toSwirl[k] = 0.42 * Math.sin(P.wagClock * 13) * (this.calm ? 0.4 : 1); P.quick = 14; }
      // whoever is lying on it, or under it, it edges away from
      if (P.grounded) this.edge(P, B, dt);
      if (P.wait <= 0) this.choose(P, B);
    }
    if (P.mode !== 'walk') return;
    P.walkT += dt;
    let tx = P.goal[0], tz = P.goal[1], near;
    if (P.berry >= 0) {
      const A = this.drops.list[P.berry];
      if (!A.free || A.held || !this.hungry(P)) { P.berry = -1; P.mode = 'idle'; P.wait = 0.15; return; }
      tx = A.x[0]; tz = A.x[2]; near = Math.hypot(tx - B.c[0], tz - B.c[2]);
      // near enough: it jumps on it
      if (near < 0.86 * s && P.grounded && P.walkT > 0.1) { this.startEat(P, B, A); return; }
    } else {
      near = Math.hypot(tx - B.c[0], tz - B.c[2]);
      if (near < 0.3) { P.mode = 'idle'; P.wait = 0.7 + 2.6 * R(); if (R() < 0.4) this.hello(P, 1.1); return; }
    }
    if (P.walkT > 10) { P.berry = -1; P.mode = 'idle'; P.wait = 0.3; return; }
    this.glide(P, B, tx, tz, near, dt);
  }

  hello(P, t) { P.wagT = t; P.wagClock = 0; P.waver = this.R() < 0.5 ? 0 : 4; }
  choose(P, B) {
    const R = this.R;
    P.walkT = 0; P.cad = 0.4 + 0.2 * B.scale + 0.08 * R();
    if (this.hungry(P)) { const i = this.nearestBerry(B); if (i >= 0) { P.berry = i; P.mode = 'walk'; return; } }
    P.berry = -1;
    // now and then: a wave, or a cartwheel for no particular reason
    const r = R();
    if (r < 0.12) { this.hello(P, 1.3); P.wait = 1.7; return; }
    if (r < 0.24 && P.len.every(l => l > 0.9) && !this.list.some(Q => Q.rawrT >= 0)) { P.lane = null; P.rawrDue = 0; P.wait = 0.2; return; }
    // somewhere else on the table: the best of a few spots, away from the others and from where they are headed
    let best = P.goal, bs = -1;
    for (let k = 0; k < 6; k++) {
      const a = R() * 2 * Math.PI, rad = this.arena * Math.sqrt(R());
      const g = [this.centre[0] + Math.cos(a) * rad, this.centre[1] + Math.sin(a) * rad];
      let sc = Math.min(1.2, Math.hypot(g[0] - B.c[0], g[1] - B.c[2]));
      for (const Q of this.list) if (Q !== P) { const C = this.sim.bodies[Q.b].c; sc = Math.min(sc, Math.hypot(g[0] - C[0], g[1] - C[2]), Math.hypot(g[0] - Q.goal[0], g[1] - Q.goal[1])); }
      if (sc > bs) { bs = sc; best = g; }
    }
    P.goal = best; P.mode = 'walk';
  }

  // which way (dx, dz) would keep clear of the others
  clear(P, B, dx, dz, gain) {
    for (const Q of this.list) if (Q !== P) {
      const C = this.sim.bodies[Q.b], ex = B.c[0] - C.c[0], ez = B.c[2] - C.c[2], d = Math.hypot(ex, ez) || 1e-6, reach = 0.62 * (B.scale + C.scale) + 0.12;
      if (d < reach) { const k = gain * (1 - d / reach); dx += ex / d * k; dz += ez / d * k; }
    }
    return [dx, dz];
  }
  edge(P, B, dt) {
    const [dx, dz] = this.clear(P, B, 0, 0, 1.6), d = Math.hypot(dx, dz);
    if (d < 0.12) return;
    B.mu = 0.25;
    this.push(P, B, dx * 0.5, dz * 0.5, 0, 0.08);
  }
  // nudge its travel toward (vx, vz) and its turning toward w, a fraction k of the way
  push(P, B, vx, vz, w, k) {
    const o = this.sim.omega(P.b);
    this.sim.kick(P.b, [(vx - B.vc[0]) * k, 0, (vz - B.vc[2]) * k], [0, (w - o[1]) * k, 0]);
  }
  // Gliding: a starfish walks on hundreds of small feet, so it slides rather than steps, in long soft strokes, and a
  // ripple runs back along its arms, lifting their ends one after another. Any arm can lead; it turns its face to
  // the way it is going as it goes.
  glide(P, B, tx, tz, near, dt) {
    const s = B.scale, root = Math.sqrt(s), calm = this.calm ? 0.65 : 1;
    let dx = tx - B.c[0], dz = tz - B.c[2]; const dist = Math.hypot(dx, dz) || 1e-6; dx /= dist; dz /= dist;
    [dx, dz] = this.clear(P, B, dx, dz, 1.7);
    const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    const hx = P.head[0], hz = P.head[1], off = Math.atan2(hz * dx - hx * dz, hx * dx + hz * dz);
    P.beat += dt / P.cad;
    if (P.beat >= 1) { P.beat -= 1; this.hops++; }
    const stroke = Math.pow(Math.sin(Math.PI * P.beat), 2);
    B.mu = 0.1;
    if (P.grounded) {
      const v = 1.28 * root * calm * (0.45 + 0.9 * stroke) * Math.min(1, 0.35 + near / 0.5) * (0.55 + 0.45 * Math.max(0, Math.cos(off)));
      this.push(P, B, dx * v, dz * v, Math.max(-3.4, Math.min(3.4, 4.5 * off)) * calm, 0.2);
    }
    // the ripple: the arms in front reach and lift, those behind trail
    for (let k = 0; k < ARMS; k++) {
      const D = ARM_DIR[k], fwd = D[0] * Math.cos(off) - D[1] * Math.sin(off), side = D[1] > 0 ? 1 : -1;
      P.toCurl[k] = (0.05 + 0.5 * Math.max(0, Math.sin(2 * Math.PI * P.beat + fwd * 2.2))) * calm;
      P.toSwirl[k] = k === 2 ? 0.25 * Math.sin(2 * Math.PI * P.beat) * 0.6 : -side * 0.3 * Math.sin(2 * Math.PI * P.beat - 0.6) * Math.sign(fwd + 0.01) * calm;
    }
    P.quick = 13;
  }

  // ── eating ──
  // It jumps on the cockle, humps up over it with its arms gripping the table all round, and pulls until the shell
  // gapes. The pearl goes up into it from underneath; the shell is spat out empty.
  startEat(P, B, A) {
    const root = Math.sqrt(B.scale), vu = 1.55 * root, T = 2 * vu / 9.81 + 0.03;
    P.act = { kind: 'eat', t: 0, i: P.berry, on: false, got: false };
    this.sim.kick(P.b, [(A.x[0] - B.c[0]) / T - B.vc[0], vu, (A.x[2] - B.c[2]) / T - B.vc[2]], [0, 0, 0]);
    this.hops++;
  }
  eat(P, B, dt, Q) {
    const A = this.drops.list[Q.i], s = B.scale;
    Q.t += dt;
    if (!Q.on) {
      // on its way: arms spread to come down round it
      P.toHump = ease(Q.t / 0.2); P.quick = 18;
      for (let k = 0; k < ARMS; k++) P.toCurl[k] = Q.t < 0.2 ? 0.3 : -0.18;
      if (!A.free || A.held) { this.done(P, 0.2); return; }
      A.ghost = 0.1; A.v[0] *= 0.6; A.v[2] *= 0.6;
      if (Q.t > 0.24 && (P.grounded || Q.t > 0.7)) {
        if (Math.hypot(A.x[0] - B.c[0], A.x[2] - B.c[2]) > 0.3 * s || !P.upright) { this.done(P, 0.1); return; }
        // got it: from here the cockle is its own
        Q.on = true; Q.t = 0;
        A.free = false; A.hidden = false; A.held = false; this.drops.count();
        A.shell = { gape: 0, age: 0, by: P.b, v: [0, 0, 0] };
      }
      return;
    }
    const S = A.shell, t = Q.t;
    if (!S || S.by !== P.b) { this.done(P, 0.1); return; }
    B.mu = 1.6;
    // pulling: three long heaves, and at the third it gives
    P.toHump = t < 1.0 ? 0.8 + 0.3 * Math.abs(Math.sin(t * 9.5)) : 0.8 * (1 - ease((t - 1.0) / 0.3));
    for (let k = 0; k < ARMS; k++) { P.toCurl[k] = -0.2; P.toSwirl[k] = 0.16 * Math.sin(t * 9.5 + k * Math.PI); }
    P.quick = 12; P.joy = t > 0.75 ? 1 : 0;
    S.gape = Math.min(1, Math.max(0, (t - 0.45) / 0.35));
    // it stays under the middle
    const k = 0.2; A.x[0] += (B.c[0] - A.x[0]) * k; A.x[2] += (B.c[2] - A.x[2]) * k; A.v = [0, 0, 0];
    if (t > 0.7 && !Q.got) {
      Q.got = true; this.eaten++; S.empty = true;
      const i = P.slots.findIndex((q, j) => q.t < 0 && P.len[TUMMY[j].arm] > 0.8);
      if (i >= 0) { const q = P.slots[i]; q.t = 0; q.grow = 0.2; q.age = 0; q.life = 40 + 25 * this.R(); }
    }
    if (t > 1.0 && !Q.spat) {
      // out it comes, between two of its arms
      Q.spat = true; S.by = -1; S.age = 0;
      const a = Math.atan2(P.head[1], P.head[0]) + FIFTH * (this.R() < 0.5 ? 1 : -1);
      S.v = [Math.cos(a) * 2.3 * Math.sqrt(s), 1.0, Math.sin(a) * 2.3 * Math.sqrt(s)]; S.w = 9 * (this.R() - 0.5);
    }
    if (t > 1.35) this.done(P, 0.35);
  }
  // the empties: they skid to a stop and lie there a while, gaping
  shells(dt) {
    for (const A of this.drops.list) {
      const S = A.shell; if (!S) continue;
      if (A.free) { A.shell = null; continue; }
      if (S.by >= 0) { const P = this.list[S.by]; if (!P.act || P.act.kind !== 'eat' || this.drops.list[P.act.i] !== A) { S.by = -1; S.age = 0; } }
      S.age += dt;
      if (S.by >= 0) continue;
      S.v[1] -= 9.81 * dt;
      for (let d = 0; d < 3; d++) A.x[d] += S.v[d] * dt;
      const rest = A.r * 0.8;
      if (A.x[1] < rest) { A.x[1] = rest; if (S.v[1] < 0) S.v[1] = S.v[1] < -0.8 ? -0.25 * S.v[1] : 0; const k = Math.exp(-3.4 * dt); S.v[0] *= k; S.v[2] *= k; }
      if (S.w) { rotateBy(A.R, 0, 1, 0, S.w * dt); S.w *= Math.exp(-2.5 * dt); }
      if (S.age > 11) { A.shell = null; A.hidden = true; }
    }
  }
  done(P, wait) { P.act = null; P.berry = -1; P.mode = 'idle'; P.wait = wait; P.rawrT = -1; P.lane = null; }

  // ── steering ──
  // Cartwheeling and getting up are too much to leave to luck. The starfish has a place and a turn it means to be in,
  // moment by moment, and its whole body is nudged toward them at once: its travel and its spin are corrected a
  // fraction of the way each step. The nudge is the same for every particle, so the jelly itself is left alone to
  // sag, trail and wobble as it likes.
  //   Rt: the turn it should have · x, z: where its middle should be · up: how far off the table its lowest arm should be
  steer(P, B, dt, Rt, x, z, up, ff, gain = 0.3) {
    const sim = this.sim, o = sim.omega(P.b), e = turnBetween(B.R, Rt), y = sim.support(P.b, Rt) + up;
    const w = [0, 1, 2].map(d => (ff ? ff.w[d] : 0) + 11 * e[d]), wl = Math.hypot(...w), wk = wl > 15 ? 15 / wl : 1;
    const v = [(ff ? ff.v[0] : 0) + 9 * (x - B.c[0]), 11 * (y - B.c[1]), (ff ? ff.v[1] : 0) + 9 * (z - B.c[2])], vl = Math.hypot(...v), vk = vl > 5 ? 5 / vl : 1;
    sim.kick(P.b, [(v[0] * vk - B.vc[0]) * gain, (v[1] * vk - B.vc[1]) * gain + 0.8 * 9.81 * dt, (v[2] * vk - B.vc[2]) * gain], [0, 1, 2].map(d => (w[d] * wk - o[d]) * gain));
  }

  // ── the cartwheel ──
  // Each keeps to its own strip of table, nearer or farther from you, so that they can pass
  lanes() {
    const d = this.view, L = this.list.filter(P => P.rawrT < 0).map(P => { const c = this.sim.bodies[P.b].c; return { P, dp: (c[0] - this.centre[0]) * d[0] + (c[2] - this.centre[1]) * d[1] + WHEEL.step * this.sim.bodies[P.b].scale }; });
    L.sort((a, b) => a.dp - b.dp);
    const gap = 0.42, n = L.length;
    for (let it = 0; it < 30; it++) for (let i = 0; i + 1 < n; i++) { const q = gap - (L[i + 1].dp - L[i].dp); if (q > 0) { L[i].dp -= q / 2; L[i + 1].dp += q / 2; } }
    // the strips together keep to the table
    const lim = this.arena * 0.72, over = Math.max(0, L[n - 1]?.dp - lim) || 0;
    for (const l of L) l.P.lane = l.dp - over;
  }
  startRawr(P, B) {
    const d = this.view, S = [d[1], -d[0]], c = B.c, s = B.scale, R = this.R;           // S: to your right
    const rel = [c[0] - this.centre[0], c[2] - this.centre[1]], u0 = rel[0] * S[0] + rel[1] * S[1], dp0 = rel[0] * d[0] + rel[1] * d[1];
    const lane = P.lane ?? Math.min(dp0 + WHEEL.step * s, this.arena * 0.72);
    // how it will be turned when it stands, if it only tips up: its face is upright at 0, and turns clockwise
    const h = P.head, phi0 = Math.atan2(-(h[0] * S[0] + h[1] * S[1]), h[0] * d[0] + h[1] * d[1]);
    // how much room there is either way along its strip
    const lim = Math.sqrt(Math.max(0.2, (this.arena * 1.02) ** 2 - lane * lane)), all = this.list.filter(Q => Q !== P);
    let lo = -lim, hi = lim;
    for (const Q of all) {
      if (Q.rawrT >= 0 || Q.rawrDue < 1) continue;                    // (it will be up and in a strip of its own)
      const q = this.sim.bodies[Q.b], qr = [q.c[0] - this.centre[0], q.c[2] - this.centre[1]], qu = qr[0] * S[0] + qr[1] * S[1], qd = qr[0] * d[0] + qr[1] * d[1], reach = 0.72 * (s + q.scale) + 0.05;
      if (Math.abs(qd - lane) > 0.72 * q.scale + 0.2) continue;
      if (qu > u0) hi = Math.min(hi, qu - reach); else lo = Math.max(lo, qu + reach);
    }
    const Re = 0.665 * s * WHEEL.grip, plan = [];
    // right across, if there is room: round until its face is upright again, once and a bit at most
    for (const sg of [1, -1]) {
      let D = -phi0; while (D * sg < 1.15 * Math.PI) D += sg * 2 * Math.PI;
      const full = Math.abs(D) * Re, room = Math.max(0, sg > 0 ? hi - u0 : u0 - lo), most = Math.min(full, room);
      for (const f of [1, 0.88, 0.76]) { const go = most * f; if (go > 0.58 * full) plan.push({ legs: [[D, sg * go]], sc: go / full + 0.05 * R() + (sg * u0 < 0 ? 0.2 : 0) - 1.6 * this.crowd(P, u0 + sg * go, lane - WHEEL.step * s) }); }
    }
    if (!plan.length) {
      // or out and back again, two arms each way
      const right = hi - u0 > u0 - lo, sg = right ? 1 : -1, room = Math.max(0, right ? hi - u0 : u0 - lo), D = -phi0;
      const out = sg * 2 * FIFTH, go = Math.min(room, 2 * FIFTH * Re);
      plan.push({ legs: [[out, sg * go], [D - out, -sg * go]], sc: 0 });
    }
    plan.sort((a, b) => b.sc - a.sc);
    const rate = WHEEL.rate / (0.55 + 0.45 * Math.sqrt(s)) * (this.calm ? 0.6 : 1);
    P.act = { kind: 'wheel', t: 0, phase: 'rise', d, S, lane, dp0, u0, phi0, end: [u0 + plan[0].legs.reduce((q, l) => q + l[1], 0), lane - WHEEL.step * s], legs: plan[0].legs.map(([D, u]) => ({ D, u, T: Math.max(0.3, Math.abs(D) / rate + 0.22) })), leg: 0, R0: Array.from(B.R), last: null };
    P.rawrT = 0; P.rawrDue = Infinity; P.mode = 'idle'; P.berry = -1; P.wagT = 0;
    this.rawrs++;
  }
  // where the others are, or where they will come down: [along, toward you, size]
  spots(P) {
    const d = this.view, S = [d[1], -d[0]];
    return this.list.filter(Q => Q !== P).map(Q => {
      const q = this.sim.bodies[Q.b], x = q.c[0] - this.centre[0], z = q.c[2] - this.centre[1];
      return Q.act && Q.act.kind === 'wheel' ? [Q.act.end[0], Q.act.end[1], q.scale] : [x * S[0] + z * S[1], x * d[0] + z * d[1], q.scale, Q.rawrDue < 1];
    });
  }
  crowd(P, u, dp) { let c = 0; for (const [a, b, s, off] of this.spots(P)) if (!off) c += Math.max(0, 1 - Math.hypot(a - u, b - dp) / (0.62 * (s + this.sim.bodies[P.b].scale) + 0.1)); return c; }
  // about to come down: a spot with nobody in it, as near as can be to the one it has in mind
  landing(P, u, dp) {
    const s = this.sim.bodies[P.b].scale, all = this.spots(P), lim = this.arena * 1.08; let a = u, b = dp;
    for (let it = 0; it < 24; it++) {
      for (const [x, y, r] of all) { const ex = a - x, ey = b - y, l = Math.hypot(ex, ey) || 1e-6, w = 0.62 * (r + s) + 0.12 - l; if (w > 0) { a += ex / l * w * 0.6; b += ey / l * w * 0.6; } }
      const l = Math.hypot(a, b); if (l > lim) { a *= lim / l; b *= lim / l; }
    }
    const l = Math.hypot(a - u, b - dp), k = l > 0.7 ? 0.7 / l : 1;
    return [u + (a - u) * k, dp + (b - dp) * k];
  }
  // stood up facing you, turned by phi in its own plane, and leaning back by `lean` (π/2 is flat on its feet)
  stood(Q, phi, lean) {
    const { d, S } = Q, cl = Math.cos(lean), sl = Math.sin(lean), n = [d[0] * cl, sl, d[1] * cl], U = [-d[0] * sl, cl, -d[1] * sl], c = Math.cos(phi), s = Math.sin(phi);
    const ex = [-(c * U[0] + s * S[0]), -(c * U[1]), -(c * U[2] + s * S[1])], ez = cross(ex, n);
    return [ex[0], n[0], ez[0], ex[1], n[1], ez[1], ex[2], n[2], ez[2]];
  }
  wheel(P, B, dt, Q) {
    const W = WHEEL, s = B.scale, calm = this.calm ? 1.5 : 1;
    Q.t += dt; P.rawrT += dt;
    let phi = Q.phi0, u = Q.u0, dp = Q.dp0, lean = W.lean, up = 0, gain = 0.3;
    P.head[0] = Q.d[0]; P.head[1] = Q.d[1];
    if (Q.phase === 'rise') {
      if (Q.t < W.crouch) { P.quick = 26; for (let k = 0; k < ARMS; k++) P.toCurl[k] = 0.5; P.toHump = 0; return; }
      const e = ease((Q.t - W.crouch) / (W.rise * calm)), tilt = turnBetween(Q.R0, this.stood(Q, phi, lean));
      const a = Math.hypot(...tilt), Rt = mul3(about(a > 1e-6 ? tilt.map(q => q / a) : [0, 1, 0], a * e), Q.R0);
      dp = Q.dp0 + (Q.lane - Q.dp0) * e; P.a = e; P.quick = 14;
      this.place2(P, B, dt, Q, Rt, u, dp, 0.05 * Math.sin(Math.PI * e), gain);
      if (Q.t > W.crouch + W.rise * calm) { Q.phase = 'roll'; Q.t = 0; }
      return;
    }
    dp = Q.lane; P.a = 1; P.quick = 12;
    for (let k = 0; k < Q.leg; k++) { phi += Q.legs[k].D; u += Q.legs[k].u; }
    if (Q.phase === 'roll') {
      const L = Q.legs[Q.leg], q = Math.min(1, Q.t / L.T);
      // arm over arm: it lingers on two arms and swings quickly over each one
      const e = 0.35 * q + 0.65 * ease(q), f = e * L.D + phi, over = 5 * f, step = f - 0.13 * Math.sin(over);
      const from = phi - 0.13 * Math.sin(5 * phi), to = phi + L.D - 0.13 * Math.sin(5 * (phi + L.D));
      const g = (step - from) / ((to - from) || 1);
      phi += L.D * g; u += L.u * g;
      const w = Q.lastPhi === undefined ? 0 : (phi - Q.lastPhi) / dt;
      up = 0.035 * s * (0.5 - 0.5 * Math.cos(over)) * Math.min(1, Math.abs(w) / 3);
      for (let k = 0; k < ARMS; k++) P.toSwirl[k] = -W.swirl * Math.max(-1, Math.min(1, w / 4.5));
      P.joy = 1; gain = 0.34;
      if (Q.leg === Q.legs.length - 1) lean += (W.back - W.lean) * ease((q - 0.55) / 0.45);
      this.turns += Math.abs(w) * dt / (2 * Math.PI);
      if (q >= 1) { if (Q.leg + 1 < Q.legs.length) { Q.leg++; Q.t = 0; Q.lastPhi = undefined; } else { Q.phase = 'hold'; Q.t = 0; } }
    } else for (const L of [Q.legs[Q.leg]]) { phi += L.D; u += L.u; }
    if (Q.phase === 'hold') {
      // the face the right way up again: arms out, and a wave
      lean = W.back; P.joy = Q.t > 0.12 && Q.t < 0.3 ? 1 : 0; P.wave = Math.sin(Q.t * 15) * (this.calm ? 0.4 : 1) * Math.min(1, Q.t * 5);
      if (Q.t > W.hold * calm) { Q.phase = 'drop'; Q.t = 0; Q.end = this.landing(P, u, Q.lane - W.step * s); }
    }
    if (Q.phase === 'drop') {
      // over backward, slowly and then all at once, onto its feet
      const q = Math.min(1, Q.t / (W.drop * calm)), e = q * q * (1.6 - 0.6 * q);
      lean = W.back + (Math.PI / 2 - W.back) * e; const g = Math.sin(Math.PI / 2 * e); dp = Q.lane + (Q.end[1] - Q.lane) * g; u += (Q.end[0] - u) * g; P.a = 1 - e;
      for (let k = 0; k < ARMS; k++) P.toCurl[k] = 0.35 * e;
      P.joy = 1;
      if (q >= 1) { P.a = 0; this.done(P, this.hungry(P) && this.drops.freeCount ? 0.2 : 0.45 + 0.5 * this.R()); P.shut = 1; return; }
    }
    // leaning back, it bends whichever arms are lowest in under it, so that they are below its middle
    if (Q.phase !== 'drop') for (let k = 0; k < ARMS; k++) { const D = ARM_DIR[k], low = D[0] * Math.cos(phi) - D[1] * Math.sin(phi); P.toCurl[k] = -1.1 * (lean - 0.16) * Math.max(0, Math.min(1, low * 1.4)); }
    this.place2(P, B, dt, Q, this.stood(Q, phi, lean), u, dp, up, gain);
    Q.lastPhi = phi;
    // knocked right out of it (by a hand, say, or by another): never mind
    const off = turnBetween(B.R, this.stood(Q, phi, lean));
    Q.bad = Math.hypot(...off) > 1.1 ? (Q.bad || 0) + dt : 0;
    if (Q.bad > 0.35) this.done(P, 0.3);
  }
  // steer to (u, dp) on the table as you see it, with the speed that goes with it
  place2(P, B, dt, Q, Rt, u, dp, up, gain) {
    const { d, S } = Q, x = this.centre[0] + S[0] * u + d[0] * dp, z = this.centre[1] + S[1] * u + d[1] * dp;
    const ff = Q.last ? { v: [(x - Q.last.x) / dt, (z - Q.last.z) / dt], w: turnBetween(Q.last.R, Rt).map(q => q / dt) } : null;
    Q.last = { x, z, R: Rt };
    this.steer(P, B, dt, Rt, x, z, up, ff, gain);
    B.mu = 0.5;
  }

  // ── getting up ──
  // Turned on its back, a starfish does not jump. It bends the ends of two arms under until they grip, walks the
  // rest of itself up and over them, and lets go.
  startRight(P, B) {
    const R0 = Array.from(B.R), u = [R0[1], R0[4], R0[7]], th = Math.acos(Math.max(-1, Math.min(1, u[1])));
    let g, ax;
    if (th > 2.3) {
      // which way over: the gap between two arms that best faces the middle of the table, and away from the others
      let [wx, wz] = [this.centre[0] - B.c[0], this.centre[1] - B.c[2]]; const l = Math.max(1, Math.hypot(wx, wz)); wx /= l; wz /= l;
      [wx, wz] = this.clear(P, B, wx, wz, 1.5);
      let bs = -9;
      for (let k = 0; k < ARMS; k++) {
        const D = ARM_DIR[k], E = ARM_DIR[(k + 1) % ARMS], m = [D[0] + E[0], D[1] + E[1]], q = [R0[0] * m[0] + R0[2] * m[1], R0[6] * m[0] + R0[8] * m[1]], ql = Math.hypot(...q) || 1;
        const sc = (q[0] * wx + q[1] * wz) / ql + 0.1 * this.R() - (P.len[k] < 0.8 ? 1 : 0) - (P.len[(k + 1) % ARMS] < 0.8 ? 1 : 0);
        if (sc > bs) { bs = sc; g = [q[0] / ql, 0, q[1] / ql]; P.grip = [k, (k + 1) % ARMS]; }
      }
      ax = cross([0, 1, 0], g);
    } else {
      ax = cross(u, [0, 1, 0]); const l = Math.hypot(...ax) || 1; ax = ax.map(q => q / l);
      g = cross(ax, [0, 1, 0]); P.grip = null;
    }
    // the turn about that axis that brings its back uppermost, and whatever small turn is then left over
    let best = 0, bu = -2; for (let k = 1; k <= 64; k++) { const a = Math.PI * 1.15 * k / 64, M = about(ax, a), y = M[3] * u[0] + M[4] * u[1] + M[5] * u[2]; if (y > bu) { bu = y; best = a; } }
    const M = mul3(about(ax, best), R0), v = [M[1], M[4], M[7]]; let c = cross(v, [0, 1, 0]); const cl = Math.hypot(...c), ca = Math.asin(Math.min(1, cl));
    P.act = { kind: 'right', t: 0, R0, ax, th: best, rx: cl > 1e-5 ? c.map(q => q / cl) : [0, 1, 0], ra: ca, g, x: B.c[0], z: B.c[2], go: 0.62 * B.scale * Math.min(1, best / 2), grip: P.grip ? 0.5 : 0.08, last: null };
    this.hops++;
  }
  right(P, B, dt, Q) {
    Q.t += dt;
    const T = (0.36 + 0.13 * Q.th) * (this.calm ? 1.3 : 1);
    if (Q.t < Q.grip) {
      // the ends of two arms bend back under it; the others wave about
      P.quick = 10;
      for (let k = 0; k < ARMS; k++) P.toCurl[k] = P.grip && P.grip.includes(k) ? 1.35 * ease(Q.t / Q.grip * 1.3) : -0.5 * ease(Q.t / Q.grip) + 0.2 * Math.sin(Q.t * 14 + k * 2.2);
      return;
    }
    const q = Math.min(1, (Q.t - Q.grip) / T), e = ease(q);
    P.quick = 12;
    for (let k = 0; k < ARMS; k++) P.toCurl[k] = P.grip && P.grip.includes(k) ? 1.35 * (1 - ease(q * 1.6)) : -0.5 * (1 - e) * (P.grip ? 1 : 0) + 0.3 * Math.sin(Math.PI * q);
    const Rt = mul3(about(Q.rx, Q.ra * e), mul3(about(Q.ax, Q.th * e), Q.R0)), off = Math.sin(Math.PI / 2 * e) * Q.go;
    const x = Q.x + Q.g[0] * off, z = Q.z + Q.g[2] * off;
    const ff = Q.last ? { v: [(x - Q.last.x) / dt, (z - Q.last.z) / dt], w: turnBetween(Q.last.R, Rt).map(k => k / dt) } : null;
    Q.last = { x, z, R: Rt };
    this.steer(P, B, dt, Rt, x, z, 0, ff, 0.3); B.mu = 0.5;
    if (q >= 1) { this.done(P, 0.4 + 0.3 * this.R()); P.tumbleT = 0; }
  }

  // ── losing an arm, and growing it back ──
  // Its feet hold on to the table. Lifted gently by an arm it lets go and comes along; snatched at, it holds on for
  // a moment, the arm stretches, and past its limit it comes off. How hard it is snatched is how fast the hand goes.
  tugged(P, B, dt) {
    const sim = this.sim, st = sim.stretch(P.b, P.len), T = sim.grabTarget, L = P.hand;
    const v = L ? Math.min(20, Math.hypot(T[0] - L[0], T[1] - L[1], T[2] - L[2]) / dt) : 0;
    P.hand = [T[0], T[1], T[2]]; P.pull = L ? P.pull + (v - P.pull) * 0.25 : 0;
    P.snatch = P.pull > 5.5 ? 0.3 : Math.max(0, (P.snatch || 0) - dt);
    if (P.snatch > 0 && B.lo[1] < 0.1 && (P.cling = (P.cling || 0) + dt) < 0.4) { B.mu = 3; sim.kick(P.b, [-B.vc[0] * 0.3, -Math.max(0, B.vc[1]) * 0.3, -B.vc[2] * 0.3], [0, 0, 0]); }
    // the arm in the hand is the one that goes; held by its middle, it loses nothing
    let j = 0; for (let i = 1; i < sim.grabN; i++) if (sim.grabW[i] > sim.grabW[j]) j = i;
    const n = 3 * (sim.grabIdx[j] - B.p0), gx = sim.rest0[n], gz = sim.rest0[n + 2];
    let k = 0, near = -9; for (let i = 0; i < ARMS; i++) { const q = gx * ARM_DIR[i][0] + gz * ARM_DIR[i][1]; if (q > near) { near = q; k = i; } }
    if (near < 0.34) { P.tug = 0; return; }
    P.stretch = st[k];
    P.tug = st[k] > 1 + SNAP * Math.pow(B.scale, 1.2) && P.snatch > 0 ? P.tug + dt : Math.max(0, P.tug - 2 * dt);
    if (P.tug > 0.03 && P.len[k] > 0.8) this.snap(P, B, k);
  }
  snap(P, B, k) {
    const L = this.loose[P.b], sim = this.sim, was = sim.stub(P.b, k);
    const held = sim.grabbing && sim.grabBody === P.b;
    const R = B.R;
    L.start(was.pts, was.vel, [R[1], R[4], R[7]], B.scale, SHAPE.reach - SHAPE.root - 0.02, 9);
    if (held) { L.held = true; L.target = Array.from(sim.grabTarget); sim.endGrab(); this.snapped = P.b; }
    P.len[k] = STUB; P.curl[k] = 0; P.swirl[k] = 0; P.tug = 0; P.lenT = 0;
    this.lost++;
    P.mode = 'idle'; P.wait = 0.8; P.hand = null; P.pull = P.snatch = P.cling = 0;
  }

  // ── its eyes ──  0 open … 1 shut: a blink now and then, and shut tight with joy
  eyes(P, dt) {
    P.blinkT -= dt;
    if (P.blinkT < -0.13) P.blinkT = 1.8 + 3 * this.R();
    const want = Math.max(P.joy, P.blinkT < 0 ? 1 : 0, P.mode === 'held' ? 0 : 0);
    P.shut += (want - P.shut) * Math.min(1, dt * 26);
  }
  // ease its shape toward the one it means to take, and hand that to the tetrahedra
  settle(P, B, dt) {
    const k = Math.min(1, P.quick * dt);
    let moved = 0;
    for (let i = 0; i < ARMS; i++) {
      const c = (P.toCurl[i] - P.curl[i]) * k, w = (P.toSwirl[i] - P.swirl[i]) * k;
      P.curl[i] += c; P.swirl[i] += w; moved = Math.max(moved, Math.abs(c), Math.abs(w));
      if (P.len[i] < 1) { P.len[i] = Math.min(1, P.len[i] + dt * REGROW * (0.55 + 0.9 * P.len[i])); moved = 1; }
    }
    const h = (P.toHump - P.hump) * k; P.hump += h; moved = Math.max(moved, Math.abs(h));
    this.sim.pose(P.b, P.a, P.wave, P, moved > 2e-4);
  }
}
const SNAP = 0.15;           // an arm stretched by more than this part of its length comes off, if it is snatched at
const STUB = 0.2;            // what is left of an arm that has come off, as a fraction of its length beyond the root
const REGROW = 0.085;        // how fast it grows back (about ten seconds in all)
