import type { BrowserWindow, GeckoServices, GeckoView } from "./gecko-types.ts";
import { displayLocation, webDestination } from "./gecko-url.ts";

const BROWSER_DOCUMENT = "chrome://browser/content/browser.xhtml";

export function isBrowserChrome(win: Window): win is BrowserWindow {
  const doc = win.document as Document & { nodePrincipal?: { isSystemPrincipal: boolean } };
  return win.top === win && win.location.href === BROWSER_DOCUMENT && doc.documentURI === BROWSER_DOCUMENT &&
    doc.nodePrincipal?.isSystemPrincipal === true && doc.documentElement.getAttribute("windowtype") === "navigator:browser";
}

const tabEvents = ["TabOpen", "TabSelect", "TabClose", "TabMove", "TabAttrModified", "TabShow", "TabHide",
  "TabPinned", "TabUnpinned", "TabGroupCollapse", "TabGroupExpand", "SSTabRestored"];

// This object is private to one mounted component, never published on window,
// an actor, a DOM event, or a message port. Gecko remains the sole session owner.
export function createGeckoHost(win: BrowserWindow, services: GeckoServices) {
  if (!isBrowserChrome(win)) throw new Error("Not a trusted browser window");
  const gb = win.gBrowser;
  const ids = new WeakMap<object, number>();
  let nextId = 1;
  function id(tab: object) {
    if (!ids.has(tab)) ids.set(tab, nextId++);
    return ids.get(tab)!;
  }
  const available = () => gb.visibleTabs.filter(t => !t.closing && !t.hasAttribute("zen-empty-tab") && !t.hasAttribute("zen-glance-tab"));
  const selectedId = () => available().includes(gb.selectedTab) ? id(gb.selectedTab) : null;
  const context = () => ({
    userContextId: gb.selectedTab.userContextId,
    privateBrowsingId: win.PrivateBrowsingUtils.isWindowPrivate(win) ? 1 : 0,
  });
  const principal = () => services.scriptSecurityManager.createNullPrincipal(context());

  function snapshot(): GeckoView {
    const browser = gb.selectedBrowser;
    const selected = selectedId();
    return {
      tabs: available().map(t => ({ id: id(t), label: t.label || "Untitled tab" })),
      selected, url: selected !== null ? displayLocation(browser.currentURI.spec) : "",
      canClose: selected !== null && !gb.selectedTab.pinned,
      canGoBack: selected !== null && browser.canGoBack, canGoForward: selected !== null && browser.canGoForward,
    };
  }
  function createTab(spec: string) {
    const tab = gb.addTab(spec, { triggeringPrincipal: principal(), userContextId: gb.selectedTab.userContextId });
    if (tab) gb.selectedTab = tab;
  }
  return {
    snapshot,
    subscribe(publish: (state: GeckoView) => void) {
      let active = true, pending = false;
      // TabClose/TabMove may fire before the tab strip has finished updating.
      function refresh() {
        if (pending || !active) return;
        pending = true;
        queueMicrotask(() => { pending = false; if (active && !win.closed) publish(snapshot()); });
      }
      const topLevel = (progress: { isTopLevel: boolean }) => { if (progress.isTopLevel) refresh(); };
      const progress = { onLocationChange: topLevel, onStateChange: topLevel };
      gb.addProgressListener(progress); // selected browser only, including same-document changes
      for (const event of tabEvents) gb.tabContainer.addEventListener(event, refresh);
      win.addEventListener("ZenWorkspacesUIUpdate", refresh);
      refresh();
      return () => {
        active = false;
        gb.removeProgressListener(progress);
        for (const event of tabEvents) gb.tabContainer.removeEventListener(event, refresh);
        win.removeEventListener("ZenWorkspacesUIUpdate", refresh);
      };
    },
    create() { createTab("about:blank"); }, // fixed initial document; never accepted from the address field
    select(tabId: number) {
      const tab = available().find(t => id(t) === tabId);
      if (tab) gb.selectedTab = tab;
    },
    close(tabId: number | null) {
      if (tabId !== null && tabId === selectedId() && !gb.selectedTab.pinned) gb.removeTab(gb.selectedTab);
    },
    back() { if (selectedId() !== null && gb.selectedBrowser.canGoBack) gb.goBack(); },
    forward() { if (selectedId() !== null && gb.selectedBrowser.canGoForward) gb.goForward(); },
    nativeAddressBar() { win.gURLBar.select(); }, // no shell text passed to native command/search/fixup handling
    navigate(input: string, tabId: number | null): boolean {
      const spec = webDestination(input);
      if (!spec || tabId !== selectedId()) return false;
      const uri = services.io.newURI(spec);
      if (!uri.schemeIs("https") && !uri.schemeIs("http")) return false;
      // Never load into Zen's placeholder. An empty workspace gets a real tab.
      if (tabId === null) createTab(spec);
      else {
        // Like Gecko's native URL drop on a tab: a deliberate chrome submit
        // is interaction with the departing entry, even without a content click.
        const browser = gb.selectedBrowser;
        const entry = browser.browsingContext.activeSessionHistoryEntry;
        if (entry) entry.hasUserInteraction = true;
        browser.loadURI(uri, { triggeringPrincipal: principal() });
      }
      return true;
    },
  };
}
export type GeckoHost = ReturnType<typeof createGeckoHost>;
