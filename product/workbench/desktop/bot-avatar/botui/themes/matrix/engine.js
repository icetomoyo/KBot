// The matrix theme's model: a 5x5 dot screen on a coloured tile.
//
// It acts out the same states and gestures as the solids. The pose and gesture
// tables are the solids' own (../solids/motion.js); this file draws them flat.
// Turning slides the face across the screen and, past about a quarter turn,
// flips the tile like a card. Expressions are dot patterns. Signal states, and
// the matrix's own thinking, streaming and finished, play on the screen. Marks,
// particles, circling dots, dizzy stars and the halo sit around the tile.
//
// A screen is rigid: it bobs, hops and leans a little, but squashes under a third
// as much as a solid and never muddies its colour; dimming happens on the dots.
//
// Pure: no DOM, no clock, no Math.random. `step(dt, input)` returns plain SVG
// attributes, so the same Bot and the same inputs always give the same frames.
// First drawn by RSIBot (ui/bot-avatar/engine.js), moved here on 2026-11-28.

import {REST, POSES, GESTURES, FIDGETS} from '../solids/motion.js';
import {resolveState} from '../../core/states.js';
import {TAU, ease, clamp, bump, hash, random} from '../../core/core.js';

const {sin, cos, abs, max, min, round, floor, sign, sqrt, hypot, atan2} = Math;
const r1 = v => round(v * 10) / 10;
const fixed = v => v.toFixed(2);
const wrap = angle => angle - TAU * floor((angle + Math.PI) / TAU);

// ---- geometry ----
// Frame units: the viewBox is 0..100. The grid is 5x5 dots CELL apart; every outline holds all of it.
const CELL = 10.5, TILE = 38, U = 34, GROW = 1.3, PARTICLES = 16, KNEE = 1.25, SOFT = 0.35;
const point = (x, y) => fixed(x) + ',' + fixed(y);
function squirclePath(radius, p = 4.5) {
  // Superellipse, scaled so the diagonal reaches `radius`.
  const norm = Math.pow(2, 0.5 - 1 / p);
  let d = '';
  for (let i = 0; i < 96; i++) {
    const th = i / 96 * TAU, r = Math.pow(Math.pow(abs(cos(th)), p) + Math.pow(abs(sin(th)), p), -1 / p) / norm;
    d += (i ? 'L' : 'M') + point(50 + cos(th) * r * radius, 50 + sin(th) * r * radius);
  }
  return d + 'Z';
}
function polygonPath(sides, radius, corner, turn = 0) {
  const at = Array.from({length: sides}, (_, i) => { const a = turn + i * TAU / sides; return [50 + radius * cos(a), 50 + radius * sin(a)]; });
  const toward = (from, to) => { const k = corner / hypot(to[0] - from[0], to[1] - from[1]); return [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k]; };
  let d = '';
  at.forEach((v, i) => {
    const a = toward(v, at[(i + sides - 1) % sides]), b = toward(v, at[(i + 1) % sides]);
    d += (i ? 'L' : 'M') + point(...a) + 'Q' + point(...v) + ' ' + point(...b);
  });
  return d + 'Z';
}
const OUTLINES = {
  squircle: () => squirclePath(TILE),
  circle: () => `M${50 - TILE},50a${TILE},${TILE} 0 1,0 ${2 * TILE},0a${TILE},${TILE} 0 1,0 ${-2 * TILE},0Z`,
  // Flat top and bottom, parallel to the rows; large enough that the corner dots stay inside.
  hex: () => polygonPath(6, 41, 7),
};
export const matrixShapes = Object.freeze(Object.keys(OUTLINES));
export const matrixShapeForId = identity => matrixShapes[hash(identity + '/shape') % matrixShapes.length];

/**
 * Colours for a tone {hue, chroma, light, dots, edge}: the tile, its dots and, for
 * a tile that would fade into the page, an edge. `sat` drains the colour a little.
 */
export const paint = ({hue, chroma = 0.15, light = 0.74, dots, edge}, sat = 1) => {
  const c = k => (k * sat).toFixed(3), accent = max(chroma, 0.05);
  return {
    body: `oklch(${light} ${c(chroma)} ${hue})`, edge: edge ?? 'none',
    dark: dots ?? `oklch(0.25 ${c(min(0.06, chroma * 0.4))} ${hue})`,
    accent: `oklch(${min(0.66, light - 0.08).toFixed(2)} ${c(accent * 1.07)} ${hue})`,
    bright: `oklch(0.86 0.14 ${(hue + 50) % 360})`, card: `oklch(0.985 0.012 ${hue})`,
  };
};

// ---- the face ----
// Each eye is drawn around its centre (column 1 or 3, row 2) as [x, y, level]. The solids' eye styles:
// dot (圆点) one dot, bar (竖条) two stacked, tall (长条) three stacked.
// x points away from the other eye, so one pattern serves both sides.
const EYE = {dot: [[0, 0]], bar: [[0, -1], [0, 0]], tall: [[0, -1], [0, 0], [0, 1]]};
export const matrixEyes = Object.freeze(Object.keys(EYE));
const WIDE = {dot: [[0, -1], [0, 0]], bar: [[0, -1], [0, 0], [0, 1]], tall: [[0, -1], [0, 0], [0, 1], [1, -1], [1, 0], [1, 1]]};
const DIAMOND = [[0, -1], [1, 0], [0, 1], [-1, 0]], SALTIRE = [[-1, -1], [1, 1], [1, -1], [-1, 1], [0, 0]];
const AROUND = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
const HEART = [[1, 0], [3, 0], [0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [0, 2], [1, 2], [2, 2], [3, 2], [4, 2], [1, 3], [2, 3], [3, 3], [2, 4]];
const ARCH = [[1, 0], [0, -1], [-1, 0]];
/** The 21 expressions as dot patterns: (side, eye style, t) -> dots, or {screen, level} for the whole screen. */
export const FACES = {
  neutral: (side, eyes) => EYE[eyes],
  wide: (side, eyes) => WIDE[eyes],
  happy: () => ARCH,
  closed: () => [[1, 0], [0, 0]],
  sleep: () => [[1, 1, 0.8], [0, 1, 0.8]],
  squint: () => [[1, -1], [0, 0], [1, 1]],
  sad: () => [[1, 1], [0, 0]],
  focus: () => [[1, -1], [0, 0]],
  angry: () => [[1, -1], [0, 0], [0, 1]],
  calm: () => [[1, 0], [0, 1], [-1, 0]],
  sleepy: () => [[1, 0], [0, 0], [0, 1, 0.5]],
  shy: () => [[0, 1, 0.75]],
  inspecting: side => side < 0 ? [[0, -1], [0, 0], [0, 1]] : [[0, 0], [1, 0]],
  confused: side => side < 0 ? EYE.bar : DIAMOND,
  wink: (side, eyes) => side > 0 ? ARCH : EYE[eyes],
  skeptic: (side, eyes) => side > 0 ? [[0, 0], [1, -1]] : EYE[eyes],
  cross: () => SALTIRE,
  surprised: () => DIAMOND,
  dizzy: (side, eyes, t) => { const k = floor(t * 12); return [0, 1, 2].map(i => [...AROUND[((k - i) % 8 + 8) % 8], 1 - i * 0.3]); },
  love: (side, eyes, t) => ({screen: HEART, level: 0.8 + 0.2 * abs(sin(t * 4))}),
  sparkle: (side, eyes, t) => floor(t * 3.5) % 2 ? SALTIRE : [...DIAMOND, [0, 0]],
};
const SHUT = new Set(['closed', 'sleep']);

// ---- the screen ----
// What the screen shows instead of a face: (t, progress, since) -> [column, row, level], or null for the face.
const RING = [[1, 1], [2, 1], [3, 1], [3, 2], [3, 3], [2, 3], [1, 3], [1, 2]];
const BORDER = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [4, 1], [4, 2], [4, 3], [4, 4], [3, 4], [2, 4], [1, 4], [0, 4], [0, 3], [0, 2], [0, 1]];
const CHECK = [[0, 2], [1, 3], [2, 2], [3, 1], [4, 0]];
const DOWN = [[2, 0], [2, 1], [0, 2], [2, 2], [4, 2], [1, 3], [2, 3], [3, 3], [2, 4]];
const SEND = [[2, 0], [3, 0], [4, 0], [4, 1], [4, 2], [3, 1], [2, 2], [1, 3], [0, 4]];
const POWER = [[2, 0], [0, 1], [2, 1], [4, 1], [0, 2], [2, 2], [4, 2], [0, 3], [4, 3], [1, 4], [2, 4], [3, 4]];
const PEN = [[0, 2], [1, 1], [2, 2], [3, 1], [4, 2], [0, 4], [1, 3], [2, 4], [3, 3], [4, 4]];
const trail = (path, head, length, fade) => Array.from({length}, (_, i) => [...path[((floor(head) - i) % path.length + path.length) % path.length], max(0.15, 1 - i * fade)]);
const at = (cells, level = 1) => cells.map(([c, r]) => [c, r, level]);
export const SCREENS = {
  // Slow enough that each dot reaches full brightness before it moves on.
  thinking: t => trail(RING, t * 7, 4, 0.24),
  streaming: t => { const out = []; for (let c = 0; c < 5; c++) { const tall = 1 + floor(4.6 * abs(sin(t * 5.5 + c * 1.9) * cos(t * 2.1 + c * 0.7))); for (let i = 0; i < tall; i++) out.push([c, 4 - i, 1]); } return out; },
  finished: () => at(CHECK),
  orbit: t => [[2, 2, 1], ...[0, 8].flatMap(o => trail(BORDER, t * 8 + o, 2, 0.6))],
  radar: t => {
    const a = t * 2.4, out = [[2, 2, 1], ...at(BORDER, 0.22)];
    for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) {
      if ((c === 2 && r === 2) || hypot(c - 2, r - 2) > 2.3) continue;
      const behind = ((a - atan2(r - 2, c - 2)) % TAU + TAU) % TAU;
      if (behind < 1.4) out.push([c, r, 1 - behind / 1.4]);
    }
    return out;
  },
  progress: (t, progress) => { const n = round(clamp(progress ?? (t * 0.22) % 1, 0, 1) * 25); return Array.from({length: n}, (_, i) => [i % 5, floor(i / 5), 1]); },
  loading: t => [0, 1, 2].map(i => [i * 2, max(0, sin(t * 6 - i * 0.9)) > 0.55 ? 1 : 2, 1]),
  spawning: (t, progress, since) => { if (since >= 2.4) return null; const u = (t * 0.8) % 1; return [[2, 2, 1], ...at(RING, u), ...at(BORDER, 1 - u)]; },
  dictating: t => { const out = []; for (let c = 0; c < 5; c++) { const h = round(2 * abs(sin(t * 6 + c * 1.3) * cos(t * 2.1 + c))); for (let r = 2 - h; r <= 2 + h; r++) out.push([c, r, 1]); } return out; },
  sending: t => { const o = floor(t * 4) % 2; return [...SEND.map(([c, r]) => [c - 1 + o, r + 1 - o, 1]), [0, 4, 0.35 + 0.4 * o]]; },
  receiving: t => { const o = floor(t * 3) % 3 - 1; return [...DOWN.map(([c, r]) => [c, r + o, 1]), [0, 4, 0.5], [4, 4, 0.5]]; },
  uploading: t => { const o = 1 - floor(t * 3) % 3; return DOWN.map(([c, r]) => [c, 4 - r + o, 1]); },
  writing: t => { const n = 1 + floor(((t * 0.6) % 1) * PEN.length); return PEN.slice(0, n).map((cell, i) => [...cell, i === n - 1 ? 1 : 0.7]); },
  alerting: t => at([[2, 0], [2, 1], [2, 2], [2, 4]], 0.6 + 0.4 * max(0, sin(t * 7))),
  bouncing: t => [[1, 4, 0.5], [2, 4, 0.5], [3, 4, 0.5], [2, 3 - round(3 * abs(sin(t * 4))), 1]],
  'powering-down': t => at(POWER, 0.45 + 0.2 * sin(t * 1.6)),
};

// ---- around the tile ----
// Glyphs beside the head, the same as the solids draw, shown on a small card.
const MARKS = {
  ask: {d: 'M-4,-6Q-4,-11 0,-11Q4.5,-11 4.5,-6.5Q4.5,-3.5 0,-2L0,1', dot: [0, 6.5, 2]},
  bang: {d: 'M0,-11L0,0', dot: [0, 6.5, 2.1]},
  dots: {d: 'M-7,0L-7,0M0,0L0,0M7,0L7,0', wide: true},
  check: {d: 'M-7,0L-2,5L7,-6'},
  up: {d: 'M0,8L0,-9M-6,-3L0,-9L6,-3'},
  code: {d: 'M-4,-6L-10,0L-4,6M4,-6L10,0L4,6'},
  search: {d: 'M-8,-2a6,6 0 1,0 12,0a6,6 0 1,0 -12,0M3,3L9,9'},
  cursor: {d: 'M-5,-9L-5,7L-1,3L2,9L5,7.5L2,2L7,2Z', fill: true},
  pen: {d: 'M-7,8L-6,3L4,-8L8,-4L-2,7ZM-9,10L8,10'},
  anger: {d: 'M-6,-2Q-2,-2 -2,-6M6,-2Q2,-2 2,-6M-6,2Q-2,2 -2,6M6,2Q2,2 2,6', paint: 'oklch(0.62 0.22 25)'},
  sweat: {d: 'M0,-8Q6,2 0,6Q-6,2 0,-8Z', paint: 'oklch(0.78 0.1 230)'},
  badge: {d: '', dot: [0, 0, 5.5], paint: 'oklch(0.64 0.22 25)'},
};
const GLYPHS = {
  dot: 'M-1,0A1,1 0 1,0 1,0A1,1 0 1,0 -1,0Z',
  star: 'M0,-1L.26,-.26L1,0L.26,.26L0,1L-.26,.26L-1,0L-.26,-.26Z',
  heart: 'M0,1C-1.3,0 -1.1,-1 -.5,-1C-.2,-1 0,-.8 0,-.6C0,-.8 .2,-1 .5,-1C1.1,-1 1.3,0 0,1Z',
  z: 'M-1,-1H1L-1,1H1',
  note: 'M-.8,1.4L-.8,-1.6L1.2,-1.1L1.2,.9M-1.3,1.5L-.8,1.4M.7,1L1.2,.9',
  confetti: 'M-1,-.6H1V.6H-1Z',
};
const CONFETTI_HUES = [25, 55, 85, 120, 150, 175, 200, 235, 265, 290, 330, 0];
const ZERO = {yaw: 0, pitch: 0, roll: 0, sy: 0, lift: 0, scale: 0, gx: 0, gy: 0};
// Small turns barely narrow the tile; real turn-arounds pass through edge-on to the back.
const turnOf = angle => { const a = abs(angle); return sign(angle) * (a < KNEE ? a * SOFT : KNEE * SOFT + (a - KNEE) * (Math.PI - KNEE * SOFT) / (Math.PI - KNEE)); };

class Matrix {
  constructor({identity = 'bot', hue, chroma, light, dots, edge, shape, eyes = 'tall', state = 'idle', progress = null, size = 36, emphasized = false}) {
    if (!OUTLINES[shape]) throw new TypeError('Unknown matrix shape: ' + shape);
    if (!Number.isFinite(hue)) throw new TypeError('Matrix hue must be a number');
    if (!EYE[eyes]) throw new TypeError('Unknown eye style: ' + eyes);
    Object.assign(this, {identity, tone: {hue, chroma, light, dots, edge}, shape, eyes, size, emphasized: !!emphasized, progress});
    this.state = resolveState(state) || 'idle';
    this.rng = random(hash(identity + '/life')); this.t = this.rng() * 10; this.since = 0; this.dt = 0; this.beat = 0;
    this.p = {yaw: REST.yaw, pitch: REST.pitch, roll: 0, sy: 1, lift: 0, scale: 1, sat: 1, open: 1, blush: 0};
    this.vel = {sy: 0, lift: 0, scale: 0, roll: 0};
    this.omega = 0; this.spun = 0; this.dizzy = 0; this.tug = 0; this.phase = 0; this.dragSpeed = 0;
    this.aim = {x: 0, y: 0}; this.stray = {x: 0, y: 0}; this.strayIn = 0; this.gx = 0; this.gy = 0; this.g = ZERO;
    this.shown = 'neutral'; this.override = null; this.forced = false;
    this.blinkIn = 1 + this.rng() * 3; this.blinkFor = 0; this.fidgetIn = 4 + this.rng() * 6;
    this.gestures = []; this.particles = [];
    this.aura = {orbit: 0, mark: 0, stars: 0, emph: 0}; this.markName = 'ask';
    this.hover = false; this.press = false; this.dragging = false;
    this.level = new Float32Array(25);
    const ink = paint(this.tone), node = (layer, tag, attrs = {}) => ({layer, tag, attrs});
    // Nodes in drawing order. `tile` nodes move with the tile; the rest are placed in the frame.
    this.layout = [
      node('back', 'circle', {cx: 50, cy: 50, fill: 'none', display: 'none'}),
      node('tile', 'path', {d: OUTLINES[shape](), fill: ink.body, stroke: ink.edge, 'stroke-width': 1.6}),
      ...Array.from({length: 25}, (_, i) => node('tile', 'circle', {cx: 50 + (i % 5 - 2) * CELL, cy: 50 + (floor(i / 5) - 2) * CELL, fill: ink.dark})),
      ...Array.from({length: 3}, () => node('front', 'circle', {display: 'none'})),
      ...Array.from({length: 3}, () => node('front', 'path', {d: GLYPHS.star, display: 'none'})),
      node('front', 'circle', {r: 12.5, display: 'none'}),
      node('front', 'path', {fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', display: 'none'}),
      node('front', 'circle', {display: 'none'}),
      ...Array.from({length: PARTICLES}, () => node('front', 'path', {display: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round'})),
    ];
  }

  // ---- what the pose and gesture tables call ----
  setState(name) {
    const state = resolveState(name);
    if (!state || state === this.state) return this;
    this.state = state; this.since = 0;
    if (state !== 'idle') this.vel.scale += 1.2;
    POSES[state]?.enter?.(this);
    return this;
  }
  play(name) {
    const def = GESTURES[name];
    if (!def) return this;
    this.gestures = this.gestures.filter(item => item.def !== def); this.gestures.push({def, age: 0}); def.start?.(this);
    return this;
  }
  express(name, ms = 1500) { this.override = name && FACES[name] ? {name, left: ms / 1000} : null; return this; }
  blink() { this.blinkFor = 0.13; return this; }
  nudge() { this.vel.sy -= 1.4; return this; }
  poke(action, {turns = 1} = {}) {
    this.pulse();
    if (action === 'spin') { this.omega += 3 * TAU * turns; this.hop(170); return this; }
    if (action) return this.play(action);
    if (['blocked', 'sleeping', 'powering-down'].includes(this.state)) { this.hop(40); return this; }
    const r = this.rng();
    if (r < 0.4) { this.omega += r < 0.2 ? 19 : -19; this.hop(170); this.express('happy', 800); }
    else this.play(r < 0.6 ? 'jump' : r < 0.75 ? 'wobble' : r < 0.9 ? 'flip' : 'roll');
    return this;
  }
  hop(strength) { this.vel.lift -= strength; }
  squash(strength) { this.vel.sy -= strength; }
  every(period) { return floor(this.since / period) !== floor((this.since - this.dt) / period); }
  pulse() { this.spawn({type: 'ring', life: 0.6}); }
  emit(type) {
    const rng = this.rng;
    if (type === 'z') this.spawn({glyph: 'z', stroked: true, life: 2.2, x: 0.9, y: -1.0, vx: 0.32, vy: -0.42, size: 2.2, turn: -12, grow: 1});
    else if (type === 'note') this.spawn({glyph: 'note', stroked: true, life: 1.8, x: 0.7 + rng() * 0.5, y: -0.9, vx: 0.3 * (rng() - 0.3), vy: -0.6, size: 4.6, turn: rng() * 24 - 12, grow: 0.3});
    else if (type === 'heart') this.spawn({glyph: 'heart', life: 1.4, x: (rng() - 0.5) * 1.6, y: -0.9, vx: (rng() - 0.5) * 0.5, vy: -0.9, size: 2.6 + rng() * 1.6, paint: 'oklch(0.7 0.19 10)'});
    else if (type === 'tear') this.spawn({glyph: 'dot', life: 0.9, x: rng() < 0.5 ? -0.31 : 0.31, y: 0.1, vy: 0.3, g: 5, size: 1.5, paint: 'oklch(0.72 0.12 230)'});
    else if (type === 'dust') this.spawn({glyph: 'dot', life: 0.5, x: -0.5 - rng() * 0.3, y: 1.2, vx: -1.6 - rng(), vy: -0.5, size: 3 + rng() * 1.6, paint: 'oklch(0.8 0.01 260)'});
    else if (type === 'out') this.spawn({glyph: 'dot', life: 0.7, x: (rng() - 0.5) * 0.6, y: -0.7, vx: 1.6 + rng() * 1.2, vy: -2 - rng() * 1.4, size: 2.4 + rng() * 1.2});
    else if (type === 'up') this.spawn({glyph: 'dot', life: 0.9, x: (rng() - 0.5) * 2.2, y: 0.8, vy: -2.4, size: 2.2 + rng() * 1.2});
    else if (type === 'in') { const a = rng() * TAU, life = 0.6; this.spawn({glyph: 'dot', life, x: 2.3 * cos(a), y: 2.3 * sin(a), vx: -2.3 * cos(a) / life, vy: -2.3 * sin(a) / life, size: 3.2 + rng() * 1.6}); }
  }
  burst(type, count) {
    const rng = this.rng;
    for (let i = 0; i < count; i++) {
      const a = (i + rng()) / count * TAU;
      if (type === 'spark') this.spawn({glyph: 'star', life: 0.55 + rng() * 0.4, x: cos(a), y: sin(a) * 0.9 - 0.1, vx: cos(a) * (1.3 + rng()), vy: sin(a) * (1.3 + rng()), drag: 2, size: 4 + rng() * 4, turn: rng() * 90, spin: 90, bright: true});
      else this.spawn({glyph: 'confetti', life: 1 + rng() * 0.5, x: (rng() - 0.5) * 0.8, y: -0.9, vx: (rng() - 0.5) * 4.6, vy: -2.4 - rng() * 2.4, g: 9, size: 2.4 + rng() * 1.6, turn: rng() * 360, spin: 520, paint: `oklch(0.78 0.17 ${CONFETTI_HUES[floor(rng() * 12)]})`});
    }
  }
  spawn(particle) {
    if (this.particles.length >= PARTICLES) return;
    this.particles.push({age: 0, x: 0, y: 0, vx: 0, vy: 0, size: 1, turn: 0, spin: 0, grow: 0, ...particle});
  }

  // ---- being handled: the DOM side reports the pointer ----
  /** Dragging across the tile's own width turns it half a revolution. */
  drag(dx, dy, dt) {
    const turn = dx / this.size * Math.PI;
    this.p.yaw += turn; this.spun += abs(turn); this.dragSpeed = this.dragSpeed * 0.5 + turn / max(0.004, dt) * 0.5;
    this.tug = clamp(this.tug - dy / this.size * 1.4, -0.7, 0.7);
  }
  release() { this.omega = clamp(this.dragSpeed, -34, 34); this.dragSpeed = 0; }

  // ---- time ----
  wanted(look) {
    const want = {...REST, ...(POSES[this.state] || POSES.idle).pose(this, this.t, look)};
    if (this.emphasized) want.scale *= 1.1;
    return want;
  }
  // Where to look. Without anything to look at it glances around, and back at the viewer now and then.
  attend(dt, look) {
    let target = look;
    if (!target) {
      if ((this.strayIn -= dt) < 0) { this.strayIn = 1.2 + this.rng() * 2.6; this.stray = this.rng() < 0.35 ? {x: 0, y: 0} : {x: (this.rng() - 0.5) * 0.7, y: (this.rng() - 0.5) * 0.35}; }
      target = this.stray;
    }
    this.aim.x = ease(this.aim.x, target.x, dt, 7); this.aim.y = ease(this.aim.y, target.y, dt, 7);
    return this.aim;
  }
  spring(key, target, stiff, damp, dt) { this.vel[key] += (stiff * (target - this.p[key]) - damp * this.vel[key]) * dt; this.p[key] += this.vel[key] * dt; }
  advance(dt, look) {
    const p = this.p; this.dt = dt; this.t += dt; this.since += dt;
    const want = this.wanted(this.attend(dt, look));
    if (this.state === 'idle' && !this.hover && !this.press && (this.fidgetIn -= dt) < 0) { this.fidgetIn = 5 + this.rng() * 7; this.play(FIDGETS[floor(this.rng() * FIDGETS.length)]); }
    if (this.hover) want.scale *= 1.08;
    if (this.press && !this.dragging) { want.sy = min(want.sy, 0.55); want.lift += 10; }
    const g = {...ZERO}; let acted = null;
    this.gestures = this.gestures.filter(item => {
      item.age += dt;
      if (item.age >= item.def.dur) { item.def.end?.(this); return false; }
      item.def.move(item.age / item.def.dur, g); acted = item.def.expr || acted;
      return true;
    });
    // Spin too much and it gets dizzy.
    this.spun = max(0, this.spun + abs(this.omega) * dt - 2.5 * dt);
    if (this.spun > 15 && this.dizzy <= 0) { this.dizzy = 2.8; this.spun = 0; }
    this.dizzy = max(0, this.dizzy - dt);
    if (this.dizzy > 0) g.roll += 0.16 * sin(this.t * 9) * min(1, this.dizzy);
    this.omega = ease(this.omega, 0, dt, 3);
    if (!this.dragging) { p.yaw = ease(p.yaw, want.yaw + round((p.yaw - want.yaw) / TAU) * TAU, dt, want.rate) + this.omega * dt; this.tug = ease(this.tug, 0, dt, 4); }
    p.pitch = ease(p.pitch, want.pitch + this.tug, dt, want.rate);
    this.spring('sy', want.sy, want.stiff, sqrt(want.stiff), dt);
    this.spring('lift', want.lift, 180, 12, dt);
    this.spring('scale', want.scale, 220, 18, dt);
    this.spring('roll', want.roll, 120, 12, dt);
    p.sat = ease(p.sat, want.sat, dt, 5); p.blush = ease(p.blush, want.blush, dt, 6);
    this.gx = ease(this.gx, want.gx + g.gx, dt, 10); this.gy = ease(this.gy, want.gy + g.gy, dt, 10);
    // Expressions change behind a blink. Anything that takes over the face also takes over the screen.
    if (this.override && (this.override.left -= dt) <= 0) this.override = null;
    const pressed = this.press && !this.dragging;
    this.forced = !!(this.override || this.dizzy > 0 || acted || pressed);
    const expr = this.override?.name || (this.dizzy > 0 && 'dizzy') || acted || (pressed && 'squint') || (this.hover && want.expr === 'neutral' ? 'wide' : want.expr);
    if (expr !== this.shown && p.open < 0.2) this.shown = expr;
    if ((this.blinkIn -= dt) < 0) { this.blinkFor = want.still ? 0 : 0.13; this.blinkIn = this.rng() < 0.2 ? 0.3 : 2 + this.rng() * 3.5; }
    this.blinkFor = max(0, this.blinkFor - dt);
    p.open = ease(p.open, expr !== this.shown || this.blinkFor > 0 ? 0 : 1, dt, 32);
    if (want.mark) this.markName = want.mark;
    this.phase += dt * 2.6 * (want.orbit || 1);
    const goal = {orbit: +(want.orbit > 0), mark: +!!want.mark, stars: +(this.dizzy > 0), emph: +this.emphasized};
    for (const key in goal) this.aura[key] = ease(this.aura[key], goal[key], dt, 7);
    this.particles = this.particles.filter(q => {
      q.age += dt;
      if (q.age >= q.life) return false;
      if (q.g) q.vy += q.g * dt;
      if (q.drag) { q.vx *= 1 - q.drag * dt; q.vy *= 1 - q.drag * dt; }
      q.x += q.vx * dt; q.y += q.vy * dt;
      return true;
    });
    this.g = g;
  }
  /** Advance by dt seconds. input: {look: {x, y} in -1..1 or null, hover, press, dragging}. */
  step(dt, input = {}) {
    this.hover = !!input.hover; this.press = !!input.press; this.dragging = !!input.dragging;
    const slices = max(1, Math.ceil(dt / 0.017 - 1e-6));
    for (let i = 0; i < slices; i++) this.advance(dt / slices, input.look ?? null);
    return this.render(dt);
  }
  /** Jump straight to the resting pose of the current state. */
  settle() {
    this.dt = 0; const want = this.wanted({x: 0, y: 0});
    Object.assign(this.p, {yaw: want.yaw, pitch: want.pitch, roll: want.roll, sy: want.sy, lift: want.lift, scale: want.scale, sat: want.sat, blush: want.blush, open: 1});
    this.vel = {sy: 0, lift: 0, scale: 0, roll: 0}; this.omega = 0; this.dizzy = 0; this.tug = 0; this.gestures = []; this.particles = [];
    this.override = null; this.forced = false; this.g = ZERO; this.gx = want.gx; this.gy = want.gy; this.shown = want.expr;
    if (want.mark) this.markName = want.mark;
    this.aura = {orbit: +(want.orbit > 0), mark: +!!want.mark, stars: 0, emph: +this.emphasized};
    return this.render(null);
  }

  // ---- drawing ----
  syncPointer(look, immediate) {
    Object.assign(this.aim, look);
    if (!immediate) return;
    this.dt = 0;
    const want = this.wanted(look);
    if (!want.followsLook) return;
    Object.assign(this.p, {yaw: want.yaw, pitch: want.pitch});
    this.gx = want.gx; this.gy = want.gy;
    return this.render(null);
  }

  /** The current frame. dt null jumps the dots straight to their levels. */
  render(dt) {
    const p = this.p, g = this.g, ink = paint(this.tone, 0.7 + 0.3 * p.sat), dim = 0.45 + 0.55 * p.sat;
    const yaw = wrap(p.yaw + g.yaw - REST.yaw), pitch = wrap(p.pitch + g.pitch - REST.pitch);
    const fx = cos(turnOf(yaw)), fy = cos(turnOf(pitch)), facing = fx > 0.2 && fy > 0.2;
    // Under a third of the solids' squash and half their lean: a screen is rigid. Slumped poses
    // (blocked, pressed) read from the sinking, the closed eyes and the dimmed dots instead.
    const sy = clamp(1 + (p.sy + g.sy - 1) * 0.3, 0.88, 1.2), sx = 1 + (1 - sy) * 0.3, scale = max(0.1, p.scale * (1 + g.scale)), lift = p.lift + g.lift, roll = (p.roll + g.roll) * 90 / Math.PI;
    // Squash from the bottom edge, turn about the centre.
    const transform = `translate(50 ${fixed(50 + lift)}) rotate(${fixed(roll)}) translate(0 ${TILE}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(0 ${-TILE}) scale(${(scale * fx).toFixed(4)} ${(scale * fy).toFixed(4)}) translate(-50 -50)`;
    const on = new Float32Array(25), blush = new Uint8Array(25);
    const light = (c, r, value) => { if (c >= 0 && c < 5 && r >= 0 && r < 5) on[r * 5 + c] = max(on[r * 5 + c], value); };
    if (facing) {
      const screen = !this.forced && SCREENS[this.state]?.(this.t, this.progress, this.since);
      if (screen) for (const [c, r, value] of screen) light(c, r, value);
      else {
        // Positive yaw turns the face to the viewer's left, negative pitch tilts it up.
        const ox = round(clamp(-sin(yaw) * 1.5 + this.gx * 5, -1, 1)), oy = round(clamp(pitch * 1.6 + this.gy * 5, -1, 1));
        let name = this.shown; if (p.open < 0.35 && !SHUT.has(name)) name = 'closed';
        const face = FACES[name] || FACES.neutral;
        for (const side of [-1, 1]) {
          const dots = face(side, this.eyes, this.t);
          if (dots.screen) { for (const [c, r] of dots.screen) light(c, r, dots.level); break; }
          for (const [x, y, value = 1] of dots) light((side < 0 ? 1 : 3) + side * x + ox, 2 + y + oy, value);
        }
        if (p.blush > 0.05) for (const c of [0, 4]) { const r = 3 + oy, i = r * 5 + c; if (r < 5 && on[i] === 0) { on[i] = 0.85 * p.blush; blush[i] = 1; } }
      }
    }
    const nodes = this.layout.map(() => ({}));
    let n = 0;
    // Halo on the active Bot.
    const halo = nodes[n++], cy = 50 + lift;
    if (this.aura.emph < 0.02) halo.display = 'none';
    else Object.assign(halo, {display: 'inline', cy: r1(cy), r: r1(TILE * scale + 5 + 1.5 * sin(this.t * 3)), stroke: ink.accent, 'stroke-width': r1(3 * this.aura.emph)});
    Object.assign(nodes[n++], {fill: ink.body, stroke: ink.edge});
    // Unlit dots stay visible so it always reads as a screen; lit ones keep a gap between them.
    for (let i = 0; i < 25; i++) {
      this.level[i] = dt === null ? on[i] : ease(this.level[i], on[i], dt, 22);
      Object.assign(nodes[n++], {r: fixed(max(0, 1.9 + 2.6 * this.level[i])), opacity: (0.22 + 0.78 * this.level[i] * dim).toFixed(3), fill: blush[i] ? 'oklch(0.74 0.17 15)' : ink.dark});
    }
    // Dots circling the tile; the far half is behind it.
    for (let i = 0; i < 3; i++) {
      const node = nodes[n++], a = this.phase + i * TAU / 3, z = sin(a);
      if (this.aura.orbit < 0.02) { node.display = 'none'; continue; }
      Object.assign(node, {display: 'inline', fill: ink.accent, cx: r1(50 + 44 * cos(a)), cy: r1(cy - 3 + 14 * z), r: fixed(max(0, (4.4 - 1.1 * z) * this.aura.orbit)), opacity: z < 0 ? 1 : 0.35});
    }
    for (let i = 0; i < 3; i++) {
      const node = nodes[n++], a = this.t * 4 + i * TAU / 3, z = sin(a);
      if (this.aura.stars < 0.02) { node.display = 'none'; continue; }
      Object.assign(node, {display: 'inline', fill: ink.bright, transform: `translate(${r1(50 + 28 * cos(a))} ${r1(cy - TILE - 2 + 5 * z)}) scale(${((4 - 0.8 * z) * this.aura.stars).toFixed(2)})`});
    }
    // The mark: a glyph on a small card at the top right, inside the frame.
    const [card, glyph, dot] = [nodes[n++], nodes[n++], nodes[n++]];
    if (this.aura.mark < 0.02) for (const node of [card, glyph, dot]) node.display = 'none';
    else {
      const def = MARKS[this.markName] || MARKS.ask, colour = def.paint || ink.accent, k = (this.size <= 28 ? 1.25 : 1) * this.aura.mark;
      const place = `translate(80 ${r1(cy - 30 + 1.5 * sin(this.t * 3))}) scale(${k.toFixed(2)})`;
      Object.assign(card, {display: 'inline', fill: ink.card, stroke: ink.accent, 'stroke-width': 1.6, transform: place});
      Object.assign(glyph, {display: def.d ? 'inline' : 'none', d: def.d, stroke: colour, fill: def.fill ? colour : 'none', 'stroke-width': def.wide ? 4.2 : def.fill ? 1.4 : 3.2,
        transform: place + (def.dot && def.d ? ' rotate(12) scale(0.8)' : ' scale(0.8)')});
      Object.assign(dot, def.dot ? {display: 'inline', cx: def.dot[0], cy: def.dot[1], r: def.dot[2], fill: colour, transform: place + (def.d ? ' rotate(12) scale(0.8)' : ' scale(0.8)')} : {display: 'none'});
    }
    for (let i = 0; i < PARTICLES; i++) {
      const node = nodes[n++], q = this.particles[i];
      if (!q) { node.display = 'none'; continue; }
      const u = q.age / q.life, x = r1(50 + q.x * U), y = r1(50 + q.y * U);
      if (q.type === 'ring') {
        const radius = TILE + 2 + 12 * u;
        Object.assign(node, {display: 'inline', d: `M${r1(50 - radius)},${r1(cy)}a${r1(radius)},${r1(radius)} 0 1,0 ${r1(2 * radius)},0a${r1(radius)},${r1(radius)} 0 1,0 ${r1(-2 * radius)},0`,
          transform: '', fill: 'none', stroke: ink.accent, 'stroke-width': fixed(2.2 * (1 - u)), opacity: fixed(1 - u)});
      } else if (q.stroked) {
        Object.assign(node, {display: 'inline', d: GLYPHS[q.glyph], fill: 'none', stroke: ink.accent, 'stroke-width': 0.62, opacity: fixed(bump(u)),
          transform: `translate(${x} ${y}) rotate(${r1(q.turn)}) scale(${(q.size * GROW * (1 - q.grow * 0.4 + q.grow * u)).toFixed(2)})`});
      } else {
        Object.assign(node, {display: 'inline', d: GLYPHS[q.glyph], stroke: 'none', opacity: 1, fill: q.paint || (q.bright ? ink.bright : ink.accent),
          transform: `translate(${x} ${y}) rotate(${r1(q.turn + q.spin * q.age)}) scale(${(q.size * GROW * sqrt(bump(u))).toFixed(2)})`});
      }
    }
    return {transform, nodes};
  }
}

/** A matrix model. Options: identity, hue, chroma, light, dots, edge, shape, eyes, state, progress, size, emphasized. */
export const createMatrix = options => new Matrix(options);
