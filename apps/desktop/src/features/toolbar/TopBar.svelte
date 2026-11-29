<script lang="ts">
  import { tick } from 'svelte';
  import Icon from '$shared/ui/Icon.svelte';
  import UrlPill from './UrlPill.svelte';
  import ExtensionButtons from '$features/extensions/ExtensionButtons.svelte';
  import WindowControls from '$shared/ui/WindowControls.svelte';
  import { browser } from '$features/browser/browser.svelte';
  import { settings } from '$features/settings/settings.svelte';
  import { ui } from '$shared/ui/ui.svelte';
  import { type MenuItem } from '$shared/ui/menu';
  import { tabsApi } from '$features/browser/api';
  import { appMenu } from './menus';
  import { openInternal } from '$features/browser/target';
  import { runAction } from '$platform/actions';
  import { shortcutHint, withHint } from '$features/shortcuts/hints';
  import { appInfo, incognito } from '$features/window/window.svelte';

  // Zen's #nav-bar for the multiple-toolbars and collapsed layouts (38px): navigation buttons,
  // a centred address bar, page and app menus, and the window controls at the end.
  // `controls: false` when a tab strip above it holds the window controls.
  let { floating = false, controls = true }: { floating?: boolean; controls?: boolean } = $props();

  const tab = $derived(browser.activeTab);
  const live = $derived(tab?.live ? tab : undefined);
  const collapsed = $derived(settings.layoutMode === 'collapsed');

  // ---------------------------------------------------------------- overflow
  // On a narrow window the address bar shrinks first; then these buttons move, in this order,
  // into a » menu, and finally the Incognito/Test badges shrink to an icon. The app menu and the
  // window controls always stay on the bar.
  type Spill = 'extensions' | 'split' | 'reload' | 'forward' | 'back';
  const SPILL_ORDER: Spill[] = ['extensions', 'split', 'reload', 'forward', 'back'];
  const SPILL_MAX = SPILL_ORDER.length + 1;
  let bar: HTMLDivElement | undefined = $state();
  let spilled = $state(0);
  const hidden = $derived(new Set(SPILL_ORDER.slice(0, spilled)));
  const tightBadges = $derived(spilled > SPILL_ORDER.length);

  let fitting = false;
  let fitRaf = 0;
  let lastBarW = 0;
  async function fit() {
    if (!bar || fitting) return;
    if (document.querySelector('[data-layout-root].animating')) {
      scheduleFit();
      return;
    }
    fitting = true;
    try {
      const w = bar.clientWidth;
      if (w >= lastBarW) spilled = 0;
      lastBarW = w;
      await tick();
      while (bar && bar.scrollWidth > bar.clientWidth + 1 && spilled < SPILL_MAX) {
        spilled++;
        await tick();
      }
      while (bar && spilled > 0) {
        const prev = spilled;
        spilled--;
        await tick();
        if (bar.scrollWidth > bar.clientWidth + 1) {
          spilled = prev;
          break;
        }
      }
    } finally {
      fitting = false;
    }
  }

  function scheduleFit() {
    if (fitRaf) return;
    fitRaf = requestAnimationFrame(() => {
      fitRaf = 0;
      void fit();
    });
  }

  $effect(() => {
    if (!bar) return;
    const ro = new ResizeObserver(scheduleFit);
    ro.observe(bar);
    return () => {
      cancelAnimationFrame(fitRaf);
      fitRaf = 0;
      ro.disconnect();
    };
  });
  // Content that changes the bar's width needs a new fit too.
  $effect(() => {
    void collapsed;
    void incognito;
    void appInfo.info?.testProfile;
    lastBarW = 0;
    scheduleFit();
  });

  function overflowItems(): MenuItem[] {
    const items: MenuItem[] = [];
    if (hidden.has('back'))
      items.push({ label: 'Back', icon: 'back', hint: shortcutHint('back'), disabled: !live?.canGoBack, run: () => live && tabsApi.tabCommand(live.id, 'back') });
    if (hidden.has('forward'))
      items.push({ label: 'Forward', icon: 'forward', hint: shortcutHint('forward'), disabled: !live?.canGoForward, run: () => live && tabsApi.tabCommand(live.id, 'forward') });
    if (hidden.has('reload')) {
      if (live?.loading) items.push({ label: 'Stop', icon: 'stop', run: () => live && tabsApi.tabCommand(live.id, 'stop') });
      else
        items.push({
          label: 'Reload',
          icon: 'reload',
          hint: shortcutHint('reload'),
          disabled: !live && !tab?.crashed,
          run: () => tab && (tab.crashed ? browser.reviveCrashed(tab.id) : tabsApi.tabCommand(tab.id, 'reload')),
        });
    }
    if (hidden.has('split'))
      items.push({
        label: browser.activeSplit ? 'Exit split view' : 'Split view',
        icon: browser.activeSplit ? 'unsplit' : 'split',
        hint: shortcutHint(browser.activeSplit ? 'unsplit' : 'splitVertical'),
        disabled: !tab,
        run: () => void runAction(browser.activeSplit ? 'unsplit' : 'splitVertical'),
      });
    if (hidden.has('extensions')) items.push({ label: 'Extensions', icon: 'puzzle', run: () => openInternal('extensions') });
    return items;
  }
</script>

<div class="topbar" class:floating bind:this={bar} data-tauri-drag-region="deep">
  {#if collapsed}
    <!-- Collapsed toolbar: compact toggle + expand sidebar button. -->
    <button
      class="icon-btn"
      title={withHint(settings.value.compact ? 'Turn off compact mode' : 'Compact mode', 'toggleCompact')}
      data-action="compact"
      onclick={() => void runAction('toggleCompact')}
    >
      <Icon name="sidebar" />
    </button>
    <button class="icon-btn" title={withHint('Expand sidebar', 'toggleSidebar')} data-action="toggle-sidebar" onclick={() => void runAction('toggleSidebar')}>
      <Icon name="sidebarExpand" />
    </button>
  {:else}
    <button class="icon-btn" title={withHint('Collapse sidebar', 'toggleSidebar')} data-action="toggle-sidebar" onclick={() => void runAction('toggleSidebar')}>
      <Icon name="sidebarCollapse" />
    </button>
  {/if}
  {#if !hidden.has('back')}
    <button class="icon-btn" title={withHint('Back', 'back')} disabled={!live?.canGoBack} onclick={() => live && tabsApi.tabCommand(live.id, 'back')}>
      <Icon name="back" />
    </button>
  {/if}
  {#if !hidden.has('forward')}
    <button class="icon-btn" title={withHint('Forward', 'forward')} disabled={!live?.canGoForward} onclick={() => live && tabsApi.tabCommand(live.id, 'forward')}>
      <Icon name="forward" />
    </button>
  {/if}
  {#if !hidden.has('reload')}
    {#if live?.loading}
      <button class="icon-btn" title="Stop" onclick={() => live && tabsApi.tabCommand(live.id, 'stop')}><Icon name="stop" /></button>
    {:else}
      <button
        class="icon-btn"
        title={withHint('Reload', 'reload')}
        disabled={!live && !tab?.crashed}
        onclick={() => tab && (tab.crashed ? browser.reviveCrashed(tab.id) : tabsApi.tabCommand(tab.id, 'reload'))}
      >
        <Icon name="reload" />
      </button>
    {/if}
  {/if}

  <span class="spring" data-tauri-drag-region></span>
  {#if appInfo.info?.testProfile && !tightBadges}
    <span class="test-badge" title="Separate profile (ZENITH_PROFILE_DIR), used by automated tests">Test</span>
  {/if}
  {#if incognito}
    <span
      class="incognito-badge"
      class:tight={tightBadges}
      title="Incognito window: history, cookies and site data are deleted when it closes"
    >
      <Icon name="incognito" size={14} />{#if !tightBadges}<span class="badge-text">Incognito</span>{/if}
    </span>
  {/if}
  <UrlPill variant="toolbar" />
  <span class="spring" data-tauri-drag-region></span>

  {#if !hidden.has('split')}
    <button
      class="icon-btn"
      class:on={!!browser.activeSplit}
      title={browser.activeSplit ? withHint('Exit split view', 'unsplit') : withHint('Split view', 'splitVertical')}
      data-action="split"
      onclick={() => void runAction(browser.activeSplit ? 'unsplit' : 'splitVertical')}
      disabled={!tab}
    >
      <Icon name={browser.activeSplit ? 'unsplit' : 'split'} />
    </button>
  {/if}
  {#if !hidden.has('extensions')}
    <ExtensionButtons />
  {/if}
  {#if spilled > 0}
    <button
      class="icon-btn"
      title="More tools"
      data-action="overflow"
      aria-haspopup="menu"
      onclick={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        ui.openMenu(Math.max(4, r.right - 220), r.bottom + 6, overflowItems());
      }}
    >
      <Icon name="chevronsRight" />
    </button>
  {/if}
  <button
    class="icon-btn"
    title="Menu"
    data-action="app-menu"
    aria-haspopup="menu"
    onclick={(e) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      ui.openMenu(Math.max(4, r.right - 240), r.bottom + 6, appMenu());
    }}
  >
    <Icon name="more" />
  </button>
  {#if controls}
    <WindowControls />
  {/if}
</div>

<style>
  .topbar {
    height: var(--zen-toolbar-h);
    flex: none;
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    padding-left: var(--zen-pad);
  }
  /* Only the address bar and the drag springs give up width; buttons keep their size. */
  .topbar > :global(*) {
    flex-shrink: 0;
  }
  .topbar > :global(.pill.toolbar) {
    flex: 1 1 0%;
    min-width: 72px;
  }
  .topbar.floating {
    height: var(--zen-toolbar-h);
    padding-left: var(--zen-sep);
  }
  .spring {
    flex: 1 1 0;
    min-width: 4px;
    align-self: stretch;
  }
  .topbar > .spring {
    flex-shrink: 1;
  }
  .icon-btn.on {
    background: var(--element-bg);
  }
  .incognito-badge {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-right: 6px;
    padding: 3px 10px 3px 8px;
    border-radius: 12px;
    font-size: 12px;
    font-weight: 600;
    background: color-mix(in srgb, var(--accent) 28%, transparent);
  }
  .incognito-badge.tight {
    margin-right: 2px;
    padding: 3px 5px;
  }
  .test-badge {
    flex: none;
    padding: 2px 8px;
    border-radius: 10px;
    font-size: 11px;
    font-weight: 600;
    color: #fff;
    background: #d9480f;
  }
</style>
