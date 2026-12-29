/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Zen's sidebar uses native swipe events where available. Windows precision
// touchpads also emit pixel wheel events. Consume only one stream per gesture.
(() => {
  const ws = window.ZenithWorkspaces;
  const { sidebar, strip, header, editorHost, panel, editor, showLibrary } = window.ZenithSidebar;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const canStart = () => panel.state === "closed" && editorHost.hidden;
  const moving = [header, strip];
  let oldId = ws.active.id;
  let offset = 0;
  let slides = [];
  let native = false;
  let committed = false;
  let last = 0;
  let timer;
  const width = () => Math.max(1, sidebar.clientWidth);
  const rtl = () => document.dir === "rtl" ? -1 : 1;
  function stopSlides() {
    for (const animation of slides) animation.cancel();
    slides.length = 0;
  }
  function slide(from) {
    if (reduced.matches) return;
    slides = moving.map(node => node.animate(
      [{ transform: "translateX(" + from + "px)" }, { transform: "translateX(0px)" }],
      { duration: 250, easing: "cubic-bezier(.2,.8,.2,1)" }
    ));
  }
  function reset(animate = false) {
    clearTimeout(timer);
    for (const node of moving) node.style.removeProperty("transform");
    if (animate && offset) slide(-offset);
    offset = 0;
    native = false;
  }
  function drag(delta) {
    const limit = width();
    offset = Math.min(limit, Math.max(-limit, offset + delta));
    if (reduced.matches) return;
    // A previous slide would override the inline transform during a quick reversal.
    stopSlides();
    for (const node of moving) node.style.transform = "translateX(" + -offset + "px)";
  }
  function finish(sign, edges) {
    const step = sign * rtl();
    const index = ws.spaces.findIndex(space => space.id === ws.active.id);
    committed = true;
    last = performance.now();
    if (edges && !ws.spaces[index + step]) {
      reset(true);
      if (step > 0) editor();
      else showLibrary();
    } else ws.step(step);
  }
  window.addEventListener("ZenithWorkspaceChange", event => {
    const delta = ws.spaces.indexOf(ws.active) - ws.spaces.findIndex(s => s.id === oldId);
    oldId = ws.active.id;
    reset();
    if (event.detail.changed && !event.detail.protectedView) {
      stopSlides();
      slide(Math.sign(delta) * rtl() * width());
    }
  });
  function consume(event) {
    event.preventDefault();
    event.stopPropagation();
  }
  sidebar.addEventListener("MozSwipeGestureMayStart", event => {
    const horizontal = event.DIRECTION_LEFT | event.DIRECTION_RIGHT;
    if (!canStart() || !(event.direction & horizontal)) return;
    event.allowedDirections |= horizontal;
    consume(event);
  }, true);
  sidebar.addEventListener("MozSwipeGestureStart", event => {
    if (!canStart()) return;
    consume(event);
    reset();
    native = true;
    committed = false;
  }, true);
  sidebar.addEventListener("MozSwipeGestureUpdate", event => {
    if (!native) return;
    consume(event);
    drag(-event.delta * 100);
  }, true);
  sidebar.addEventListener("MozSwipeGesture", event => {
    if (!canStart() || !(event.direction & (event.DIRECTION_LEFT | event.DIRECTION_RIGHT))) return;
    consume(event);
    if (!committed || performance.now() - last > 250) {
      finish(event.direction === event.DIRECTION_LEFT ? -1 : 1, true);
    }
  }, true);
  sidebar.addEventListener("MozSwipeGestureEnd", () => reset(true), true);
  sidebar.addEventListener("wheel", event => {
    if (!canStart() || native || event.altKey || event.metaKey || event.shiftKey) return;
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    if (!horizontal && !event.ctrlKey) return;
    const delta = horizontal ? event.deltaX : event.deltaY;
    if (!delta) return;
    consume(event);
    const now = performance.now();
    if (now - last > 200) { reset(); committed = false; }
    last = now;
    if (committed) return;
    if (event.deltaMode !== 0 || !horizontal) {
      finish(Math.sign(delta), false);
      return;
    }
    drag(delta);
    clearTimeout(timer);
    if (Math.abs(offset) >= Math.max(35, width() / 4)) finish(Math.sign(offset), true);
    else timer = setTimeout(() => reset(true), 160);
  }, { capture: true, passive: false });
})();
