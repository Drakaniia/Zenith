// The backend's events, wired to the stores. Returns the unlisten handles (App's onMount drops
// them on unmount).
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { shell } from '../platform/shell';
import { on } from '../platform/ipc';
import { runAction } from '../platform/actions';
import { browser } from '../features/browser/browser.svelte';
import { settings } from '../features/settings/settings.svelte';
import { bookmarks } from '../features/bookmarks/bookmarks.svelte';
import { downloads } from '../features/downloads/downloads.svelte';
import { flights } from '../features/downloads/flights.svelte';
import { torrents } from '../features/downloads/torrents/torrents.svelte';
import { formatFromShortcut } from '../features/notes/rich-dom';
import { permissions } from '../features/page/permissions.svelte';
import { security } from '../features/page/security.svelte';
import { devtools } from '../features/page/devtools.svelte';
import { tabsApi, type PageContextMenuItem } from '../features/browser/api';
import { ui } from '../shared/ui/ui.svelte';
import type { MenuItem } from '../shared/ui/menu';
import { incognito } from '../features/window/window.svelte';
import { updates } from '../features/updates/updates.svelte';
import { vault } from '../features/passwords/vault.svelte';
import { extensions } from '../features/extensions/extensions.svelte';
import { onboarding } from '../features/onboarding/onboarding.svelte';
import { searchUrl } from '../shared/url';
import { translationUrl } from '../features/page/translation';

export function listenBackend(flushAndClose: () => Promise<void>): Promise<() => void>[] {
  return [
    on('tab-update', (p) => {
      extensions.applyPopupPatch(p);
      browser.applyPatch(p);
    }),
    on('tab-created', (e) => {
      if (e.popup) browser.adoptPopup(e.id, e.url, e.openerId);
      else browser.adoptTab(e.id, e.url, e.openerId, true);
    }),
    on('tab-open-request', (r) => {
      if (r.kind === 'glance') browser.openGlance(r.url, r.openerId, undefined, r.origin);
      else if (r.kind === 'glance-search') {
        browser.openGlance(searchUrl(r.url, settings.value.searchEngine), r.openerId, undefined, r.origin);
      } else if (r.kind === 'tab-search' || r.kind === 'translate-selection') {
        const url = r.kind === 'tab-search'
          ? searchUrl(r.url, settings.value.searchEngine)
          : translationUrl(r.url, navigator.language);
        browser.openTab(url, { openerId: r.openerId });
      } else if (r.kind === 'little') {
        // shortcut: Little Window lands in Phase 4; preview in Glance until then.
        browser.openGlance(r.url, r.openerId, undefined, r.origin);
      } else if (r.kind === 'split' && r.openerId) {
        const t = browser.openTab(r.url, { activate: false, openerId: r.openerId });
        browser.splitWith(r.openerId, t.id);
      } else browser.openTab(r.url, { activate: r.kind === 'foreground', openerId: r.openerId });
    }),
    on('tab-close-request', ({ id }) => {
      if (extensions.activePopup?.tabId === id) {
        extensions.closePopup();
        return;
      }
      if (browser.glance?.tabId === id) browser.closeGlance();
      else browser.removeTab(id, false);
      permissions.dropTab(id);
      security.dropTab(id);
      vault.dropTab(id);
      devtools.dropTab(id);
    }),
    on('devtools-changed', ({ tabId, open, activate }) => {
      devtools.setOpen(tabId, open);
      if (open && activate && browser.tabs[tabId] && browser.activeTab?.id !== tabId) {
        browser.activate(tabId, { focus: false });
      }
    }),
    on('tab-focused', ({ id }) => {
      if (browser.activeSplit?.ids.includes(id) && browser.activeTab?.id !== id) browser.activate(id, { focus: false });
      if (ui.flyout && !ui.flyoutPinned) ui.flyout = false;
      if (ui.topReveal) ui.topReveal = false;
      if (ui.menu) ui.closeMenu();
      if (ui.palette.open) ui.closePalette();
      if (ui.downloadsOpen) ui.downloadsOpen = false;
      if (ui.media) ui.media = null;
      if (ui.bookmarkPopup) ui.bookmarkPopup = null;
      if (extensions.popover) extensions.close();
      if (extensions.activePopup && extensions.activePopup.tabId !== id && !extensions.justOpenedPopup()) {
        extensions.closePopup();
      }
      if (browser.glance && browser.glance.tabId !== id && extensions.activePopup?.tabId !== id) browser.closeGlance();
    }),
    // Another normal window changed the settings (incognito windows keep their own copy).
    on('settings-changed', ({ origin }) => {
      if (!incognito && origin !== getCurrentWebviewWindow().label) void settings.reload();
    }),
    on('insecure-form', () => {
      ui.toast("Not secure: don't enter passwords or card numbers here", { icon: 'unlock', timeout: 8000 });
    }),
    on('popup-blocked', ({ tabId, url }) => {
      ui.toast('Pop-up blocked', {
        icon: 'shield',
        timeout: 6000,
        action: { label: 'Open', run: () => browser.openTab(url, { openerId: tabId }) },
      });
    }),
    // The setup assistant is modal: only Quit gets through.
    on('shortcut', (s) => {
      if (onboarding.open && s.action !== 'quit') return;
      // Ctrl+B and Ctrl+I format the note being typed in rather than run their actions.
      if (s.keys && formatFromShortcut(s.keys)) return;
      void runAction(s.action, s.source, s.repeat);
    }),
    on('permission-request', (p) => permissions.push(p)),
    on('cert-error', (c) => security.pushCert(c)),
    on('safebrowsing-block', (s) => security.pushSafeBrowsing(s)),
    on('external-protocol', (p) => security.pushProtocol(p)),
    on('download-warning', (d) => security.pushDownload(d)),
    on('vault-status', (s) => vault.apply(s)),
    on('password-suggest', (s) => {
      if (browser.isVisible(s.tabId) && !onboarding.open) vault.offerSuggest(s);
    }),
    on('password-suggest-close', ({ tabId }) => {
      if (vault.suggest?.tabId === tabId) vault.closeSuggest(false);
    }),
    on('password-save-offer', (o) => vault.pushOffer(o)),
    on('card-save-offer', (o) => vault.pushCardOffer(o)),
    on('ext-install', (e) => extensions.handleEvent(e)),
    on('ext-badge', (b) => extensions.handleBadge(b)),
    on('download', (d) => {
      const prev = downloads.items.find((x) => x.id === d.id);
      const known = !!prev;
      downloads.upsert(d);
      // A torrent with several files waits for the user's choice.
      if (d.torrent?.stage === 'choosing' && prev?.torrent?.stage !== 'choosing') {
        ui.toast(`Choose what to download from ${d.fileName ?? 'the torrent'}`, {
          icon: 'magnet',
          timeout: 10000,
          action: { label: 'Choose', run: () => torrents.openPicker(d.id) },
        });
      }
      // Torrents restored at startup are not news.
      if (!known && d.state === 'progress' && Date.now() - d.started < 60_000) {
        // Every window hears about every download; the file flies in the one it was started in.
        if (d.origin && d.origin.window === getCurrentWebviewWindow().label) {
          flights.launchFromPage(d, downloads.thumbs[d.id] ?? null);
        }
        ui.toast(`Downloading ${d.fileName ?? 'file'}`, {
          icon: 'download',
          action: { label: 'Show', run: () => (ui.downloadsOpen = true) },
        });
      } else if (prev && prev.state !== 'completed' && d.state === 'completed') {
        ui.toast(`Downloaded ${d.fileName ?? 'file'}`, {
          icon: 'check',
          action: { label: 'Open', run: () => void shell.openPath(d.path) },
        });
      }
    }),
    on('download-thumbnail', ({ id, thumbnail }) => downloads.setThumb(id, thumbnail)),
    on('find-result', (r) => {
      if (r.id === ui.find.tabId) {
        ui.find.matches = r.matches;
        ui.find.active = r.active;
      }
    }),
    on('open-urls', (urls) => {
      for (const url of urls) browser.openTab(url);
    }),
    on('torrent-error', (message) => ui.toast(message, { icon: 'alert', timeout: 6000 })),
    on('download-exists', (message) => ui.toast(message, { icon: 'check', timeout: 4000 })),
    on('update-status', (s) => updates.apply(s)),
    on('media-changed', ({ tabId, count }) => browser.setMediaCount(tabId, count)),
    on('media-request', ({ tabId, hint, anchor }) => {
      // From the button over a video or the page's context menu.
      if (browser.tabs[tabId]) ui.openMedia(tabId, hint, anchor ?? null);
    }),
    on('page-context-menu', (ev) => {
      const toMenu = (list: PageContextMenuItem[]): MenuItem[] =>
        list.map((it) => {
          if (it.separator) return { separator: true };
          if (it.children) {
            return {
              label: it.label,
              hint: it.hint,
              disabled: it.disabled || !it.children.length,
              children: toMenu(it.children),
            };
          }
          return {
            label: it.label,
            hint: it.hint,
            disabled: it.disabled,
            checked: it.checked,
            run: (mods) => {
              if (it.id !== undefined) {
                void tabsApi.contextMenuRespond(ev.requestId, it.id, mods);
              }
            },
          };
        });
      ui.openMenu(ev.x, ev.y, toMenu(ev.items), () => {
        void tabsApi.contextMenuRespond(ev.requestId, null);
      });
    }),
    on('app-close-requested', () => void flushAndClose()),
    // Another window changed the bookmarks.
    bookmarks.listen(),
  ];
}
