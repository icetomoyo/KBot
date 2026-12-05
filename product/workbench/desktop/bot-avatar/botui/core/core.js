// What every theme shares: small maths, the identity hash, one pointer
// listener, one animation frame loop and the reduced-motion preference.
//
// A theme's avatar joins the loop with `join(avatar)`. The loop expects:
//   el            the host element
//   visible       false while scrolled out of view (the loop maintains it)
//   static        true to show only the resting pose
//   playing       false to pause
//   maxFrameRate  frames per second, at most
//   step(dt)      advance by dt seconds and redraw
//   settle()      draw the resting pose of the current state; sets `settled`

export const TAU = Math.PI * 2;
export const ease = (cur, target, dt, k) => cur + (target - cur) * (1 - Math.exp(-dt * k));
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const smooth = u => u * u * (3 - 2 * u);
export const bump = u => Math.sin(Math.PI * clamp(u, 0, 1));

export function hash(text) { let h = 2166136261; for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return h >>> 0; }
export function random(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let x = Math.imul(s ^ (s >>> 15), 1 | s); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; }

/** Last pointer position in client space; `at` is when it last moved. */
export const pointer = {x: 0, y: 0, at: -1e9};
/** A client-space point every avatar should look at, or null. */
export const world = {attention: null};
export function setAttention(point) { world.attention = point; }

const browser = typeof window !== 'undefined';
if (browser) window.addEventListener('pointermove', e => { pointer.x = e.clientX; pointer.y = e.clientY; pointer.at = performance.now(); }, {passive: true});
const reduced = browser && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

const darkQuery = browser && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
/** True when the system asks for a dark colour scheme. */
export const prefersDark = () => !!darkQuery?.matches;

/** Direction from the mounted avatar to its active target, in viewport coordinates. */
export function pointerLook(avatar, dt) {
  if (avatar.fixed) return avatar.fixed;
  const target = avatar.focus || world.attention || (avatar.track && performance.now() - pointer.at < 6000 ? pointer : null);
  if (!target) return null;
  if ((avatar.rectAge += dt) > 0.4) {
    const rect = avatar.el.getBoundingClientRect();
    avatar.center = {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
    avatar.rectAge = 0;
  }
  const dx = target.x - avatar.center.x, dy = target.y - avatar.center.y;
  const distance = Math.hypot(dx, dy) + 60 + avatar.size;
  return {x: dx / distance, y: dy / distance};
}

export function currentLook(avatar) {
  avatar.rectAge = 99;
  if (avatar.static || reduced?.matches || !avatar.el.isConnected || document.hidden || avatar.el.closest('[hidden]')) return null;
  return pointerLook(avatar, 0);
}

const live = new Set();
export function invalidateAvatarLayout() {
  for (const avatar of live) avatar.rectAge = 99;
}
if (browser) window.addEventListener('resize', invalidateAvatarLayout);
function resumeVisibleAvatars() {
  if (!document.hidden && !reduced?.matches) {
    for (const avatar of live) if (avatar.visible) avatar.syncPointer?.();
  }
}
if (browser) {
  document.addEventListener('visibilitychange', resumeVisibleAvatars);
  reduced?.addEventListener?.('change', resumeVisibleAvatars);
}
let raf = 0, last = 0, observer = null;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000), calm = reduced?.matches; last = now;
  for (const a of live) {
    if (!a.visible || !a.el.isConnected) continue;
    if (a.static || calm) { if (!a.settled) a.settle(); continue; }
    if (!a.playing) continue;
    a.owed = (a.owed || 0) + dt;
    if (a.owed + 0.002 >= 1 / a.maxFrameRate) { a.step(Math.min(0.1, a.owed)); a.owed = 0; }
  }
  raf = live.size ? requestAnimationFrame(frame) : 0;
}
export function join(avatar) {
  live.add(avatar);
  if (typeof IntersectionObserver !== 'undefined') {
    observer = observer || new IntersectionObserver(entries => {
      for (const {target, isIntersecting} of entries) {
        const avatar = target.botAvatar;
        if (!avatar || avatar.visible === isIntersecting) continue;
        avatar.visible = isIntersecting;
        if (isIntersecting) avatar.syncPointer?.();
      }
    }, {rootMargin: '80px'});
    observer.observe(avatar.el);
  }
  if (!raf && browser) { last = performance.now(); raf = requestAnimationFrame(frame); }
}
export function leave(avatar) { live.delete(avatar); observer?.unobserve(avatar.el); }
export const joined = avatar => live.has(avatar);
