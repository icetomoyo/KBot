// How the solids act out each state, and the one-shot gestures.
//
// A pose is `(avatar, t, look) => targets`, returning only what differs from
// REST. `look` is where the avatar's attention is, each axis about -1..1.
// Targets: yaw, pitch, roll (radians); sy (vertical stretch); lift (down is
// positive); scale; gx, gy (eyes sliding on the face); expr; sat; blush;
// rate and stiff (how fast it gets there); orbit (speed of circling dots);
// mark (a glyph beside the head); ring ('progress' or 'spin'); bars (sound
// bars); still (no blinking).

import {TAU, smooth, bump} from '../../core/core.js';

// The resting turn and tilt every pose is built on. A page may change it to try other angles.
export const BASE = {yaw: 0.3, pitch: -0.26};
export const REST = {get yaw() { return BASE.yaw; }, get pitch() { return BASE.pitch; }, roll: 0, sy: 1, lift: 0, scale: 1, gx: 0, gy: 0, expr: 'neutral', sat: 1, blush: 0, rate: 9, stiff: 260, orbit: 0, mark: null, ring: null, bars: false, still: false};

const sin = Math.sin;
const beat = (t, f) => Math.abs(sin(t * f));
const talk = t => Math.abs(sin(t * 4.2) * Math.cos(t * 1.7));
const float = t => 2 * sin(t * 1.7);
// Positive yaw turns the face to the viewer's left and negative pitch tilts it up, so a look to the right or down subtracts yaw and adds pitch.
// The rest pose already tilts up, so looking up gets less travel than looking down.
const facing = (l, yaw = BASE.yaw, pitch = BASE.pitch) => ({followsLook: true, yaw: yaw - l.x * 0.9, pitch: pitch + l.y * (l.y < 0 ? 0.4 : 0.6), gx: l.x * 0.16, gy: l.y * 0.16});
const SHOW = ['nod', 'spin', 'wink', 'jump', 'wobble', 'tilt', 'flip', 'dance', 'glance', 'stretch'];
const PLAY = ['wink', 'wobble', 'spin', 'dance'];

export const POSES = {
  // ---- the working day ----
  idle: {pose: (a, t, l) => ({...facing(l), lift: float(t)})},
  listening: {enter: a => a.hop(60), pose: (a, t, l) => ({...facing(l, 0, -0.4), scale: 1.06, roll: 0.07 * sin(t * 0.9), lift: 1.5 * sin(t * 2.4), expr: 'wide'})},
  thinking: {pose: (a, t) => ({yaw: 0.75 * sin(t * 1.15), pitch: 0.2 + 0.08 * sin(t * 2.3), roll: 0.1 * sin(t * 0.8), gx: 0.16 * sin(t * 1.15), gy: -0.2, lift: float(t), rate: 6, orbit: 1})},
  streaming: {pose: (a, t) => ({yaw: 0.25 + 0.3 * sin(t * 1.3), sy: 0.8 + 0.42 * talk(t), lift: float(t), rate: 20, stiff: 700, mark: 'dots'})},
  searching: {pose: (a, t) => { if (a.every(1.1)) a.pulse(); return {yaw: 0.9 * sin(t * 1.6), pitch: -0.2 + 0.12 * sin(t * 0.9), gx: 0.14 * sin(t * 1.6), gy: 0.05 * sin(t * 2.7), lift: float(t), expr: 'inspecting', mark: 'search', rate: 7}; }},
  reading: {pose: (a, t) => { const u = (t * 0.9) % 1, line = Math.floor(t * 0.9) % 3; return {yaw: 0.5 * (u - 0.5), pitch: -0.44 + 0.06 * line, gx: 0.2 * (u - 0.5), gy: 0.1 + 0.04 * line, lift: float(t) * 0.5, rate: 10}; }},
  working: {pose: (a, t) => ({yaw: BASE.yaw + 0.14 * sin(t * 2.2), pitch: -0.5, roll: 0.07 * sin(t * 7), lift: -2.5 * beat(t, 7), gx: 0.14 * sin(t * 3.1), gy: 0.12, expr: 'focus'})},
  coding: {pose: (a, t) => ({yaw: BASE.yaw + 0.1 * sin(t * 1.9), pitch: -0.45, lift: -1.8 * beat(t, 9), sy: 1 - 0.04 * beat(t, 9), gx: 0.1 * sin(t * 2.3), gy: 0.12, expr: 'focus', mark: 'code'})},
  running: {pose: (a, t) => { if (a.every(0.26)) a.emit('dust'); return {yaw: 0.55, pitch: -0.2, roll: 0.14 + 0.05 * sin(t * 14), lift: -7 * beat(t, 7), sy: 1 + 0.08 * sin(t * 14), gx: 0.12, expr: 'focus', rate: 12}; }},
  computing: {pose: (a, t) => ({yaw: BASE.yaw + 0.25 * sin(t * 2), pitch: -0.05, roll: 0.05 * sin(t * 3.3), gy: -0.16, gx: 0.1 * sin(t * 4), lift: float(t), expr: 'focus', orbit: 2.3})},
  controlling: {pose: (a, t) => { if (a.every(0.77)) a.nudge(); const k = Math.floor(t * 1.3), x = sin(k * 12.9898) * 0.9, y = sin(k * 78.233) * 0.6; return {yaw: BASE.yaw + x * 0.7, pitch: -0.26 - y * 0.4, gx: x * 0.15, gy: y * 0.12, lift: float(t), expr: 'focus', mark: 'cursor', rate: 14}; }},
  asking: {enter: a => a.play('tilt'), pose: (a, t, l) => { if (a.every(3.2)) a.hop(70); return {...facing(l, 0.1, -0.3), roll: 0.2 * Math.sign(sin(t * 1.1)), lift: float(t), expr: 'wide', mark: 'ask'}; }},
  blocked: {pose: () => ({yaw: 0.3, pitch: -0.22, sy: 0.55, lift: 12, expr: 'closed', sat: 0.25, rate: 5, stiff: 120})},
  finished: {enter: a => { a.play('spin'); a.hop(150); a.burst('spark', 8); }, pose: (a, t) => ({yaw: 0.3, pitch: -0.3, lift: float(t), expr: 'happy'})},
  error: {enter: a => { a.play('shake'); a.express('cross', 1300); }, pose: () => ({yaw: 0.15, pitch: -0.2, roll: 0.12, sy: 0.9, lift: 5, gy: 0.1, expr: 'sad', sat: 0.6})},
  sleeping: {pose: (a, t) => { if (a.every(1.3)) a.emit('z'); return {yaw: 0.35, pitch: -0.42, roll: 0.14, sy: 0.88 + 0.05 * sin(t * 1.2), lift: 8, expr: 'sleep', sat: 0.85, rate: 3, stiff: 60}; }},
  waking: {enter: a => { a.express('sleepy', 1100); a.play('stretch'); }, pose: (a, t, l) => ({...facing(l), lift: float(t), expr: 'wide'})},

  // ---- moods ----
  happy: {pose: (a, t, l) => ({...facing(l), lift: -3 * beat(t, 3.2), roll: 0.08 * sin(t * 3.2), expr: 'happy', blush: 0.5})},
  excited: {enter: a => a.hop(120), pose: (a, t, l) => { if (a.every(1.6)) a.burst('spark', 4); return {...facing(l, 0.2, -0.32), lift: -7 * beat(t, 6), sy: 1 + 0.07 * sin(t * 12), scale: 1.06, expr: 'sparkle', blush: 0.4}; }},
  laughing: {pose: (a, t) => ({yaw: BASE.yaw, pitch: -0.5, lift: -2.5 * beat(t, 11), sy: 1 + 0.07 * sin(t * 22), roll: 0.06 * sin(t * 5), expr: 'happy', blush: 0.6, stiff: 700, rate: 14})},
  proud: {pose: (a, t) => { if (a.every(2.2)) a.burst('spark', 3); return {yaw: 0.35, pitch: -0.55, sy: 1.07, scale: 1.06, lift: float(t) * 0.5, expr: 'calm', blush: 0.3}; }},
  curious: {pose: (a, t, l) => ({...facing(l, 0.1, -0.3), roll: 0.22 * Math.sign(sin(t * 0.8)), scale: 1.07, lift: float(t), expr: 'inspecting'})},
  playful: {pose: (a, t, l) => { if (a.every(2.4)) a.play(PLAY[a.beat++ % PLAY.length]); return {...facing(l), roll: 0.16 * sin(t * 2.6), lift: -4 * beat(t, 2.6), expr: 'happy'}; }},
  shy: {pose: (a, t) => ({yaw: 0.75, pitch: 0.05, roll: -0.08, scale: 0.94, gx: 0.12, gy: 0.14, lift: 3 + float(t) * 0.4, expr: 'shy', blush: 1, rate: 5})},
  surprised: {enter: a => a.play('startle'), pose: (a, t, l) => ({...facing(l, 0.2, -0.4), scale: 1.08, sy: 1.06, lift: -2, expr: 'surprised'})},
  suspicious: {pose: (a, t) => ({yaw: 0.6, pitch: -0.2, roll: -0.1, gx: -0.16, gy: 0.02 * sin(t), lift: float(t) * 0.5, expr: 'skeptic', rate: 4})},
  angry: {pose: (a, t, l) => { if (a.every(1.5)) a.squash(2); return {...facing(l, 0.15, -0.2), roll: 0.035 * sin(t * 38), sy: 0.94, scale: 1.04, lift: 2, expr: 'angry', mark: 'anger', rate: 12}; }},
  confused: {pose: (a, t) => ({yaw: 0.5 * sin(t * 0.9), pitch: -0.2, roll: 0.2 * sin(t * 0.9 + 1), gx: 0.1 * sin(t * 1.8), lift: float(t), expr: 'confused', mark: 'ask'})},
  sad: {pose: a => { if (a.every(2.4)) a.emit('tear'); return {yaw: 0.15, pitch: 0.12, sy: 0.92, lift: 6, gy: 0.14, roll: -0.06, expr: 'sad', sat: 0.7, rate: 4, stiff: 120}; }},
  drowsy: {pose: (a, t) => { const u = (t * 0.35) % 1, nod = u < 0.8 ? smooth(u / 0.8) : 1 - smooth((u - 0.8) / 0.2); return {yaw: 0.25, pitch: -0.3 + 0.5 * nod, roll: 0.12 * nod, lift: 3 + 4 * nod, expr: 'sleepy', sat: 0.9, rate: 8}; }},
  bored: {pose: (a, t) => { if (a.every(4)) a.squash(1.5); return {yaw: 0.5, pitch: -0.15, roll: 0.2, sy: 0.94 + 0.03 * sin(t * 0.8), lift: 5, gx: 0.15 * sin(t * 0.4), gy: -0.1, expr: 'sleepy', rate: 3, stiff: 80}; }},
  scared: {pose: (a, t) => ({yaw: -0.3, pitch: -0.38, roll: 0.03 * sin(t * 45), sy: 0.9, scale: 0.92, lift: 3, gx: 0.1 * sin(t * 7), gy: -0.05, expr: 'surprised', sat: 0.8, mark: 'sweat', rate: 14})},
  celebrating: {enter: a => { a.play('jump'); a.burst('confetti', 14); }, pose: (a, t) => { if (a.every(1.15)) { a.play(a.beat++ % 2 ? 'jump' : 'spin'); a.burst('confetti', 10); } return {yaw: 0.25, pitch: -0.3, lift: float(t), expr: 'sparkle'}; }},
  approving: {enter: a => a.play('nod'), pose: (a, t, l) => { if (a.every(1.7)) a.play('nod'); return {...facing(l), lift: float(t), expr: 'happy', mark: 'check'}; }},
  loving: {pose: (a, t, l) => { if (a.every(0.9)) a.emit('heart'); return {...facing(l, 0.15, -0.3), roll: 0.1 * sin(t * 2), lift: -2 * beat(t, 2), scale: 1.04, expr: 'love', blush: 0.8}; }},

  // ---- signals: what is going on, shown with something around the body ----
  orbit: {pose: (a, t) => ({yaw: BASE.yaw + 0.3 * sin(t * 1.3), gx: 0.14 * Math.cos(t * 2.6), gy: 0.08 * sin(t * 2.6), lift: float(t), orbit: 1.6})},
  radar: {pose: (a, t) => { if (a.every(0.9)) a.pulse(); return {yaw: 1.0 * sin(t * 1.1), pitch: -0.3, lift: float(t), expr: 'wide', rate: 8}; }},
  progress: {pose: (a, t, l) => ({...facing(l, 0.2, -0.3), lift: float(t) * 0.5, expr: 'focus', ring: 'progress'})},
  loading: {pose: (a, t) => ({yaw: BASE.yaw + 0.15 * sin(t * 2), lift: float(t), gy: -0.08, ring: 'spin'})},
  spawning: {enter: a => { a.p.scale = 0.15; a.vel.scale = 0; for (let i = 0; i < 8; i++) a.emit('in'); }, pose: (a, t) => { if (a.every(0.2) && a.since < 2.4) a.emit('in'); return {scale: Math.min(1, 0.3 + a.since * 0.32), yaw: BASE.yaw + Math.max(0, 2.4 - a.since) * 1.2, lift: float(t), expr: a.since < 1.6 ? 'closed' : 'wide', rate: 12}; }},
  dictating: {pose: (a, t) => ({yaw: BASE.yaw + 0.2 * sin(t * 1.1), sy: 0.92 + 0.2 * talk(t), lift: float(t), expr: 'calm', bars: true, rate: 20, stiff: 700})},
  sending: {pose: (a, t) => { if (a.every(0.2)) a.emit('out'); return {yaw: 0.45, pitch: -0.45, lift: float(t) - 2, gx: 0.1, gy: -0.15, expr: 'focus'}; }},
  receiving: {pose: (a, t) => { if (a.every(0.13)) a.emit('in'); return {yaw: BASE.yaw + 0.1 * sin(t * 2), pitch: -0.35, scale: 1 + 0.03 * sin(t * 9), lift: float(t), expr: 'wide'}; }},
  uploading: {pose: (a, t) => { if (a.every(0.28)) a.emit('up'); return {yaw: BASE.yaw, pitch: -0.5, gy: -0.18, sy: 1.05, lift: -2 + float(t), mark: 'up'}; }},
  writing: {pose: (a, t) => { const u = (t * 0.7) % 1; return {yaw: -0.15 + 0.4 * u, pitch: -0.5, gx: 0.18 * (u - 0.5), gy: 0.15, lift: -1.2 * beat(t, 8), expr: 'focus', mark: 'pen'}; }},
  alerting: {enter: a => a.play('startle'), pose: (a, t, l) => { if (a.every(1.3)) a.play('startle'); return {...facing(l, 0.2, -0.3), scale: 1.05, lift: float(t), expr: 'wide', mark: 'bang'}; }},
  bouncing: {enter: a => a.play('jump'), pose: (a, t, l) => { if (a.every(0.85)) a.play('jump'); return {...facing(l), expr: 'happy'}; }},
  'powering-down': {pose: () => ({yaw: 0.3, pitch: 0.1, sy: 0.7, scale: 0.82, lift: 14, expr: 'closed', sat: 0.12, rate: 2, stiff: 40, still: true})},

  // ---- product moments ----
  humming: {pose: (a, t) => { if (a.every(0.6)) a.emit('note'); return {yaw: BASE.yaw + 0.25 * sin(t * 1.5), roll: 0.14 * sin(t * 3), lift: -2 * beat(t, 3), expr: 'calm', blush: 0.3}; }},
  notifying: {enter: a => a.hop(110), pose: (a, t, l) => { if (a.every(2)) a.hop(110); return {...facing(l), scale: 1.03, lift: float(t), expr: 'wide', mark: 'badge'}; }},
  dragging: {pose: (a, t) => ({yaw: BASE.yaw + 0.3 * sin(t * 2.3), pitch: -0.1, roll: 0.25 * sin(t * 3.1), sy: 1.16, lift: -8, expr: 'surprised', stiff: 120})},
  greeting: {enter: a => { a.hop(120); a.play('wave'); }, pose: (a, t, l) => { if (a.every(2.6)) a.play('wave'); return {...facing(l, 0.1, -0.3), lift: float(t), scale: 1.04, expr: 'happy'}; }},

  // ---- showing it off ----
  logo: {pose: () => ({yaw: 0.5, pitch: -0.32, rate: 6, still: true})},
  showcase: {pose: (a, t, l) => { if (a.every(1.8)) a.play(SHOW[a.beat++ % SHOW.length]); return {...facing(l), lift: float(t)}; }},
  turntable: {pose: (a, t) => ({yaw: t * 1.3, pitch: -0.3, rate: 30})},
};

// `move(u, g)` adds this gesture's offsets at progress u (0..1) to g.
export const GESTURES = {
  nod: {zh: '点头', dur: 0.7, move: (u, g) => { g.pitch -= 0.38 * sin(u * TAU * 2) * (1 - u); }},
  shake: {zh: '摇头', dur: 0.75, move: (u, g) => { g.yaw += 0.55 * sin(u * TAU * 2.5) * (1 - u); }},
  tilt: {zh: '歪头', dur: 1.3, move: (u, g) => { g.roll += 0.32 * smooth(Math.min(1, u * 4)) * smooth(Math.min(1, (1 - u) * 4)); }},
  glance: {zh: '张望', dur: 1.6, move: (u, g) => { g.yaw += 0.8 * sin(u * TAU) * Math.sqrt(bump(u)); g.gx += 0.12 * sin(u * TAU); }},
  wink: {zh: '眨眼', dur: 0.6, expr: 'wink', move: (u, g) => { g.roll += 0.12 * bump(u); }},
  wave: {zh: '招手', dur: 1.1, expr: 'happy', move: (u, g) => { g.roll += 0.3 * sin(u * TAU * 3) * Math.sqrt(bump(u)); g.lift -= 4 * bump(u); }},
  bow: {zh: '鞠躬', dur: 1.2, expr: 'closed', move: (u, g) => { g.pitch += 0.75 * bump(u) ** 2; g.sy -= 0.08 * bump(u); }},
  spin: {zh: '转圈', dur: 0.75, move: (u, g) => { g.yaw += TAU * smooth(u); g.sy += 0.1 * bump(u); }},
  flip: {zh: '空翻', dur: 0.85, expr: 'happy', move: (u, g) => { g.pitch -= TAU * smooth(u); g.lift -= 13 * bump(u); }, end: a => a.squash(3)},
  roll: {zh: '侧翻', dur: 0.9, expr: 'happy', move: (u, g) => { g.roll += TAU * smooth(u); g.lift -= 9 * bump(u); }, end: a => a.squash(2)},
  jump: {zh: '跳', dur: 0.8, expr: 'happy', move: (u, g) => { if (u < 0.22) { g.sy -= 0.28 * bump(u / 0.22); return; } const v = (u - 0.22) / 0.78; g.lift -= 72 * v * (1 - v); g.sy += 0.14 * bump(v * 2); }, end: a => a.squash(4)},
  bounce: {zh: '弹一下', dur: 0.5, start: a => { a.hop(170); a.squash(3); }, move: () => {}},
  wobble: {zh: '果冻', dur: 0.9, start: a => a.squash(5), move: (u, g) => { g.roll += 0.16 * sin(u * TAU * 3) * (1 - u); }},
  shiver: {zh: '发抖', dur: 0.9, expr: 'squint', move: (u, g) => { g.roll += 0.05 * sin(u * 60) * bump(u); g.sy -= 0.06 * bump(u); }},
  startle: {zh: '一惊', dur: 0.5, expr: 'surprised', move: (u, g) => { g.lift -= 9 * (1 - u) ** 2; g.scale += 0.14 * (1 - u); }},
  stretch: {zh: '伸懒腰', dur: 1.2, expr: 'closed', move: (u, g) => { g.sy += 0.36 * bump(u) ** 2 - 0.12 * bump(Math.min(1, u * 5)); g.pitch += 0.25 * bump(u); g.roll += 0.08 * sin(u * TAU); }},
  dance: {zh: '跳舞', dur: 2.4, expr: 'happy', move: (u, g) => { const e = Math.sqrt(bump(u)); g.roll += 0.22 * sin(u * TAU * 4) * e; g.lift -= 6 * Math.abs(sin(u * TAU * 4)) * e; g.yaw += 0.5 * sin(u * TAU * 2) * e; }},
};
export const FIDGETS = ['tilt', 'glance', 'wink', 'stretch', 'nod'];
