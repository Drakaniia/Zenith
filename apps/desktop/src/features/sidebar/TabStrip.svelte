<script lang="ts">
  import { flip } from 'svelte/animate';
  import { tick, untrack } from 'svelte';
  import { rowFlipMs, sidebarMotion } from './sidebar-motion';
  import Icon from '$shared/ui/Icon.svelte';
  import Favicon from '$shared/ui/Favicon.svelte';
  import WindowControls from '$shared/ui/WindowControls.svelte';
  import ProfileButton from '$features/profiles/ProfileButton.svelte';
  import SidebarFooter from './SidebarFooter.svelte';
  import StripTab from './StripTab.svelte';
  import UrlPill from '$features/toolbar/UrlPill.svelte';
  import ExtensionButtons from '$features/extensions/ExtensionButtons.svelte';
  import { tabsApi } from '$features/browser/api';
  import { appMenu } from '$features/toolbar/menus';
  import { browser, tabTitle } from '$features/browser/browser.svelte';
  import { childFolders } from '$features/browser/folders';
  import { spaceSplits } from '$features/browser/split';
  import { dnd } from './sidebar-dnd.svelte';
  import { ui } from '$shared/ui/ui.svelte';
  import { type MenuItem } from '$shared/ui/menu';
  import { sidebarMenu, spaceMenu } from './menus';
  import { runAction } from '$platform/actions';
  import { withHint } from '$features/shortcuts/hints';
  import { settings } from '$features/settings/settings.svelte';
  import { incognito } from '$features/window/window.svelte';
  import type { Folder, Tab } from '$features/browser/types';

  // The sidebar as a horizontal tab strip (sidebar position top or bottom): Essentials and pinned
  // tabs as icons, pinned folders, the space's tabs and the New Tab button, then the sidebar's
  // footer (downloads, notes, the space switcher, "+"). As the window's top row it also holds the
  // window controls. The collapsed layout makes every tab icon-only.
  // `merged`: the strip is also the toolbar (one row at the top of the window): navigation
  // buttons, the address bar and the page and app menus sit between the tabs and the footer.
  let {
    edge = 'top',
    floating = false,
    collapsed: requestedCollapsed = false,
    controls = false,
    merged = false,
  }: { edge?: 'top' | 'bottom'; floating?: boolean; collapsed?: boolean; controls?: boolean; merged?: boolean } = $props();
  let collapsed = $state(untrack(() => requestedCollapsed));
  function fadeStrip(node: HTMLElement, initial: boolean) {
    return sidebarMotion(node, initial, (value) => { collapsed = value; });
  }

  const live = $derived(browser.activeTab?.live ? browser.activeTab : undefined);
  const space = $derived(browser.activeSpace);
  const activeId = $derived(browser.activeTab?.id);
  const essentials = $derived(browser.essentials.map((id) => browser.tabs[id]).filter(Boolean));
  const folders = $derived(childFolders(space?.folders ?? []));
  const pinned = $derived(
    (space?.pinnedIds ?? []).filter((id) => browser.tabs[id] && !browser.folderOf(id)).map((id) => browser.tabs[id]),
  );
  const regular = $derived((space?.tabIds ?? []).map((id) => browser.tabs[id]).filter(Boolean));
  const splitIds = $derived(spaceSplits(space).flatMap((g) => g.ids));

  /** Menus hang below the strip at the top of the window and above it at the bottom. */
  function below(el: HTMLElement) {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: edge === 'top' ? r.bottom + 4 : r.top - 8 };
  }

  // ---------------------------------------------------------------- folders
  // A folder is a button; its tabs open from a menu (there is no room to expand it in a row).
  function folderTabs(folder: Folder): Tab[] {
    return space ? browser.folderMembers(space, folder).map((id) => browser.tabs[id]).filter(Boolean) : [];
  }
  function folderMenuItems(folder: Folder): MenuItem[] {
    const subs = childFolders(space?.folders ?? [], folder.id).map(
      (sub): MenuItem => ({
        label: sub.icon ? `${sub.icon}  ${sub.name}` : sub.name,
        icon: sub.icon ? undefined : 'folder',
        children: () => folderMenuItems(sub),
      }),
    );
    const tabs: MenuItem[] = folderTabs(folder).map((t) => ({
      label: tabTitle(t),
      site: { url: t.url, favicon: t.favicon },
      checked: t.id === activeId,
      run: () => browser.activate(t.id),
    }));
    const items = [...subs, ...(subs.length && tabs.length ? [{ separator: true } as MenuItem] : []), ...tabs];
    return items.length ? items : [{ label: '(Empty)', heading: true }];
  }
  function openFolder(e: MouseEvent, folder: Folder) {
    const p = below(e.currentTarget as HTMLElement);
    ui.openMenu(p.x, p.y, folderMenuItems(folder));
  }
  function folderContext(e: MouseEvent, folder: Folder) {
    e.preventDefault();
    const sid = space?.id;
    ui.openMenu(e.clientX, e.clientY, [
      {
        label: 'New tab in folder',
        icon: 'plus',
        run: () => {
          const t = browser.openTab(undefined, { pinned: true, spaceId: sid });
          browser.moveToFolder(t.id, folder.id);
        },
      },
      { label: 'Unload all tabs', icon: 'moonSleep', run: () => folderTabs(folder).forEach((t) => void browser.sleep(t.id)) },
      { separator: true },
      { label: 'Unpack folder', icon: 'folder', run: () => browser.deleteFolder(folder.id) },
      { label: 'Delete folder and its tabs', icon: 'trash', danger: true, run: () => browser.deleteFolder(folder.id, true) },
    ]);
  }

  // ---------------------------------------------------------------- scrolling
  // The tabs scroll sideways; the mouse wheel scrolls them too, and the active tab stays in view.
  let scroller: HTMLDivElement | undefined = $state();
  function onwheel(e: WheelEvent) {
    if (!scroller || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    if (scroller.scrollWidth <= scroller.clientWidth) return;
    e.preventDefault();
    scroller.scrollLeft += e.deltaY;
  }
  $effect(() => {
    const id = activeId;
    void regular.length;
    void tick().then(() =>
      scroller?.querySelector(`[data-tab-id="${CSS.escape(id ?? '')}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    );
  });

  function stripContext(e: MouseEvent) {
    if (e.defaultPrevented) return;
    e.preventDefault();
    ui.openMenu(e.clientX, e.clientY, sidebarMenu());
  }
</script>

<div
  class="strip {edge}"
  use:fadeStrip={requestedCollapsed}
  class:floating
  class:has-controls={controls && !floating}
  role="toolbar"
  aria-label="Tabs"
  tabindex="-1"
  data-horizontal
  data-tauri-drag-region
  oncontextmenu={stripContext}
>
  {#if !incognito}
    <ProfileButton />
  {/if}
  <button
    class="icon-btn"
    title={withHint(settings.value.compact ? 'Turn off compact mode' : 'Compact mode', 'toggleCompact')}
    data-action="compact"
    onclick={() => void runAction('toggleCompact')}
  >
    <Icon name="sidebar" />
  </button>
  {#if incognito}
    <span class="incognito-badge" title="Incognito window: history, cookies and site data are deleted when it closes">
      <Icon name="incognito" size={14} />
    </span>
  {/if}

  {#if merged}
    <button class="icon-btn" title={withHint('Back', 'back')} disabled={!live?.canGoBack} onclick={() => live && tabsApi.tabCommand(live.id, 'back')}>
      <Icon name="back" />
    </button>
    <button class="icon-btn" title={withHint('Forward', 'forward')} disabled={!live?.canGoForward} onclick={() => live && tabsApi.tabCommand(live.id, 'forward')}>
      <Icon name="forward" />
    </button>
    {#if live?.loading}
      <button class="icon-btn" title="Stop" onclick={() => tabsApi.tabCommand(live.id, 'stop')}><Icon name="stop" /></button>
    {:else}
      {@const t = browser.activeTab}
      <button
        class="icon-btn"
        title={withHint('Reload', 'reload')}
        disabled={!live && !t?.crashed}
        onclick={() => t && (t.crashed ? browser.reviveCrashed(t.id) : tabsApi.tabCommand(t.id, 'reload'))}
      >
        <Icon name="reload" />
      </button>
    {/if}
  {/if}

  {#if essentials.length}
    <div class="group essentials" data-zone="essentials">
      {#each essentials as tab (tab.id)}
        <div class="cell" animate:flip={{ duration: rowFlipMs }}><StripTab {tab} iconOnly={true} {activeId} {splitIds} /></div>
      {/each}
    </div>
  {/if}

  {#if space}
    <button
      class="space"
      aria-haspopup="menu"
      title={`${space.name} — space options`}
      onclick={(e) => {
        const p = below(e.currentTarget as HTMLElement);
        ui.openMenu(p.x, p.y, spaceMenu(space));
      }}
      oncontextmenu={(e) => {
        e.preventDefault();
        ui.openMenu(e.clientX, e.clientY, spaceMenu(space));
      }}
    >
      <span class="space-icon">{space.icon}</span>
      {#if !collapsed}<span class="space-name ellipsis">{space.name}</span>{/if}
    </button>
  {/if}

  {#if pinned.length || folders.length || dnd.active}
    <div class="group pinned" data-zone="pinned">
      {#each folders as folder (folder.id)}
        {@const members = folderTabs(folder)}
        <button
          class="folder"
          aria-haspopup="menu"
          class:active={members.some((t) => t.id === activeId)}
          class:dropping={dnd.drag?.started && dnd.drag.target?.zone === 'folder' && dnd.drag.target.folderId === folder.id}
          title={`${folder.name} (${members.length})`}
          data-folder-head={folder.id}
          onclick={(e) => openFolder(e, folder)}
          oncontextmenu={(e) => folderContext(e, folder)}
        >
          <Icon name="folder" size={15} />
          {#if !collapsed}<span class="ellipsis">{folder.name}</span>{/if}
          <Icon name="chevronDown" size={12} />
        </button>
      {/each}
      {#each pinned as tab (tab.id)}
        <div class="cell" animate:flip={{ duration: rowFlipMs }}><StripTab {tab} iconOnly={true} {activeId} {splitIds} /></div>
      {/each}
      {#if !pinned.length && !folders.length}
        <div class="pin-hint">Pin</div>
      {/if}
    </div>
    <span class="divider"></span>
  {/if}

  <div class="scroller" bind:this={scroller} {onwheel}>
    <div class="group tabs" data-zone="tabs">
      {#each regular as tab (tab.id)}
        <div class="cell grow" class:icon-only={collapsed} animate:flip={{ duration: rowFlipMs }}><StripTab {tab} iconOnly={collapsed} {activeId} {splitIds} /></div>
      {/each}
    </div>
  </div>
  <button class="icon-btn new-tab" title={withHint('New Tab', 'newTab')} onclick={() => void runAction('newTab')}>
    <Icon name="plus" />
  </button>
  <button class="icon-btn" aria-label="Search tabs" title={withHint('Search tabs', 'showAllTabs')} onclick={() => void runAction('showAllTabs')}>
    <Icon name="search" size={15} />
  </button>

  {#if merged}
    <UrlPill variant="toolbar" />
    <span class="spacer after-pill" data-tauri-drag-region></span>
    <button
      class="icon-btn"
      class:on={!!browser.activeSplit}
      title={browser.activeSplit ? withHint('Exit split view', 'unsplit') : withHint('Split view', 'splitVertical')}
      data-action="split"
      onclick={() => void runAction(browser.activeSplit ? 'unsplit' : 'splitVertical')}
      disabled={!browser.activeTab}
    >
      <Icon name={browser.activeSplit ? 'unsplit' : 'split'} />
    </button>
    <ExtensionButtons />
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
  {:else}
    <span class="spacer" data-tauri-drag-region></span>
  {/if}
  <SidebarFooter inline />
  {#if controls && !floating}
    <WindowControls />
  {/if}
</div>

{#if dnd.drag?.started && browser.tabs[dnd.drag.id]}
  {@const t = browser.tabs[dnd.drag.id]}
  <div class="ghost" style:transform="translate({dnd.drag.x + 12}px, {dnd.drag.y + 8}px)">
    <Favicon url={t.url} favicon={t.favicon} />
    <span class="ellipsis">{tabTitle(t)}</span>
  </div>
{/if}

<style>
  .strip {
    height: 100%;
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    padding: 0 0 0 var(--zen-pad);
    color: var(--text);
  }
  /* Without window controls at its end the strip keeps a margin there too. */
  .strip:not(.has-controls) {
    padding-right: var(--zen-pad);
  }
  .strip > :global(*) {
    flex-shrink: 0;
  }
  .group {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .cell {
    display: flex;
  }
  .scroller {
    flex: 0 1 auto !important;
    min-width: 40px;
    height: 100%;
    display: flex;
    align-items: center;
    overflow: auto hidden;
    scrollbar-width: none;
    overscroll-behavior: contain;
  }
  .tabs {
    min-width: 100%;
    height: 100%;
  }
  /* Tabs share the width like a classic tab row: up to 200px each, down to 100px, then scroll. */
  .cell.grow {
    flex: 0 1 200px;
    min-width: 100px;
  }
  .cell.grow.icon-only {
    flex: none;
    min-width: 0;
  }
  .spacer {
    flex: 1 1 0 !important;
    min-width: 8px;
    align-self: stretch;
  }
  /* The address bar gives up width to the tabs, which scroll first once the row is full. */
  .strip > :global(.pill.toolbar) {
    flex: 100 1 0%;
    min-width: clamp(140px, 16vw, 230px);
  }
  .spacer.after-pill {
    flex: 1 1 0 !important;
    min-width: 4px;
  }
  .icon-btn.on {
    background: var(--element-bg);
  }
  .divider {
    width: 1px;
    height: 18px;
    background: var(--separator);
  }

  .space,
  .folder {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    max-width: 150px;
    padding: 0 8px;
    border-radius: var(--r-btn);
    corner-shape: var(--sq);
    font-size: 12.5px;
    font-weight: 600;
    transition: background-color 0.1s;
  }
  .space:hover,
  .folder:hover {
    background: var(--hover);
  }
  .space-icon {
    font-size: 14px;
    line-height: 1;
  }
  .space-name {
    min-width: 0;
    color: color-mix(in srgb, currentColor 70%, transparent);
  }
  .folder {
    font-weight: 500;
    color: color-mix(in srgb, currentColor 85%, transparent);
  }
  .folder.active {
    background: var(--element-bg);
  }
  .folder.dropping {
    background: color-mix(in srgb, var(--accent) 30%, transparent);
  }
  .pin-hint {
    display: grid;
    place-items: center;
    height: 28px;
    padding: 0 10px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--r-btn);
    color: var(--text-3);
    font-size: 11px;
  }
  .incognito-badge {
    display: inline-grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 13px;
    background: color-mix(in srgb, var(--accent) 28%, transparent);
  }

  .ghost {
    position: fixed;
    left: 0;
    top: 0;
    z-index: 100;
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: 240px;
    height: 36px;
    padding: 0 12px;
    border-radius: var(--r-tab);
    corner-shape: var(--sq);
    background: var(--tab-selected);
    backdrop-filter: blur(20px);
    box-shadow: var(--zen-big-shadow);
    pointer-events: none;
    font-size: 13px;
  }
</style>
