<script lang="ts">
  import { onMount } from 'svelte';
  import { listenTooltips, type Tooltip } from './tooltip-events';
  import { placeTooltip, type TooltipRect } from './tooltip-position';

  let {
    id, root, findTarget, obstacles, onfit,
    node = $bindable<HTMLElement>(), box = $bindable<TooltipRect | null>(null),
  }: {
    id: string;
    root: HTMLElement;
    findTarget?: (el: Element) => HTMLElement | null;
    obstacles?: () => readonly TooltipRect[];
    onfit?: () => void;
    node?: HTMLElement;
    box?: TooltipRect | null;
  } = $props();
  let tip = $state.raw<Tooltip | null>(null);
  onMount(() => listenTooltips(root, (next) => { tip = next; }, () => !!node?.hasAttribute('data-placed'), findTarget));

  $effect(() => {
    const anchor = tip?.anchor;
    const el = node;
    void tip?.label;
    if (!anchor || !el) { box = null; return; }
    function fit() {
      if (!anchor || !el) return;
      const { x, y, width, height } = anchor.getBoundingClientRect();
      box = placeTooltip({ x, y, w: width, h: height }, { w: el.offsetWidth, h: el.offsetHeight },
        { w: window.innerWidth, h: window.innerHeight }, obstacles?.());
      onfit?.();
    }
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    ro.observe(anchor);
    window.addEventListener('resize', fit);
    document.addEventListener('transitionend', fit, true);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', fit);
      document.removeEventListener('transitionend', fit, true);
    };
  });

  $effect(() => {
    const anchor = tip?.anchor;
    if (!box || !anchor || anchor.getAttribute('aria-label') === tip?.label) return;
    const ids = () => (anchor.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    if (ids().includes(id)) return;
    anchor.setAttribute('aria-describedby', [...ids(), id].join(' '));
    return () => {
      const rest = ids().filter((v) => v !== id).join(' ');
      if (rest) anchor.setAttribute('aria-describedby', rest);
      else anchor.removeAttribute('aria-describedby');
    };
  });
</script>

{#if tip}
  <div {id} role="tooltip" bind:this={node} data-placed={box ? '' : undefined}
    style:left="{box?.x ?? 0}px" style:top="{box?.y ?? 0}px">{tip.label}</div>
{/if}

<style>
  [role='tooltip'] {
    position: fixed;
    z-index: 1000;
    visibility: hidden;
    pointer-events: none;
    box-sizing: border-box;
    width: max-content;
    max-width: min(24rem, calc(100vw - 12px));
    max-height: min(10rem, calc(100vh - 12px));
    overflow: hidden;
    white-space: pre-line;
    overflow-wrap: anywhere;
    padding: 5px 9px;
    color: var(--text, CanvasText);
    background: var(--surface-solid, var(--bar, Canvas));
    border: 1px solid color-mix(in srgb, var(--accent) 20%, var(--line-strong, var(--line)));
    border-radius: 6px;
    box-shadow: var(--zen-big-shadow, 0 3px 8px rgb(0 0 0 / 24%));
    font: 500 12px/1.4 var(--font, system-ui, sans-serif);
  }
  [data-placed] { visibility: visible; }
</style>
