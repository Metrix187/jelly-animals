// ===== main.js =====
// ─────────────────────────────────────────────────────────────
//  App: sim ↔ render glue, camera, picking, the cockles, the lights, UI
// ─────────────────────────────────────────────────────────────

const srgbToLin = c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const linToSrgb = c => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const hex = rgb => '#' + rgb.map(c => Math.round(Math.min(1, Math.max(0, linToSrgb(c))) * 255).toString(16).padStart(2, '0')).join('');
const hexLin = h => [1, 3, 5].map(i => srgbToLin(parseInt(h.slice(i, i + 2), 16) / 255));
const vnorm = v => { const l = Math.hypot(...v) || 1; return v.map(q => q / l); };
const lerp3 = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);

// three colourways (authored in sRGB, used in linear RGB)
// flesh: the clear jelly in transmission, density: how strongly it absorbs · fleshDeep: its scattering
// cola: the dark star inside · cream: round the eyes, and the feet · ring: the plates and knobs · cheek, skin: the cheeks and the smile
// seed: the eyes · tip: the eyespots · berry: a cockle's shell, berryIn: a pearl · glow: its light
const PALETTES = {
  royal: {
    name: 'Royal',
    flesh: hexLin('#8a5cf0'), density: 1.7, fleshDeep: hexLin('#5a2bc4'), cola: hexLin('#3a1470'), cream: hexLin('#fff3e2'),
    skin: hexLin('#1c0838'), seed: hexLin('#0b0812'), berry: hexLin('#c9785a'), berryIn: hexLin('#fff6e6'), glow: hexLin('#ffe2a8'),
    ring: hexLin('#ffb04a'), ringW: 0.95, cheek: hexLin('#ff7ab0'), tip: hexLin('#ff5a2a'), shadowTint: [0.62, 0.54, 0.86], rough: 0.09,
    ui: { deep: hexLin('#5a2bc4'), mid: hexLin('#8a5cf0'), pale: hexLin('#ff9a2e') },
  },
  biscuit: {
    name: 'Chocolate chip',
    flesh: hexLin('#f3b765'), density: 1.5, fleshDeep: hexLin('#d08a3a'), cola: hexLin('#8a4a22'), cream: hexLin('#fff8ea'),
    skin: hexLin('#3a1a08'), seed: hexLin('#120a06'), berry: hexLin('#6f8fb8'), berryIn: hexLin('#fdf6ff'), glow: hexLin('#fff0c4'),
    ring: hexLin('#4a2210'), ringW: 0.95, cheek: hexLin('#ff8a6a'), tip: hexLin('#ff4a3a'), shadowTint: [0.84, 0.7, 0.5], rough: 0.09,
    ui: { deep: hexLin('#d08a3a'), mid: hexLin('#f3b765'), pale: hexLin('#4a2210') },
  },
  lagoon: {
    name: 'Lagoon',
    flesh: hexLin('#1fb4d8'), density: 1.7, fleshDeep: hexLin('#0a7fb0'), cola: hexLin('#0b3f6e'), cream: hexLin('#f4fff6'),
    skin: hexLin('#04263a'), seed: hexLin('#060d14'), berry: hexLin('#d8907a'), berryIn: hexLin('#f6fbff'), glow: hexLin('#d8f6ff'),
    ring: hexLin('#ffe45c'), ringW: 0.92, cheek: hexLin('#ff8fa0'), tip: hexLin('#ff3f78'), shadowTint: [0.46, 0.74, 0.84], rough: 0.09,
    ui: { deep: hexLin('#0a7fb0'), mid: hexLin('#1fb4d8'), pale: hexLin('#ffe45c') },
  },
};

// the backdrop, chosen so that after the Neutral tone map it lands exactly on the page colour (lights on / out)
function invNeutral(o) {
  const m = Math.min(...o);
  const off = m >= 0.04 ? 0.04 : Math.sqrt(m / 6.25) - m;
  return o.map(v => v + off);
}
const BG_ON = invNeutral(hexLin('#e2dfda'));
const BG_OFF = invNeutral(hexLin('#15181e'));

const SCALE_CM = 2.0;      // illustrative: 1 simulation unit ≈ 2 cm (the biggest starfish is ≈ 2.9 cm across)
const DENSITY = 1.3;       // g/cm³, gummy candy

// the three of them: how big each is, and where it is put down (x, z, the way it faces)
const TRIO = [
  { scale: 1.0, x: -0.9, z: -0.25, yaw: -0.75 },
  { scale: 0.82, x: 0.75, z: 0.72, yaw: -0.95 },
  { scale: 0.66, x: 0.72, z: -0.95, yaw: -1.9 },
];

const $ = s => document.querySelector(s);

function setStatus(text, state) {
  const el = $('#status');
  $('#statusText').textContent = text;
  el.dataset.state = state;
}

function showFallback(title, detail) {
  const f = $('#fallback');
  f.hidden = false;
  $('#fallbackTitle').textContent = title;
  $('#fallbackDetail').textContent = detail;
  document.body.classList.add('no-gpu');
  setStatus('THREE.JS · UNAVAILABLE', 'off');
  for (const el of document.querySelectorAll('.panel button, .panel input')) el.disabled = true;
}

async function main() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = $('#gl');
  const N = TRIO.length;

  // ── build everything once: one starfish's lattice and surfaces, then the table of them ──
  const simMesh = buildSimMesh();
  const scene = buildScene(N);
  const PM = scene.animal, nV1 = scene.nV1, nV = scene.rest.length / 3, fixedV = PM.fixedVerts;
  const dropList = scene.drops, looseList = scene.loose;
  const emb = embed(simMesh.rest, simMesh.tets, new Float32Array(PM.pos), [fixedV, nV1 - fixedV]);
  const embC = embed(simMesh.rest, simMesh.tets, new Float32Array(ANCHORS.flat()));
  const sim = new SoftBody(simMesh, TRIO, { firmness: 0.5, damping: reduced.matches ? 0.65 : 0.4 });
  const n1 = sim.n1, T1 = simMesh.tets;
  const vol0 = sim.totalRestVolume;
  const drops = new DropSet(dropList, sim);
  // a point that rides the jelly of starfish b: point i of ANCHORS, wherever its tetrahedron has gone
  const anchor = (b, i, out) => {
    const x = sim.x, i4 = 4 * i, t = 4 * embC.tetOf[i], p0 = b * n1;
    const a = 3 * (T1[t] + p0), b2 = 3 * (T1[t + 1] + p0), c = 3 * (T1[t + 2] + p0), d = 3 * (T1[t + 3] + p0);
    const w0 = embC.w[i4], w1 = embC.w[i4 + 1], w2 = embC.w[i4 + 2], w3 = embC.w[i4 + 3];
    out[0] = x[a] * w0 + x[b2] * w1 + x[c] * w2 + x[d] * w3;
    out[1] = x[a + 1] * w0 + x[b2 + 1] * w1 + x[c + 1] * w2 + x[d + 1] * w3;
    out[2] = x[a + 2] * w0 + x[b2 + 2] * w1 + x[c + 2] * w2 + x[d + 2] * w3;
    return out;
  };
  const troupe = new Troupe(sim, drops, { anchor, arena: 1.7, calm: reduced.matches });

  // the loose cockles are rigid, and the pearls inside ride their paths: both keep their vertices as offsets from a centre
  const dropOf = new Int32Array(nV).fill(-1), dropOff = new Float32Array(nV * 3);
  dropList.forEach((A, i) => { for (let v = A.v0; v < A.v0 + A.nv; v++) { dropOf[v] = i; for (let k = 0; k < 3; k++) dropOff[3 * v + k] = scene.rest[3 * v + k] * A.r; } });
  const slotOf = new Int32Array(nV1).fill(-1), beadOff = new Float32Array(nV1 * 3);
  PM.tummy.forEach((A, i) => { for (let v = A.v0; v < A.v0 + A.nv; v++) { slotOf[v] = i; for (let k = 0; k < 3; k++) beadOff[3 * v + k] = PM.pos[3 * v + k] - A.p[k]; } });
  const index = scene.index;
  const bodyTriEnd = scene.body.count;
  const coreFirst = scene.core.first, coreEnd = scene.core.first + scene.core.count;

  let currentPalette = 'royal';
  const swatches = $('#swatches');
  for (const [key, p] of Object.entries(PALETTES)) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'swatch'; b.dataset.key = key;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', p.name + ' starfish');
    b.innerHTML = `<span class="chip"><i style="background:${hex(p.ui.mid)}"></i><i style="background:${hex(p.ui.deep)}"></i><i style="background:${hex(p.ui.pale)}"></i></span><span class="swname">${p.name}</span>`;
    b.addEventListener('click', () => setPalette(key));
    swatches.appendChild(b);
  }
  function setPalette(key) {
    currentPalette = key;
    for (const b of swatches.children) b.setAttribute('aria-checked', String(b.dataset.key === key));
    document.documentElement.style.setProperty('--accent', hex(PALETTES[key].ui.mid));
    document.documentElement.style.setProperty('--glow', hex(PALETTES[key].glow));
  }
  setPalette('royal');

  let renderer;
  try {
    renderer = await Renderer.create(canvas, { mesh: scene, simEdges: sim.edges, nParticles: sim.n });
  } catch (err) {
    console.warn(err);
    const msg = String(err && err.message || err);
    if (msg === 'no-webgl2' || /WebGL context/i.test(msg)) showFallback('These starfish need WebGL 2.', 'The browser could not create a WebGL 2 context, so three.js has nothing to draw with. Switch hardware acceleration on, or try a current Chrome, Edge, Firefox or Safari.');
    else if (msg === 'no-float-targets') showFallback('Float render targets are missing.', 'This GPU exposes WebGL 2 but not EXT_color_buffer_float, which the jelly needs for its depth and HDR passes. Try another browser or device.');
    else showFallback('The renderer could not start.', msg.slice(0, 400));
    return;
  }
  const dyn = renderer.dyn;
  const D = DYN;
  // the eyes, eyespots and bubbles carry their own (rest-space) centre for the shader
  for (let b = 0; b < N; b++) for (let v = PM.bodyVerts; v < fixedV; v++) for (let k = 0; k < 4; k++) dyn[D * (b * nV1 + v) + 6 + k] = PM.ctr[4 * v + k];
  for (let v = N * nV1; v < nV; v++) for (let k = 0; k < 4; k++) dyn[D * v + 6 + k] = scene.ctr[4 * v + k];
  // an eye's vertices, in its own frame: down the slope, out of the surface, out to the side
  const eyeOff = PM.eyes.map((E, i) => { const o = [], sg = i ? -1 : 1; for (let v = E.v0; v < E.v0 + E.nv; v++) { const d = [0, 1, 2].map(k => PM.pos[3 * v + k] - EYE.p[k] * (k === 2 ? sg : 1)), on = a => d[0] * a[0] + d[1] * a[1] + d[2] * a[2] * sg; o.push([on(EYE.u), on(EYE.w), on(EYE.v)]); } return o; });
  const valveOf = new Int8Array(nV); dropList.forEach(A => A.valve.forEach((q, i) => { valveOf[A.v0 + i] = q; }));
  const camera = renderer.camera;
  const vp = new THREE.Matrix4(), ivp = new THREE.Matrix4();

  // ── state ──
  const state = {
    paused: false, slow: false, showMesh: false,
    az: 0.62, el: 0.4, zoom: 1,
    time: 0,
    lightsOut: false, dark: 0,
  };
  renderer.onLost = () => setStatus('THREE.JS · CONTEXT LOST', 'off');
  renderer.onRestored = () => { setStatus(state.paused ? 'THREE.JS · PAUSED' : 'THREE.JS · LIVE', state.paused ? 'paused' : 'live'); requestAnimationFrame(frame); };

  // ── skinning: the jelly, the dark star, the eyespots and the bubbles follow their tetrahedra;
  //    a pearl inside rides along its path, between the points of it that ride the jelly;
  //    a loose cockle is rigid; one not yet tossed (or eaten) waits, folded to a point, under the table ──
  const nsm = new Float32Array(N * nV1 * 3);
  const ec = [0, 0, 0], eu = [0, 0, 0], ev = [0, 0, 0];
  const kp = [0, 0, 0], ka = [0, 0, 0], kb = [0, 0, 0];
  const slotAt = (b, si, t, out) => {
    const f = Math.min(Math.max(t, 0), 1) * (KP - 1), j = Math.min(KP - 2, Math.floor(f)), u = f - j;
    anchor(b, A_PATH + si * KP + j, ka); anchor(b, A_PATH + si * KP + j + 1, kb);
    for (let k = 0; k < 3; k++) out[k] = ka[k] + (kb[k] - ka[k]) * u;
    return out;
  };
  const hole = scene.home;
  const tetOf = emb.tetOf, skinW = emb.w;
  function skin() {
    const x = sim.x, L = drops.list;
    for (let b = 0; b < N; b++) {
      const base = b * nV1, p0 = b * n1, s = sim.bodies[b].scale, slots = troupe.list[b].slots;
      for (let lv = 0; lv < fixedV; lv++) {
        const o = D * (base + lv), i4 = 4 * lv, t = 4 * tetOf[lv];
        const a = 3 * (T1[t] + p0), b2 = 3 * (T1[t + 1] + p0), c = 3 * (T1[t + 2] + p0), d = 3 * (T1[t + 3] + p0);
        const w0 = skinW[i4], w1 = skinW[i4 + 1], w2 = skinW[i4 + 2], w3 = skinW[i4 + 3];
        dyn[o] = x[a] * w0 + x[b2] * w1 + x[c] * w2 + x[d] * w3;
        dyn[o + 1] = x[a + 1] * w0 + x[b2 + 1] * w1 + x[c + 1] * w2 + x[d + 1] * w3;
        dyn[o + 2] = x[a + 2] * w0 + x[b2 + 2] * w1 + x[c + 2] * w2 + x[d + 2] * w3;
        dyn[o + 3] = 0; dyn[o + 4] = 0; dyn[o + 5] = 0;
      }
      // the eyes: a shut one is drawn in to a line, curved up in the middle
      const sh = troupe.list[b].shut;
      for (let i = 0; i < 2; i++) {
        const e = PM.eyes[i], c = anchor(b, A_EYE + 3 * i, ec), p = anchor(b, A_EYE + 3 * i + 1, eu), q = anchor(b, A_EYE + 3 * i + 2, ev);
        for (let k = 0; k < 3; k++) { p[k] = (p[k] - c[k]) / 0.03; q[k] = (q[k] - c[k]) / 0.03; }
        const w0 = p[1] * q[2] - p[2] * q[1], w1 = p[2] * q[0] - p[0] * q[2], w2 = p[0] * q[1] - p[1] * q[0], wl = (i ? -1 : 1) * s / (Math.hypot(w0, w1, w2) || 1);
        for (let k = 0; k < e.nv; k++) {
          const O = eyeOff[i][k], o = D * (base + e.v0 + k), bow = O[2] / SHAPE.eye.b;
          const u = O[0] * (1 - 0.8 * sh) + sh * (0.03 * bow * bow - 0.012), w = O[1] * (1 - 0.35 * sh) + 0.006 * sh, v = O[2] * (1 + 0.1 * sh);
          dyn[o] = c[0] + p[0] * u + w0 * wl * w + q[0] * v; dyn[o + 1] = c[1] + p[1] * u + w1 * wl * w + q[1] * v; dyn[o + 2] = c[2] + p[2] * u + w2 * wl * w + q[2] * v;
          dyn[o + 7] = sh;
        }
      }
      let last = -1, c = hole, g = 0;
      for (let lv = fixedV; lv < nV1; lv++) {
        const o = D * (base + lv), si = slotOf[lv], k3 = 3 * lv;
        if (si !== last) {
          last = si;
          const K = slots[si];
          if (K.t >= 0) { c = slotAt(b, si, K.t, kp); g = K.grow * s; } else { c = hole; g = 0; }
        }
        dyn[o] = c[0] + beadOff[k3] * g; dyn[o + 1] = c[1] + beadOff[k3 + 1] * g; dyn[o + 2] = c[2] + beadOff[k3 + 2] * g;
        dyn[o + 3] = 0; dyn[o + 4] = 0; dyn[o + 5] = 0;
        dyn[o + 6] = c[0]; dyn[o + 7] = c[1]; dyn[o + 8] = c[2]; dyn[o + 9] = PM.tummy[si].r * s;
      }
    }
    // a cockle: rigid, but for its upper valve, which swings open on the hinge
    for (let v = N * nV1; v < scene.dropEnd; v++) {
      const o = D * v, A = L[dropOf[v]], S = A.shell;
      if (A.free || S) {
        const R = A.R, k = 3 * v, r = A.r, low = Math.max(0, 1 - Math.max(0, A.x[1] - r) * 12);
        let ox = dropOff[k], oy = dropOff[k + 1], oz = dropOff[k + 2], z = 1;
        const vv = valveOf[v] * (R[4] < 0 ? -1 : 1);
        if (S) {
          if (vv > 0) { const a = 0.95 * S.gape * (R[4] < 0 ? -1 : 1), c = Math.cos(a), n = Math.sin(a), hx = COCKLE.hinge[0] * r, dx = ox - hx; ox = hx + dx * c - oy * n; oy = dx * n + oy * c; }
          else if (vv === 0 && S.empty) { ox = oy = oz = 0; }
          z = S.age > 10 && S.by < 0 ? Math.max(0, 11 - S.age) : 1;
        }
        const sink = S ? 0 : -0.2 * r * low;
        dyn[o] = A.x[0] + (R[0] * ox + R[1] * oy + R[2] * oz) * z;
        dyn[o + 1] = A.x[1] + sink + (R[3] * ox + R[4] * oy + R[5] * oz - 0.8 * r * (1 - z) / Math.max(z, 1e-3)) * z;
        dyn[o + 2] = A.x[2] + (R[6] * ox + R[7] * oy + R[8] * oz) * z;
      } else { dyn[o] = hole[0]; dyn[o + 1] = hole[1]; dyn[o + 2] = hole[2]; }
      dyn[o + 3] = 0; dyn[o + 4] = 0; dyn[o + 5] = 0;
    }
    // a loose arm: its tube is laid along its beads
    for (let b = 0; b < N; b++) {
      const M = looseList[b], A = troupe.loose[b], n = LINKS - 1;
      for (let i = 0; i < M.nv; i++) {
        const o = D * (M.v0 + i);
        dyn[o + 3] = 0; dyn[o + 4] = 0; dyn[o + 5] = 0;
        if (!A.on) { dyn[o] = hole[0]; dyn[o + 1] = hole[1]; dyn[o + 2] = hole[2]; continue; }
        const q = M.at[i], f = Math.max(-0.05, Math.min(1.04, q[0] / M.len)) * n, j = Math.max(0, Math.min(n - 1, Math.floor(f))), t = f - j, z = A.scale * Math.min(1, 0.25 + A.size);
        const X = A.x, p0 = X[Math.max(0, j - 1)], p1 = X[j], p2 = X[j + 1], p3 = X[Math.min(n, j + 2)], P = [0, 0, 0], T = [0, 0, 0];
        for (let d = 0; d < 3; d++) {                       // a Catmull–Rom curve through the beads, and its direction
          const m1 = (p2[d] - p0[d]) * 0.5, m2 = (p3[d] - p1[d]) * 0.5, t2 = t * t, t3 = t2 * t;
          P[d] = (2 * t3 - 3 * t2 + 1) * p1[d] + (t3 - 2 * t2 + t) * m1 + (3 * t2 - 2 * t3) * p2[d] + (t3 - t2) * m2;
          T[d] = (6 * t2 - 6 * t) * p1[d] + (3 * t2 - 4 * t + 1) * m1 + (6 * t - 6 * t2) * p2[d] + (3 * t2 - 2 * t) * m2;
        }
        const l = Math.hypot(...T) || 1, tx = T[0] / l, ty = T[1] / l, tz = T[2] / l, U = A.up, k = U[0] * tx + U[1] * ty + U[2] * tz;
        let ux = U[0] - tx * k, uy = U[1] - ty * k, uz = U[2] - tz * k; const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
        const sx = ty * uz - tz * uy, sy = tz * ux - tx * uz, sz = tx * uy - ty * ux;
        dyn[o] = P[0] + (ux * q[1] + sx * q[2]) * z; dyn[o + 1] = Math.max(0.001, P[1] + (uy * q[1] + sy * q[2]) * z); dyn[o + 2] = P[2] + (uz * q[1] + sz * q[2]) * z;
      }
    }
    for (let t = 0; t < index.length; t += 3) {
      const a = D * index[t], b = D * index[t + 1], c = D * index[t + 2];
      const e1x = dyn[b] - dyn[a], e1y = dyn[b + 1] - dyn[a + 1], e1z = dyn[b + 2] - dyn[a + 2];
      const e2x = dyn[c] - dyn[a], e2y = dyn[c + 1] - dyn[a + 1], e2z = dyn[c + 2] - dyn[a + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      dyn[a + 3] += nx; dyn[a + 4] += ny; dyn[a + 5] += nz;
      dyn[b + 3] += nx; dyn[b + 4] += ny; dyn[b + 5] += nz;
      dyn[c + 3] += nx; dyn[c + 4] += ny; dyn[c + 5] += nz;
    }
    for (let o = 0; o < dyn.length; o += D) {
      const l = Math.hypot(dyn[o + 3], dyn[o + 4], dyn[o + 5]) || 1;
      dyn[o + 3] /= l; dyn[o + 4] /= l; dyn[o + 5] /= l;
    }
    // one smoothing pass over the jelly's surface and the dark star: the lattice deforms piecewise-linearly,
    // and without this the studio's reflections pick out every kink between tetrahedra
    nsm.fill(0);
    const smooth = (t0, t1) => {
      for (let t = t0; t < t1; t += 3) {
        const a = index[t], b = index[t + 1], c = index[t + 2];
        const A = D * a, B = D * b, C = D * c;
        const sx = dyn[A + 3] + dyn[B + 3] + dyn[C + 3], sy = dyn[A + 4] + dyn[B + 4] + dyn[C + 4], sz = dyn[A + 5] + dyn[B + 5] + dyn[C + 5];
        nsm[3 * a] += sx; nsm[3 * a + 1] += sy; nsm[3 * a + 2] += sz;
        nsm[3 * b] += sx; nsm[3 * b + 1] += sy; nsm[3 * b + 2] += sz;
        nsm[3 * c] += sx; nsm[3 * c + 1] += sy; nsm[3 * c + 2] += sz;
      }
    };
    smooth(0, bodyTriEnd); smooth(coreFirst, coreEnd);
    for (let v = 0; v < N * nV1; v++) {
      const k = 3 * v, l = Math.hypot(nsm[k], nsm[k + 1], nsm[k + 2]);
      if (l > 1e-9) { dyn[D * v + 3] = nsm[k] / l; dyn[D * v + 4] = nsm[k + 1] / l; dyn[D * v + 5] = nsm[k + 2] / l; }
    }
  }

  // ── camera & framing (keeps the starfish clear of the text and panel) ──
  const cam = { viewProj: null, view: null, invViewProj: null, pos: [0, 0, 0], fwd: [0, 0, -1] };
  const target = [0, 0.34, 0.0];
  const FOV = 27 * Math.PI / 180;
  function safeRect() {
    const cr = canvas.getBoundingClientRect();
    if (document.body.classList.contains('stacked')) return { x: 0, y: 0, w: cr.width, h: cr.height };
    const panel = $('.panel').getBoundingClientRect();
    const head = $('.masthead').getBoundingClientRect();
    const read = $('.readouts').getBoundingClientRect();
    const left = Math.min(head.right - cr.left, cr.width * 0.24) * 0.55;
    const right = panel.left - cr.left - 12;
    const top = Math.min(head.bottom - cr.top, cr.height * 0.34) * 0.5;
    const bottom = read.top - cr.top + 24;
    return { x: left, y: top, w: Math.max(200, right - left), h: Math.max(200, bottom - top) };
  }
  // the camera eases a little way after the starfish, wherever the three of them are (never while one is held)
  const home = target.slice();
  function follow(dt) {
    if (drag.mode === 'grab') return;
    let mx = 0, mz = 0;
    for (const B of sim.bodies) { mx += B.c[0] / N; mz += B.c[2] / N; }
    const k = 1 - Math.exp(-dt * 1.2);
    target[0] += (home[0] + mx * 0.45 - target[0]) * k; target[2] += (home[2] + mz * 0.45 - target[2]) * k;
    troupe.centre[0] = home[0]; troupe.centre[1] = home[2];
  }
  // they cartwheel facing whoever is watching
  function watched() { troupe.view[0] = Math.sin(state.az); troupe.view[1] = Math.cos(state.az);
  }
  function updateCamera() {
    const W = renderer.w, H = renderer.h;
    const cr = canvas.getBoundingClientRect();
    const r = safeRect();
    const aspect = W / H;
    const hf = r.h / cr.height, wf = r.w / cr.width;
    // fit the table the starfish keep to, with room for the one that has just been flung
    const st = document.body.classList.contains('stacked');
    const Rh = troupe.arena + (st ? 0.5 : 0.6), Rv = st ? 1.25 : 0.98;
    const t2 = Math.tan(FOV / 2);
    const dist = Math.max(Rv / (t2 * 0.9 * hf), Rh / (t2 * 0.92 * aspect * wf)) * state.zoom;
    const ce = Math.cos(state.el);
    const eye = [target[0] + dist * Math.sin(state.az) * ce, target[1] + dist * Math.sin(state.el), target[2] + dist * Math.cos(state.az) * ce];
    camera.fov = FOV * 180 / Math.PI; camera.aspect = aspect; camera.near = 0.1; camera.far = 80;
    camera.position.set(eye[0], eye[1], eye[2]);
    camera.lookAt(target[0], target[1], target[2]);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    // lens shift so the target lands at the centre of the safe rect
    const cx = (r.x + r.w / 2) / cr.width, cy = (r.y + r.h / 2) / cr.height;
    const pe = camera.projectionMatrix.elements;
    pe[8] -= (cx * 2 - 1); pe[9] -= -(cy * 2 - 1);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    ivp.copy(vp).invert();
    cam.view = camera.matrixWorldInverse.elements; cam.viewProj = vp.elements; cam.invViewProj = ivp.elements;
    cam.pos = eye;
    const f = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
    const fl = Math.hypot(...f); cam.fwd = f.map(v => v / fl);
  }

  // light rig: key from behind and above (so the edges of the arms glow toward the camera)
  const keyDir = vnorm([-0.45, 0.86, -0.36]);
  const light = { dir: keyDir, intensity: 2.3, at: [0, 0.3, 0] };
  function updateLight() {
    // shadow and height maps are centred where the camera looks, which is where the starfish are
    light.at = [target[0], 0.3, target[2]];
    light.intensity = 2.3 * (1 - 0.86 * state.dark);
  }

  // ── resize ──
  function resize() {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, window.__fixPR || 2);
    renderer.resize(r.width * dpr, r.height * dpr, r.width, r.height, dpr);
  }
  const stacked = matchMedia('(max-width: 860px), (max-height: 560px) and (max-width: 1000px)');
  const viewEl = () => (stacked.matches ? 0.7 : 0.4);
  const applyLayout = () => {
    document.body.classList.toggle('stacked', stacked.matches);
    // a narrow stage is a smaller table, seen from higher up, so the starfish stay a fair size on it
    troupe.arena = stacked.matches ? 1.3 : 1.7;
    state.el = viewEl();
    resize();
  };
  stacked.addEventListener('change', applyLayout);
  applyLayout();
  new ResizeObserver(resize).observe(canvas);

  // ── picking ──
  function rayFrom(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const nx = ((clientX - r.left) / r.width) * 2 - 1, ny = 1 - ((clientY - r.top) / r.height) * 2;
    const m = cam.invViewProj;
    const un = (x, y, z) => {
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w, (m[2] * x + m[6] * y + m[10] * z + m[14]) / w];
    };
    const a = un(nx, ny, -1), b = un(nx, ny, 1);
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const l = Math.hypot(...d);
    return { o: a, d: d.map(v => v / l) };
  }
  // nearest hit on a starfish's surface: distance along the ray (or Infinity); pickT.body is the starfish that was hit
  function pickT(ray) {
    let best = Infinity, bv = -1;
    const { o, d } = ray;
    for (let t = 0; t < bodyTriEnd; t += 3) {
      const a = D * index[t], b = D * index[t + 1], c = D * index[t + 2];
      const e1x = dyn[b] - dyn[a], e1y = dyn[b + 1] - dyn[a + 1], e1z = dyn[b + 2] - dyn[a + 2];
      const e2x = dyn[c] - dyn[a], e2y = dyn[c + 1] - dyn[a + 1], e2z = dyn[c + 2] - dyn[a + 2];
      const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-12) continue;
      const inv = 1 / det;
      const tx = o[0] - dyn[a], ty = o[1] - dyn[a + 1], tz = o[2] - dyn[a + 2];
      const uu = (tx * px + ty * py + tz * pz) * inv; if (uu < 0 || uu > 1) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      const vv = (d[0] * qx + d[1] * qy + d[2] * qz) * inv; if (vv < 0 || uu + vv > 1) continue;
      const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (tt > 1e-4 && tt < best) { best = tt; bv = index[t]; }
    }
    pickT.body = bv < 0 ? -1 : Math.floor(bv / nV1);
    return best;
  }
  // nearest loose drop along the ray (not one hidden behind a starfish)
  function pickDrop(ray, bodyT, touch) {
    const { o, d } = ray;
    let best = -1, bt = Infinity;
    for (let i = 0; i < drops.n; i++) {
      const A = drops.list[i]; if (!A.free) continue;
      const cx = A.x[0] - o[0], cy = A.x[1] - o[1], cz = A.x[2] - o[2];
      const tc = cx * d[0] + cy * d[1] + cz * d[2];
      if (tc <= 0) continue;
      const r = A.r * (touch ? 2.6 : 1.8);
      const d2 = cx * cx + cy * cy + cz * cz - tc * tc;
      if (d2 > r * r) continue;
      const t = tc - Math.sqrt(r * r - d2);
      if (t > bodyT + 0.02) continue;
      if (t < bt) { bt = t; best = i; }
    }
    return best;
  }

  // forgiving fallback for grabs that land just outside the rounded silhouette: the nearest particle on screen
  function pickNear(clientX, clientY, maxPx) {
    const r = canvas.getBoundingClientRect(), M = cam.viewProj, x = sim.x;
    let best = -1, bd = maxPx * maxPx;
    for (let i = 0; i < sim.n; i++) {
      const X = x[3 * i], Y = x[3 * i + 1], Z = x[3 * i + 2];
      const w = M[3] * X + M[7] * Y + M[11] * Z + M[15];
      const sx = r.left + ((M[0] * X + M[4] * Y + M[8] * Z + M[12]) / w * 0.5 + 0.5) * r.width;
      const sy = r.top + (0.5 - (M[1] * X + M[5] * Y + M[9] * Z + M[13]) / w * 0.5) * r.height;
      const dd = (sx - clientX) ** 2 + (sy - clientY) ** 2 - w * 1e-3; // prefer nearer particles on ties
      if (dd < bd) { bd = dd; best = i; }
    }
    pickNear.body = best < 0 ? -1 : sim.bodyOf[best];
    return best < 0 ? null : [x[3 * best], x[3 * best + 1], x[3 * best + 2]];
  }

  // ── pointer interaction ──
  // grab: a starfish · drop: a loose cockle, in the hand · orbit: the view
  const drag = { mode: null, id: -1, plane: null, twist: 0, twist0: 0, second: null, lastX: 0, lastY: 0, drop: -1, grabOff: null, body: -1, arm: -1 };
  function rotMat(axis, ang) {
    const [x, y, z] = axis, c = Math.cos(ang), s = Math.sin(ang), t = 1 - c;
    return [t * x * x + c, t * x * y - s * z, t * x * z + s * y,
      t * x * y + s * z, t * y * y + c, t * y * z - s * x,
      t * x * z - s * y, t * y * z + s * x, t * z * z + c];
  }
  function dragTarget(clientX, clientY) {
    const ray = rayFrom(clientX, clientY);
    const { p, n } = drag.plane;
    const den = ray.d[0] * n[0] + ray.d[1] * n[1] + ray.d[2] * n[2];
    if (Math.abs(den) < 1e-5) return null;
    const t = ((p[0] - ray.o[0]) * n[0] + (p[1] - ray.o[1]) * n[1] + (p[2] - ray.o[2]) * n[2]) / den;
    const q = [ray.o[0] + ray.d[0] * t, ray.o[1] + ray.d[1] * t, ray.o[2] + ray.d[2] * t];
    // keep the grab within a generous but finite reach, and above the floor
    const dx = q[0] - target[0], dz = q[2] - target[2], lim = 3.4, dl = Math.hypot(dx, dz);
    if (dl > lim) { q[0] = target[0] + dx / dl * lim; q[2] = target[2] + dz / dl * lim; }
    q[1] = Math.min(Math.max(q[1], 0.02), 3.2);
    return q;
  }
  function applyDrag(x, y) {
    const q = dragTarget(x, y);
    if (!q) return;
    if (drag.mode === 'grab') sim.moveGrab(q, rotMat(cam.fwd, drag.twist));
    else if (drag.mode === 'drop') {
      const A = drops.list[drag.drop], o = drag.grabOff || [0, 0, 0];
      q[0] += o[0]; q[1] += o[1]; q[2] += o[2];
      q[1] = Math.max(q[1], A.r);
      A.target = q;
    } else if (drag.mode === 'arm') { q[1] = Math.max(q[1], 0.08); troupe.loose[drag.arm].target = q; }
  }
  function letGo() {
    if (drag.mode === 'grab') { sim.endGrab(); troupe.released(drag.body); }
    if (drag.mode === 'drop' && drag.drop >= 0) drops.list[drag.drop].held = false;
    if (drag.mode === 'arm') troupe.loose[drag.arm].held = false;
    drag.mode = null; drag.id = -1; drag.second = null; drag.drop = -1; drag.body = -1;
  }
  canvas.addEventListener('pointerdown', e => {
    if (drag.mode === 'grab' && e.pointerId !== drag.id && e.pointerType === 'touch') {
      // second finger twists the grabbed patch
      drag.second = { id: e.pointerId, x: e.clientX, y: e.clientY };
      drag.twist0 = drag.twist - Math.atan2(e.clientY - drag.lastY, e.clientX - drag.lastX);
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* synthetic pointer */ }
      return;
    }
    if (drag.mode) return;
    if (e.button !== undefined && e.button > 0 && e.pointerType === 'mouse') return;
    drag.id = e.pointerId; drag.lastX = e.clientX; drag.lastY = e.clientY;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* synthetic pointer */ }
    canvas.dataset.cursor = 'grabbing';
    e.preventDefault();
    if (state.paused) { drag.mode = 'orbit'; canvas.dataset.cursor = 'orbit'; return; }
    const ray = rayFrom(e.clientX, e.clientY), bt = pickT(ray);
    let body = pickT.body;
    const di = pickDrop(ray, bt, e.pointerType === 'touch');
    if (di >= 0) {
      const A = drops.list[di], c = A.x.slice();
      drag.drop = di; drag.mode = 'drop';
      drag.plane = { p: c, n: cam.fwd.slice() };
      const q0 = dragTarget(e.clientX, e.clientY) || c.slice();
      drag.grabOff = [c[0] - q0[0], c[1] - q0[1], c[2] - q0[2]];
      A.held = true; A.target = c; A.sleep = 0;
      return;
    }
    let hit = null;
    if (bt < Infinity) hit = [ray.o[0] + ray.d[0] * bt, ray.o[1] + ray.d[1] * bt, ray.o[2] + ray.d[2] * bt];
    else { hit = pickNear(e.clientX, e.clientY, e.pointerType === 'touch' ? 34 : 18); body = pickNear.body; }
    if (hit && body >= 0) {
      drag.mode = 'grab'; drag.twist = 0; drag.body = body;
      drag.plane = { p: hit, n: cam.fwd.slice() };
      sim.beginGrab(hit, 0.34 * sim.bodies[body].scale, body);
    } else {
      drag.mode = 'orbit';
      canvas.dataset.cursor = 'orbit';
    }
  });
  canvas.addEventListener('pointermove', e => {
    if (drag.second && e.pointerId === drag.second.id) {
      drag.second.x = e.clientX; drag.second.y = e.clientY;
      drag.twist = drag.twist0 + Math.atan2(drag.second.y - drag.lastY, drag.second.x - drag.lastX);
      drag.twist = Math.max(-1.3, Math.min(1.3, drag.twist));
      applyDrag(drag.lastX, drag.lastY);
      return;
    }
    if (e.pointerId !== drag.id || !drag.mode) { hoverX = e.clientX; hoverY = e.clientY; hoverDirty = true; return; }
    const dx = e.clientX - drag.lastX, dy = e.clientY - drag.lastY;
    drag.lastX = e.clientX; drag.lastY = e.clientY;
    if (drag.mode === 'orbit') {
      state.az = state.az - dx * 0.006;
      state.el = Math.max(0.12, Math.min(1.3, state.el + dy * 0.005));
    } else applyDrag(e.clientX, e.clientY);
  });
  const endPointer = e => {
    if (drag.second && e.pointerId === drag.second.id) { drag.second = null; return; }
    if (e.pointerId !== drag.id) return;
    letGo();
    canvas.dataset.cursor = '';
    hoverDirty = true;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('lostpointercapture', endPointer);
  // wheel: twists the held starfish (wherever the pointer is), otherwise zooms when over the stage
  window.addEventListener('wheel', e => {
    if (drag.mode === 'grab') {
      e.preventDefault();
      const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      drag.twist = Math.max(-1.3, Math.min(1.3, drag.twist + d * 0.004));
      applyDrag(drag.lastX, drag.lastY);
    } else if (e.target === canvas) {
      e.preventDefault();
      state.zoom = Math.max(0.5, Math.min(1.7, state.zoom * Math.exp(e.deltaY * 0.001)));
    }
  }, { passive: false });
  canvas.addEventListener('dblclick', () => { state.az = 0.62; state.el = viewEl(); state.zoom = 1; });
  let hoverX = 0, hoverY = 0, hoverDirty = false;

  // ── UI ──
  const firm = $('#firmness'), damp = $('#damping');
  const firmOut = $('#firmnessOut'), dampOut = $('#dampingOut');
  const syncSliders = () => {
    sim.firmness = firm.value / 100; sim.damping = damp.value / 100;
    firmOut.textContent = (firm.value / 100).toFixed(2);
    dampOut.textContent = (damp.value / 100).toFixed(2);
  };
  firm.value = Math.round(sim.firmness * 100); damp.value = Math.round(sim.damping * 100);
  firm.addEventListener('input', syncSliders); damp.addEventListener('input', syncSliders);
  syncSliders();

  // ── cockles: a handful tossed onto the table from above, each from its own height so they arrive one by one ──
  function toss() {
    if (state.paused) return;
    const L = drops.list;
    for (let k = 0; k < 7; k++) {
      let i = L.findIndex(A => A.hidden);
      if (i < 0) {
        // all out: take back the one that has lain still on the table the longest
        let bs = -1;
        L.forEach((A, q) => { if (A.free && !A.held && A.sleep > 0.6 && A.age > bs) { bs = A.age; i = q; } });
      }
      if (i < 0) return;
      const a = Math.random() * 2 * Math.PI, rad = troupe.arena * 0.95 * Math.sqrt(Math.random());
      drops.release(i, [home[0] + Math.cos(a) * rad, 1.5 + 0.3 * k + 0.2 * Math.random(), home[2] + Math.sin(a) * rad],
        [(Math.random() - 0.5) * 0.7, -0.4 * Math.random(), (Math.random() - 0.5) * 0.7],
        [(Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12]);
    }
  }

  let acc = 0;
  $('#rawr').addEventListener('click', () => { if (!state.paused) troupe.rawrAll(); });
  $('#berries').addEventListener('click', toss);
  $('#reset').addEventListener('click', () => {
    letGo();
    canvas.dataset.cursor = '';
    sim.reset(reduced.matches ? 0 : 0.3); drops.reset(); troupe.reset(); acc = 0;
  });
  $('#slow').addEventListener('change', e => { state.slow = e.target.checked; });
  $('#mesh').addEventListener('change', e => { state.showMesh = e.target.checked; });
  const pauseBtn = $('#pause');
  pauseBtn.addEventListener('click', () => {
    state.paused = !state.paused;
    if (state.paused && (drag.mode === 'grab' || drag.mode === 'drop' || drag.mode === 'arm')) letGo();
    pauseBtn.textContent = state.paused ? 'Resume' : 'Pause';
    pauseBtn.setAttribute('aria-pressed', String(state.paused));
    setStatus(state.paused ? 'THREE.JS · PAUSED' : 'THREE.JS · LIVE', state.paused ? 'paused' : 'live');
  });
  // the lights: out, the room goes dark and the pearls the starfish have eaten, and the eyespots on their arms, are the only light left
  const lightsBtn = $('#lights');
  function setLights(out) {
    state.lightsOut = out;
    document.body.classList.toggle('lights-out', out);
    lightsBtn.textContent = out ? 'Lights on' : 'Lights out';
    lightsBtn.setAttribute('aria-pressed', String(out));
  }
  lightsBtn.addEventListener('click', () => setLights(!state.lightsOut));
  window.addEventListener('keydown', e => {
    if (e.target.closest && e.target.closest('input, button, summary')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === ' ') { e.preventDefault(); pauseBtn.click(); }
    if (e.key === 'r' || e.key === 'R') $('#rawr').click();
    if (e.key === 'b' || e.key === 'B') $('#berries').click();
    if (e.key === 'x' || e.key === 'X') $('#reset').click();
    if (e.key === 'l' || e.key === 'L') lightsBtn.click();
  });

  $('#nParticles').textContent = n1.toLocaleString('en');
  $('#nTets').textContent = sim.nT1.toLocaleString('en');
  $('#nBubbles').textContent = String(PM.bubbleCount);
  $('#nSlots').textContent = String(SLOTS);
  const massOut = $('#massOut'), volOut = $('#volOut'), hopOut = $('#hopOut'), berryOut = $('#berryOut');
  // the mass from the volume enclosed by one starfish's surface (divergence theorem over its triangles), at each one's size
  let encl = 0;
  { const p = PM.pos, I = PM.body; for (let t = 0; t < I.length; t += 3) { const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    encl += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6; } }
  massOut.textContent = (Math.abs(encl) * TRIO.reduce((s, I) => s + I.scale ** 3, 0) * SCALE_CM ** 3 * DENSITY).toFixed(1);
  function updateReadouts() {
    volOut.textContent = (sim.volumeRatio() * sim.totalRestVolume / vol0 * 100).toFixed(1);
    hopOut.textContent = String(troupe.arms());
    berryOut.textContent = String(troupe.inside());
  }

  // keep loose cockles on a table of finite size (a soft lip round the edge of the view)
  function corral() {
    for (const A of drops.list) {
      if (!A.free || A.held) continue;
      const dx = A.x[0] - home[0], dz = A.x[2] - home[2], d = Math.hypot(dx, dz), lim = troupe.arena + 1.0;
      if (d > lim) { A.x[0] = home[0] + dx / d * lim; A.x[2] = home[2] + dz / d * lim; const vn = (A.v[0] * dx + A.v[2] * dz) / d; if (vn > 0) { A.v[0] -= 1.5 * vn * dx / d; A.v[2] -= 1.5 * vn * dz / d; } }
    }
  }

  // one fixed step of everything: what the starfish decide, the jelly, the loose cockles
  function fixedStep() {
    watched();
    troupe.step(sim.stepDt);
    // an arm has come off in the hand: from here on it is the arm that is held
    if (troupe.snapped !== null) { if (drag.mode === 'grab') { drag.mode = 'arm'; drag.arm = troupe.snapped; } else troupe.loose[troupe.snapped].held = false; troupe.snapped = null; }
    sim.step();
    if (drops.freeCount) { drops.step(sim.stepDt); corral(); }
  }
  // a small hook for automated checks
  window.__jelly = { sim, drops, troupe, state, cam, pickT, pickDrop, rayFrom, renderer, toss, anchor, dyn, drag, scene, setLights, setPalette, advance: n => { for (let i = 0; i < n; i++) fixedStep(); }, get fps() { return fps; }, get stepMs() { return stepAvg; } };

  // ── loop ──
  sim.reset(reduced.matches ? 0 : 0.3);
  troupe.step(0);
  let last = performance.now(), fpsStart = last, readoutT = 0, fps = 60, frames = 0, fpsT = 0, first = true, stepAvg = 4;
  skin();
  const tips = Array.from({ length: 15 }, () => [0, -9, 0, 0]);
  const glow = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], instDepth = [0, 0, 0], tum = [0, 0, 0], chase = [0, 2, 4], lit = new Float32Array(15);
  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (!state.paused) {
      acc += dt * (state.slow ? 0.25 : 1);
      let steps = 0;
      while (acc >= sim.stepDt && steps < 3) {
        const t0 = performance.now();
        fixedStep();
        acc -= sim.stepDt; steps++;
        stepAvg += (performance.now() - t0 - stepAvg) * 0.05;
      }
      // a slow device: trade a few substeps for a steady frame rate (once)
      if (stepAvg > 11 && sim.substeps > 7 && state.time > 2) sim.substeps = 7;
      if (steps === 3) acc = Math.min(acc, sim.stepDt);
      state.time += dt;
    }
    // the room's lights ease in and out
    const goal = state.lightsOut ? 1 : 0;
    state.dark += (goal - state.dark) * (1 - Math.exp(-dt * (reduced.matches ? 20 : 3.2)));
    if (Math.abs(goal - state.dark) < 1e-3) state.dark = goal;
    skin();
    follow(dt);
    updateCamera();
    updateLight();
    if (hoverDirty && !drag.mode) {
      hoverDirty = false;
      if (state.paused) canvas.dataset.cursor = '';
      else {
        const ray = rayFrom(hoverX, hoverY), bt = pickT(ray);
        canvas.dataset.cursor = (pickDrop(ray, bt, false) >= 0 || bt < Infinity || pickNear(hoverX, hoverY, 18)) ? 'grab' : '';
      }
    }
    const P = PALETTES[currentPalette];
    // each starfish's light: from the middle of its stomach, as bright as there are pearls in it
    for (let b = 0; b < N; b++) {
      const B = sim.bodies[b];
      let k = 0;
      for (const S of troupe.list[b].slots) if (S.t >= 0) k += S.grow * Math.min(1, S.t * 2);
      anchor(b, A_TUM, tum);
      const breathe = reduced.matches ? 0 : 0.1 * Math.sin(state.time * 1.7 + 2.1 * b) + 0.05 * Math.sin(state.time * 4.3 + b);
      glow[b][0] = tum[0]; glow[b][1] = tum[1]; glow[b][2] = tum[2];
      glow[b][3] = Math.min(1, k / 5) * (0.12 + 1.15 * state.dark) * (1 + breathe) * B.scale;
      // the eyespots: a light runs round the five of them, faster when it is going somewhere; all five at once in a
      // cartwheel; and the arm it waves with is lit the whole time
      const Q = troupe.list[b], wheel = Q.act && Q.act.kind === 'wheel', eat = Q.act && Q.act.kind === 'eat';
      chase[b] += dt * (state.paused ? 0 : reduced.matches ? 0.8 : wheel ? 9 : Q.mode === 'walk' ? 6.5 : 3.2);
      for (let k = 0; k < ARMS; k++) {
        const T = tips[5 * b + k]; anchor(b, A_SPOT + k, tum);
        const run = Math.pow(Math.max(0, Math.cos((chase[b] - k * FIFTH) / 2 % Math.PI)), 10);
        const want = wheel ? 1.1 : eat ? 0.5 + 0.7 * Math.abs(Math.sin(state.time * 9)) : Q.wagT > 0 && k === Q.waver ? 1.3 : 0.14 + 1.15 * run;
        lit[5 * b + k] += (want - lit[5 * b + k]) * Math.min(1, dt * 16);
        T[0] = tum[0]; T[1] = tum[1]; T[2] = tum[2]; T[3] = lit[5 * b + k] * (0.05 + 1.25 * state.dark) * (0.35 + 0.65 * Q.len[k]);
      }
      instDepth[b] = (B.c[0] - cam.pos[0]) * cam.fwd[0] + (B.c[1] - cam.pos[1]) * cam.fwd[1] + (B.c[2] - cam.pos[2]) * cam.fwd[2];
    }
    renderer.setUniforms(cam, light, P, {
      time: state.time, exposure: 1.0, meshAlpha: state.showMesh ? 0.32 : 0,
      bg: lerp3(BG_ON, BG_OFF, state.dark), dark: state.dark, glow, glowC: P.glow, instDepth, tips,
    });
    renderer.uploadGeometry(sim.x, state.showMesh);
    renderer.draw(state.showMesh);
    if (first) { first = false; setStatus('THREE.JS · LIVE', 'live'); document.body.classList.add('ready'); }
    readoutT += dt; frames++; fpsT += dt;
    if (fpsT > 0.5) { fps = frames / ((now - fpsStart) / 1000); frames = 0; fpsT = 0; fpsStart = now; }
    if (readoutT > 0.12) { readoutT = 0; updateReadouts(); }
    if (!renderer.lost) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

main().catch(err => { console.error(err); showFallback('Something went wrong while starting.', String(err && err.message || err)); });
