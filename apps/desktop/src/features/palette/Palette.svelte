<script lang="ts">
  import { fade, scale } from 'svelte/transition';
  import { tick, untrack } from 'svelte';
  import Icon from '$shared/ui/Icon.svelte';
  import PaletteResults from './PaletteResults.svelte';
  import { browser } from '$features/browser/browser.svelte';
  import { bookmarks } from '$features/bookmarks/bookmarks.svelte';
  import { settings } from '$features/settings/settings.svelte';
  import { rectOf } from '$shared/ui/menu';
  import { ui, type PaletteMode } from '$shared/ui/ui.svelte';
  import { bookmarkPage, deleteNodes } from '$features/bookmarks/bookmark-actions';
  import { parseRestriction } from '$features/bookmarks/bookmarks';
  import { historyApi } from '$features/history/api';
  import { searchApi } from './api';
  import { focusAfterLayout, overlayLease, overlaySurface } from '$platform/layout.svelte';
  import { rememberFavicon } from '$shared/favicons';
  import { NEW_TAB_URL, SEARCH_ENGINES, isWebUrl } from '$shared/url';
  import { autofill, type Autofill } from './autocomplete';
  import { autofillCandidates, paletteItems, type How, type Item } from './palette-sources';
  import { instantAnswer, wantsInstant, type Instant } from './instant';
  import type { HistoryEntry } from '$features/history/types';

  let input: HTMLInputElement | undefined = $state();
  let list: HTMLDivElement | undefined = $state();
  let query = $state('');
  let selected = $state(0);
  let history = $state<HistoryEntry[]>([]);
  let suggestions = $state<string[]>([]);
  let instant = $state<Instant | null>(null);
  let mode = $state<PaletteMode>('navigate');
  // `query` is what the user typed and drives the result list. The input can also show an
  // inline completion after it (`fill`, the added part selected) or the address of a result
  // picked with Tab or the arrow keys (`preview`); neither changes the list.
  let fill = $state<Autofill | null>(null);
  let preview = $state<string | null>(null);
  /** The last edit typed a character at the end, so an inline completion may be offered. */
  let armed = false;

  const open = $derived(ui.palette.open);

  $effect(() => {
    if (!open) return;
    query = ui.palette.query;
    mode = ui.palette.mode;
    // Read only the palette's initial state here: reading `q` would make this effect re-run
    // (and reset the input) on every keystroke.
    selected = untrack(initialSelection);
    history = [];
    suggestions = [];
    fill = null;
    preview = null;
    armed = false;
    untrack(() => {
      for (const t of browser.closed) rememberFavicon(t.url, t.favicon);
      for (const t of Object.values(browser.tabs)) rememberFavicon(t.url, t.favicon);
    });
    void tick().then(() => {
      input?.focus();
      if (ui.palette.selectAll) input?.select();
    });
  });

  const tabSearch = $derived(mode === 'tabs');
  const commandMode = $derived(!tabSearch && (mode === 'command' || query.startsWith('>')));
  const q = $derived(commandMode ? query.replace(/^>\s*/, '').trim() : query.trim());
  const engine = $derived(SEARCH_ENGINES[settings.value.searchEngine] ?? SEARCH_ENGINES.google);
  /** A lone *, +, ^ or % limits the results to bookmarks, tagged bookmarks, history or open tabs. */
  const restrict = $derived(commandMode || tabSearch ? { restriction: null, rest: q } : parseRestriction(q));
  const localTabs = $derived(tabSearch || restrict.restriction === 'tabs');

  let seq = 0;
  let historyTimer: ReturnType<typeof setTimeout> | undefined;
  let suggestTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const restricted = restrict.restriction;
    const text = restricted ? restrict.rest : q;
    const cmd = commandMode;
    clearTimeout(historyTimer);
    clearTimeout(suggestTimer);
    const mine = ++seq;
    if (!open || cmd || localTabs) {
      history = [];
      suggestions = [];
      return;
    }
    historyTimer = setTimeout(async () => {
      const r = await historyApi.historySearch(text, restricted === 'history' ? 14 : 7).catch(() => []);
      if (mine !== seq) return;
      history = r;
      refreshFill();
    }, text ? 40 : 0);
    const looksLikeUrl = !/\s/.test(text) && text.includes('.');
    if (settings.value.searchSuggestions && text.length > 1 && !looksLikeUrl && !restricted) {
      suggestTimer = setTimeout(async () => {
        const r = await searchApi.searchSuggest(settings.value.searchEngine, text).catch(() => []);
        if (mine === seq) suggestions = r;
      }, 150);
    } else suggestions = [];
  });

  // Currency and weather answers: fetched only for matching input, after a pause in typing.
  let instantTimer: ReturnType<typeof setTimeout> | undefined;
  let instantSeq = 0;
  $effect(() => {
    const text = q;
    // Online answers share the search-suggestions switch: both send typed text to a third party.
    const on = open && settings.value.searchSuggestions && !commandMode && !localTabs && mode !== 'search' && wantsInstant(text);
    clearTimeout(instantTimer);
    instant = null;
    if (!on) return;
    const mine = ++instantSeq;
    instantTimer = setTimeout(async () => {
      const r = await instantAnswer(text);
      if (mine === instantSeq) instant = r;
    }, 300);
  });

  // With nothing typed, the list only offers recent tabs: nothing is preselected, so Enter
  // opens a new tab (new-tab mode) or just closes the palette.
  function initialSelection() {
    return q || commandMode || tabSearch ? 0 : -1;
  }
  $effect(() => {
    selected = initialSelection();
    if (localTabs && list) list.scrollTop = 0;
  });

  function go(url: string, how: How) {
    const m = mode;
    close(false);
    const tab = browser.activeTab;
    if (how === 'glance') browser.openGlance(url, tab?.id);
    else if (how === 'newTab' || m === 'newTab' || !tab) browser.openTab(url);
    else browser.navigate(tab, url);
  }

  function close(restoreFocus = true) {
    ui.closePalette();
    if (restoreFocus) focusAfterLayout(browser.activeTab?.live ? browser.activeTab.id : null);
  }

  function afterRemove() {
    preview = null;
    if (fill) fill = autofill(query, autofillCandidates(history));
    if (selected >= items.length) selected = items.length - 1;
  }

  async function removeHistory(id: number) {
    try {
      await historyApi.historyDelete([id]);
    } catch {
      return;
    }
    history = history.filter((h) => h.id !== id);
    afterRemove();
  }

  async function removeBookmark(id: number) {
    await deleteNodes([id]);
    afterRemove();
  }

  const items = $derived.by<Item[]>(() =>
    paletteItems({ commandMode, mode, q, restrict, fill, history, suggestions, instant, engine, go, close, removeHistory, removeBookmark }),
  );

  async function scrollSelected() {
    await tick();
    list?.querySelector('.item.sel')?.scrollIntoView({ block: 'nearest' });
  }

  /** Offers (or updates) the inline completion, but only while the caret is where typing left it. */
  function refreshFill() {
    const el = input;
    if (!el || !armed || preview !== null || commandMode || localTabs || mode === 'search' || document.activeElement !== el) return;
    const caret = fill ? query.length : el.value.length;
    if (el.selectionStart !== caret || el.selectionEnd !== el.value.length) return;
    fill = autofill(query, autofillCandidates(history));
  }

  function oninput(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const ev = e as InputEvent;
    query = el.value;
    preview = null;
    fill = null;
    // Deleting, pasting or editing mid-text never completes (Backspace removes a completion).
    armed = ev.inputType === 'insertText' && !ev.isComposing && el.selectionEnd === el.value.length;
    refreshFill();
  }

  // Mirror the typed text, completion or preview into the input. The value is only rewritten
  // when it differs, so ordinary typing keeps the caret where the user put it.
  const display = $derived(preview ?? fill?.text ?? query);
  $effect(() => {
    const el = input;
    const text = display;
    const from = preview === null && fill ? query.length : text.length;
    if (!el || el.value === text) return;
    el.value = text;
    el.setSelectionRange(from, text.length);
  });

  /** What the input shows while a result is picked from the keyboard; null keeps the typed text. */
  function previewOf(it: Item): string | null {
    if (localTabs || it.key === 'go' || it.kind === 'command' || it.kind === 'answer') return null;
    if (it.key === 'typed') return query;
    return it.url ?? it.title;
  }

  function pick(i: number) {
    selected = i;
    const it = items[i];
    preview = it ? previewOf(it) : null;
    armed = false;
    void scrollSelected();
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    const n = items.length;
    if (e.key === 'ArrowDown' && n) {
      e.preventDefault();
      pick((selected + 1) % n);
    } else if (e.key === 'ArrowUp' && n) {
      e.preventDefault();
      pick(selected < 0 ? n - 1 : (selected - 1 + n) % n);
    } else if (e.key === 'Tab' && n) {
      // Tab walks the results (Shift+Tab back), writing each one's address into the bar.
      e.preventDefault();
      pick(e.shiftKey ? (selected <= 0 ? n - 1 : selected - 1) : (selected + 1) % n);
    } else if (
      (e.key === 'ArrowRight' || e.key === 'End') &&
      fill &&
      preview === null &&
      input &&
      input.selectionStart !== input.selectionEnd &&
      input.selectionEnd === input.value.length
    ) {
      // Accept the completion as typed text; the default action moves the caret to the end.
      query = fill.text;
      fill = null;
      armed = false;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = items[selected];
      if (it) it.run(e.altKey ? 'newTab' : e.shiftKey ? 'glance' : 'enter');
      else if (!q && mode === 'newTab') {
        close(false);
        browser.openTab(settings.value.homepage || NEW_TAB_URL);
      } else if (!q) close();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      // First Escape drops a completion or preview and goes back to what was typed.
      if (fill || preview !== null) {
        fill = null;
        preview = null;
        armed = false;
        selected = initialSelection();
      } else close();
    } else if (e.key === 'Backspace' && query === '' && (mode === 'command' || mode === 'search')) {
      // Backspace in the empty bar leaves command or search mode (Firefox removes the chip).
      mode = 'navigate';
    }
  }

  // Zen's bookmark button at the end of the URL bar: only while editing the current page's address.
  const pageTab = $derived(mode === 'navigate' && !commandMode ? browser.activeTab : undefined);
  const pageUrl = $derived(pageTab && isWebUrl(pageTab.url) ? pageTab.url : '');
  const starred = $derived(bookmarks.has(pageUrl));

  /** The button bookmarks the page and hangs the "Edit bookmark" panel from itself; the bar closes. */
  function bookmarkFromBar(e: MouseEvent) {
    if (!pageTab || !pageUrl) return;
    const anchor = rectOf(e.currentTarget as HTMLElement);
    close(false);
    void bookmarkPage(pageTab, anchor);
  }

  const placeholder = $derived(
    tabSearch ? 'Search open and recently closed tabs' :
      commandMode ? 'Type a command…' : mode === 'search' ? `Search with ${engine.name}` : 'Search or enter address',
  );
</script>

{#if open}
  <div class="root" use:overlayLease>
    <div class="backdrop" transition:fade={{ duration: 120 }} role="presentation" onpointerdown={() => close()}></div>
    <div
      class="palette"
      class:searchmode={commandMode}
      role="dialog"
      aria-label={tabSearch ? 'Search tabs' : 'Address bar and commands'}
      use:overlaySurface={16}
      transition:scale={{ start: 0.97, duration: 150, opacity: 0 }}
    >
      <div class="field">
        <span class="lead"><Icon name={commandMode ? 'command' : 'search'} size={18} /></span>
        <input
          bind:this={input}
          {oninput}
          {onkeydown}
          {placeholder}
          spellcheck="false"
          autocomplete="off"
          aria-label={placeholder}
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls={items.length ? 'palette-results' : undefined}
          aria-activedescendant={items[selected] ? `palette-item-${selected}` : undefined}
        />
        {#if pageUrl}
          <button
            class="star"
            class:on={starred}
            data-action="bookmark"
            title={starred ? 'Edit bookmark' : 'Bookmark this page'}
            aria-label={starred ? 'Edit bookmark' : 'Bookmark this page'}
            aria-pressed={starred}
            tabindex="-1"
            onmousedown={(e) => e.preventDefault()}
            onclick={bookmarkFromBar}
          >
            <Icon name={starred ? 'bookmarkStar' : 'bookmark'} size={16} />
          </button>
        {:else if tabSearch}
          <span class="chip">Tabs</span>
        {:else if mode === 'newTab' && !commandMode}
          <span class="chip">New tab</span>
        {:else if mode === 'search' && !commandMode}
          <span class="chip">{engine.name}</span>
        {:else if commandMode}
          <span class="chip">Commands</span>
        {/if}
      </div>
      {#if items.length}
        <PaletteResults
          {items}
          {selected}
          bind:list
          onhover={(i) => {
            selected = i;
            preview = null;
          }}
        />
      {:else if localTabs}
        <div class="hints" role="status">{q ? 'No matching tabs' : 'No open or recently closed tabs'}</div>
      {/if}
      <div class="hints">
        {#if localTabs}
          <span><span class="kbd">↑ ↓</span> select</span>
          <span><span class="kbd">↵</span> {items[selected]?.kind === 'closed' ? 'reopen' : 'switch'}</span>
          <span><span class="kbd">Esc</span> close</span>
        {:else}
          <span><span class="kbd">↵</span> open</span>
          <span><span class="kbd">Tab</span> next</span>
          <span><span class="kbd">Alt ↵</span> new tab</span>
          <span><span class="kbd">Shift ↵</span> Glance</span>
          <span><span class="kbd">*</span> bookmarks</span>
          <span><span class="kbd">+</span> tags</span>
          <span><span class="kbd">^</span> history</span>
          <span><span class="kbd">%</span> tabs</span>
          <span><span class="kbd">&gt;</span> commands</span>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .root {
    position: fixed;
    inset: 0;
    z-index: 80;
  }
  .backdrop {
    position: absolute;
    inset: 0;
    background: var(--backdrop);
  }
  /* Zen's floating URL bar (#urlbar[zen-floating-urlbar]): centred near the top, 52px input,
   * 45px result rows, tinted by the space colour. */
  .palette {
    position: absolute;
    left: 50%;
    top: 18%;
    width: min(720px, calc(100vw - 48px));
    transform: translateX(-50%);
    padding: 3px;
    border-radius: 16px;
    corner-shape: var(--sq);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    background: color-mix(in srgb, var(--accent) 4%, rgb(24, 24, 24));
    border: 1px solid var(--line);
    box-shadow: 0 30px 80px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(0, 0, 0, 0.2);
  }
  :global(:root[data-theme='light']) .palette {
    background: color-mix(in srgb, var(--accent) 3%, #f4f4f4);
    box-shadow: 0 30px 80px rgba(0, 0, 0, 0.18);
  }
  .palette.searchmode {
    animation: searchmode 0.6s ease-out;
  }
  @keyframes searchmode {
    from {
      box-shadow: 0 0 20px color-mix(in srgb, color-mix(in srgb, var(--accent), var(--text) 20%), transparent 50%);
    }
    to {
      box-shadow: 0 0 250px color-mix(in srgb, var(--accent), transparent 100%);
    }
  }
  .field {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 52px;
    padding: 0 14px 0 16px;
    border-bottom: 1px solid var(--line);
  }
  .lead {
    color: var(--text-2);
    display: grid;
  }
  input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    outline: none;
    background: transparent;
    font: 500 15px/1 var(--font);
  }
  input::placeholder {
    color: var(--text-3);
  }
  .chip {
    padding: 3px 9px;
    border-radius: 10px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--accent-fg);
    background: color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .star {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    corner-shape: var(--sq);
    color: var(--text-2);
    flex: none;
  }
  .star:hover {
    background: var(--hover);
    color: var(--text);
  }
  .star.on {
    color: var(--accent-button);
  }

  .hints {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    padding: 9px 16px;
    border-top: 1px solid var(--line);
    font-size: 11.5px;
    color: var(--text-3);
  }
  .hints > span {
    display: inline-flex;
    align-items: center;
    white-space: nowrap;
  }
  .hints .kbd {
    margin-right: 4px;
  }
</style>
