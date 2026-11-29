// Themes register here so a product can pick one by name.
//
// A theme is {name, zh, create(options), catalog()}. `create` returns an avatar
// with at least: el, update, setState, play, poke, express, look, gaze, blink,
// step, restart, suspend, resume, toSVG, dispose.

const themes = new Map();

export function registerTheme(theme) { themes.set(theme.name, theme); return theme; }
export const getTheme = name => themes.get(name) || null;
export const themeNames = () => [...themes.keys()];

/** Create an avatar. `theme` picks the theme by name; without it the first registered theme is used. */
export function createAvatar({theme, ...options} = {}) {
  const chosen = themes.get(theme) || themes.values().next().value;
  if (!chosen) throw new Error('BotUI: no theme is registered');
  return chosen.create(options);
}
