import { tooltipTarget, watchLabel } from './tooltip-label.ts';

export interface Tooltip {
  anchor: HTMLElement;
  label: string;
}

/** One delegated listener per surface. Its owner decides which triggers and visible tip are its own. */
export function listenTooltips(
  root: HTMLElement,
  show: (tip: Tooltip | null) => void,
  isPlaced: () => boolean,
  findTarget: (el: Element) => HTMLElement | null = tooltipTarget,
) {
  const abort = new AbortController();
  const options = { capture: true, signal: abort.signal };
  let anchor: HTMLElement | null = null;
  let focus: HTMLElement | null = null;
  let hover: HTMLElement | null = null;
  let release: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let ready = false;
  let dismissed = false;
  let label = '';

  const size = new ResizeObserver(() => {
    if (anchor && (!root.contains(anchor) || !anchor.getClientRects().length)) clear();
  });

  function render() {
    show(anchor?.isConnected && label && ready && !dismissed ? { anchor, label } : null);
  }

  function select(next: HTMLElement | null, immediate = false) {
    if (next !== anchor) {
      clearTimeout(timer);
      size.disconnect();
      release?.();
      release = undefined;
      anchor = next;
      ready = false;
      dismissed = false;
      label = '';
      if (next) {
        size.observe(next);
        release = watchLabel(next, (value) => { label = value; render(); });
        timer = setTimeout(() => { ready = true; render(); }, 450);
      } else render();
    }
    if (immediate && next && !ready) {
      clearTimeout(timer);
      ready = true;
      render();
    }
  }

  function dismiss() {
    dismissed = true;
    clearTimeout(timer);
    render();
  }
  function clear() {
    hover = focus = null;
    select(null);
  }
  function target(node: EventTarget | null) {
    if (!(node instanceof Element) || !root.contains(node)) return null;
    const trigger = findTarget(node);
    return trigger && root.contains(trigger) ? trigger : null;
  }

  root.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch' || e.buttons) return;
    hover = target(e.target);
    select(hover ?? focus);
  }, options);
  root.addEventListener('pointerout', (e) => {
    if (e.pointerType === 'touch') return;
    const next = target(e.relatedTarget);
    if (next === hover) return; // Crossing a glyph/path inside the same control.
    hover = null;
    select(focus);
  }, options);
  root.addEventListener('focusin', (e) => {
    focus = e.target instanceof Element && e.target.matches(':focus-visible') ? target(e.target) : null;
    select(focus ?? hover, !!focus);
  }, options);
  root.addEventListener('focusout', () => { focus = null; select(hover); }, options);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // Only a visible tooltip owns this Escape. Otherwise keep the shell's normal dismissal.
      if (anchor && label && ready && !dismissed && !e.defaultPrevented && isPlaced()) {
        e.preventDefault();
        e.stopPropagation();
      }
      dismiss();
    } else if (e.key !== 'Tab') dismiss();
  }, options);
  for (const event of ['pointerdown', 'pointercancel', 'dragstart', 'contextmenu', 'scroll']) {
    root.addEventListener(event, dismiss, options);
  }
  window.addEventListener('blur', clear, { signal: abort.signal });
  document.addEventListener('visibilitychange', clear, { signal: abort.signal });
  return () => { abort.abort(); clear(); };
}
