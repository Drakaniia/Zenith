<script lang="ts">
  import Icon from '$shared/ui/Icon.svelte';
  import { runAction } from '$platform/actions';
  import { withHint } from '$features/shortcuts/hints';

  let { collapsed }: { collapsed: boolean } = $props();
</script>

<div class="tab-actions" class:collapsed>
  <button class="new-tab" class:collapsed title={withHint('New Tab', 'newTab')} onclick={() => void runAction('newTab')}>
    <span class="new-tab-bg"></span>
    <span class="new-tab-icon" data-sidebar-icon="new-tab"><Icon name="plus" size={16} /></span>
    {#if !collapsed}<span class="new-tab-label">New Tab</span>{/if}
  </button>
  <button class="icon-btn" aria-label="Search tabs" title={withHint('Search tabs', 'showAllTabs')} onclick={() => void runAction('showAllTabs')}>
    <Icon name="search" size={15} />
  </button>
</div>

<style>
  .tab-actions {
    display: flex;
    align-items: center;
    flex: none;
    gap: 2px;
  }
  .tab-actions.collapsed {
    flex-direction: column;
  }
  /* ---- New Tab button (looks like a tab) ---- */
  .new-tab {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    height: calc(var(--tab-h) + var(--tab-mb) * 2);
    padding: var(--tab-mb);
    font-size: var(--tab-font);
    text-align: left;
    color: color-mix(in srgb, currentColor 70%, transparent);
    transition: scale 0.1s ease;
  }
  .new-tab:active {
    scale: 0.985;
  }
  .new-tab-bg {
    position: absolute;
    inset: var(--tab-mb);
    border-radius: var(--r-tab);
    corner-shape: var(--sq);
    transition: background-color 0.1s;
  }
  .new-tab:hover .new-tab-bg {
    background: var(--hover);
  }
  .new-tab-icon {
    position: relative;
    display: grid;
    margin-inline: calc(var(--tab-pad) + 3px) 10px;
  }
  /* Fills the row so it fades at the edge (Sidebar.svelte) rather than wrapping when narrow. */
  .new-tab-label {
    flex: 1;
    min-width: 0;
    position: relative;
  }
  .new-tab.collapsed {
    flex: none;
    width: calc(var(--collapsed-tab-w) + var(--tab-mb) * 2);
    margin-inline: auto;
    justify-content: center;
  }
  .new-tab.collapsed .new-tab-icon {
    margin: 0;
  }
</style>
