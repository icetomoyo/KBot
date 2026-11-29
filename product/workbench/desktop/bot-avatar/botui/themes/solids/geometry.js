// Solid geometry for the 3D engine.
//
// Model space: x right, y down, z away from the viewer. Every solid rests on
// y = 1, is roughly 2 units tall, and shows its face toward -z.
//
// Three ways to make a solid:
//   poly(points)       convex polyhedron from its corner points
//   lathe(profile)     surface of revolution around the y axis
//   extrude(outline)   a flat outline given thickness, face on the front
//
// Each returns {verts, faces, at, nrm, k, foot}. `at(u, v)` maps a point of the
// face drawing (eyes) onto the surface, `nrm(u, v)` is the surface normal there,
// `k` scales the face drawing to fit, `foot` sizes the ground shadow.

export const TAU = Math.PI * 2;
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const range = (n, from = 0) => Array.from({length: n}, (_, i) => from + i);
const SKIN = 0.02; // how far the face drawing floats above the surface

// A face is a loop of vertex indices. `hint` is any vector on the outside.
// Faces on a higher `layer` are painted after all faces on lower layers.
function makeFace(verts, idx, hint, layer = 0) {
  const n = [0, 0, 0], c = [0, 0, 0];
  idx.forEach((m, i) => {
    const a = verts[m], b = verts[idx[(i + 1) % idx.length]];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    c[0] += a[0] / idx.length; c[1] += a[1] / idx.length; c[2] += a[2] / idx.length;
  });
  const out = unit(n);
  return {idx, c, layer, n: dot(out, hint) < 0 ? out.map(x => -x) : out};
}

function finish(verts, faces, anchor, k) {
  const low = verts.filter(v => v[1] > 0.7).map(v => Math.abs(v[0]));
  return {verts, faces, k, at: anchor.at, nrm: anchor.nrm, foot: Math.min(1.15, Math.max(0.35, ...low))};
}

// The face drawing lies on a plane through `c` with normal `n` (n has no x part).
function flatAnchor(c, n) {
  const down = [0, -n[2], n[1]];
  return {
    at: (u, v) => [c[0] + u + n[0] * SKIN, c[1] + v * down[1] + n[1] * SKIN, c[2] + v * down[2] + n[2] * SKIN],
    nrm: () => n,
  };
}

// Convex polyhedron. Every plane through three corners that keeps all other
// corners on one side is a face. The face drawing goes on the face that points
// most directly at the viewer; `drop` slides it down that face.
function poly(points, {k = 1, drop = 0} = {}) {
  const faces = [], count = points.length;
  for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) for (let m = j + 1; m < count; m++) {
    let n = cross(sub(points[j], points[i]), sub(points[m], points[i]));
    if (Math.hypot(...n) < 1e-9) continue;
    n = unit(n);
    let d = dot(n, points[i]), above = 0, below = 0;
    for (const p of points) { const side = dot(n, p) - d; if (side > 1e-6) above++; else if (side < -1e-6) below++; }
    if (above && below) continue;
    if (above) { n = n.map(x => -x); d = -d; }
    if (faces.some(f => dot(f.n, n) > 0.99999)) continue;
    const idx = range(count).filter(q => Math.abs(dot(n, points[q]) - d) < 1e-6);
    const c = idx.reduce((s, q) => s.map((x, axis) => x + points[q][axis] / idx.length), [0, 0, 0]);
    const a = unit(sub(points[idx[0]], c)), b = cross(n, a);
    const angle = q => Math.atan2(dot(sub(points[q], c), b), dot(sub(points[q], c), a));
    faces.push(makeFace(points, idx.sort((p, q) => angle(p) - angle(q)), n));
  }
  const front = faces.filter(f => Math.abs(f.n[0]) < 1e-6 && f.n[1] < 1e-6).sort((a, b) => a.n[2] - b.n[2])[0];
  const c = [front.c[0], front.c[1] - drop * front.n[2], front.c[2] + drop * front.n[1]];
  return finish(points, faces, flatAnchor(c, front.n), k);
}

// Surface of revolution. `profile` lists [radius, y] from top to bottom; a
// radius of 0 is a point on the axis. The face drawing wraps around the surface
// at height `eyeY`.
function lathe(profile, seg, {k = 1, eyeY = 0} = {}) {
  const verts = [], rows = [];
  for (const [r, y] of profile) {
    if (r < 1e-6) { rows.push([verts.length]); verts.push([0, y, 0]); continue; }
    rows.push(range(seg, verts.length));
    for (let j = 0; j < seg; j++) { const a = j * TAU / seg; verts.push([r * Math.sin(a), y, -r * Math.cos(a)]); }
  }
  const faces = [];
  for (let i = 0; i + 1 < profile.length; i++) {
    const A = rows[i], B = rows[i + 1], dr = profile[i + 1][0] - profile[i][0], dy = profile[i + 1][1] - profile[i][1];
    if (A.length === 1 && B.length === 1) continue;
    for (let j = 0; j < seg; j++) {
      const j2 = (j + 1) % seg, mid = (j + 0.5) * TAU / seg;
      const idx = A.length === 1 ? [A[0], B[j], B[j2]] : B.length === 1 ? [A[j], A[j2], B[0]] : [A[j], A[j2], B[j2], B[j]];
      faces.push(makeFace(verts, idx, [Math.sin(mid) * dy, -dr, -Math.cos(mid) * dy]));
    }
  }
  if (rows[0].length > 1) faces.push(makeFace(verts, rows[0], [0, -1, 0]));
  if (rows[rows.length - 1].length > 1) faces.push(makeFace(verts, rows[rows.length - 1], [0, 1, 0]));

  // Radius and outward slope of the profile at height y.
  const sample = y => {
    for (let i = 0; i + 1 < profile.length; i++) {
      const [r0, y0] = profile[i], [r1, y1] = profile[i + 1];
      if (y1 - y0 < 1e-6 || y < y0 || y > y1) continue;
      const len = Math.hypot(y1 - y0, r1 - r0);
      return [r0 + (r1 - r0) * (y - y0) / (y1 - y0), (y1 - y0) / len, -(r1 - r0) / len];
    }
    return [0.5, 1, 0];
  };
  const wrap = (u, v) => { const [r, out, up] = sample(eyeY + v), a = u / Math.max(r, 0.3); return [r, out, up, Math.sin(a), Math.cos(a)]; };
  return finish(verts, faces, {
    at: (u, v) => { const [r, out, up, s, c] = wrap(u, v), R = r + SKIN * out; return [R * s, eyeY + v + SKIN * up, -R * c]; },
    nrm: (u, v) => { const [, out, up, s, c] = wrap(u, v); return [s * out, up, -c * out]; },
  }, k);
}

// A flat outline ([x, y] points, y down, any scale) given thickness. It is
// scaled to fit, centred, and stood on y = 1. `eye` places the face drawing as
// a fraction of the outline's height, measured from the top.
function extrude(outline, {depth = 0.32, k = 1, eye = 0.5, size = 1} = {}) {
  const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const s = size * 2 / Math.max(maxX - minX, maxY - minY);
  const pts = outline.map(([x, y]) => [(x - (minX + maxX) / 2) * s, (y - maxY) * s + 1]);
  const n = pts.length, top = 1 - (maxY - minY) * s;
  const verts = [...pts.map(p => [p[0], p[1], -depth]), ...pts.map(p => [p[0], p[1], depth])];
  const area = pts.reduce((sum, p, i) => sum + p[0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * p[1], 0);
  const faces = pts.map((p, i) => {
    const j = (i + 1) % n, dx = pts[j][0] - p[0], dy = pts[j][1] - p[1];
    return makeFace(verts, [i, j, n + j, n + i], area > 0 ? [dy, -dx, 0] : [-dy, dx, 0]);
  });
  faces.push(makeFace(verts, range(n), [0, 0, -1], 1), makeFace(verts, range(n, n), [0, 0, 1], 1));
  return finish(verts, faces, flatAnchor([0, top + eye * (1 - top), -depth], [0, 0, -1]), k);
}

// ---- helpers for describing shapes ----
const ring = (n, r, y, rot = 0) => range(n).map(i => { const a = rot + i * TAU / n; return [r * Math.sin(a), y, -r * Math.cos(a)]; });
const box = (w, top, d) => [-w, w].flatMap(x => [top, 1].flatMap(y => [-d, d].map(z => [x, y, z])));
const arc = (n, fn) => range(n + 1).map(i => fn(i / n));
const polar = (n, fn) => range(n).map(i => { const a = i * TAU / n, r = fn(a, i); return [r * Math.cos(a), r * Math.sin(a)]; });
const superellipse = (a, b, p) => th => Math.pow(Math.pow(Math.abs(Math.cos(th) / a), p) + Math.pow(Math.abs(Math.sin(th) / b), p), -1 / p);
const near = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

function dodecahedron() {
  const f = (1 + Math.sqrt(5)) / 2, raw = [];
  for (const a of [-1, 1]) for (const b of [-1, 1]) { for (const c of [-1, 1]) raw.push([a, b, c]); raw.push([0, a / f, b * f], [a / f, b * f, 0], [a * f, 0, b / f]); }
  // Stand it on a face, then turn one of the upper faces toward the viewer.
  const down = unit([0, 1, f]), X = [1, 0, 0], Z = cross(X, down);
  const stood = raw.map(v => [dot(v, X), dot(v, down), dot(v, Z)]), inradius = Math.max(...stood.map(v => v[1]));
  const flip = poly(stood).nrm()[2] > -0.5 ? -1 : 1;
  return stood.map(v => [v[0] * flip * 0.85 / inradius, v[1] * 0.85 / inradius + 0.15, v[2] * flip * 0.85 / inradius]);
}

// ---- the catalogue ----
// `d` is the level of detail: how many segments go around a curve.
const rings = d => (d >= 20 ? 10 : d >= 14 ? 7 : 5);
const DEFS = {
  // Polyhedra
  cube: ['立方', 'poly', () => poly(box(1, -1, 1))],
  brick: ['方砖', 'poly', () => poly(box(0.74, -1.25, 0.6), {k: 0.72})],
  tetra: ['四面体', 'poly', () => poly([[0, -1.15, 0], ...ring(3, 1.4, 1, TAU / 6)], {k: 0.7})],
  pyramid: ['金字塔', 'poly', () => poly([[0, -1.1, 0], ...ring(4, Math.SQRT2, 1, TAU / 8)], {k: 0.7, drop: 0.05})],
  prism: ['三棱柱', 'poly', () => poly([...ring(3, 1.3, -1, TAU / 6), ...ring(3, 1.3, 1, TAU / 6)], {k: 0.85})],
  hexcol: ['六棱柱', 'poly', () => poly([...ring(6, 1.1, -1, TAU / 12), ...ring(6, 1.1, 1, TAU / 12)], {k: 0.7})],
  wedge: ['楔形', 'poly', () => poly([-0.95, 0.95].flatMap(x => [[x, 1, -0.9], [x, 1, 0.55], [x, -1.1, 0.55]]), {k: 0.8})],
  gem: ['宝石', 'poly', () => poly([[0, -1.15, 0], [0, 1, 0], ...ring(4, 0.85 * Math.SQRT2, 0.1, TAU / 8)], {k: 0.6, drop: 0.1})],
  crystal: ['水晶', 'poly', () => poly([[0, -1.4, 0], ...ring(6, 0.82, -0.8, TAU / 12), ...ring(6, 0.82, 0.5, TAU / 12), [0, 1, 0]], {k: 0.5})],
  dodeca: ['十二面体', 'poly', () => poly(dodecahedron(), {k: 0.6})],
  // Surfaces of revolution
  ball: ['球', 'lathe', d => lathe(arc(rings(d), t => [1.1 * Math.sin(Math.PI * t), -0.1 - 1.1 * Math.cos(Math.PI * t)]), d, {eyeY: -0.1})],
  egg: ['蛋', 'lathe', d => lathe(arc(rings(d), t => { const c = Math.cos(Math.PI * t); return [0.86 * Math.sin(Math.PI * t) * (1 - 0.18 * c), -0.15 - 1.15 * c]; }), d, {eyeY: 0, k: 0.85})],
  capsule: ['胶囊', 'lathe', d => { const R = 0.78, q = Math.ceil(rings(d) / 2); return lathe([...arc(q, t => [R * Math.sin(Math.PI * t / 2), -0.5 - R * Math.cos(Math.PI * t / 2)]), ...arc(q, t => [R * Math.cos(Math.PI * t / 2), 0.22 + R * Math.sin(Math.PI * t / 2)])], d, {eyeY: -0.2, k: 0.8}); }],
  thumb: ['圆头柱', 'lathe', d => { const R = 0.85; return lathe([...arc(Math.ceil(rings(d) / 2), t => [R * Math.sin(Math.PI * t / 2), -0.3 - R * Math.cos(Math.PI * t / 2)]), [R, 1]], d, {eyeY: 0.05, k: 0.85}); }],
  dome: ['圆顶', 'lathe', d => lathe(arc(Math.ceil(rings(d) * 0.7), t => [1.1 * Math.sin(Math.PI * t / 2), 1 - 1.55 * Math.cos(Math.PI * t / 2)]), d, {eyeY: 0.35, k: 0.8})],
  drop: ['水滴', 'lathe', d => lathe(arc(rings(d), t => { const th = Math.PI * t; return [1.5 * Math.sin(th) * Math.sin(th / 2) ** 2, 1 - 1.2 * (1 + Math.cos(th))]; }), d, {eyeY: 0.3, k: 0.8})],
  can: ['圆柱', 'lathe', d => lathe([[0.9, -1], [0.9, 1]], d, {k: 0.85})],
  cone: ['圆锥', 'lathe', d => lathe([[0, -1.2], [1.05, 1]], d, {eyeY: 0.3, k: 0.7})],
  cup: ['杯', 'lathe', d => lathe([[1.05, -0.85], [0.7, 1]], d, {eyeY: 0, k: 0.75})],
  top: ['陀螺', 'lathe', d => lathe([[0.55, -1.05], [1, -0.85], [1, -0.2], [0, 1]], d, {eyeY: -0.52, k: 0.6})],
  bell: ['铃', 'lathe', d => lathe([[0, -1.2], [0.42, -1.08], [0.68, -0.75], [0.78, -0.2], [0.86, 0.5], [1.1, 1]], d, {eyeY: 0.1, k: 0.7})],
  mushroom: ['蘑菇', 'lathe', d => lathe([...arc(Math.ceil(rings(d) / 2), t => [1.15 * Math.sin(Math.PI * t / 2), -0.15 - 1.05 * Math.cos(Math.PI * t / 2)]), [0.5, -0.15], [0.6, 1]], d, {eyeY: 0.48, k: 0.55})],
  pawn: ['小兵', 'lathe', d => lathe([...arc(rings(d), t => [0.58 * Math.sin(Math.PI * t * 0.86), -0.72 - 0.58 * Math.cos(Math.PI * t * 0.86)]), [0.3, -0.1], [0.95, 0.85], [0.95, 1]], d, {eyeY: -0.72, k: 0.5})],
  // Outlines with thickness
  coin: ['圆片', 'badge', d => extrude(polar(d * 2, () => 1), {k: 0.85})],
  tile: ['方片', 'badge', d => extrude(polar(d * 2, superellipse(1, 1, 4.5)), {k: 0.9})],
  heart: ['爱心', 'badge', d => extrude(range(d * 2).map(i => { const t = i * TAU / (d * 2); return [16 * Math.sin(t) ** 3, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))]; }), {k: 0.75, eye: 0.4, size: 1.1})],
  star: ['星星', 'badge', () => extrude(range(10).map(i => { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 0.56 : 1.15; return [r * Math.cos(a), r * Math.sin(a)]; }), {k: 0.55, eye: 0.55, size: 1.15})],
  flower: ['花', 'badge', d => extrude(polar(Math.max(36, d * 3), a => 1 + 0.2 * Math.cos(6 * (a + Math.PI / 2))), {k: 0.8, size: 1.1})],
  shield: ['盾', 'badge', d => { const side = arc(d, t => { const y = -1 + 2 * t; return [y < -0.2 ? 1 : Math.pow(Math.cos((y + 0.2) / 1.2 * Math.PI / 2), 0.7), y]; }); return extrude([...side, ...side.slice(0, -1).reverse().map(([x, y]) => [-x, y])], {k: 0.8, eye: 0.36}); }],
  plus: ['加号', 'badge', () => { const a = 0.42; return extrude([[-a, -1], [a, -1], [a, -a], [1, -a], [1, a], [a, a], [a, 1], [-a, 1], [-a, a], [-1, a], [-1, -a], [-a, -a]], {k: 0.75}); }],
  bubble: ['气泡', 'badge', d => { const n = d * 2, body = superellipse(1.2, 0.85, 3.5), tail = Math.round(2.1 / TAU * n); return extrude(polar(n, (a, i) => i === tail ? 1.55 : body(a)), {k: 0.85, eye: 0.4, size: 1.12}); }],
  ghost: ['幽灵', 'badge', d => extrude([...arc(d, t => [0.95 * Math.cos(Math.PI + Math.PI * t), -0.05 + 0.95 * Math.sin(Math.PI + Math.PI * t)]), ...arc(d, t => [0.95 - 1.9 * t, 0.88 + 0.12 * Math.cos(t * TAU * 3)])], {k: 0.85, eye: 0.42})],
  cat: ['猫', 'badge', () => { const head = superellipse(1.05, 0.88, 2.6); return extrude(polar(48, a => head(a) * (1 + 0.6 * Math.max(0, 1 - Math.min(near(a, -Math.PI / 2 + 0.6545), near(a, -Math.PI / 2 - 0.6545)) / 0.33))), {k: 0.85, eye: 0.62, size: 1.1}); }],
  house: ['小屋', 'badge', () => extrude([[0, -1.15], [1.1, -0.2], [0.85, -0.2], [0.85, 1], [-0.85, 1], [-0.85, -0.2], [-1.1, -0.2]], {k: 0.7, eye: 0.66, size: 1.08})],
  blob: ['软团', 'badge', d => extrude(polar(Math.max(30, d * 2), a => 1 + 0.1 * Math.sin(3 * a + 1) + 0.06 * Math.sin(5 * a + 2.3) + 0.05 * Math.cos(2 * a)), {k: 0.85, eye: 0.48})],
  gear: ['齿轮', 'badge', () => extrude(polar(48, a => Math.cos(8 * a) > 0 ? 1.08 : 0.86), {k: 0.75})],
};

export const SHAPES = Object.entries(DEFS).map(([name, [zh, group]]) => ({name, zh, group}));
export const GROUPS = {poly: '多面体', lathe: '旋转体', badge: '厚片'};

const cache = new Map();
/** Geometry for a named solid. `detail` is the number of segments around a curve. */
export function solid(name, detail = 14) {
  const def = DEFS[name] || DEFS.cube, key = (DEFS[name] ? name : 'cube') + '/' + (def[1] === 'poly' ? 0 : detail);
  if (!cache.has(key)) cache.set(key, def[2](detail));
  return cache.get(key);
}
