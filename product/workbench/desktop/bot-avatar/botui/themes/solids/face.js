// The face is two eyes, drawn as strokes on the surface of the solid.
//
// An expression is a function (side, style) -> {lines, w, fill, shut}. `side`
// is -1 for the left eye and 1 for the right. `lines` are polylines in eye
// units, centred on the eye, y down. `w` is the stroke width. `fill` closes and
// fills the shape. `shut` marks an expression that is already a closed eye, so
// blinking leaves it alone.

const TAU = Math.PI * 2;

/** The neutral eye a Bot is born with. `gap` is half the distance between eyes. */
export const EYE_STYLES = {
  bar: {h: 0.2, w: 0.3, gap: 0.4},
  dot: {h: 0.03, w: 0.42, gap: 0.42},
  tall: {h: 0.27, w: 0.2, gap: 0.34},
};

const loop = (n, fn) => Array.from({length: n + 1}, (_, i) => fn(i / n * TAU));
const mirror = (side, pts) => pts.map(([x, y]) => [-side * x, y]);
const LID = [[-0.15, 0.06], [0.15, 0.06]];
const bar = (st, tall = 1, wide = 1) => ({lines: [[[0, -st.h * tall], [0, st.h * tall]]], w: st.w * wide});

export const EXPRESSIONS = {
  neutral: (side, st) => bar(st),
  wide: (side, st) => bar(st, st.h < 0.1 ? 1 : 1.35, 1.12),
  happy: () => ({lines: [[[-0.17, 0.1], [0, -0.12], [0.17, 0.1]]], w: 0.2}),
  closed: () => ({lines: [LID], w: 0.2, shut: true}),
  sleep: () => ({lines: [[[-0.16, 0], [-0.06, 0.09], [0.06, 0.09], [0.16, 0]]], w: 0.17, shut: true}),
  squint: side => ({lines: [mirror(side, [[-0.13, -0.14], [0.1, 0], [-0.13, 0.14]])], w: 0.18}),
  sad: side => ({lines: [mirror(side, [[-0.1, 0.16], [0.08, -0.14]])], w: 0.26}),
  focus: side => ({lines: [mirror(side, [[-0.11, -0.13], [0.09, 0.13]])], w: 0.28}),
  angry: side => ({lines: [mirror(side, [[-0.14, -0.17], [0.11, -0.02]]), [[0, 0.05], [0, 0.19]]], w: 0.19}),
  calm: () => ({lines: [[[-0.15, -0.02], [-0.07, 0.07], [0.07, 0.07], [0.15, -0.02]]], w: 0.18}),
  sleepy: (side, st) => ({lines: [[[-0.15, -0.04], [0.15, -0.04]], [[0, 0.03], [0, 0.1 + st.h * 0.6]]], w: 0.16}),
  shy: (side, st) => bar(st, st.h < 0.1 ? 1 : 0.55, 0.9),
  inspecting: (side, st) => (side < 0 ? bar(st, 1.45, 1.15) : {lines: [[[-0.13, 0.03], [0.13, 0.03]]], w: 0.2}),
  confused: (side, st) => (side < 0 ? bar(st, 1.2) : {lines: [loop(12, a => [0.09 * Math.cos(a), 0.09 * Math.sin(a)])], w: 0.11}),
  wink: (side, st) => (side > 0 ? EXPRESSIONS.happy() : bar(st)),
  skeptic: (side, st) => (side > 0 ? {lines: [[[-0.14, -0.02], [0.14, -0.08]]], w: 0.2} : bar(st)),
  cross: () => ({lines: [[[-0.13, -0.13], [0.13, 0.13]], [[0.13, -0.13], [-0.13, 0.13]]], w: 0.15}),
  surprised: () => ({lines: [loop(14, a => [0.15 * Math.cos(a), 0.17 * Math.sin(a)])], w: 0.12}),
  dizzy: side => ({lines: [Array.from({length: 19}, (_, i) => { const a = i * 0.62 * side, r = 0.012 * i; return [r * Math.cos(a), r * Math.sin(a)]; })], w: 0.09}),
  love: () => ({lines: [loop(18, a => [0.014 * 16 * Math.sin(a) ** 3, -0.014 * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) - 0.02])], w: 0.06, fill: true}),
  sparkle: () => ({lines: [loop(8, a => { const r = Math.round(a / TAU * 8) % 2 ? 0.07 : 0.26; return [r * Math.sin(a), -r * Math.cos(a)]; })], w: 0.05, fill: true}),
};

/**
 * Points of one eye for an expression, with `open` (0..1) applied. Below a
 * quarter open, any expression collapses to a closed lid.
 */
export function eyeShape(name, side, style, open) {
  const shape = (EXPRESSIONS[name] || EXPRESSIONS.neutral)(side, style);
  if (shape.shut) return shape;
  if (open < 0.25) return {lines: [LID], w: 0.2};
  return {...shape, lines: shape.lines.map(line => line.map(([x, y]) => [x, y * Math.min(open, 1.4)]))};
}
