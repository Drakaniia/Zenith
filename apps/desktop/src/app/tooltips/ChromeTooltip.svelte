<script lang="ts">
  import { untrack } from 'svelte';
  import { overlay, overlaySurface, paneRectOf, raiseChrome, scheduleLayout } from '$platform/layout.svelte';
  import ZenithTooltip from '$shared/ui/ZenithTooltip.svelte';
  import { overlaps, type TooltipRect } from '$shared/ui/tooltip-position';

  let { glanceId, popupId }: { glanceId?: string; popupId?: string } = $props();
  const root = document.getElementById('app')!;
  let node = $state<HTMLElement>();
  let box = $state.raw<TooltipRect | null>(null);

  function obstacles() {
    // Re-anchor after native layout moves the chrome. Never paint under Glance or a popup.
    void overlay.panes;
    return [glanceId, popupId].flatMap((id) => id ? paneRectOf(id) ?? [] : []);
  }

  // A CSS z-index cannot paint across HWNDs. Raise only for actual overlap; register only
  // the tooltip surface, never a backdrop or a native focus request.
  const overPage = $derived(!!box && overlay.panes.some((r) => overlaps(box!, r)));
  $effect(() => {
    if (!overPage || !node) return;
    const release = untrack(raiseChrome);
    const surface = overlaySurface(node, 6);
    return () => { surface.destroy(); release(); };
  });
</script>

<!-- A position-only change isn't reported by the surface ResizeObserver. -->
<ZenithTooltip id="zenith-chrome-tooltip" {root} {obstacles} onfit={scheduleLayout} bind:node bind:box />
