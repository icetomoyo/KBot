// What the body turns into for a signal state when `signals: 'morph'` is set.
//
// Each entry is (t, progress) -> {d, w, dots, scale, fade}. `d` is a path that
// is stroked `w` wide with round caps, `dots` are filled circles [x, y, r].
// Coordinates are centred on the avatar and stay within about 26 units.

const TAU = Math.PI * 2, {sin, cos, abs, max} = Math;
const f = v => Math.round(v * 10) / 10;

export const SYMBOLS = {
  // A core with two satellites.
  orbit: t => ({dots: [[0, 0, 8], ...[0, 1].map(i => { const a = t * 2.6 + i * Math.PI; return [22 * cos(a), 9 * sin(a), 4.5 - 1.5 * sin(a)]; })]}),
  // A dish outline with a sweeping hand.
  radar: t => { const a = t * 2.4; return {d: `M-24,0A24,24 0 1,1 24,0A24,24 0 1,1 -24,0M0,0L${f(20 * cos(a))},${f(20 * sin(a))}`, w: 4.5, dots: [[0, 0, 4.5]]}; },
  // A bar that fills; the unfilled part is a row of small dots.
  progress: (t, p) => { const u = p ?? (t * 0.22) % 1, x = -24 + 48 * u; return {d: `M-24,0H${f(x)}`, w: 11, dots: [-12, 0, 12, 24].filter(v => v > x + 5).map(v => [v, 0, 2.6])}; },
  // Three dots taking turns to hop.
  loading: t => ({dots: [0, 1, 2].map(i => [-17 + i * 17, -11 * max(0, sin(t * 6 - i * 0.9)), 6.5])}),
  // Dots gathering into a growing core.
  spawning: t => { const u = (t * 0.8) % 1; return {dots: [[0, 0, 4 + 7 * u], ...[0, 1, 2, 3, 4, 5].map(i => { const a = i * TAU / 6 + t * 0.6; return [24 * (1 - u) * cos(a), 24 * (1 - u) * sin(a), 4.5 * (1 - u * 0.6)]; })]}; },
  // A voice waveform.
  dictating: t => ({d: [0, 1, 2, 3, 4].map(i => { const h = 4 + 18 * abs(sin(t * 6 + i * 1.3) * cos(t * 2.1 + i)); return `M${-22 + i * 11},${f(-h)}V${f(h)}`; }).join(''), w: 6.5}),
  // An arrow leaving up and to the right, with a trail.
  sending: t => { const k = 4 * sin(t * 5); return {d: `M${f(-12 + k)},${f(12 - k)}L${f(16 + k)},${f(-16 - k)}M${f(-2 + k)},${f(-16 - k)}H${f(16 + k)}V${f(2 - k)}`, w: 7, dots: [[-21, 21, 3.4 + 1.2 * sin(t * 5)]]}; },
  // An arrow dropping into a tray.
  receiving: t => { const y = 4 * sin(t * 5); return {d: `M0,${f(-24 + y)}V${f(2 + y)}M-10,${f(-8 + y)}L0,${f(2 + y)}L10,${f(-8 + y)}M-21,10V21H21V10`, w: 6.5}; },
  // An arrow rising to a line.
  uploading: t => { const y = 4 * sin(t * 5); return {d: `M-19,-23H19M0,${f(24 + y)}V${f(-8 + y)}M-11,${f(3 + y)}L0,${f(-8 + y)}L11,${f(3 + y)}`, w: 6.5}; },
  // A line of handwriting drawn from left to right.
  writing: t => { const u = (t * 0.6) % 1, n = Math.max(1, Math.round(24 * u)), at = i => [-24 + 2 * i, 7 * sin(i * 0.8)]; let d = ''; for (let i = 0; i <= n; i++) d += (i ? 'L' : 'M') + f(at(i)[0]) + ',' + f(at(i)[1]); return {d, w: 5, dots: [[...at(n), 6]]}; },
  // An exclamation mark that throbs.
  alerting: t => ({d: 'M0,-23V3', w: 10, dots: [[0, 19, 6]], scale: 1 + 0.12 * max(0, sin(t * 7))}),
  // A ball bouncing on the ground.
  bouncing: t => ({d: 'M-17,25H17', w: 4, dots: [[0, 12 - 30 * abs(sin(t * 4)), 9]]}),
  // A standby sign, breathing slowly.
  'powering-down': t => ({d: 'M-10,-14A18,18 0 1,0 10,-14M0,-25V-6', w: 5.5, fade: 0.5 + 0.2 * sin(t * 1.6), scale: 0.8}),
};
