// The matrix theme: a 5x5 dot screen on a coloured tile, drawn as SVG.
//
// Same options, methods, interaction and watermark as the solids. The motion is
// the solids' own; engine.js turns it into dots. A Bot keeps its solids colour and
// eye style here, so it looks like itself in either theme.

import {clamp, hash, pointer, world, join, leave, joined, prefersDark} from '../../core/core.js';
import {resolveState} from '../../core/states.js';
import {COLORS, identityFrom as solidIdentity, WATERMARK, WATERMARK_FROM, CREDIT} from '../solids/avatar.js';
import {EYE_STYLES} from '../solids/face.js';
import {createMatrix, matrixShapes} from './engine.js';

const NS = 'http://www.w3.org/2000/svg';
function el(name, attrs, parent) {
  const node = document.createElementNS(NS, name);
  for (const key in attrs) node.setAttribute(key, attrs[key]);
  if (parent) parent.append(node);
  return node;
}

/**
 * The look a Bot ID maps to: a tile outline, and the same colour and eye style
 * the solids give it. `pool` can limit the choice: {shapes, colors, eyes}.
 */
export function identityFrom(identity, pool) {
  const born = solidIdentity(identity, {colors: pool?.colors, eyes: pool?.eyes});
  const kept = (pool?.shapes || []).filter(name => matrixShapes.includes(name)), shapes = kept.length ? kept : matrixShapes;
  return {shape: shapes[hash(identity + '/shape') % shapes.length], color: born.color, eyes: born.eyes};
}

// How a tile shows each colour: the saturated ones bright, the neutrals as themselves.
// A tile that would fade into the page gets an edge.
const NEUTRALS = {
  brown: {chroma: 0.07, light: 0.6}, gray: {chroma: 0.012, light: 0.7},
  black: {chroma: 0.012, light: 0.36, dots: 'oklch(0.94 0.01 260)'}, white: {chroma: 0.006, light: 0.95},
};
function toneOf(color, spec, dark) {
  const tone = {hue: spec.hue, ...(NEUTRALS[color] ?? {chroma: spec.chroma ?? 0.15})};
  if (color === 'white' && !dark) tone.edge = 'oklch(0.84 0.01 260)';
  if (color === 'black' && dark) tone.edge = 'oklch(0.56 0.01 260)';
  return tone;
}

export class MatrixAvatar {
  /**
   * Options as SolidAvatar's, except: `shape` is a tile outline from matrixShapes
   * (squircle, circle, hex); `signals` and `eyeColor` do not apply, the screen
   * shows signals itself and the dots take the tile's ink.
   */
  constructor(options = {}) {
    this.identity = options.identity ?? 'bot';
    this.pool = options.pool ?? null;
    const born = identityFrom(this.identity, this.pool);
    this.size = Number(options.size ?? 36);
    this.shape = matrixShapes.includes(options.shape) ? options.shape : born.shape;
    this.eyes = EYE_STYLES[options.eyes] ? options.eyes : born.eyes;
    this.scheme = options.scheme ?? 'light'; this.emphasized = !!options.emphasized;
    this.state = resolveState(options.state) || 'idle'; this.progress = options.progress ?? null;
    this.watermark = options.watermark ?? true;
    this.track = options.track ?? true; this.static = !!options.static; this.playing = options.playing ?? true; this.maxFrameRate = options.maxFrameRate ?? 60;
    this.visible = true; this.settled = false;
    this.hover = false; this.press = false; this.dragging = false;
    this.focus = null; this.fixed = null; this.rectAge = 99; this.center = {x: 0, y: 0};
    this.paint(options.color, options.hue, born.color);

    this.el = document.createElement('span');
    this.el.className = 'botui-avatar botui-matrix'; this.el.botAvatar = this; this.el.dataset.state = this.state;
    this.el.style.cssText = 'display:inline-block;line-height:0;vertical-align:middle;user-select:none;-webkit-user-select:none';
    this.name(options.label);
    this.svg = el('svg', {viewBox: '0 0 100 100', width: this.size, height: this.size, overflow: 'visible'}, this.el);
    el('metadata', {}, this.svg).textContent = CREDIT;
    this.layers = {back: el('g', {}, this.svg), tile: el('g', {}, this.svg), front: el('g', {}, this.svg)};
    this.markNode = el('text', {x: 99, y: 98, 'text-anchor': 'end', 'font-family': "system-ui, 'Segoe UI', sans-serif", 'font-weight': 600, fill: '#8b8b8b', 'fill-opacity': 0.75, 'pointer-events': 'none', display: 'none'}, this.svg);
    this.markNode.textContent = WATERMARK;
    this.build();
    if (options.interactive ?? true) this.listen();
    this.settle();
    this.auto = options.autoplay ?? true;
    if (this.auto) join(this);
  }

  // ---- public API ----
  /** Change any of: label, size, shape, color, hue, eyes, scheme, emphasized, state, progress, track, static, playing, maxFrameRate, watermark, identity. */
  update(options) {
    let rebuild = false;
    if (options.identity !== undefined && options.identity !== this.identity) {
      this.identity = options.identity; const born = identityFrom(this.identity, this.pool);
      Object.assign(this, {shape: born.shape, eyes: born.eyes}); this.paint(born.color); rebuild = true;
    }
    if (options.color !== undefined || options.hue !== undefined) { this.paint(options.color, options.hue, this.color); rebuild = true; }
    if (matrixShapes.includes(options.shape) && options.shape !== this.shape) { this.shape = options.shape; rebuild = true; }
    if (EYE_STYLES[options.eyes] && options.eyes !== this.eyes) { this.eyes = options.eyes; rebuild = true; }
    if (options.scheme !== undefined && options.scheme !== this.scheme) { this.scheme = options.scheme; this.paint(this.color, this.spec.hue, this.color); rebuild = true; }
    for (const key of ['track', 'playing', 'maxFrameRate', 'watermark']) if (options[key] !== undefined) this[key] = options[key];
    if (options.progress !== undefined) this.progress = options.progress;
    if (options.emphasized !== undefined) this.emphasized = !!options.emphasized;
    if (options.static !== undefined) this.static = !!options.static;
    if (options.label !== undefined) this.name(options.label);
    if (options.size !== undefined) { this.size = Number(options.size); this.svg.setAttribute('width', this.size); this.svg.setAttribute('height', this.size); }
    if (options.state !== undefined) this.state = resolveState(options.state) || this.state;
    if (rebuild) { this.build(); this.settle(); }
    else { Object.assign(this.model, {progress: this.progress, emphasized: this.emphasized, size: this.size}); this.marked(); this.setState(this.state); }
    this.settled = false;
    if (!joined(this)) this.draw(this.model.render(null));
    return this;
  }
  setState(name) {
    const state = resolveState(name);
    if (!state) return this;
    this.state = state; this.el.dataset.state = state;
    if (state !== this.model.state) { this.model.setState(state); this.settled = false; }
    return this;
  }
  /** Play a one-shot gesture from GESTURES. */
  play(name) { this.model.play(name); return this; }
  /** Show an expression from EXPRESSIONS for `ms` milliseconds, over whatever the state shows. */
  express(name, ms = 1500) { this.model.express(name, ms); return this; }
  /** Watch a client-space point; lookAt(null) hands control back to the pointer. */
  lookAt(x, y) { this.focus = x == null ? null : {x, y}; this.rectAge = 99; return this; }
  /** Hold a direction, each axis -1..1; look(null) releases it. */
  look(direction) { this.fixed = direction ? {x: clamp(direction.x ?? 0, -1, 1), y: clamp(direction.y ?? 0, -1, 1)} : null; return this; }
  blink() { this.model.blink(); return this; }
  /** A small acknowledging bob, e.g. on each keystroke. */
  nudge() { this.model.nudge(); return this; }
  /** React to a touch: 'spin' with {turns}, or any gesture name; with no action it picks a reaction itself. */
  poke(action, options) { this.model.poke(action, options); return this; }
  /** Advance by dt seconds and redraw. */
  step(dt) {
    this.settled = false;
    this.draw(this.model.step(dt, {look: this.attend(), hover: this.hover, press: this.press, dragging: this.dragging}));
    return this;
  }
  /** Start the current state again from its resting pose. */
  restart() { this.model.since = 0; this.settle(); this.settled = false; return this; }
  suspend() { leave(this); return this; }
  resume() { if (this.auto) join(this); return this; }
  /** The current frame as standalone SVG markup. */
  toSVG() {
    const copy = this.svg.cloneNode(true);
    copy.setAttribute('xmlns', NS);
    for (const node of copy.querySelectorAll('[display="none"]')) node.remove();
    return copy.outerHTML;
  }
  dispose() { leave(this); this.el.botAvatar = null; this.el.remove(); }
  gaze(point) { return point ? this.lookAt(point.x, point.y) : this.lookAt(null); }
  setExpression(name, {duration = 1200} = {}) { return this.express(name, duration); }
  /** The model's pose, for tools and tests. */
  get p() { return this.model.p; }

  /** Jump straight to the resting pose of the current state and draw it. */
  settle() { this.draw(this.model.settle()); this.settled = true; }

  // ---- internals ----
  name(label) {
    if (label) { this.el.setAttribute('role', 'img'); this.el.setAttribute('aria-label', label); this.el.removeAttribute('aria-hidden'); }
    else { this.el.removeAttribute('role'); this.el.removeAttribute('aria-label'); this.el.setAttribute('aria-hidden', 'true'); }
  }
  paint(color, hue, fallback) {
    const given = hue != null && hue !== '' && Number.isFinite(Number(hue)), named = COLORS[color] ? color : given ? null : fallback;
    if (!named && !given) return;
    this.color = named ?? null;
    this.spec = named ? COLORS[named] : {hue: Number(hue)};
    this.dark = this.scheme === 'dark' || (this.scheme === 'auto' && prefersDark());
    this.tone = toneOf(this.color, this.spec, this.dark);
  }
  marked() {
    // The mark keeps a readable pixel size; below 48 px it would not be legible at all.
    if (this.watermark !== false && this.size >= WATERMARK_FROM) { this.markNode.setAttribute('font-size', (clamp(this.size * 0.075, 5.5, 10) * 100 / this.size).toFixed(2)); this.markNode.removeAttribute('display'); }
    else this.markNode.setAttribute('display', 'none');
  }
  /** A fresh model and fresh nodes for the current look. The state carries over; the pose starts at rest. */
  build() {
    this.model = createMatrix({identity: this.identity, ...this.tone, shape: this.shape, eyes: this.eyes, state: this.state, progress: this.progress, size: this.size, emphasized: this.emphasized});
    for (const layer of Object.values(this.layers)) layer.replaceChildren();
    this.nodes = this.model.layout.map(({layer, tag, attrs}) => el(tag, attrs, this.layers[layer]));
    this.seen = this.nodes.map(() => ({}));
    this.el.dataset.shape = this.shape;
    this.marked();
  }
  draw({transform, nodes}) {
    if (this.scheme === 'auto' && prefersDark() !== this.dark) { this.paint(this.color, this.spec.hue, this.color); this.build(); this.settle(); return; }
    this.layers.tile.setAttribute('transform', transform);
    nodes.forEach((attrs, i) => {
      const seen = this.seen[i];
      for (const name in attrs) if (seen[name] !== attrs[name]) { seen[name] = attrs[name]; this.nodes[i].setAttribute(name, attrs[name]); }
    });
  }
  listen() {
    const host = this.el;
    host.style.cursor = 'grab'; host.style.touchAction = 'pan-y';
    host.addEventListener('pointerenter', () => { this.hover = true; });
    host.addEventListener('pointerleave', () => { this.hover = false; });
    host.addEventListener('pointerdown', e => {
      this.press = true; this.dragging = false; this.drag = {x: e.clientX, y: e.clientY, travel: 0, at: performance.now()};
      host.setPointerCapture?.(e.pointerId);
    });
    host.addEventListener('pointermove', e => {
      if (!this.press) return;
      const d = this.drag, dx = e.clientX - d.x, dy = e.clientY - d.y, now = performance.now(), dt = Math.max(0.004, (now - d.at) / 1000);
      d.x = e.clientX; d.y = e.clientY; d.at = now; d.travel += Math.abs(dx) + Math.abs(dy);
      if (d.travel < 5) return;
      this.dragging = true; host.style.cursor = 'grabbing';
      this.model.drag(dx, dy, dt);
    });
    host.addEventListener('pointerup', () => {
      if (!this.press) return;
      if (this.dragging) this.model.release();
      else { this.poke(); host.dispatchEvent(new CustomEvent('bot-poke', {bubbles: true, detail: {avatar: this}})); }
      this.press = false; this.dragging = false; host.style.cursor = 'grab';
    });
    host.addEventListener('pointercancel', () => { this.press = false; this.dragging = false; host.style.cursor = 'grab'; });
  }
  // Where to look, as a vector that saturates with distance; null lets the model glance around.
  attend() {
    if (this.fixed) return this.fixed;
    const target = this.focus || world.attention || (this.track && performance.now() - pointer.at < 6000 ? pointer : null);
    if (!target) return null;
    if ((this.rectAge += this.model.dt || 0.016) > 0.4) { const r = this.el.getBoundingClientRect(); this.center = {x: r.left + r.width / 2, y: r.top + r.height / 2}; this.rectAge = 0; }
    const dx = target.x - this.center.x, dy = target.y - this.center.y, d = Math.hypot(dx, dy) + 60 + this.size;
    return {x: dx / d, y: dy / d};
  }
}
