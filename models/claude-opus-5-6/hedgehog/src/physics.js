// ===== physics.js =====
// ─────────────────────────────────────────────────────────────
//  XPBD tetrahedral soft bodies: several hedgehogs in one solver, each with firm
//  ears and legs and a firm skin round a soft, wobbling body
//  · co-rotational tet constraints → elasticity (each tet pulled toward its
//                                    best-fit rotated rest shape; recovers inversions)
//  · tet volume constraints        → near-incompressibility
//  · soft grab attachment, ground contact with friction
//  · the lattice nodes of different hedgehogs push each other apart (they bump, lean and pile up)
//  · a rest shape that can be re-posed (curling into a ball), and a soft pull of the whole body toward that shape
//    wherever it is and however it is turned, so that a ball rolls and bounces as a ball
//  · relative-velocity damping along edges (internal viscosity)
//  Fixed step, fixed substeps, "small steps" XPBD (1 iteration / substep).
// ─────────────────────────────────────────────────────────────

// compliance multipliers per region (0 pale layer, 1 clear jelly, 2 skin, 3 ears and legs, 4 tail): smaller is firmer
const FIRM_OF = [0.3, 0.42, 0.2, 0.07, 0.14];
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
  // mesh: one hedgehog (rest positions, tets, regions) · insts: where each copy stands, [{ scale, x, z, yaw }]
  constructor(mesh, insts, opts = {}) {
    const n1 = mesh.rest.length / 3, nT1 = mesh.tets.length / 4, N = insts.length;
    const n = n1 * N, nT = nT1 * N;
    this.N = N; this.n1 = n1; this.nT1 = nT1; this.n = n; this.nT = nT;
    this.tets = new Uint32Array(nT * 4);
    this.rest0 = new Float32Array(n * 3);     // the hedgehog's own rest coordinates (the same for every copy)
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
      pq: new Float32Array([0, 0, 0, 1]), lo: [0, 0, 0], hi: [0, 0, 0], speed: 0, mass: 0, poseA: 0, poseWave: 0, poseK: 0,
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

    // the unique edges of one hedgehog (shuffled a little: reduces Gauss–Seidel directional bias), copied for the others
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
      // ears and legs are firmest (so the legs carry the body rather than buckle), then the tail and the skin;
      // the clear jelly is the softest, and the pale layer, set a little firmer, sits in between
      let fc = 0, vk = 0;
      for (let k = 0; k < 4; k++) { const r = this.region[tets[4 * t + k]]; fc += FIRM_OF[r] / 4; vk += VOLK_OF[r] / 4; }
      this.tetFirm[t] = fc; this.tetVolK[t] = vk; this.tetRot[4 * t + 3] = 1;
    }
    for (let b = 0; b < N; b++) this.setShape(b);

    // by rest position, the same for every hedgehog: the soles of the feet, the two hind feet, how far forward a node
    // is (the front leaves the table first in a hop), how much it belongs to the tail and to the head
    const G = { floor: [], hindL: [], hindR: [] };
    this.xi = new Float32Array(n1); this.tailW = new Float32Array(n1); this.headW = new Float32Array(n1);
    let fx = 0, fy = 0, fn = 0;
    for (let i = 0; i < n1; i++) {
      const x = mesh.rest[3 * i], y = mesh.rest[3 * i + 1], z = mesh.rest[3 * i + 2];
      if (y < 0.004) G.floor.push(i);
      if (y < 0.13 && x > -0.5 && x < -0.2 && Math.abs(z) > 0.03) { (z > 0 ? G.hindR : G.hindL).push(i); fx += x; fy += y; fn++; }
      this.xi[i] = Math.max(-1, Math.min(1, (x + 0.05) / 0.55));
      this.tailW[i] = sstep(-0.2, -0.65, x);
      this.headW[i] = sstep(0.2, 0.5, x);
    }
    this.groups = G;
    this.feet0 = [fx / Math.max(1, fn), fy / Math.max(1, fn)];

    // parameters (tuned in sim units: metres-ish, seconds)
    this.gravity = -9.81;
    this.firmness = opts.firmness ?? 0.5;   // 0..1 UI value
    this.damping = opts.damping ?? 0.45;    // 0..1 UI value
    this.substeps = 10;
    this.stepDt = 1 / 60;
    this.friction = 0.55;
    this.floorY = 0;
    this.maxSpeed = 12;
    this.poseGain = 0.006;                  // per substep: how hard a curled hedgehog is held to its shape
    this.poseF = new Float64Array(9); this.poseR = new Float64Array(9);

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

  // tetrahedra of hedgehog b take their rest shape and rest volume from `shape` (after it is posed)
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
  // pose hedgehog b: a = 0 on all fours … 1 a ball; wave = a sway to one side or the other
  pose(b, a, wave) {
    const B = this.bodies[b];
    if (Math.abs(a - B.poseA) < 1e-4 && Math.abs(wave - B.poseWave) < 1e-3) return;
    if (B.poseA === 0 && a > 0) B.pq.set(B.q);          // start from the way it is turned now
    B.poseA = a; B.poseWave = wave;
    const s = B.scale, R0 = this.rest0, S = this.shape, o = [0, 0, 0];
    for (let i = B.p0; i < B.p0 + this.n1; i++) {
      posePoint(R0[3 * i], R0[3 * i + 1], R0[3 * i + 2], a, wave, o);
      S[3 * i] = o[0] * s; S[3 * i + 1] = o[1] * s; S[3 * i + 2] = o[2] * s;
    }
    this.setShape(b);
  }

  // put hedgehog b down at `at` (x, z) facing `yaw`, `drop` above the table, on all fours and at rest
  place(b, drop = 0.35, at = null, yaw = null) {
    const B = this.bodies[b];
    if (B.poseA !== 0 || B.poseWave !== 0) this.pose(b, 0, 0);
    B.poseK = 0;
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
    B.q[0] = 0; B.q[1] = qy; B.q[2] = 0; B.q[3] = qw; B.pq.set(B.q);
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

  // ── what a hedgehog knows of itself ──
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
  // the box round each hedgehog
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

  // ── pushes: all a jelly hedgehog has for muscles ──
  // every particle of hedgehog b gets v += lin + ang × (x − c), and `lift` more upward speed the further forward it is
  kick(b, lin, ang, lift = 0) {
    const B = this.bodies[b], { x, v, xi } = this, c = B.c;
    for (let i = 0; i < this.n1; i++) {
      const k = 3 * (B.p0 + i), rx = x[k] - c[0], ry = x[k + 1] - c[1], rz = x[k + 2] - c[2];
      v[k] += lin[0] + ang[1] * rz - ang[2] * ry;
      v[k + 1] += lin[1] + ang[2] * rx - ang[0] * rz + lift * xi[i];
      v[k + 2] += lin[2] + ang[0] * ry - ang[1] * rx;
    }
  }
  // how fast hedgehog b is turning: the rigid spin that carries the angular momentum its particles have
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
  // a sideways push on the rump (dv > 0 toward the hedgehog's own +z side)
  wag(b, dv) {
    const B = this.bodies[b], { v, tailW } = this, R = B.R;
    for (let i = 0; i < this.n1; i++) {
      const w = tailW[i] * dv; if (w === 0) continue;
      const k = 3 * (B.p0 + i);
      v[k] += R[2] * w; v[k + 1] += R[5] * w; v[k + 2] += R[8] * w;
    }
  }
  // a dip of the head
  nod(b, dv) {
    const B = this.bodies[b], { v, headW } = this;
    for (let i = 0; i < this.n1; i++) v[3 * (B.p0 + i) + 1] -= headW[i] * dv;
  }

  // ── grabbing (one hedgehog at a time: `body`, or whichever the nearest particle belongs to) ──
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

  // ── hedgehogs against each other: pairs of lattice nodes from different hedgehogs that are near enough to touch ──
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

  // a curling hedgehog: every node is drawn a little toward its place in the curled shape, set about the body's own
  // middle and turned as the body is turned. The tetrahedra, re-posed, do the bending; this keeps so big a bend from
  // tying itself in a knot on the way, and it leaves the body free to travel and to spin (its momentum is untouched).
  solvePose(B) {
    const { x, mass, shape: S } = this, i0 = B.p0, i1 = i0 + this.n1;
    let M = 0, cx = 0, cy = 0, cz = 0, sx = 0, sy = 0, sz = 0;
    for (let i = i0; i < i1; i++) { const m = mass[i], k = 3 * i; M += m; cx += x[k] * m; cy += x[k + 1] * m; cz += x[k + 2] * m; sx += S[k] * m; sy += S[k + 1] * m; sz += S[k + 2] * m; }
    cx /= M; cy /= M; cz /= M; sx /= M; sy /= M; sz /= M;
    const f = this.poseF.fill(0);
    for (let i = i0; i < i1; i++) {
      const m = mass[i], k = 3 * i, px = (x[k] - cx) * m, py = (x[k + 1] - cy) * m, pz = (x[k + 2] - cz) * m;
      const q0 = S[k] - sx, q1 = S[k + 1] - sy, q2 = S[k + 2] - sz;
      f[0] += px * q0; f[1] += px * q1; f[2] += px * q2; f[3] += py * q0; f[4] += py * q1; f[5] += py * q2; f[6] += pz * q0; f[7] += pz * q1; f[8] += pz * q2;
    }
    fitRotation(f, B.pq, this.poseR, 3);
    const R = this.poseR, g = this.poseGain * B.poseK;
    for (let i = i0; i < i1; i++) {
      const k = 3 * i, q0 = S[k] - sx, q1 = S[k + 1] - sy, q2 = S[k + 2] - sz;
      x[k] += (cx + R[0] * q0 + R[1] * q1 + R[2] * q2 - x[k]) * g;
      x[k + 1] += (cy + R[3] * q0 + R[4] * q1 + R[5] * q2 - x[k + 1]) * g;
      x[k + 2] += (cz + R[6] * q0 + R[7] * q1 + R[8] * q2 - x[k + 2]) * g;
    }
  }

  // Each tetrahedron's rotation is tracked from one substep to the next, and trails a turning body by a hair; pulling
  // the tets toward those trailing rotations bleeds off the body's spin, as if it turned in syrup. Forces inside a
  // body cannot change its angular momentum, so each hedgehog's is measured before the tet solve (give = false) and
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
      // settling: once a hedgehog is nearly still, bleed off the last residual jitter
      if (!(this.grabbing && this.grabBody === B.b)) {
        let e = 0;
        for (let i = i0; i < i1; i++) { const k = 3 * i; e += 0.5 * mass[i] * (v[k] * v[k] + v[k + 1] * v[k + 1] + v[k + 2] * v[k + 2]); }
        const ke = e / B.mass; // ≈ ½ v²
        if (ke < 2e-3) {
          const f = Math.max(0.86, 1 - 0.14 * (1 - ke / 2e-3));
          for (let k = 3 * i0; k < 3 * i1; k++) v[k] *= f;
        }
      }
      // safety: any non-finite value → put that hedgehog back, gently
      for (let k = 3 * i0; k < 3 * i1; k += 97) if (!Number.isFinite(x[k])) { if (this.grabBody === B.b) this.endGrab(); this.place(B.b, 0.2); break; }
    }
  }

  substep(dt) {
    const { x, prev, v, n } = this;
    const g = this.gravity * dt;
    // light air drag; while held, the hand steadies that hedgehog a little more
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
    for (const B of this.bodies) if (B.poseK > 0) this.solvePose(B);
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
    const { x, prev, n } = this;
    const fy = this.floorY, mu = this.friction;
    for (let i = 0; i < n; i++) {
      const k = 3 * i;
      const pen = fy - x[k + 1];
      if (pen <= 0) continue;
      x[k + 1] = fy;
      // Coulomb-style positional friction
      const dx = x[k] - prev[k], dz = x[k + 2] - prev[k + 2];
      const dl = Math.hypot(dx, dz);
      if (dl < 1e-12) continue;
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
//  Apples: small rigid balls of jelly, kept out of sight until they are tossed onto the table. Each has an
//  orientation: it falls, lands, bounces, rolls and knocks into the others, and meets the hedgehogs themselves, so
//  one can land on a hedgehog's back and roll down its flank, or be nosed along the table.
// ─────────────────────────────────────────────────────────────
class DropSet {
  constructor(list, sim) {
    this.sim = sim;
    this.n = list.length;
    this.list = list.map(A => ({
      home: A.p.slice(), r: A.r, mass: A.r * A.r * A.r * 4.19 * 1.3,
      hidden: true, free: false, held: false, x: A.p.slice(), v: [0, 0, 0], R: new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), w: [0, 0, 0],
      target: [0, 0, 0], sleep: 0, ghost: 0, touch: false, age: 0, stuck: null, rel: new Float64Array(9),
    }));
    this.stamp = new Int32Array(sim.nT); this.stampN = 0;
    this.floorY = 0;
    this.freeCount = 0;
    this.box = [[0, 0, 0], [0, 0, 0]];
  }
  reset() {
    for (const A of this.list) { A.free = false; A.hidden = true; A.held = false; A.stuck = null; A.v = [0, 0, 0]; A.w = [0, 0, 0]; A.sleep = 0; }
    this.freeCount = 0;
  }
  count() { this.freeCount = this.list.reduce((s, q) => s + (q.free ? 1 : 0), 0); }

  // blow a drop out from x with velocity v and spin w
  release(i, x, v, w) {
    const A = this.list[i];
    A.free = true; A.hidden = false; A.held = false; A.stuck = null;
    A.x = x.slice(); A.R.set([1, 0, 0, 0, 1, 0, 0, 0, 1]); A.v = v.slice(); A.w = w.slice();
    A.sleep = 0; A.ghost = 0.16; A.age = 0;
    this.count();
  }

  // ── apples on the spines ──
  // A rolling hedgehog spears what it rolls over. A speared apple belongs to the tetrahedron it was caught in: it goes
  // where that goes, and turns as the hedgehog turns, until it is shaken off, or picked off by hand.
  onSpines(b) { let k = 0; for (const A of this.list) if (A.stuck && A.stuck.b === b) k++; return k; }
  spear(A, b, t, P) {
    const sim = this.sim, x = sim.x, T = sim.tets, a = 3 * T[4 * t], m = [], R = sim.bodies[b].R;
    for (let c = 1; c < 4; c++) { const v = 3 * T[4 * t + c]; m.push(x[v] - x[a], x[v + 1] - x[a + 1], x[v + 2] - x[a + 2]); }
    const I = inv3([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]), d = [P[0] - x[a], P[1] - x[a + 1], P[2] - x[a + 2]];
    const w = [0, I[0] * d[0] + I[1] * d[1] + I[2] * d[2], I[3] * d[0] + I[4] * d[1] + I[5] * d[2], I[6] * d[0] + I[7] * d[1] + I[8] * d[2]];
    w[0] = 1 - w[1] - w[2] - w[3];
    if (!Number.isFinite(w[0]) || Math.min(...w) < -1.6) return false;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A.rel[3 * i + j] = R[i] * A.R[j] + R[3 + i] * A.R[3 + j] + R[6 + i] * A.R[6 + j];
    A.stuck = { b, t, w, age: 0 }; A.sleep = 0; A.w = [0, 0, 0];
    return true;
  }
  carry(A, dt) {
    const S = A.stuck, sim = this.sim, x = sim.x, T = sim.tets, R = sim.bodies[S.b].R, p = [0, 0, 0];
    for (let c = 0; c < 4; c++) { const v = 3 * T[4 * S.t + c]; for (let d = 0; d < 3; d++) p[d] += x[v + d] * S.w[c]; }
    // under the ball it is pressed up into the jelly rather than down into the table
    p[1] = Math.max(p[1], this.floorY + A.r * 0.92);
    for (let d = 0; d < 3; d++) { A.v[d] = Math.max(-6, Math.min(6, (p[d] - A.x[d]) / dt)); A.x[d] = p[d]; }
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A.R[3 * i + j] = R[3 * i] * A.rel[j] + R[3 * i + 1] * A.rel[3 + j] + R[3 * i + 2] * A.rel[6 + j];
    S.age += dt; A.age += dt; A.sleep = 0;
  }

  step(dt, subs = 3) {
    const h = dt / subs;
    for (const A of this.list) if (A.stuck) { if (A.held || !A.free) A.stuck = null; else this.carry(A, dt); }
    // is any loose drop near a hedgehog? then the hedgehogs' tetrahedra are binned for contact tests this step
    const x = this.sim.x, mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (let i = 0; i < x.length; i += 3) for (let d = 0; d < 3; d++) { mn[d] = Math.min(mn[d], x[i + d]); mx[d] = Math.max(mx[d], x[i + d]); }
    this.box = [mn, mx];
    // an apple lying still is woken when a hedgehog on the move comes over it
    for (const A of this.list) if (A.free && !A.held && A.sleep > 0.6) for (const B of this.sim.bodies) {
      const m = A.r + 0.04;
      if (B.speed > 0.12 && A.x[0] > B.lo[0] - m && A.x[0] < B.hi[0] + m && A.x[1] < B.hi[1] + m && A.x[2] > B.lo[2] - m && A.x[2] < B.hi[2] + m) { A.sleep = 0; break; }
    }
    let near = false;
    for (const A of this.list) if (A.free && !A.stuck && !(A.sleep > 0.6 && !A.held) && A.ghost <= 0.05 && this.nearBox(A)) { near = true; break; }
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
  // where a ball (centre P, radius r) presses into a deformed hedgehog: carry its centre back to rest space through
  // the tetrahedron it is in (or nearest), ask the hedgehog's signed distance there, push out along the deformed normal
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
    return { n, pen: Math.min(r - sd, 0.08), t, w, coat: coatIn(Q[0], Q[1], Math.abs(Q[2])), b: sim.bodyOf[T[4 * t]] };
  }
  bodyContact(A, h) {
    const sim = this.sim, T = sim.tets, P = A.x, r = A.r;
    A.touch = false;
    const c = this.bodyQuery(P, r);
    if (!c) return;
    const { n, pen, t, w } = c;
    P[0] += n[0] * pen; P[1] += n[1] * pen; P[2] += n[2] * pen;
    A.touch = true;
    // a hedgehog rolling as a ball spears it, if it has met the coat and there is room among the spines
    if (sim.bodies[c.b].spears && !A.held && c.coat > 0.02 && this.onSpines(c.b) < 6) {
      const k = Math.min(pen, 0.5 * r) - 0.0, Pn = [P[0] - n[0] * k, P[1] - n[1] * k, P[2] - n[2] * k];
      if (this.spear(A, c.b, t, Pn)) { this.speared = (this.speared || 0) + 1; return; }
    }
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
      if (!A.free || A.stuck) continue;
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
      const A = L[i]; if (!A.free || A.stuck) continue;
      for (let j = i + 1; j < L.length; j++) {
        const B = L[j]; if (!B.free || B.stuck) continue;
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
    // the hedgehogs themselves
    for (const A of L) {
      if (!A.free || A.stuck || (A.sleep > 0.6 && !A.held) || A.ghost > 0) continue;
      if (near && this.nearBox(A)) this.bodyContact(A, h); else A.touch = false;
    }
    // put still drops to sleep (and wake any a hedgehog moves under)
    for (const A of L) {
      if (!A.free || A.held || A.stuck) { A.sleep = 0; continue; }
      const sp = Math.hypot(A.v[0], A.v[1], A.v[2]);
      const still = sp < 0.05 && A.x[1] < this.floorY + A.r + 0.002 && !A.touch;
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
//  The troupe: what each hedgehog does with itself. It hops to places on the table and to apples, eats them, gets back
//  on its feet when it has been turned over, and curls into a ball and rolls: across the table, round it in a ring with
//  the others, or wherever it has been flung or knocked.
// ─────────────────────────────────────────────────────────────
const BALL = {
  tuck: 0.3, open: 0.3, daze: 0.95,             // seconds: to curl up, to uncurl, and to come to its senses
  r: 0.47,                                      // its radius at scale 1
  from: 1.1, to: 2.1,                           // it uncurls when there is this much of a turn left before its feet are down (radians)
  up: 1.6, upTurn: 0.35, flat: 0.8,              // the hop it does that in: so high, higher for a longer turn; and how near level it opens
  turn: 3,                                      // back on its feet out of the ring, it staggers round to face the middle, at most this fast
  kick: 0.75, speed: 2.5,                       // the hop it curls up in, and how fast it drives itself
};
const ease = t => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u); };
const wrapPi = a => a - 2 * Math.PI * Math.floor((a + Math.PI) / (2 * Math.PI));

class Troupe {
  // opts.anchor(b, i, out): where point i of ANCHORS is now, on hedgehog b
  constructor(sim, drops, opts = {}) {
    this.sim = sim; this.drops = drops; this.anchor = opts.anchor;
    this.R = rng(opts.seed ?? 9117);
    this.arena = opts.arena ?? 1.5;        // they keep to a disc of this radius about `centre`
    this.centre = [0, 0];
    this.calm = !!opts.calm;               // reduced motion: smaller hops, a gentler wag
    this.tmp = [0, 0, 0];
    this.list = sim.bodies.map((B, b) => ({ b, head: [1, 0], goal: [B.home[0], B.home[1]], slots: Array.from({ length: SLOTS }, () => ({ t: -1, grow: 0, age: 0, life: 50 })) }));
    this.reset();
  }
  reset() {
    this.hops = 0; this.eaten = 0; this.rawrs = 0; this.turns = 0; this.bowled = 0; this.sense = 1; this.laps = 1;
    for (const P of this.list) {
      Object.assign(P, { roll: null, daze: 0, shut: 0, blinkT: 2 + 1.3 * P.b, holdT: 0, wearT: 0, shakeT: 0, startled: 0, mode: 'idle', wait: 1.1 + 0.5 * P.b, berry: -1, hopT: 0, walkT: 0, cad: 0.6, tumbleT: 0, rawrT: -1, rawrDue: Infinity, wagT: 0, wagClock: 0, upright: true, grounded: false });
      for (const S of P.slots) { S.t = -1; S.grow = 0; S.age = 0; }
    }
  }
  // everyone curls up and rolls round the table in a ring, all the same way: whichever way more of them are facing
  rawrAll(laps = 1) {
    this.laps = laps;
    let s = 0;
    for (const P of this.list) { const c = this.sim.bodies[P.b].c; s += (c[2] - this.centre[1]) * P.head[0] - (c[0] - this.centre[0]) * P.head[1]; }
    this.sense = s >= 0 ? 1 : -1;
    this.list.forEach((P, k) => { if (P.rawrT < 0) P.rawrDue = 0.02 + 0.14 * k; });
  }
  // let go of: it is already in a ball, and goes on in whatever direction it was flung
  released(b) { const P = this.list[b]; if (P && !P.roll) this.startRoll(P, this.sim.bodies[b], 'loose'); }
  inside() { let n = 0; for (const P of this.list) for (const S of P.slots) if (S.t >= 0) n++; return n; }
  hungry(P) { return P.slots.some(S => S.t < 0); }
  nearestBerry(B) {
    let best = -1, bd = Infinity;
    this.drops.list.forEach((A, i) => {
      if (!A.free || A.held || A.stuck || A.age < 0.5 || A.x[1] > 0.3) return;
      if (Math.hypot(A.x[0] - this.centre[0], A.x[2] - this.centre[1]) > this.arena + 1.3) return;
      const d = Math.hypot(A.x[0] - B.c[0], A.x[2] - B.c[2]);
      // (not one that somebody nearer is already on its way to)
      for (const O of this.list) if (O.berry === i && O.b !== B.b) { const C = this.sim.bodies[O.b].c; if (Math.hypot(A.x[0] - C[0], A.x[2] - C[2]) < d) return; }
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }

  step(dt) {
    const sim = this.sim, R = this.R;
    for (const P of this.list) sim.frame(P.b);
    for (const P of this.list) {
      const B = sim.bodies[P.b], s = B.scale, Rm = B.R;
      // the apples inside: in at the mouth, back to the stomach, and after a while digested
      for (const S of P.slots) if (S.t >= 0) {
        S.age += dt; S.t = Math.min(1, S.t + dt / 1.5);
        if (S.age > S.life) { S.grow -= dt * 0.5; if (S.grow <= 0) { S.grow = 0; S.t = -1; } } else S.grow = Math.min(1, S.grow + dt * 5);
      }
      // which way it faces: across its own left-to-right axis, which stays put while it rolls
      const fl = Math.hypot(Rm[8], Rm[2]);
      if (fl > 0.3) { P.head[0] = Rm[8] / fl; P.head[1] = -Rm[2] / fl; }
      P.grounded = sim.grounded(P.b) > 0.4 && Math.abs(B.vc[1]) < 0.7;
      P.upright = Rm[4] > 0.8;
      P.hopT += dt; P.wait -= dt; P.startled -= dt;
      if (P.wagT > 0) { P.wagT -= dt; P.wagClock += dt; sim.wag(P.b, 26 * Math.cos(P.wagClock * 20) * dt * (this.calm ? 0.5 : 1) * Math.sqrt(s)); }
      this.eyes(P, dt);

      // in the hand: it curls up, and stays so
      if (sim.grabbing && sim.grabBody === P.b) {
        if (P.mode !== 'held') { P.mode = 'held'; P.holdT = 0; P.holdA = B.poseA; P.roll = null; P.rawrT = -1; P.rawrDue = Infinity; P.berry = -1; P.shakeT = 0; }
        P.holdT += dt;
        const a = Math.max(P.holdA, 0.94 * ease((P.holdT - 0.1) / 0.4));
        sim.pose(P.b, a, 0); B.poseK = 0.5 * a; B.spears = false;
        continue;
      }
      if (P.mode === 'held') { P.mode = 'idle'; if (!P.roll) this.startRoll(P, B, 'loose'); }

      if (P.roll) { this.rolling(P, B, dt); continue; }
      if (this.flinch(P, B)) continue;

      // round, top-heavy and short in the leg, it would topple off one hop in ten: it leans back against a lean, either way
      if (Rm[4] > 0.25) {
        const o = sim.omega(P.b), lx = Rm[0], lz = Rm[6], ol = o[0] * lx + o[1] * Rm[3] + o[2] * lz;      // its turning about its own length
        const k = (55 * Rm[5] - 6 * ol) * dt, tip = P.grounded ? 0 : -(40 * Rm[3]) * dt;
        sim.kick(P.b, [0, 0, 0], [lx * k + Rm[2] * tip, 0, lz * k + Rm[8] * tip]);
      }
      // on its side or its back: it curls up, and a ball has no wrong way up; it uncurls the right way round
      if (!P.upright) {
        P.tumbleT += dt;
        if (P.tumbleT > 0.4 && B.lo[1] < 0.06 && Math.abs(B.vc[1]) < 0.8) { P.tumbleT = 0; this.startRoll(P, B, 'right'); }
        continue;
      }
      P.tumbleT = 0;

      // apples on its back: it wears them for a while, then shakes itself and they fly off
      if (this.shaking(P, B, dt)) continue;

      if (P.rawrDue < 1e8) {
        P.rawrDue -= dt;
        if (P.rawrDue <= 0 && P.grounded) { this.startRoll(P, B, 'ring'); continue; }
        if (P.rawrDue < -6) P.rawrDue = Infinity;
      }

      if (P.mode === 'idle' && P.wait <= 0) this.choose(P, B);
      if (P.mode !== 'walk') continue;
      P.walkT += dt;
      let tx = P.goal[0], tz = P.goal[1], near;
      if (P.berry >= 0) {
        const A = this.drops.list[P.berry];
        if (!A.free || A.held || !this.hungry(P)) { P.berry = -1; P.mode = 'idle'; P.wait = 0.15; continue; }
        // near enough when its muzzle is over the apple (or it has hopped right on top of it)
        const m = this.anchor(P.b, A_MOUTH, this.tmp);
        const md = Math.hypot(A.x[0] - m[0], A.x[2] - m[2]), cd = Math.hypot(A.x[0] - B.c[0], A.x[2] - B.c[2]);
        if ((md < 0.17 * s + A.r || cd < 0.45 * s) && A.x[1] < 0.5 * s && P.grounded) { this.eat(P, B, P.berry); continue; }
        tx = A.x[0]; tz = A.x[2]; near = md;
      } else {
        near = Math.hypot(tx - B.c[0], tz - B.c[2]);
        if (near < 0.3) { P.mode = 'idle'; P.wait = 0.7 + 2.4 * R(); if (R() < 0.3) { P.wagT = 0.7; P.wagClock = 0; } continue; }
      }
      if (P.walkT > 10) { P.berry = -1; P.mode = 'idle'; P.wait = 0.3; continue; }
      if (P.grounded && P.hopT > P.cad) this.hop(P, B, tx, tz, near);
    }
  }

  choose(P, B) {
    const R = this.R;
    P.walkT = 0; P.cad = 0.4 + 0.28 * B.scale + 0.14 * R();
    const loose = this.drops.list.reduce((k, A) => k + (A.free && !A.stuck && !A.held && A.x[1] < 0.3 ? 1 : 0), 0);
    if (this.hungry(P)) {
      const i = this.nearestBerry(B);
      if (i >= 0) {
        // with a good crop on the table it may roll through the apples instead, and come away wearing some
        const A = this.drops.list[i], dx = A.x[0] - B.c[0], dz = A.x[2] - B.c[2], d = Math.hypot(dx, dz);
        if (loose >= 5 && d > 0.7 && R() < 0.4) { P.goal = this.within([A.x[0] + dx / d * 0.7, A.x[2] + dz / d * 0.7]); this.startRoll(P, B, 'goal'); return; }
        P.berry = i; P.mode = 'walk'; return;
      }
    }
    P.berry = -1;
    // now and then: a shake of the rump, or a roll across the table for no particular reason
    const r = R();
    if (r < 0.08) { P.wagT = 0.9; P.wagClock = 0; P.wait = 1.2; return; }
    const roll = r < 0.24;
    // somewhere else on the table: the best of a few spots, away from the others and from where they are headed
    let best = P.goal, bs = -1;
    for (let k = 0; k < 6; k++) {
      const a = R() * 2 * Math.PI, rad = this.arena * Math.sqrt(R());
      const g = [this.centre[0] + Math.cos(a) * rad, this.centre[1] + Math.sin(a) * rad];
      let sc = Math.min(1.2, Math.hypot(g[0] - B.c[0], g[1] - B.c[2]));
      for (const Q of this.list) if (Q !== P) { const C = this.sim.bodies[Q.b].c; sc = Math.min(sc, Math.hypot(g[0] - C[0], g[1] - C[2]), Math.hypot(g[0] - Q.goal[0], g[1] - Q.goal[1])); }
      if (sc > bs) { bs = sc; best = g; }
    }
    P.goal = best;
    if (roll && Math.hypot(best[0] - B.c[0], best[1] - B.c[2]) > 1.1) { this.startRoll(P, B, 'goal'); return; }
    P.mode = 'walk';
  }
  // the nearest place to g that is on the table
  within(g) {
    const dx = g[0] - this.centre[0], dz = g[1] - this.centre[1], d = Math.hypot(dx, dz), k = d > this.arena ? this.arena / d : 1;
    return [this.centre[0] + dx * k, this.centre[1] + dz * k];
  }

  // one hop toward (tx, tz): a push forward and up, the front a little more than the back, and a turn in the air
  hop(P, B, tx, tz, near) {
    const sim = this.sim, s = B.scale, c = B.c;
    let dx = tx - c[0], dz = tz - c[2];
    const dist = Math.hypot(dx, dz) || 1e-6; dx /= dist; dz /= dist;
    // keep clear of the others
    for (const Q of this.list) if (Q !== P) {
      const QB = sim.bodies[Q.b], ex = c[0] - QB.c[0], ez = c[2] - QB.c[2], d = Math.hypot(ex, ez) || 1e-6, reach = 0.55 * (s + QB.scale) + 0.25;
      if (d < reach) { const k = 1.6 * (1 - d / reach); dx += ex / d * k; dz += ez / d * k; }
    }
    const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    const hx = P.head[0], hz = P.head[1];
    const delta = Math.atan2(hz * dx - hx * dz, hx * dx + hz * dz);     // the turn (about +y) that would face it
    const turn = Math.max(-0.75, Math.min(0.75, delta));
    const k = this.calm ? 0.7 : 1, root = Math.sqrt(s);
    const vu = (1.45 + 0.25 * this.R()) * root * k;
    const vf = Math.abs(delta) > 1.1 ? 0.2 : 1.2 * root * k * Math.min(1, 0.3 + near / 0.6);
    const T = 2 * vu / 9.81;
    const ch = Math.cos(turn / 2), sh = Math.sin(turn / 2), mx = hx * ch + hz * sh, mz = -hx * sh + hz * ch;
    sim.kick(P.b, [mx * vf, vu, mz * vf], [0, turn / T, 0], 0.32 * vu);
    P.hopT = 0; this.hops++;
  }

  eat(P, B, i) {
    const S = P.slots.find(q => q.t < 0);
    if (!S) return;
    const A = this.drops.list[i];
    A.free = false; A.hidden = true; A.held = false; this.drops.count();
    S.t = 0; S.grow = 0; S.age = 0; S.life = 40 + 25 * this.R();
    this.eaten++;
    P.berry = -1; P.mode = 'idle'; P.wait = 0.9; P.wagT = 1.2; P.wagClock = 0;
    this.sim.nod(P.b, 1.3 * Math.sqrt(B.scale));
  }

  // ── the ball ──
  // Curl up, roll, uncurl in the air, land on its feet, and be dizzy about it.
  //   'ring'  round the table's middle, the way everyone else is going     'goal'  to P.goal
  //   'loose' wherever it was flung or knocked: nothing drives it, it only runs down
  //   'right' from its side or its back, to get up
  startRoll(P, B, kind) {
    const root = Math.sqrt(B.scale), k = this.calm ? 0.7 : 1, hx = P.head[0], hz = P.head[1];
    P.roll = { phase: 'tuck', kind, t: 0, a0: B.poseA, spun: 0, last: this.pitch(B) };
    P.rawrT = 0; P.rawrDue = Infinity; P.mode = 'idle'; P.berry = -1; P.wait = 0; P.wagT = 0; P.shakeT = 0;
    if (kind === 'ring' || kind === 'goal') this.sim.kick(P.b, [hx * 0.8 * root * k, BALL.kick * root * k, hz * 0.8 * root * k], [0, 0, 0]);
    this.rawrs++;
  }
  // the angle of its nose above the table, in the upright plane it rolls in (0 on its feet, falling as it rolls forward)
  pitch(B) {
    const R = B.R, l = Math.hypot(R[8], R[2]) || 1;
    return Math.atan2(R[3], (R[0] * R[8] - R[6] * R[2]) / l);
  }
  // push its spin and its travel toward what is wanted, a fraction of the way each step
  steer(P, B, w, kw, vel, kv) {
    const o = this.sim.omega(P.b);
    this.sim.kick(P.b, vel ? [(vel[0] - B.vc[0]) * kv, 0, (vel[1] - B.vc[2]) * kv] : [0, 0, 0], [(w[0] - o[0]) * kw, (w[1] - o[1]) * kw, (w[2] - o[2]) * kw]);
  }
  rolling(P, B, dt) {
    const sim = this.sim, Q = P.roll, s = B.scale, root = Math.sqrt(s), Rm = B.R, calm = this.calm ? 0.65 : 1;
    const hx = P.head[0], hz = P.head[1], cx = this.centre[0], cz = this.centre[1];
    Q.t += dt; P.rawrT += dt;
    const ph = this.pitch(B), dp = wrapPi(ph - Q.last); Q.last = ph;
    if (Q.phase === 'roll') { Q.spun -= dp; this.turns += Math.abs(dp) / (2 * Math.PI); }
    // curling and uncurling push off the table, and set very firm they push hard: no higher than this, and no faster
    const over = B.vc[1] - 2.3 * root, vh = Math.hypot(B.vc[0], B.vc[2]), k4 = vh > 4.5 ? 4.5 / vh - 1 : 0;
    if (Q.phase !== 'daze' && (over > 0 || k4 < 0)) sim.kick(P.b, [B.vc[0] * k4, -Math.max(0, over), B.vc[2] * k4], [0, 0, 0]);
    // how far its left-to-right axis is off level, as the turn that would level it
    const zl = Math.hypot(Rm[2], Rm[8]) || 1, level = [Rm[5] * Rm[8] / zl, 0, -Rm[5] * Rm[2] / zl];

    if (Q.phase === 'tuck' || Q.phase === 'roll') {
      const a = Math.max(Q.a0, ease(Q.t / BALL.tuck));
      if (Q.phase === 'tuck') { sim.pose(P.b, a, 0); B.poseK = a; B.spears = false; if (Q.t >= BALL.tuck) { Q.phase = 'roll'; Q.t = 0; B.spears = true; } }
      // where it wants to go
      let dx = B.vc[0], dz = B.vc[2], want = Math.hypot(dx, dz), drive = true;
      const rx = B.c[0] - cx, rz = B.c[2] - cz, rr = Math.hypot(rx, rz) || 1e-6;
      if (Q.kind === 'ring') {
        // along the ring, leaning in or out to stay on it
        const ring = this.arena * 0.62, lean = Math.max(-1.1, Math.min(1.1, 2.2 * (ring - rr)));
        dx = this.sense * rz / rr + lean * rx / rr; dz = -this.sense * rx / rr + lean * rz / rr;
        want = BALL.speed * calm * (0.6 + 0.4 * root);
      } else if (Q.kind === 'goal') { dx = P.goal[0] - B.c[0]; dz = P.goal[1] - B.c[2]; Q.near = Math.hypot(dx, dz); want = 2.2 * calm * root; }
      else {
        // flung: it runs down, and the edge of the table turns it back
        drive = false; want *= Math.exp(-0.75 * dt);
        const lim = this.arena + 0.1; Q.over = rr > lim;
        if (rr > lim) { const vo = (dx * rx + dz * rz) / rr, k = Math.min(1, (rr - lim) * 9 * dt + (vo > 0 ? 14 * dt : 0)); dx -= rx / rr * (Math.max(vo, 0) + 0.8) * k; dz -= rz / rr * (Math.max(vo, 0) + 0.8) * k; want = Math.min(4, Math.hypot(dx, dz)); }
        want = Math.min(want, 5);
      }
      const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
      // keep clear of the others that are rolling too
      if (drive) for (const O of this.list) if (O !== P) {
        const C = sim.bodies[O.b].c, ex = B.c[0] - C[0], ez = B.c[2] - C[2], d = Math.hypot(ex, ez) || 1e-6, reach = 0.5 * (s + sim.bodies[O.b].scale) + 0.22;
        if (d < reach) { const k = 1.1 * (1 - d / reach); dx += ex / d * k; dz += ez / d * k; }
      }
      const dn = Math.hypot(dx, dz) || 1; dx /= dn; dz /= dn;
      const off = Math.atan2(hz * dx - hx * dz, hx * dx + hz * dz);        // the turn (about +y) that would face it
      const low = B.lo[1] < 0.05, go = Math.max(0.6, Math.cos(off));
      const mine = drive ? want * go : B.vc[0] * hx + B.vc[2] * hz;         // how fast it is to roll along its own heading
      const spin = mine / (BALL.r * s), yaw = Math.max(-4.5, Math.min(4.5, (drive ? 6 : (want > 0.6 && Math.abs(off) < 1.6 ? 4 : 0)) * off));
      const w = [hz * spin + 9 * level[0], yaw, -hx * spin + 9 * level[2]];
      const vel = drive ? [dx * 0.35 * want + hx * 0.65 * mine, dz * 0.35 * want + hz * 0.65 * mine] : [dx * want, dz * want];
      this.steer(P, B, w, (drive ? 9 : low ? 6 : 1) * dt, drive || (low && Q.phase === 'roll') || Q.over ? vel : null, (drive ? 7 : 5) * dt);
      if (Q.phase === 'tuck') return;

      // time to stop? then wait for the moment when its feet are about a third of a turn from being under it
      const left = ph >= 0 ? ph : ph + 2 * Math.PI;                          // how much further forward it has to turn
      const done = Q.kind === 'ring' ? Q.t > 0.9 && Q.spun > 2 * Math.PI * this.laps - 2.6 : Q.kind === 'goal' ? Q.near < 0.75 || Q.t > 2.6 : Q.t > 0.35 && B.speed < 1.15;
      const slow = B.speed < 0.5 && Q.t > (Q.kind === 'right' ? 0.12 : 0.45) && Math.abs(Rm[5]) < 0.5, late = Q.t > (drive ? 3.6 : 5);
      if (low && ((done && left > BALL.from && left < BALL.to) || slow || late) && B.vc[1] < 1) {
        // open up in the air: just high enough for the turn that is left (a small one backward if that is shorter)
        const rem = slow && left > 3.6 ? left - 2 * Math.PI : left;
        const vu = (BALL.up + BALL.upTurn * Math.abs(rem)) * root;
        Object.assign(Q, { phase: 'open', t: 0, rem, oT: -1, down: false, vx: hx * Math.min(0.55, B.speed * 0.3), vz: hz * Math.min(0.55, B.speed * 0.3) });
        sim.kick(P.b, [0, vu - Math.min(0, B.vc[1]), 0], [0, 0, 0]);
        B.spears = false;
      }
      return;
    }

    if (Q.phase === 'open') {
      // it opens only when it is nearly level again: any sooner and its nose or its tail would be driven into the table
      if (Q.oT < 0 && (Math.abs(wrapPi(ph)) < BALL.flat || Q.t > 0.4)) Q.oT = Q.t;
      const oT = Q.oT < 0 ? 0 : Q.t - Q.oT, a = 1 - ease(oT / BALL.open);
      sim.pose(P.b, a, 0); B.poseK = Math.max(a, 0.25);
      // turn at just the rate that brings its feet down as it arrives (it pushes off the table as it opens, so how long
      // it has is worked out again each step, from how high it is and how fast it is rising)
      const up0 = Math.max(0, B.c[1] - 0.36 * s), vy = B.vc[1], to = Math.max((vy + Math.sqrt(vy * vy + 19.62 * up0)) / 9.81, 0.07);
      if (!Q.down) {
        const far = Q.t < 0.1 && Math.abs(Q.rem) > 2.9;      // which way round, while either would do
        const left = far && Q.rem * ph < 0 ? ph + 2 * Math.PI * Math.sign(Q.rem) : ph, spin = Math.max(-11, Math.min(11, left / to));
        this.steer(P, B, [hz * spin + 9 * level[0], 0, -hx * spin + 9 * level[2]], Math.min(1, 16 * dt), [Q.vx, Q.vz], 6 * dt);
        if (Q.t > 0.12 && (up0 < 0.02 || B.lo[1] < 0.02) && vy < 0.1) Q.down = true;
      }
      if (oT > BALL.open + 0.02 && (Q.down || Q.t > 0.9)) { sim.pose(P.b, 0, 0); B.poseK = 0; Q.phase = 'daze'; Q.t = 0; }
      return;
    }

    // dizzy: it sways, the spirals in its eyes run down, and it blinks them away
    // (the further it has rolled, the dizzier; not at all if it has only got up)
    const dizzy = Math.min(1, Math.abs(Q.spun) / 4), u = Q.t / (BALL.daze * Math.max(0.2, dizzy)), up = Rm[4] > 0.6;
    P.daze = dizzy < 0.4 ? 0 : Math.max(0, 1 - Math.max(0, u - 0.55) / 0.4);
    sim.pose(P.b, 0, Math.sin(Q.t * 8.5) * (1 - ease(u)) * dizzy * (this.calm ? 0.5 : 1));
    // it staggers round to face the middle of the table, and so the others
    const toward = Q.kind === 'ring' ? Math.atan2(hz * (cx - B.c[0]) - hx * (cz - B.c[2]), hx * (cx - B.c[0]) + hz * (cz - B.c[2])) : 0;
    const turn = Math.max(-BALL.turn, Math.min(BALL.turn, 5 * toward));
    // (it keeps its balance, just)
    if (up) { const o = 7 * ph; this.steer(P, B, [hz * o + 7 * level[0], turn, -hx * o + 7 * level[2]], 5 * dt, B.lo[1] < 0.03 ? [0, 0] : null, 4 * dt); }
    if (u >= 1 || !up) this.endRoll(P, B);
  }
  endRoll(P, B) {
    this.sim.pose(P.b, 0, 0); B.poseK = 0; B.spears = false;
    P.roll = null; P.rawrT = -1; P.daze = 0; P.blinkT = 0; P.mode = 'idle'; P.wait = 0.3 + 0.5 * this.R(); P.startled = 0.8; P.wearT = 0;
  }
  // a ball coming in fast: the one it hits curls up on the spot and is sent rolling in its turn
  flinch(P, B) {
    if (P.startled > 0 || P.rawrDue < 1) return false;
    for (const O of this.list) {
      const Q = O.roll; if (O === P || !Q || (Q.phase !== 'roll' && Q.phase !== 'tuck')) continue;
      const C = this.sim.bodies[O.b], dx = B.c[0] - C.c[0], dz = B.c[2] - C.c[2], d = Math.hypot(dx, dz) || 1e-6, dy = Math.abs(B.c[1] - C.c[1]);
      const into = (C.vc[0] * dx + C.vc[2] * dz) / d;
      if (into < 0.7 || dy > 0.7 || d > 0.52 * B.scale + 0.48 * C.scale + 0.1) continue;
      const k = Math.min(2.6, into) * Math.min(1.25, 2 * C.scale / (C.scale + B.scale)) * 0.8;
      this.startRoll(P, B, 'loose');
      this.sim.kick(P.b, [dx / d * k, 0.9 * Math.sqrt(B.scale), dz / d * k], [0, 0, 0]);
      this.sim.kick(O.b, [-dx / d * into * 0.35, 0, -dz / d * into * 0.35], [0, 0, 0]);
      this.bowled++;
      return true;
    }
    return false;
  }
  // the apples on its spines: worn for a few seconds, then shaken off with a roll of the shoulders
  shaking(P, B, dt) {
    const sim = this.sim, on = this.drops.freeCount ? this.drops.onSpines(P.b) : 0, Rm = B.R, root = Math.sqrt(B.scale);
    if (P.shakeT > 0) {
      P.shakeT -= dt;
      const k = 95 * Math.cos(P.shakeT * 34) * dt * (this.calm ? 0.5 : 1);
      sim.kick(P.b, [0, 0, 0], [Rm[0] * k, 0, Rm[6] * k]);
      if (P.shakeT < 0.3 && on) for (const A of this.drops.list) if (A.stuck && A.stuck.b === P.b) {
        const dx = A.x[0] - B.c[0], dz = A.x[2] - B.c[2], d = Math.hypot(dx, dz) || 1, r = 0.9 + 0.5 * this.R();
        A.stuck = null; A.ghost = 0.3; A.age = 0; A.v = [B.vc[0] + dx / d * r, (1.7 + 0.5 * this.R()) * root, B.vc[2] + dz / d * r]; A.w = [6 * this.R() - 3, 0, 6 * this.R() - 3];
      }
      if (P.shakeT <= 0) P.wait = 0.5;
      return true;
    }
    if (!on) { P.wearT = 0; return false; }
    P.wearT += dt;
    if (P.wearT > 5 + P.b && P.grounded && P.mode === 'idle') { P.shakeT = 0.7; P.wearT = 0; }
    return false;
  }
  // its eyes: screwed shut in a ball, and a blink now and then
  eyes(P, dt) {
    const ball = P.mode === 'held' || (P.roll && P.roll.phase !== 'daze');
    P.blinkT -= dt;
    if (P.blinkT < -0.16) P.blinkT = P.roll ? 0.45 : 1.6 + 3 * this.R();
    const want = ball ? 1 : P.blinkT < 0 ? 1 : 0;
    P.shut += (want - P.shut) * Math.min(1, dt * 28);
  }
}
