// The solids theme: a shaded 3D solid with eyes on its surface, drawn as SVG.
//
// One instance owns one <span> with one <svg>. Nothing here reads the wall
// clock: `step(dt)` advances an avatar by exactly dt seconds, so motion can be
// driven by hand for tests and film strips.

import {TAU, ease, clamp, smooth, bump, hash, random, pointerLook, currentLook, join, leave, joined, prefersDark} from '../../core/core.js';
import {STATES, resolveState} from '../../core/states.js';
import {solid, SHAPES} from './geometry.js';
import {EYE_STYLES, EXPRESSIONS, eyeShape} from './face.js';
import {REST, POSES, GESTURES, FIDGETS} from './motion.js';
import {SYMBOLS} from './symbols.js';

const NS = 'http://www.w3.org/2000/svg';
const LIGHT = [-0.42, -0.82, 0.39];
const CY = 50, UNIT = 23, PERSPECTIVE = 0.07, GROUND = 90, RING = 42;
const STAR = 'M0,-1L.26,-.26L1,0L.26,.26L0,1L-.26,.26L-1,0L-.26,-.26Z';
const HEART = 'M0,1C-1.3,0 -1.1,-1 -.5,-1C-.2,-1 0,-.8 0,-.6C0,-.8 .2,-1 .5,-1C1.1,-1 1.3,0 0,1Z';

/**
 * Body colours. `chroma`, `base` and `span` default to a saturated mid tone; `eye`
 * overrides the eye colour; `dark` holds what changes on a dark background
 * (without it the colour is simply a little lighter there).
 */
export const COLORS = {
  red: {hue: 25}, orange: {hue: 55}, amber: {hue: 85}, lime: {hue: 120}, green: {hue: 150}, teal: {hue: 175},
  cyan: {hue: 200}, sky: {hue: 235}, blue: {hue: 265}, violet: {hue: 290}, magenta: {hue: 330}, pink: {hue: 0, chroma: 0.13, base: 0.68},
  brown: {hue: 60, chroma: 0.06, base: 0.5, dark: {base: 0.58}}, gray: {hue: 260, chroma: 0.012, base: 0.58, dark: {base: 0.67}},
  black: {hue: 260, chroma: 0.012, base: 0.3, span: 0.15, dark: {base: 0.45, span: 0.17, chroma: 0.02}},
  white: {hue: 260, chroma: 0.006, base: 0.83, span: 0.13, eye: 'oklch(0.3 0.03 260)', dark: {}},
};
/** The colours a Bot ID can be born with: the twelve saturated ones. */
export const BIRTH_COLORS = Object.keys(COLORS).slice(0, 12);
export const HUES = BIRTH_COLORS.map(name => COLORS[name].hue);

// Glyphs shown beside the head. `d` is stroked, `dot` is a filled circle [x, y, r].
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

const known = name => SHAPES.some(s => s.name === name);
const r1 = v => Math.round(v * 10) / 10;
function el(name, attrs, parent) {
  const node = document.createElementNS(NS, name);
  for (const key in attrs) node.setAttribute(key, attrs[key]);
  if (parent) parent.append(node);
  return node;
}

/**
 * The look a Bot ID maps to: one solid, one colour, one eye style. `pool` can
 * limit the choice: {shapes, colors, eyes}, each a list of names.
 */
export function identityFrom(identity, pool) {
  const h = hash(identity), pick = (given, test, all) => { const kept = (given || []).filter(test); return kept.length ? kept : all; };
  const shapes = pick(pool?.shapes, known, SHAPES.map(s => s.name)), colors = pick(pool?.colors, name => COLORS[name], BIRTH_COLORS), eyes = pick(pool?.eyes, name => EYE_STYLES[name], Object.keys(EYE_STYLES));
  return {shape: shapes[h % shapes.length], color: colors[(h >>> 8) % colors.length], eyes: eyes[(h >>> 16) % eyes.length]};
}

// Attribution carried by every avatar: invisibly in the SVG, and as a visible mark from WATERMARK_FROM pixels up.
export const WATERMARK = 'KodaX-AI', WATERMARK_FROM = 48;
export const CREDIT = 'BotUI. Copyright (c) 2026 Wei Zhang (icetomoyo) / KodaX-AI. KodaX-AI BotUI License 1.0. https://github.com/icetomoyo/BotUI';

export class SolidAvatar {
  /**
   * @param {object} options
   * @param {string} [options.identity] Bot ID. Picks shape, colour and eyes unless given.
   * @param {{shapes?: string[], colors?: string[], eyes?: string[]}} [options.pool] Limits what an identity can be born as.
   * @param {number} [options.size=36] Width and height in CSS pixels.
   * @param {string} [options.shape] A name from SHAPES.
   * @param {string} [options.color] A name from COLORS.
   * @param {number} [options.hue] An OKLCH hue, 0..360, instead of a named colour.
   * @param {string} [options.eyes] A name from EYE_STYLES.
   * @param {string} [options.eyeColor] Any CSS colour for the eyes.
   * @param {string} [options.state='idle'] A name from STATES.
   * @param {number} [options.progress] 0..1, shown by the `progress` state. Without it the ring loops.
   * @param {'light'|'dark'|'auto'} [options.scheme='light'] The background it sits on; 'auto' follows the system.
   * @param {'around'|'morph'} [options.signals='around'] How signal states show: effects around the body, or the body turning into a symbol.
   * @param {boolean} [options.emphasized=false] Mark this one as the active Bot: slightly larger, with a halo on the ground.
   * @param {boolean} [options.interactive=true] React to hover, press, click and drag.
   * @param {boolean} [options.track=true] Follow the pointer with head and eyes.
   * @param {boolean} [options.static=false] Show only the resting pose. Reduced-motion users always get this.
   * @param {boolean} [options.playing=true] False pauses the animation.
   * @param {number} [options.maxFrameRate=60]
   * @param {boolean} [options.autoplay=true] Animate on the shared frame loop. With false, call step() yourself.
   * @param {string} [options.label] Accessible name. Without it the avatar is decorative.
   * @param {boolean} [options.watermark=true] Show the KodaX-AI mark (drawn from 48 px up). The licence allows turning it off only for Community Use or under a Customer Agreement; see LICENSE.
   */
  constructor(options = {}) {
    this.identity = options.identity ?? 'bot';
    this.pool = options.pool ?? null;
    const born = identityFrom(this.identity, this.pool);
    this.size = options.size ?? 36; this.shape = known(options.shape) ? options.shape : born.shape;
    this.eyes = EYE_STYLES[options.eyes] ? options.eyes : born.eyes; this.eyeColor = options.eyeColor ?? null;
    this.scheme = options.scheme ?? 'light'; this.signals = options.signals ?? 'around'; this.emphasized = !!options.emphasized;
    this.paint(options.color, options.hue, born.color);
    this.state = resolveState(options.state) || 'idle'; this.progress = options.progress ?? null;
    this.watermark = options.watermark ?? true;
    this.track = options.track ?? true; this.static = !!options.static; this.playing = options.playing ?? true; this.maxFrameRate = options.maxFrameRate ?? 60;
    this.visible = true; this.settled = false;
    this.rng = random(hash(this.identity)); this.t = this.rng() * 10; this.since = 0; this.dt = 0; this.beat = 0;
    this.p = {yaw: 0.3, pitch: -0.26, roll: 0, sy: 1, lift: 0, scale: 1, sat: 1, open: 1, blush: 0};
    this.vel = {sy: 0, lift: 0, scale: 0, roll: 0};
    this.omega = 0; this.spun = 0; this.dizzy = 0; this.tug = 0; this.phase = 0;
    this.aim = {x: 0, y: 0}; this.gazeAt = {x: 0, y: 0}; this.focus = null; this.fixed = null; this.stray = {x: 0, y: 0}; this.strayIn = 0;
    this.shown = 'neutral'; this.override = null;
    this.blinkIn = 1 + this.rng() * 3; this.blinkFor = 0; this.fidgetIn = 4 + this.rng() * 6;
    this.gestures = []; this.particles = []; this.swap = null;
    this.aura = {orbit: 0, mark: 0, stars: 0, ring: 0, bars: 0, morph: 0, emph: 0}; this.markName = 'ask'; this.ringKind = 'spin';
    this.hover = false; this.press = false; this.dragging = false; this.rectAge = 99; this.center = {x: 0, y: 0};

    this.el = document.createElement('span');
    this.el.className = 'botui-avatar botui-solid'; this.el.botAvatar = this; this.el.dataset.state = this.state;
    this.el.style.cssText = 'display:inline-block;line-height:0;vertical-align:middle;user-select:none;-webkit-user-select:none';
    this.name(options.label);
    this.svg = el('svg', {viewBox: '0 0 100 100', width: this.size, height: this.size, overflow: 'visible'}, this.el);
    el('metadata', {}, this.svg).textContent = CREDIT;
    this.shadow = el('ellipse', {cx: 50, cy: GROUND, ry: 3.6}, this.svg);
    this.back = el('g', {}, this.svg);
    this.haloNode = el('ellipse', {cx: 50, cy: GROUND, fill: 'none', display: 'none'}, this.back);
    this.ringNode = el('circle', {cx: 50, r: RING, fill: 'none', 'stroke-linecap': 'round', display: 'none'}, this.back);
    this.body = el('g', {'stroke-linejoin': 'round', 'stroke-width': 2.4}, this.svg);
    this.blushNodes = [-1, 1].map(() => el('path', {fill: 'none', 'stroke-linecap': 'round', stroke: 'oklch(0.74 0.17 15)', display: 'none'}, this.svg));
    this.eyeNodes = [-1, 1].map(() => el('path', {'stroke-linecap': 'round', 'stroke-linejoin': 'round'}, this.svg));
    this.symbolNode = el('g', {display: 'none'}, this.svg);
    el('path', {fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round'}, this.symbolNode);
    this.front = el('g', {}, this.svg);
    this.barsNode = el('path', {fill: 'none', 'stroke-linecap': 'round', display: 'none'}, this.front);
    this.markNode = el('text', {x: 99, y: 98, 'text-anchor': 'end', 'font-family': "system-ui, 'Segoe UI', sans-serif", 'font-weight': 600, fill: '#8b8b8b', 'fill-opacity': 0.75, 'pointer-events': 'none', display: 'none'}, this.svg);
    this.markNode.textContent = WATERMARK;
    this.facePaths = []; this.used = 0;
    this.build();
    if (options.interactive ?? true) this.listen();
    this.settle();
    this.auto = options.autoplay ?? true;
    if (this.auto) join(this);
  }

  // ---- public API ----
  /** Change any of: label, size, shape, color, hue, eyes, eyeColor, scheme, signals, emphasized, state, progress, track, static, playing, maxFrameRate, identity. */
  update(options) {
    const wasStatic = this.static;
    let born = null;
    if (options.identity !== undefined && options.identity !== this.identity) { this.identity = options.identity; born = identityFrom(this.identity, this.pool); this.eyes = born.eyes; this.paint(born.color); }
    if (options.color !== undefined || options.hue !== undefined) this.paint(options.color, options.hue, this.color);
    if (options.eyes !== undefined && EYE_STYLES[options.eyes]) this.eyes = options.eyes;
    for (const key of ['eyeColor', 'track', 'progress', 'playing', 'maxFrameRate', 'signals', 'emphasized', 'watermark']) if (options[key] !== undefined) { this[key] = options[key]; this.settled = false; }
    if (options.scheme !== undefined) { this.scheme = options.scheme; this.retone(); }
    if (options.label !== undefined) this.name(options.label);
    if (options.static !== undefined) { this.static = !!options.static; this.settled = false; }
    if (options.size !== undefined) { this.size = Number(options.size); this.rectAge = 99; this.svg.setAttribute('width', this.size); this.svg.setAttribute('height', this.size); }
    const shape = known(options.shape) ? options.shape : born?.shape;
    // A new shape arrives with a quick turn: it shrinks, swaps and pops back.
    if (shape && shape !== (this.swap?.to || this.shape)) { if (joined(this) && !this.static) this.swap = {to: shape, age: 0}; else this.shape = shape; }
    this.build();
    if (options.state !== undefined) this.setState(options.state);
    if (wasStatic && !this.static) this.syncPointer();
    if (!joined(this)) this.render();
    return this;
  }
  setState(name) {
    const state = resolveState(name);
    if (!state || state === this.state) return this;
    this.state = state; this.since = 0; this.el.dataset.state = state; this.settled = false;
    this.pendingIdleLook = state === 'idle';
    if (this.pendingIdleLook) this.syncPointer(false);
    else this.vel.scale += 1.2;
    if (!this.morphing) POSES[state]?.enter?.(this);
    return this;
  }
  /** Play a one-shot gesture from GESTURES. */
  play(name) {
    const def = GESTURES[name];
    if (!def) return this;
    this.gestures = this.gestures.filter(g => g.def !== def);
    this.gestures.push({def, age: 0}); def.start?.(this);
    return this;
  }
  /** Show an expression from EXPRESSIONS for `ms` milliseconds, over whatever the state shows. */
  express(name, ms = 1500) { this.override = name && EXPRESSIONS[name] ? {name, left: ms / 1000} : null; return this; }
  /** Watch a client-space point; lookAt(null) hands control back to the pointer. */
  lookAt(x, y) { this.focus = x == null ? null : {x, y}; return this; }
  /** Hold a direction, each axis -1..1; look(null) releases it. */
  look(direction) { this.fixed = direction ? {x: clamp(direction.x ?? 0, -1, 1), y: clamp(direction.y ?? 0, -1, 1)} : null; return this; }
  blink() { this.blinkFor = 0.13; return this; }
  /** A small acknowledging bob, e.g. on each keystroke. */
  nudge() { this.vel.sy -= 1.4; return this; }
  /**
   * React to a touch. `poke('spin', {turns})`, `poke('bounce')`, `poke('nod')` or
   * any gesture name; with no action it picks a reaction itself.
   */
  poke(action, {turns = 1} = {}) {
    this.pulse();
    if (action === 'spin') { this.omega += 3 * TAU * turns; this.hop(170); return this; }
    if (action) return this.play(action);
    if (this.state === 'blocked' || this.state === 'sleeping' || this.state === 'powering-down') { this.hop(40); return this; }
    const r = this.rng();
    if (r < 0.4) { this.omega += r < 0.2 ? 19 : -19; this.hop(170); this.express('happy', 800); }
    else this.play(r < 0.6 ? 'jump' : r < 0.75 ? 'wobble' : r < 0.9 ? 'flip' : 'roll');
    return this;
  }
  /** Advance by dt seconds and redraw. Long steps are simulated in slices so the springs stay stable at any frame rate. */
  step(dt) {
    // Layout can still change between setState and the first visible animation frame.
    if (this.pendingIdleLook) { this.syncPointer(false); this.pendingIdleLook = false; }
    const slices = Math.max(1, Math.ceil(dt / 0.017 - 1e-6));
    for (let i = 1; i <= slices; i++) this.advance(dt / slices, i === slices);
    return this;
  }
  /** Start the current state again from its resting pose. */
  restart() { this.since = 0; this.settle(); this.settled = false; return this; }
  /** Leave the frame loop, e.g. while detached from the page; resume() joins it again. */
  suspend() { leave(this); return this; }
  resume() { if (this.auto) join(this); return this; }
  /** The current frame as standalone SVG markup, for a favicon, an export or server-rendered HTML. */
  toSVG() {
    const copy = this.svg.cloneNode(true);
    copy.setAttribute('xmlns', NS);
    for (const node of copy.querySelectorAll('[display="none"]')) node.remove();
    return copy.outerHTML;
  }
  dispose() { leave(this); this.el.botAvatar = null; this.el.remove(); }
  // Names used by RSIBot's existing component.
  gaze(point) { return point ? this.lookAt(point.x, point.y) : this.lookAt(null); }
  setExpression(name, {duration = 1200} = {}) { return this.express(name, duration); }

  // ---- building blocks used by states and gestures ----
  hop(strength) { this.vel.lift -= strength; }
  squash(strength) { this.vel.sy -= strength; }
  every(period) { return Math.floor(this.since / period) !== Math.floor((this.since - this.dt) / period); }
  pulse() { this.spawn({type: 'ring', life: 0.6, node: el('ellipse', {cx: 50, cy: GROUND, fill: 'none'}, this.back)}); }
  emit(type) {
    const rng = this.rng, dot = () => el('circle', {r: 1}, this.front), line = d => el('path', {d, fill: 'none', 'stroke-width': 0.62, 'stroke-linecap': 'round', 'stroke-linejoin': 'round'}, this.front);
    if (type === 'z') this.spawn({life: 2.2, x: 0.9, y: -1.0, vx: 0.32, vy: -0.42, size: 2.2, turn: -12, grow: 1, stroked: true, node: line('M-1,-1H1L-1,1H1')});
    else if (type === 'note') this.spawn({life: 1.8, x: 0.7 + rng() * 0.5, y: -0.9, vx: 0.3 * (rng() - 0.3), vy: -0.6, size: 4.6, turn: rng() * 24 - 12, grow: 0.3, stroked: true, node: line('M-.8,1.4L-.8,-1.6L1.2,-1.1L1.2,.9M-1.3,1.5L-.8,1.4M.7,1L1.2,.9')});
    else if (type === 'heart') this.spawn({life: 1.4, x: (rng() - 0.5) * 1.6, y: -0.9, vx: (rng() - 0.5) * 0.5, vy: -0.9, size: 2.6 + rng() * 1.6, paint: 'oklch(0.7 0.19 10)', node: el('path', {d: HEART}, this.front)});
    else if (type === 'tear') this.spawn({life: 0.9, x: (rng() < 0.5 ? -0.42 : 0.42), y: 0.25, vy: 0.3, g: 5, size: 1.5, paint: 'oklch(0.8 0.1 230)', node: dot()});
    else if (type === 'dust') this.spawn({life: 0.5, x: -0.5 - rng() * 0.3, y: 1.7, vx: -1.6 - rng(), vy: -0.5, size: 3 + rng() * 1.6, paint: 'oklch(0.8 0.01 260)', node: dot()});
    else if (type === 'out') this.spawn({life: 0.7, x: (rng() - 0.5) * 0.6, y: -0.7, vx: 1.6 + rng() * 1.2, vy: -2 - rng() * 1.4, size: 2.4 + rng() * 1.2, node: dot()});
    else if (type === 'up') this.spawn({life: 0.9, x: (rng() - 0.5) * 2.2, y: 0.8, vy: -2.4, size: 2.2 + rng() * 1.2, node: dot()});
    else if (type === 'in') { const a = rng() * TAU, life = 0.6; this.spawn({life, x: 2.3 * Math.cos(a), y: 2.3 * Math.sin(a), vx: -2.3 * Math.cos(a) / life, vy: -2.3 * Math.sin(a) / life, size: 3.2 + rng() * 1.6, node: dot()}); }
  }
  burst(type, count) {
    const rng = this.rng;
    for (let i = 0; i < count; i++) {
      const a = (i + rng()) / count * TAU;
      if (type === 'spark') this.spawn({life: 0.55 + rng() * 0.4, x: Math.cos(a), y: Math.sin(a) * 0.9 - 0.1, vx: Math.cos(a) * (1.3 + rng()), vy: Math.sin(a) * (1.3 + rng()), drag: 2, size: 4 + rng() * 4, turn: rng() * 90, spin: 90, bright: true, node: el('path', {d: STAR}, this.front)});
      else this.spawn({life: 1 + rng() * 0.5, x: (rng() - 0.5) * 0.8, y: -0.9, vx: (rng() - 0.5) * 4.6, vy: -2.4 - rng() * 2.4, g: 9, size: 2.4 + rng() * 1.6, turn: rng() * 360, spin: 520, paint: `oklch(0.78 0.17 ${HUES[Math.floor(rng() * HUES.length)]})`, node: el('rect', {x: -1, y: -0.6, width: 2, height: 1.2, rx: 0.3}, this.front)});
    }
  }
  spawn(particle) {
    if (this.particles.length >= 40) { particle.node.remove(); return; }
    particle.node.setAttribute('transform', 'scale(0)');
    this.particles.push({age: 0, x: 0, y: 0, vx: 0, vy: 0, size: 1, turn: 0, spin: 0, ...particle});
  }

  // ---- internals ----
  name(label) {
    if (label) { this.el.setAttribute('role', 'img'); this.el.setAttribute('aria-label', label); this.el.removeAttribute('aria-hidden'); }
    else { this.el.removeAttribute('role'); this.el.removeAttribute('aria-label'); this.el.setAttribute('aria-hidden', 'true'); }
  }
  paint(color, hue, fallback) {
    const given = hue != null && hue !== '' && Number.isFinite(Number(hue)), named = COLORS[color] ? color : given ? null : fallback;
    if (!named && !given) return;   // neither a known colour nor a usable hue: keep what it has
    this.color = named ?? null;
    this.spec = named ? COLORS[named] : {hue: Number(hue)};
    this.retone();
  }
  retone() {
    const spec = this.spec;
    this.dark = this.scheme === 'dark' || (this.scheme === 'auto' && prefersDark());
    this.tone = {chroma: 0.15, base: 0.6, span: 0.26, eye: null, ...spec, ...(this.dark ? spec.dark ?? {base: (spec.base ?? 0.6) + 0.05} : null)};
    this.hue = this.tone.hue; this.settled = false;
  }
  get morphing() { return this.signals === 'morph' && !!SYMBOLS[this.state]; }
  build() {
    // The mark keeps a readable pixel size, so it takes more of a small avatar; below 48 px it would not be legible at all.
    const marked = this.watermark !== false && this.size >= WATERMARK_FROM;
    if (marked) { this.markNode.setAttribute('font-size', (clamp(this.size * 0.075, 5.5, 10) * 100 / this.size).toFixed(2)); this.markNode.removeAttribute('display'); }
    else this.markNode.setAttribute('display', 'none');
    const geo = solid(this.shape, this.size <= 40 ? 12 : this.size <= 110 ? 18 : 28);
    if (geo !== this.geo) {
      this.geo = geo; this.points = new Float32Array(geo.verts.length * 3);
      while (this.facePaths.length < geo.faces.length) this.facePaths.push(el('path', {display: 'none'}, this.body));
      for (let i = geo.faces.length; i < this.facePaths.length; i++) this.facePaths[i].setAttribute('display', 'none');
      this.used = Math.min(this.used, geo.faces.length);
    }
    this.el.dataset.shape = this.shape;
    // How far it may turn before the far eye slips round the side. Narrow and
    // strongly curved solids get less.
    const gap = EYE_STYLES[this.eyes].gap * geo.k, n = geo.nrm(gap, 0.02 * geo.k);
    this.turnLimit = clamp(1.2 - Math.atan2(Math.abs(n[0]), -n[2]), 0.3, 1.2);
    this.shadow.setAttribute('fill', this.dark ? 'oklch(0 0 0)' : `oklch(0.25 0.06 ${this.hue})`);
  }

  listen() {
    const host = this.el;
    host.style.cursor = 'grab'; host.style.touchAction = 'pan-y';
    host.addEventListener('pointerenter', () => { this.hover = true; });
    host.addEventListener('pointerleave', () => { this.hover = false; });
    host.addEventListener('pointerdown', e => {
      this.press = true; this.dragging = false; this.drag = {x: e.clientX, y: e.clientY, travel: 0, at: performance.now(), speed: 0};
      host.setPointerCapture?.(e.pointerId);
    });
    host.addEventListener('pointermove', e => {
      if (!this.press) return;
      const d = this.drag, dx = e.clientX - d.x, dy = e.clientY - d.y, now = performance.now(), dt = Math.max(0.004, (now - d.at) / 1000);
      d.x = e.clientX; d.y = e.clientY; d.at = now; d.travel += Math.abs(dx) + Math.abs(dy);
      if (d.travel < 5) return;
      // Dragging across the avatar's own width turns it half a revolution.
      this.dragging = true; host.style.cursor = 'grabbing';
      const turn = dx / this.size * Math.PI;
      this.p.yaw += turn; this.spun += Math.abs(turn); d.speed = d.speed * 0.5 + turn / dt * 0.5;
      this.tug = clamp(this.tug - dy / this.size * 1.4, -0.7, 0.7);
    });
    host.addEventListener('pointerup', () => {
      if (!this.press) return;
      if (this.dragging) this.omega = clamp(this.drag.speed, -34, 34);
      else { this.poke(); host.dispatchEvent(new CustomEvent('bot-poke', {bubbles: true, detail: {avatar: this}})); }
      this.press = false; this.dragging = false; host.style.cursor = 'grab';
    });
    host.addEventListener('pointercancel', () => { this.press = false; this.dragging = false; host.style.cursor = 'grab'; });
  }

  // Where to look, as a vector that saturates with distance.
  attend(dt) {
    let target = pointerLook(this, dt);
    if (!target) {
      // Nobody to look at: glance around, and come back to the viewer now and then.
      if ((this.strayIn -= dt) < 0) { this.strayIn = 1.2 + this.rng() * 2.6; this.stray = this.rng() < 0.35 ? {x: 0, y: 0} : {x: (this.rng() - 0.5) * 0.7, y: (this.rng() - 0.5) * 0.35}; }
      target = this.stray;
    }
    this.aim.x = ease(this.aim.x, target.x, dt, 7); this.aim.y = ease(this.aim.y, target.y, dt, 7);
    return this.aim;
  }

  syncPointer(immediate = true) {
    const look = currentLook(this);
    if (!look) return;
    Object.assign(this.aim, look);
    if (!immediate) return;
    this.dt = 0;
    const want = this.wanted(look);
    if (!want.followsLook) return;
    Object.assign(this.p, {yaw: want.yaw, pitch: want.pitch});
    this.gazeAt = {x: want.gx, y: want.gy};
    this.render();
  }

  spring(key, target, stiff, damp, dt) {
    this.vel[key] += (stiff * (target - this.p[key]) - damp * this.vel[key]) * dt;
    this.p[key] += this.vel[key] * dt;
  }
  wanted(look) {
    // As a symbol the body only floats; the symbol does the talking.
    const want = this.morphing ? {...REST, lift: 1.5 * Math.sin(this.t * 2), still: true} : {...REST, ...(POSES[this.state] || POSES.idle).pose(this, this.t, look)};
    if (this.emphasized) want.scale *= 1.1;
    // Turns short of a profile are eased back so both eyes stay in view; real turn-arounds pass through.
    const limit = this.turnLimit, knee = 0.6 * limit, turn = Math.abs(want.yaw);
    if (turn > knee && turn < 1.6) want.yaw = Math.sign(want.yaw) * (knee + (limit - knee) * Math.tanh((turn - knee) / (limit - knee)));
    return want;
  }

  /** Jump straight to the resting pose of the current state and draw it. */
  settle() {
    const p = this.p; this.dt = 0;
    const want = this.wanted({x: 0, y: 0});
    Object.assign(p, {yaw: want.yaw, pitch: want.pitch, roll: want.roll, sy: want.sy, lift: want.lift, scale: want.scale, sat: want.sat, blush: want.blush, open: 1});
    this.vel = {sy: 0, lift: 0, scale: 0, roll: 0}; this.omega = 0; this.dizzy = 0; this.tug = 0; this.gestures = []; this.swap = null;
    this.gazeAt = {x: want.gx, y: want.gy}; this.shown = want.expr;
    if (want.mark) this.markName = want.mark; if (want.ring) this.ringKind = want.ring;
    this.aura = {orbit: +(want.orbit > 0), mark: +!!want.mark, stars: 0, ring: +!!want.ring, bars: +want.bars, morph: +this.morphing, emph: +this.emphasized};
    for (const q of this.particles) q.node.remove();
    this.particles = [];
    this.render(); this.settled = true;
  }

  advance(dt, draw = true) {
    const p = this.p; this.dt = dt; this.t += dt; this.since += dt; this.settled = false;
    const want = this.wanted(this.attend(dt));

    if (this.state === 'idle' && !this.hover && !this.press && (this.fidgetIn -= dt) < 0) { this.fidgetIn = 5 + this.rng() * 7; this.play(FIDGETS[Math.floor(this.rng() * FIDGETS.length)]); }
    if (this.hover) want.scale *= 1.08;
    if (this.press && !this.dragging) { want.sy = Math.min(want.sy, 0.55); want.lift += 10; }

    const g = {yaw: 0, pitch: 0, roll: 0, sy: 0, lift: 0, scale: 0, gx: 0, gy: 0};
    let acted = null;
    this.gestures = this.gestures.filter(item => {
      item.age += dt;
      if (item.age >= item.def.dur) { item.def.end?.(this); return false; }
      item.def.move(item.age / item.def.dur, g); acted = item.def.expr || acted;
      return true;
    });
    if (this.swap) {
      const s = this.swap, u = (s.age += dt) / 0.36;
      if (u >= 0.5 && s.to) { this.shape = s.to; s.to = null; this.build(); }
      g.scale -= 0.5 * bump(u); g.yaw += TAU * smooth(Math.min(1, u));
      if (u >= 1) this.swap = null;
    }

    // Spin too much and it gets dizzy.
    this.spun = Math.max(0, this.spun + Math.abs(this.omega) * dt - 2.5 * dt);
    if (this.spun > 15 && this.dizzy <= 0) { this.dizzy = 2.8; this.spun = 0; }
    this.dizzy = Math.max(0, this.dizzy - dt);
    if (this.dizzy > 0) g.roll += 0.16 * Math.sin(this.t * 9) * Math.min(1, this.dizzy);

    this.omega = ease(this.omega, 0, dt, 3);
    if (!this.dragging) { p.yaw = ease(p.yaw, want.yaw + Math.round((p.yaw - want.yaw) / TAU) * TAU, dt, want.rate) + this.omega * dt; this.tug = ease(this.tug, 0, dt, 4); }
    p.pitch = ease(p.pitch, want.pitch + this.tug, dt, want.rate);
    this.spring('sy', want.sy, want.stiff, Math.sqrt(want.stiff), dt);
    this.spring('lift', want.lift, 180, 12, dt);
    this.spring('scale', want.scale, 220, 18, dt);
    this.spring('roll', want.roll, 120, 12, dt);
    p.sat = ease(p.sat, want.sat, dt, 5); p.blush = ease(p.blush, want.blush, dt, 6);
    this.gazeAt.x = ease(this.gazeAt.x, want.gx + g.gx, dt, 10); this.gazeAt.y = ease(this.gazeAt.y, want.gy + g.gy, dt, 10);

    // Expressions change behind a blink.
    if (this.override && (this.override.left -= dt) <= 0) this.override = null;
    const expr = this.override?.name || (this.dizzy > 0 && 'dizzy') || acted || (this.press && !this.dragging && 'squint') || (this.hover && want.expr === 'neutral' ? 'wide' : want.expr);
    if (expr !== this.shown && p.open < 0.2) this.shown = expr;
    if ((this.blinkIn -= dt) < 0) { this.blinkFor = want.still ? 0 : 0.13; this.blinkIn = this.rng() < 0.2 ? 0.3 : 2 + this.rng() * 3.5; }
    this.blinkFor = Math.max(0, this.blinkFor - dt);
    p.open = ease(p.open, expr !== this.shown || this.blinkFor > 0 ? 0 : 1, dt, 32);

    if (want.mark) this.markName = want.mark; if (want.ring) this.ringKind = want.ring;
    this.phase += dt * 2.6 * (want.orbit || 1);
    const goal = {orbit: +(want.orbit > 0), mark: +!!want.mark, stars: +(this.dizzy > 0), ring: +!!want.ring, bars: +want.bars, morph: +this.morphing, emph: +this.emphasized};
    for (const key in goal) this.aura[key] = ease(this.aura[key], goal[key], dt, 7);
    this.particles = this.particles.filter(q => {
      q.age += dt;
      if (q.age >= q.life) { q.node.remove(); return false; }
      if (q.g) q.vy += q.g * dt;
      if (q.drag) { q.vx *= 1 - q.drag * dt; q.vy *= 1 - q.drag * dt; }
      q.x += q.vx * dt; q.y += q.vy * dt;
      return true;
    });
    if (draw) this.render(g);
  }

  render(g = {yaw: 0, pitch: 0, roll: 0, sy: 0, lift: 0, scale: 0}) {
    if (this.scheme === 'auto' && prefersDark() !== this.dark) { this.retone(); this.build(); }
    const p = this.p, geo = this.geo, P = this.points, tone = this.tone, hue = tone.hue, morph = smooth(clamp(this.aura.morph, 0, 1)), gone = morph > 0.9;
    const sy = clamp(p.sy + g.sy, 0.3, 1.7), sx = 1 + (1 - sy) * 0.3, lift = p.lift + g.lift, S = UNIT * Math.max(0.1, p.scale * (1 + g.scale)) * (1 - morph);
    if (gone !== this.gone) { this.gone = gone; if (gone) this.body.setAttribute('display', 'none'); else this.body.removeAttribute('display'); }
    const ca = Math.cos(p.yaw + g.yaw), sa = Math.sin(p.yaw + g.yaw), cb = Math.cos(p.pitch + g.pitch), sb = Math.sin(p.pitch + g.pitch), cr = Math.cos(p.roll + g.roll), sr = Math.sin(p.roll + g.roll);
    // Yaw, then pitch, then roll.
    const turn = (x, y, z) => { const x1 = x * ca + z * sa, z1 = -x * sa + z * ca, y2 = y * cb - z1 * sb; return [x1 * cr - y2 * sr, x1 * sr + y2 * cr, y * sb + z1 * cb]; };
    const place = v => { const q = turn(v[0] * sx, v[1] * sy + 1 - sy, v[2] * sx), w = S * (1 - q[2] * PERSPECTIVE); return [50 + q[0] * w, CY + lift + q[1] * w, q[2]]; };

    geo.verts.forEach((v, i) => { const q = place(v); P[i * 3] = q[0]; P[i * 3 + 1] = q[1]; P[i * 3 + 2] = q[2]; });

    // Faces that point at the viewer, far ones first.
    const seen = [], chroma = (tone.chroma * p.sat).toFixed(3);
    geo.faces.forEach(face => {
      const n = turn(face.n[0], face.n[1], face.n[2]);
      if (n[2] > 0.02) return;
      let depth = 0; for (const m of face.idx) depth += P[m * 3 + 2];
      seen.push({face, order: face.layer * 1000 - depth / face.idx.length, lit: n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]});
    });
    seen.sort((a, b) => a.order - b.order);
    seen.forEach(({face, lit}, i) => {
      let d = '';
      for (const m of face.idx) d += (d ? 'L' : 'M') + r1(P[m * 3]) + ',' + r1(P[m * 3 + 1]);
      const shade = `oklch(${(tone.base + tone.span * clamp(lit, -1, 1)).toFixed(3)} ${chroma} ${hue})`, node = this.facePaths[i];
      node.setAttribute('d', d + 'Z'); node.setAttribute('fill', shade); node.setAttribute('stroke', shade);
      if (i >= this.used) node.removeAttribute('display');
    });
    for (let i = seen.length; i < this.used; i++) this.facePaths[i].setAttribute('display', 'none');
    this.used = seen.length;

    // Eyes, drawn on the surface so they turn with the solid. Small avatars get slightly larger eyes.
    const style = EYE_STYLES[this.eyes], k = this.size <= 28 ? Math.max(geo.k * 1.18, 0.74) : this.size <= 40 ? Math.max(geo.k * 1.08, 0.68) : geo.k, minWidth = 110 / this.size;
    const ink = this.eyeColor || tone.eye || `oklch(0.975 0.03 ${hue})`;
    this.eyeNodes.forEach((node, i) => {
      const side = i ? 1 : -1, ex = side * style.gap + this.gazeAt.x, ey = 0.02 + this.gazeAt.y, blush = this.blushNodes[i];
      const n = geo.nrm(ex * k, ey * k), toward = -turn(n[0], n[1], n[2])[2];
      if (toward < 0.12 || gone) { node.setAttribute('display', 'none'); blush.setAttribute('display', 'none'); return; }
      const shape = eyeShape(this.shown, side, style, p.open), fade = clamp(toward * 1.5, 0.45, 1);
      let d = '';
      for (const line of shape.lines) {
        line.forEach(([x, y], j) => { const q = place(geo.at((ex + x) * k, (ey + y) * k)); d += (j ? 'L' : 'M') + r1(q[0]) + ',' + r1(q[1]); });
        if (shape.fill) d += 'Z';
      }
      node.setAttribute('d', d); node.removeAttribute('display'); node.setAttribute('stroke', ink);
      node.setAttribute('fill', shape.fill ? ink : 'none');
      node.setAttribute('stroke-width', Math.max(shape.fill ? 0 : minWidth, shape.w * S * k * fade).toFixed(2));
      node.setAttribute('opacity', (0.55 + 0.45 * p.sat).toFixed(2));
      if (p.blush < 0.03) { blush.setAttribute('display', 'none'); return; }
      const bx = ex + side * 0.2, by = ey + 0.3, a = place(geo.at((bx - 0.07) * k, by * k)), b = place(geo.at((bx + 0.07) * k, by * k));
      blush.setAttribute('d', `M${r1(a[0])},${r1(a[1])}L${r1(b[0])},${r1(b[1])}`); blush.removeAttribute('display');
      blush.setAttribute('stroke-width', (0.17 * S * k * fade).toFixed(2)); blush.setAttribute('opacity', (0.75 * p.blush * p.sat).toFixed(2));
    });

    const rise = Math.max(0, -lift);
    this.shadow.setAttribute('rx', Math.max(13 * morph, geo.foot * S * sx * (1 - Math.min(0.5, rise * 0.02))).toFixed(1));
    this.shadow.setAttribute('opacity', ((this.dark ? 0.45 : 0.16) * (1 - Math.min(0.6, rise * 0.03))).toFixed(3));
    this.effects(lift, morph);
  }

  // Things around the body: circling dots, dizzy stars, a glyph, a ring, sound bars, particles.
  effects(lift, morph = 0) {
    const hue = this.hue, t = this.t, aura = this.aura, cy = CY + lift;
    const accent = `oklch(0.72 ${Math.min(0.16, this.tone.chroma + 0.02)} ${hue})`, bright = `oklch(0.86 0.14 ${hue + 50})`;
    const circling = (key, count, make) => {
      const nodes = (this[key + 'Nodes'] = this[key + 'Nodes'] || []);
      if (aura[key] < 0.02) { for (const node of nodes) node.setAttribute('display', 'none'); return null; }
      while (nodes.length < count) nodes.push(make());
      return nodes;
    };
    circling('orbit', 3, () => el('circle', {}, this.back))?.forEach((node, i) => {
      const a = this.phase + i * TAU / 3, z = Math.sin(a), layer = z < 0 ? this.front : this.back;
      if (node.parentNode !== layer) layer.append(node);
      node.removeAttribute('display'); node.setAttribute('fill', accent);
      node.setAttribute('cx', r1(50 + 1.75 * UNIT * Math.cos(a))); node.setAttribute('cy', r1(cy + UNIT * (-0.1 + 0.45 * z)));
      node.setAttribute('r', Math.max(0, (3.6 - 0.9 * z) * aura.orbit).toFixed(2));
    });
    circling('stars', 3, () => el('path', {d: STAR}, this.front))?.forEach((node, i) => {
      const a = t * 4 + i * TAU / 3, z = Math.sin(a), layer = z < 0 ? this.front : this.back;
      if (node.parentNode !== layer) layer.append(node);
      node.removeAttribute('display'); node.setAttribute('fill', bright);
      node.setAttribute('transform', `translate(${r1(50 + 0.95 * UNIT * Math.cos(a))} ${r1(cy + UNIT * (-1.45 + 0.2 * z))}) scale(${((3.2 - 0.6 * z) * aura.stars).toFixed(2)})`);
    });
    const mark = circling('mark', 1, () => { const group = el('g', {'stroke-linecap': 'round', 'stroke-linejoin': 'round'}, this.front); el('path', {}, group); el('circle', {stroke: 'none'}, group); return group; });
    if (mark) {
      const def = MARKS[this.markName] || MARKS.ask, [group] = mark, path = group.firstChild, dot = group.lastChild, paint = def.paint || accent;
      if (group.botMark !== this.markName) {
        group.botMark = this.markName; path.setAttribute('d', def.d); path.setAttribute('stroke-width', def.wide ? 4.2 : def.fill ? 1.4 : 3.2);
        if (def.dot) { dot.setAttribute('cx', def.dot[0]); dot.setAttribute('cy', def.dot[1]); dot.setAttribute('r', def.dot[2]); dot.removeAttribute('display'); } else dot.setAttribute('display', 'none');
      }
      path.setAttribute('stroke', paint); path.setAttribute('fill', def.fill ? paint : 'none'); dot.setAttribute('fill', paint);
      group.removeAttribute('display');
      group.setAttribute('transform', `translate(${r1(50 + 1.35 * UNIT)} ${r1(cy - 1.25 * UNIT + 1.5 * Math.sin(t * 3))}) rotate(${def.dot && def.d ? 12 : 0}) scale(${((this.size <= 28 ? 1.7 : 1.35) * aura.mark).toFixed(2)})`);
    }
    if (aura.emph < 0.02) this.haloNode.setAttribute('display', 'none');
    else {
      const rx = 31 + 1.5 * Math.sin(t * 3);
      this.haloNode.removeAttribute('display'); this.haloNode.setAttribute('rx', r1(rx)); this.haloNode.setAttribute('ry', r1(rx * 0.24));
      this.haloNode.setAttribute('stroke', accent); this.haloNode.setAttribute('stroke-width', (2.4 * aura.emph).toFixed(2));
    }
    if (morph < 0.02) this.symbolNode.setAttribute('display', 'none');
    else {
      if (SYMBOLS[this.state]) this.symbolName = this.state;
      const def = (SYMBOLS[this.symbolName] || SYMBOLS.loading)(t, this.progress), tone = this.tone, node = this.symbolNode, path = node.firstChild, dots = def.dots || [];
      const paint = `oklch(${tone.base} ${tone.chroma} ${hue})`;
      node.removeAttribute('display'); node.setAttribute('opacity', (def.fade ?? 1).toFixed(2));
      node.setAttribute('transform', `translate(50 ${r1(cy)}) rotate(${r1((1 - morph) * -50)}) scale(${(morph * (def.scale ?? 1) * 1.15).toFixed(3)})`);
      path.setAttribute('d', def.d || ''); path.setAttribute('stroke', paint); path.setAttribute('stroke-width', def.w || 0);
      while (node.childNodes.length - 1 < dots.length) el('circle', {}, node);
      for (let i = 1; i < node.childNodes.length; i++) {
        const dot = dots[i - 1], c = node.childNodes[i];
        if (!dot) { c.setAttribute('display', 'none'); continue; }
        c.removeAttribute('display'); c.setAttribute('fill', paint); c.setAttribute('cx', r1(dot[0])); c.setAttribute('cy', r1(dot[1])); c.setAttribute('r', Math.max(0, dot[2]).toFixed(2));
      }
    }
    if (aura.ring < 0.02) this.ringNode.setAttribute('display', 'none');
    else {
      const around = TAU * RING, steady = this.ringKind === 'progress', part = steady ? clamp(this.progress ?? (this.since * 0.22) % 1, 0, 1) : 0.22;
      this.ringNode.removeAttribute('display'); this.ringNode.setAttribute('cy', r1(cy)); this.ringNode.setAttribute('stroke', accent);
      this.ringNode.setAttribute('stroke-width', (4 * aura.ring).toFixed(2)); this.ringNode.setAttribute('stroke-dasharray', `${r1(Math.max(0.01, part) * around)} ${r1(around)}`);
      this.ringNode.setAttribute('transform', `rotate(${r1(steady ? -90 : t * 320)} 50 ${r1(cy)})`);
    }
    if (aura.bars < 0.02) this.barsNode.setAttribute('display', 'none');
    else {
      let d = '';
      for (let i = 0; i < 4; i++) { const x = r1(50 + 1.42 * UNIT + i * 4.6), tall = 1.5 + 8 * Math.abs(Math.sin(t * 7 + i * 1.3) * Math.cos(t * 2.3 + i)); d += `M${x},${r1(cy - tall)}L${x},${r1(cy + tall)}`; }
      this.barsNode.removeAttribute('display'); this.barsNode.setAttribute('d', d); this.barsNode.setAttribute('stroke', accent); this.barsNode.setAttribute('stroke-width', (2.6 * aura.bars).toFixed(2));
    }
    for (const q of this.particles) {
      const u = q.age / q.life, x = r1(50 + q.x * UNIT), y = r1(CY + q.y * UNIT), node = q.node;
      if (q.type === 'ring') {
        node.removeAttribute('transform'); node.setAttribute('rx', r1(8 + 30 * u)); node.setAttribute('ry', r1((8 + 30 * u) * 0.22));
        node.setAttribute('stroke', accent); node.setAttribute('stroke-width', (1.8 * (1 - u)).toFixed(2)); node.setAttribute('opacity', (1 - u).toFixed(2));
      } else if (q.stroked) {
        node.setAttribute('stroke', accent); node.setAttribute('opacity', bump(u).toFixed(2));
        node.setAttribute('transform', `translate(${x} ${y}) rotate(${q.turn}) scale(${(q.size * (1 - q.grow * 0.4 + q.grow * u)).toFixed(2)})`);
      } else {
        node.setAttribute('fill', q.paint || (q.bright ? bright : accent));
        node.setAttribute('transform', `translate(${x} ${y}) rotate(${r1(q.turn + q.spin * q.age)}) scale(${(q.size * Math.sqrt(bump(u))).toFixed(2)})`);
      }
    }
  }
}
