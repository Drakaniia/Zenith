// Keeps native page bounds and chrome cutouts in sync with the visible DOM panes.
import type { LayoutSpec, OverlayRect, PaneSpec } from "./webview-api";
import { webviewApi } from "./webview-api";
import { intersectRects, sameRects, type Rect } from "./rects";

export type { Rect };

interface Registry {
  isLive(id: string): boolean;
  /** False while the backend is still creating the tab's webview. */
  isReady(id: string): boolean;
}

let registry: Registry = { isLive: () => false, isReady: () => true };
export function setLayoutRegistry(r: Registry) { registry = r; }

const panes = new Map<HTMLElement, string>();
const surfaces = new Map<HTMLElement, number>();
let glanceEl: { el: HTMLElement; id: string } | null = null;
let extPopupEl: { el: HTMLElement; id: string } | null = null;
let devtoolsEl: { el: HTMLElement; id: string } | null = null;
let pending = false;
let lastSent = "";
let pendingFocus: string | null | undefined = undefined;
let inflight: Promise<void> = Promise.resolve();
let applying = false;
let dirty = false;

class OverlayState {
  /** Includes floating elements playing their exit transition. */
  holds = $state(0);
  forced = $state(false);
  /** True only while chrome_hwnd is raised above page webviews. */
  raised = $state(false);
  /** Page rectangles (CSS px) last applied to the native host. */
  panes = $state<Rect[]>([]);
}
export const overlay = new OverlayState();

// ResizeObserver runs after layout, before paint; don't defer it another frame.
const observer = new ResizeObserver(() => {
  // followLayout already samples every frame. A second read after layout duplicates work
  // and can send an intermediate page size before the endpoint has been measured.
  if (!following) applyLatestLayout();
});

/** One active pass and one request for fresh geometry, never a backlog of missed frames. */
function applyLatestLayout() {
  dirty = true;
  if (applying) return;
  applying = true;
  inflight = (async () => {
    try {
      do {
        dirty = false;
        await flush();
      } while (dirty);
    } finally {
      applying = false;
    }
  })();
}

export function scheduleLayout() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    if (!following) applyLatestLayout();
  });
}

/** Only animations owned by shell layout, never unrelated hover or fade motion. */
function layoutTransitions(): Animation[] {
  if (typeof document.getAnimations !== "function" || typeof CSSTransition === "undefined") return [];
  return document.getAnimations().filter((a): a is Animation => {
    if (!(a instanceof CSSTransition) || a.currentTime === null || a.playState === "finished" || a.playState === "idle") return false;
    const target = (a.effect as KeyframeEffect | null)?.target;
    if (!(target instanceof HTMLElement)) return false;
    return (target.hasAttribute("data-layout-stage") && ["left", "right", "top", "bottom"].includes(a.transitionProperty))
      || (target.hasAttribute("data-layout-panel") && a.transitionProperty === "width");
  });
}

let followUntil = 0;
let following = false;
const followed: (() => void)[] = [];
const motionSize = new Map<HTMLElement, { w: number; h: number }>();
let remeasure = false;

function retainSize(el: HTMLElement, w: number, h: number) {
  const held = motionSize.get(el);
  motionSize.set(el, { w: Math.max(held?.w ?? 0, w), h: Math.max(held?.h ?? 0, h) });
}

/** Sample only layout-owned endpoints, then restore them in the same task. Retargeting must
 *  not shrink the content allocation: the container clips it until all motion has settled. */
function measureMotion() {
  if (!panes.size && !devtoolsEl) return;
  const anims = layoutTransitions();
  if (!anims.length) {
    // The first animation frame can precede CSS assigning a timeline to the edge.
    // Sample again once it starts, before growing the live renderer frame by frame.
    remeasure = true;
    return;
  }
  const els = [...panes.keys()].filter((el) => el.isConnected);
  if (devtoolsEl?.el.isConnected) els.push(devtoolsEl.el);
  const saved = anims.map((a) => a.currentTime);
  try {
    for (const a of anims) {
      const end = Number(a.effect?.getComputedTiming().endTime ?? 0);
      a.currentTime = Math.max(0, end - 0.5);
    }
    for (const el of els) {
      const r = el.getBoundingClientRect();
      retainSize(el, r.width, r.height);
    }
  } finally {
    anims.forEach((a, i) => (a.currentTime = saved[i]));
  }
}

/** Follow position changes as well as resizes. Resolves after gated CSS transitions settle,
 *  which can take longer than their nominal duration when the native host is busy. */
export function followLayout(ms: number): Promise<void> {
  const done = new Promise<void>((resolve) => followed.push(resolve));
  // Called before Svelte changes the DOM, so the original allocation is retained too.
  for (const el of panes.keys()) {
    if (!el.isConnected) continue;
    const r = el.getBoundingClientRect();
    retainSize(el, r.width, r.height);
  }
  if (devtoolsEl?.el.isConnected) {
    const r = devtoolsEl.el.getBoundingClientRect();
    retainSize(devtoolsEl.el, r.width, r.height);
  }
  remeasure = true;
  followUntil = Math.max(followUntil, performance.now() + ms);
  if (following) return done;
  following = true;
  const step = () => {
    if (performance.now() >= followUntil && !layoutTransitions().length) {
      motionSize.clear();
      following = false;
      applyLatestLayout();
      for (const resolve of followed.splice(0)) resolve();
      return;
    }
    if (remeasure) {
      remeasure = false;
      measureMotion();
    }
    applyLatestLayout();
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return done;
}

/** A hidden window gets no frames, so don't wait indefinitely. */
export function layoutApplied(): Promise<void> {
  scheduleLayout();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 150);
    requestAnimationFrame(() => void inflight.then(resolve, resolve).finally(() => clearTimeout(timer)));
  });
}

export function focusAfterLayout(id: string | null) {
  pendingFocus = id;
  scheduleLayout();
}

/** Round edges rather than sizes so fixed right/bottom edges don't wobble. */
function rectOf(el: HTMLElement, id: string): PaneSpec | null {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return null;
  const right = Math.round(r.right);
  const bottom = Math.round(r.bottom);
  const x = Math.min(Math.round(r.left), right - 2);
  const y = Math.min(Math.round(r.top), bottom - 2);
  return { id, x, y, w: right - x, h: bottom - y };
}

function readLayout() {
  const list: PaneSpec[] = [];
  const cutouts: Rect[] = [];
  for (const [el, id] of panes) {
    if (!el.isConnected || !registry.isLive(id)) continue;
    const r = rectOf(el, id);
    if (!r) continue;
    const m = motionSize.get(el);
    if (m && (m.w > r.w || m.h > r.h)) {
      r.cw = Math.ceil(Math.max(m.w, r.w));
      r.ch = Math.ceil(Math.max(m.h, r.h));
    }
    list.push(r);
    cutouts.push({ x: r.x, y: r.y, w: r.w, h: r.h });
  }
  const glance = glanceEl && glanceEl.el.isConnected && registry.isLive(glanceEl.id)
    ? rectOf(glanceEl.el, glanceEl.id) : null;
  const extPopup = extPopupEl && extPopupEl.el.isConnected && registry.isLive(extPopupEl.id)
    ? rectOf(extPopupEl.el, extPopupEl.id) : null;
  const devtools = devtoolsEl && devtoolsEl.el.isConnected && registry.isLive(devtoolsEl.id)
    ? rectOf(devtoolsEl.el, devtoolsEl.id) : null;
  if (devtools && devtoolsEl) {
    const m = motionSize.get(devtoolsEl.el);
    if (m && (m.w > devtools.w || m.h > devtools.h)) {
      devtools.cw = Math.ceil(Math.max(m.w, devtools.w));
      devtools.ch = Math.ceil(Math.max(m.h, devtools.h));
    }
    cutouts.push({ x: devtools.x, y: devtools.y, w: devtools.w, h: devtools.h });
  }
  const hasOverlay = overlay.holds > 0 || overlay.forced || !!glance || !!extPopup;
  let overlayRects: OverlayRect[] | undefined;
  if (hasOverlay && surfaces.size > 0) {
    overlayRects = [];
    for (const [el, radius] of surfaces) {
      if (!el.isConnected) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const right = Math.round(r.right);
      const bottom = Math.round(r.bottom);
      const x = Math.round(r.left);
      const y = Math.round(r.top);
      overlayRects.push({ x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y), r: radius });
    }
  }
  const spec: LayoutSpec = {
    panes: list,
    glance,
    ...(extPopup ? { extPopup } : {}),
    ...(devtools ? { devtools } : {}),
    overlay: hasOverlay,
    ...(overlayRects?.length ? { overlayRects } : {}),
    viewportW: window.innerWidth,
    viewportH: window.innerHeight,
  };
  return { spec, cutouts, key: JSON.stringify(spec) };
}

async function flush() {
  let layout = readLayout();
  const root = document.documentElement;
  while (layout.key !== lastSent) {
    // Restore tint before moving away from a cutout. Only raised chrome needs a paint fence;
    // waiting below pages would put every native update another frame behind the sidebar.
    const keep = intersectRects(overlay.panes, layout.cutouts);
    const exposes = !sameRects(keep, overlay.panes);
    if (exposes) overlay.panes = keep;
    let paint = exposes && (layout.spec.overlay || root.hasAttribute("data-raised")) && !document.hidden;
    if (layout.spec.overlay && !root.hasAttribute("data-raised")) {
      root.setAttribute("data-raised", "");
      overlay.raised = true;
      paint = !document.hidden;
    }
    if (paint) {
      const fenced = layout;
      await nextPaint();
      // Layout can change during the fence (resize, reversal, closing a pane or an overlay).
      // If fresh geometry stays within the cutout just painted, submit fresh directly; if the
      // pane keeps shrinking across frames while chrome is raised (e.g. opening Ctrl+B while a
      // toast is visible), commit the fenced frame whose tint has now painted so continuous
      // motion streams every frame instead of starving until settle.
      const fresh = readLayout();
      const freshKeep = intersectRects(overlay.panes, fresh.cutouts);
      const freshExposes =
        !sameRects(freshKeep, overlay.panes) &&
        (fresh.spec.overlay || root.hasAttribute("data-raised")) &&
        !document.hidden;
      if (!freshExposes) {
        layout = fresh;
        continue;
      }
      try {
        await withTimeout(webviewApi.setLayout(fenced.spec), SET_LAYOUT_TIMEOUT_MS, "set_layout");
        lastSent = fenced.key;
      } catch (e) {
        console.warn("set_layout failed", e);
        break;
      }
      if (!fenced.spec.overlay) {
        root.removeAttribute("data-raised");
        overlay.raised = false;
      }
      layout = fresh;
      continue;
    }
    try {
      await withTimeout(webviewApi.setLayout(layout.spec), SET_LAYOUT_TIMEOUT_MS, "set_layout");
      lastSent = layout.key;
    } catch (e) {
      console.warn("set_layout failed", e);
      break;
    }
    if (!sameRects(layout.cutouts, overlay.panes)) overlay.panes = layout.cutouts;
    if (!layout.spec.overlay) {
      root.removeAttribute("data-raised");
      overlay.raised = false;
    }
    break;
  }
  const waiting = pendingFocus != null && registry.isLive(pendingFocus) && !registry.isReady(pendingFocus);
  if (pendingFocus !== undefined && !waiting) {
    const target = pendingFocus;
    pendingFocus = undefined;
    if (target === null || registry.isLive(target)) {
      try { await webviewApi.focusView(target); } catch { /* Ignore stale focus targets. */ }
    }
  }
}

/** A stalled backend call or a missing frame (a starved or occluded window) must not wedge the
 *  layout loop: `applying` would stay set for good, the held layout clocks would never resume,
 *  and the shell would stay frozen until the app restarts. */
const SET_LAYOUT_TIMEOUT_MS = 5000;
const PAINT_TIMEOUT_MS = 250;

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    work.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

function nextPaint() {
  return new Promise<void>((resolve) => {
    const fallback = setTimeout(resolve, PAINT_TIMEOUT_MS);
    requestAnimationFrame(() => setTimeout(() => { clearTimeout(fallback); resolve(); }, 0));
  });
}

export function paneRectOf(id: string): Rect | null {
  const els = [...panes].filter(([, t]) => t === id).map(([el]) => el);
  if (glanceEl?.id === id) els.push(glanceEl.el);
  if (extPopupEl?.id === id) els.push(extPopupEl.el);
  for (const el of els) {
    if (!el.isConnected) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 1 && r.height > 1) return { x: r.left, y: r.top, w: r.width, h: r.height };
  }
  return null;
}

/** `use:pane={tabId}` on the element a web page should cover. */
export function pane(node: HTMLElement, id: string) {
  panes.set(node, id);
  observer.observe(node);
  scheduleLayout();
  return {
    update(next: string) { panes.set(node, next); scheduleLayout(); },
    destroy() {
      panes.delete(node);
      motionSize.delete(node);
      observer.unobserve(node);
      scheduleLayout();
    },
  };
}

/** `use:glancePane={tabId}` on the Glance card body. */
export function glancePane(node: HTMLElement, id: string) {
  glanceEl = { el: node, id };
  observer.observe(node);
  scheduleLayout();
  return {
    update(next: string) { glanceEl = { el: node, id: next }; scheduleLayout(); },
    destroy() {
      if (glanceEl?.el === node) glanceEl = null;
      observer.unobserve(node);
      scheduleLayout();
    },
  };
}

/** `use:extPopupPane={tabId}` on the dedicated extension popup body. */
export function extPopupPane(node: HTMLElement, id: string) {
  extPopupEl = { el: node, id };
  observer.observe(node);
  scheduleLayout();
  return {
    update(next: string) { extPopupEl = { el: node, id: next }; scheduleLayout(); },
    destroy() {
      if (extPopupEl?.el === node) extPopupEl = null;
      observer.unobserve(node);
      scheduleLayout();
    },
  };
}

/** `use:devtoolsPane={tabId}` on the docked DevTools body. */
export function devtoolsPane(node: HTMLElement, id: string) {
  devtoolsEl = { el: node, id };
  observer.observe(node);
  scheduleLayout();
  return {
    update(next: string) { devtoolsEl = { el: node, id: next }; scheduleLayout(); },
    destroy() {
      if (devtoolsEl?.el === node) devtoolsEl = null;
      motionSize.delete(node);
      observer.unobserve(node);
      scheduleLayout();
    },
  };
}

export function overlayLease(node: HTMLElement) { return overlayHold(node); }

/** Raise before floating UI mounts, then release after its exit transition. */
export function raiseChrome(): () => void {
  let held = true;
  overlay.holds++;
  scheduleLayout();
  return () => {
    if (!held) return;
    held = false;
    overlay.holds = Math.max(0, overlay.holds - 1);
    scheduleLayout();
  };
}

export function overlayHold(_node: HTMLElement) {
  overlay.holds++;
  scheduleLayout();
  return {
    destroy() { overlay.holds = Math.max(0, overlay.holds - 1); scheduleLayout(); },
  };
}

/** Marks a visible floating panel so native chrome regions stay cut out around it. */
export function overlaySurface(node: HTMLElement, radius = 10) {
  surfaces.set(node, radius);
  observer.observe(node);
  scheduleLayout();
  return {
    update(next = 10) { surfaces.set(node, next); scheduleLayout(); },
    destroy() {
      surfaces.delete(node);
      observer.unobserve(node);
      scheduleLayout();
    },
  };
}

window.addEventListener("resize", () => scheduleLayout());
