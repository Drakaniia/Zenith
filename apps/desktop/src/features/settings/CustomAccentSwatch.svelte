<script module lang="ts">
  // Like the private space itself, these colours live only for this window's lifetime.
  let privateRecents = $state<string[]>([]);
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { SPACE_COLORS } from '$features/browser/model';
  import type { Space } from '$features/browser/types';
  import { incognito } from '$features/window/window.svelte';
  import { overlayLease, overlaySurface, scheduleLayout } from '$platform/layout.svelte';

  import AccentEditor from './AccentEditor.svelte';
  import { recentAccentColors } from './accent-color';
  import { accentPreview } from './accent-preview.svelte';
  import { settings } from './settings.svelte';

  let { space, onapply }: { space: Space; onapply: (color: string) => void } = $props();
  const id = $props.id();
  // The parent keys this control by space. Clear that original draft even during a switch.
  const spaceId = untrack(() => space.id);
  let trigger: HTMLButtonElement;
  let panel: HTMLDialogElement;
  let open = $state(false);
  const custom = $derived(!SPACE_COLORS.includes(space.color.toLowerCase()));
  const recents = $derived(incognito ? privateRecents : recentAccentColors(settings.value.recentAccentColors));

  function apply(color: string) {
    onapply(color);
    if (incognito) privateRecents = recentAccentColors(privateRecents, color);
    else settings.update({ recentAccentColors: recentAccentColors(recents, color) });
    panel.hidePopover();
  }

  function toggle(e: ToggleEvent) {
    open = e.newState === 'open';
    if (!open) accentPreview.clear(spaceId);
  }

  // The native popover escapes the Settings scroller and handles outside clicks / Escape.
  // Keep its trailing edge aligned with the swatch, flipping above when there is more room.
  $effect(() => {
    if (!open) return;
    const place = () => {
      const r = trigger.getBoundingClientRect();
      const w = panel.offsetWidth, h = panel.offsetHeight, gap = 8;
      const below = innerHeight - r.bottom - gap;
      const y = below < h && r.top > below ? r.top - h - gap : r.bottom + gap;
      panel.style.left = `${Math.max(gap, Math.min(r.right - w, innerWidth - w - gap))}px`;
      panel.style.top = `${Math.max(gap, Math.min(y, innerHeight - h - gap))}px`;
      scheduleLayout();
    };
    place();
    panel.querySelector<HTMLElement>('[data-plane]')?.focus({ preventScroll: true });
    const size = new ResizeObserver(place);
    size.observe(panel);
    const visible = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && panel.matches(':popover-open')) panel.hidePopover();
    });
    visible.observe(trigger);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      size.disconnect();
      visible.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  });

  onDestroy(() => { if (open) accentPreview.clear(spaceId); });
</script>

<button type="button" class="custom" class:selected={custom} style:--custom={space.color}
  bind:this={trigger} popovertarget={id} aria-haspopup="dialog" aria-expanded={open}
  aria-label={custom ? `Custom accent colour, ${space.color}` : 'Custom accent colour'} title="Custom accent colour">
  <span class="disc" aria-hidden="true"></span>
  Custom
</button>
<dialog bind:this={panel} {id} popover="auto" aria-label="Custom accent colour" ontoggle={toggle}
  onkeydown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); panel.hidePopover(); } }}>
  {#if open}
    <div use:overlayLease use:overlaySurface={12}>
      <AccentEditor initial={space.color} {recents} spaceName={space.name}
        onpreview={(c) => accentPreview.set(spaceId, c)} onapply={apply} oncancel={() => panel.hidePopover()} />
    </div>
  {/if}
</dialog>

<style>
  .custom {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px 4px 5px;
    border: 1px solid var(--line-strong);
    border-radius: 20px;
    color: var(--text-2);
    font-size: 12px;
  }
  .custom:hover, .custom[aria-expanded='true'] { background: var(--hover); color: var(--text); }
  .disc {
    width: 17px;
    height: 17px;
    border-radius: 50%;
    background: conic-gradient(#e8607a, #e0a83a, #4fb86a, #2bb5a8, #5b8def, #8b7cf6, #d36ad6, #e8607a);
    box-shadow: inset 0 0 0 1px rgb(0 0 0 / .15);
  }
  .selected .disc { background: var(--custom); }
  .selected { border-color: var(--custom); color: var(--text); }
  dialog {
    position: fixed;
    inset: auto;
    width: min(296px, calc(100vw - 16px));
    max-height: calc(100dvh - 16px);
    overflow-y: auto;
    overscroll-behavior: contain;
    margin: 0;
    padding: 0;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-lg);
    background: var(--panel-bg);
    color: var(--text);
    box-shadow: var(--shadow-lg);
  }
</style>
