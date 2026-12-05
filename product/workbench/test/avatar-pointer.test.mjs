import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';
import {JSDOM} from 'jsdom';

const {window} = new JSDOM('<nav></nav><main></main>', {pretendToBeVisual: true});
const {document, customElements, HTMLElement} = window;
const reduced = Object.assign(new window.EventTarget(), {matches: false});
const matchMedia = query => query.includes('reduced-motion') ? reduced : {matches: false};
let now = 10000, centerX = 100, intersections;
window.matchMedia = matchMedia;
Object.assign(globalThis, {window, document, customElements, HTMLElement, matchMedia,
  IntersectionObserver: class {
    constructor(callback) { intersections = callback; }
    observe() {}
    unobserve() {}
  },
  requestAnimationFrame: () => 1, performance: {now: () => now}});
HTMLElement.prototype.getBoundingClientRect = function () {
  assert.ok(this.isConnected, 'measure the mounted avatar');
  return {left: centerX - 18, top: 82, width: 36, height: 36};
};
const {createBotAvatar, observeAvatarLayout} = await import('../desktop/bot-avatar/index.js');
const {setAttention} = await import('../desktop/bot-avatar/botui/core/core.js');
function mount(form, options = {}, slot) {
  const host = createBotAvatar({identity: 'pointer-test', form, ...options}, slot);
  document.querySelector('main').append(host);
  return host;
}
const avatar = host => host.firstElementChild.botAvatar;
function point(x, y) {
  window.dispatchEvent(new window.MouseEvent('pointermove', {clientX: x, clientY: y}));
}
afterEach(() => {
  document.querySelector('main').replaceChildren();
  setAttention(null);
  now += 7000;
  centerX = 100;
});

for (const form of ['solid', 'matrix']) {
  test(form + ' stale pointers, static avatars and working poses keep their resting SVG', () => {
    const rest = avatar(mount(form)).toSVG();
    point(450, 150);
    assert.equal(avatar(mount(form, {static: true})).toSVG(), rest);
    const work = avatar(mount(form, {state: 'working'})).toSVG();
    now += 6000;
    assert.equal(avatar(mount(form)).toSVG(), rest);
    assert.equal(avatar(mount(form, {state: 'working'})).toSVG(), work);
  });
  test(form + ' explicit attention and gaze work even when pointer tracking is disabled', () => {
    point(500, 500);
    setAttention({x: 500, y: 100});
    const right = avatar(mount(form, {followPointer: false})).p.yaw;
    const host = createBotAvatar({identity: 'pointer-test', form, followPointer: false});
    host.gaze({x: -200, y: 100});
    document.querySelector('main').append(host);
    const left = avatar(host).p.yaw;
    setAttention(null);
    const front = avatar(mount(form, {followPointer: false})).p.yaw;
    assert.ok(right < front && front < left);
  });
  test(form + ' reused chat row keeps one smooth working-to-idle transition', () => {
    point(-400, 200);
    const host = mount(form, {state: 'working'}, 'chat');
    const face = avatar(host);
    for (let i = 0; i < 60; i++) face.step(1 / 60);
    const {yaw} = face.p;
    host.remove();
    point(450, 150);
    assert.equal(mount(form, {state: 'idle'}, 'chat'), host);
    assert.equal(face.p.yaw, yaw);
    face.step(1 / 60);
    assert.ok(face.p.yaw < yaw);
  });
  test(form + ' samples final layout on the first idle animation frame', () => {
    point(300, 100);
    centerX = 800;
    const host = mount(form, {state: 'working'});
    const face = avatar(host);
    host.update({state: 'idle'});
    const {yaw} = face.p;
    centerX = 100;
    face.step(1 / 60);
    assert.ok(face.p.yaw < yaw);
  });
  test(form + ' resized avatar tracks from its new center next frame', () => {
    point(100, 100);
    const host = mount(form);
    const face = avatar(host);
    face.step(1 / 60);
    const {yaw} = face.p;
    centerX = 500;
    host.update({size: 72});
    face.step(1 / 60);
    assert.ok(face.p.yaw > yaw);
  });
  for (const source of ['workspace', 'window', 'reduced motion']) {
    test(form + ' redraws when returning from ' + source, async t => {
      const workspace = document.querySelector('main');
      const observer = observeAvatarLayout(workspace);
      t.after(() => { observer.disconnect(); delete document.hidden; reduced.matches = false; });
      function hide(hidden) {
        if (source === 'workspace') workspace.hidden = hidden;
        else if (source === 'window') {
          Object.defineProperty(document, 'hidden', {value: hidden, configurable: true});
          document.dispatchEvent(new window.Event('visibilitychange'));
        } else {
          reduced.matches = hidden;
          reduced.dispatchEvent(new window.Event('change'));
        }
      }
      point(-200, 0);
      const face = avatar(mount(form));
      hide(true);
      await Promise.resolve();
      if (source === 'workspace') intersections([{target: face.el, isIntersecting: false}]);
      point(400, 350);
      hide(false);
      await Promise.resolve();
      assert.equal(face.toSVG(), avatar(mount(form)).toSVG());
    });
  }
  for (const layout of ['resize', 'sidebar']) {
    test(form + ' uses the new center on the first frame after ' + layout, async t => {
      const sidebar = document.querySelector('nav');
      if (layout === 'sidebar') {
        const observer = observeAvatarLayout(sidebar, document.querySelector('main'));
        t.after(() => { observer.disconnect(); sidebar.hidden = false; });
      }
      point(400, 200);
      const face = avatar(mount(form));
      face.step(1 / 60);
      const before = face.p.yaw;
      centerX = 800;
      if (layout === 'resize') window.dispatchEvent(new window.Event('resize'));
      else sidebar.hidden = true;
      await Promise.resolve();
      face.step(1 / 60);
      assert.ok(face.p.yaw > before, 'turn left as soon as the pointer is left of the new center');
    });
  }
  for (const state of ['working', 'thinking']) {
    test(form + ' turns once from ' + state + ' to idle without a scale bounce', () => {
      point(400, 200);
      centerX = 800;
      const host = mount(form, {state});
      const face = avatar(host);
      for (let i = 0; i < 60; i++) face.step(1 / 60);
      // During work a layout shift put the same stationary pointer on the other side.
      centerX = 100;
      const goal = avatar(mount(form)).p;
      const {yaw, pitch, scale} = face.p;
      host.update({state: 'idle'});
      assert.deepEqual([face.p.yaw, face.p.pitch], [yaw, pitch]);
      let remaining = Math.abs(yaw - goal.yaw);
      for (let i = 0; i < 30; i++) {
        face.step(1 / 60);
        const distance = Math.abs(face.p.yaw - goal.yaw);
        assert.ok(distance > 0 && distance < remaining, 'move toward the target on each frame');
        assert.equal(face.p.scale, scale);
        remaining = distance;
      }
      assert.ok(remaining < 0.02);
    });
  }
  test(form + ' leaving static mode immediately faces the current pointer', () => {
    point(-200, 0);
    const host = mount(form, {static: true});
    point(400, 350);
    const fresh = avatar(mount(form));
    host.update({static: false});
    assert.equal(avatar(host).toSVG(), fresh.toSVG());
  });
  test(form + ' re-entering the viewport redraws before another animation step', () => {
    point(400, 350);
    const face = avatar(mount(form));
    intersections([{target: face.el, isIntersecting: false}]);
    centerX = 500;
    const fresh = avatar(mount(form));
    intersections([{target: face.el, isIntersecting: true}]);
    assert.equal(face.toSVG(), fresh.toSVG());
  });
  test(form + ' first visible SVG already faces the pointer', () => {
    point(400, 350);
    const front = avatar(mount(form, {followPointer: false}));
    const face = avatar(mount(form));
    assert.ok(face.p.yaw < front.p.yaw && face.p.pitch > front.p.pitch);
    assert.notEqual(face.toSVG(), front.toSVG());
    const {yaw, pitch} = face.p;
    face.step(1 / 60);
    assert.equal(face.p.yaw, yaw);
    assert.equal(face.p.pitch, pitch);
  });
}
