// Alt+B changes row geometry once, while the contents are transparent. The surrounding
// slot keeps moving with the page throughout both fades.
export const isLayoutAnimating = () =>
  typeof document !== 'undefined' && !!document.querySelector('[data-layout-root].animating');
export const rowFlipMs = () => (isLayoutAnimating() ? 0 : 160);

const FADE_OUT_MS = 65;
const FADE_IN_MS = 135;

export function sidebarMotion<T>(node: HTMLElement, initial: T, commit: (value: T) => void) {
  let shown = initial;
  let target = initial;
  let running: Animation | undefined;

  function cancel() {
    if (!running) return;
    running.onfinish = null;
    running.cancel();
    running = undefined;
  }

  function fadeIn(from: number, delay: number) {
    running = node.animate([{ opacity: from }, { opacity: 1 }], {
      duration: FADE_IN_MS * (1 - from), delay, fill: 'backwards', easing: 'ease-out',
    });
    running.onfinish = () => { running = undefined; };
  }

  return {
    update(next: T) {
      if (target === next) return;
      target = next;
      const opacity = running ? Number(getComputedStyle(node).opacity) : 1;
      cancel();
      if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) {
        shown = next;
        commit(next);
        return;
      }
      // Reversing before the midpoint needs no DOM change and no second fade-out.
      if (next === shown) return fadeIn(opacity, 0);
      running = node.animate([{ opacity }, { opacity: 0 }], {
        duration: FADE_OUT_MS * opacity, fill: 'forwards', easing: 'ease-in',
      });
      running.onfinish = () => {
        cancel();
        shown = next;
        commit(next);
        // Keep the new positions hidden through the fastest part of the width change.
        fadeIn(0, 55);
      };
    },
    destroy: cancel,
  };
}
