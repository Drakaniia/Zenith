import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { createGeckoHost, isBrowserChrome } from "./gecko-host.ts";
import type { BrowserWindow, GeckoView } from "./gecko-types.ts";

const chromeURL = "chrome://browser/content/browser.xhtml";
const tab = (label: string, attr = "") => ({ label, userContextId: 3, pinned: false, closing: false, hasAttribute: (a: string) => a === attr });
const uri = (spec: string) => ({ spec, schemeIs: (s: string) => spec.startsWith(`${s}:`) });
function fixture() {
  const a = tab("First"), b = tab("Second"), empty = tab("Empty workspace", "zen-empty-tab");
  const selectedBrowser = { currentURI: uri("https://example.org/"), loadURI: mock.fn(), canGoBack: true, canGoForward: false,
    browsingContext: { activeSessionHistoryEntry: { hasUserInteraction: false } } };
  const gb = { selectedTab: a, visibleTabs: [empty, a, b], tabContainer: new EventTarget(), selectedBrowser,
    goBack: mock.fn(), goForward: mock.fn(), addTab: mock.fn(() => b), removeTab: mock.fn(),
    addProgressListener: mock.fn(), removeProgressListener: mock.fn() };
  const doc = { nodePrincipal: { isSystemPrincipal: true }, documentURI: chromeURL, documentElement: { getAttribute: () => "navigator:browser" } };
  const raw = Object.assign(new EventTarget(), { document: doc, location: { href: chromeURL }, gBrowser: gb, top: null as unknown,
    PrivateBrowsingUtils: { isWindowPrivate: () => true }, gURLBar: { select: mock.fn() } });
  raw.top = raw;
  const win = raw as unknown as BrowserWindow;
  const principal = Object.freeze({ opaque: true });
  const services = { io: { newURI: mock.fn(uri) }, scriptSecurityManager: { createNullPrincipal: mock.fn(() => principal) } };
  return { win, raw, doc, a, b, empty, gb, principal, services, host: createGeckoHost(win, services) };
}

test("gate requires exact top-level system-principal browser document and window type", () => {
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => { f.raw.top = {}; },
    f => { f.doc.nodePrincipal.isSystemPrincipal = false; }, f => { f.raw.location.href = "https://example.org/"; },
    f => { f.doc.documentURI = chromeURL + "?spoof"; }, f => { f.doc.documentElement.getAttribute = () => "mail:3pane"; },
  ]) {
    const f = fixture(); mutate(f);
    assert.equal(isBrowserChrome(f.win), false);
    assert.throws(() => createGeckoHost(f.win, f.services), /trusted browser/);
  }
});

test("navigate only canonical web URIs with a fresh null principal and the selected container/private context", () => {
  const { host, gb, services, principal } = fixture();
  const id = host.snapshot().selected;
  assert.equal(host.navigate("about:config", id), false);
  assert.equal(host.navigate("https://ok.example", 999), false);
  assert.equal(services.io.newURI.mock.callCount(), 0);
  assert.equal(gb.selectedBrowser.browsingContext.activeSessionHistoryEntry.hasUserInteraction, false);
  assert.equal(host.navigate(" https://OK.example:443 ", id), true);
  assert.equal(gb.selectedBrowser.browsingContext.activeSessionHistoryEntry.hasUserInteraction, true);
  assert.equal(gb.selectedBrowser.loadURI.mock.calls[0].arguments[0].spec, "https://ok.example/");
  assert.deepEqual(gb.selectedBrowser.loadURI.mock.calls[0].arguments[1], { triggeringPrincipal: principal });
  assert.deepEqual(services.scriptSecurityManager.createNullPrincipal.mock.calls[0].arguments, [{ userContextId: 3, privateBrowsingId: 1 }]);
  services.io.newURI.mock.mockImplementation(() => uri("file:///different-parser"));
  assert.equal(host.navigate("https://ok.example", id), false);
  assert.equal(gb.selectedBrowser.loadURI.mock.callCount(), 1);
});

test("tab identity survives reorder; closed/hidden/placeholder IDs cannot target another tab", () => {
  const { host, a, b, gb, empty, principal } = fixture();
  const { tabs: [first, second] } = host.snapshot();
  assert.deepEqual(host.snapshot().tabs.map(t => t.label), ["First", "Second"]);
  gb.visibleTabs.reverse(); host.select(second.id); assert.equal(gb.selectedTab, b);
  host.close(first.id); assert.equal(gb.removeTab.mock.callCount(), 0);
  host.close(second.id); assert.deepEqual(gb.removeTab.mock.calls[0].arguments, [b]);
  b.pinned = true; host.close(second.id); assert.equal(gb.removeTab.mock.callCount(), 1);
  gb.visibleTabs = [b, empty]; host.select(first.id); assert.equal(gb.selectedTab, b);
  gb.selectedTab = empty; assert.equal(host.snapshot().selected, null);
  assert.equal(host.navigate("https://example.com", null), true);
  assert.equal(gb.selectedBrowser.loadURI.mock.callCount(), 0);
  assert.deepEqual(gb.addTab.mock.calls[0].arguments, ["https://example.com/", { triggeringPrincipal: principal, userContextId: 3 }]);
  gb.selectedTab = a; host.create(); assert.equal(gb.selectedTab, b);
  assert.deepEqual(gb.addTab.mock.calls[1].arguments, ["about:blank", { triggeringPrincipal: principal, userContextId: 3 }]);
});

test("history availability, native urlbar, event refresh and teardown", async () => {
  const { host, gb, a, raw } = fixture();
  const views: GeckoView[] = [];
  const stop = host.subscribe(s => views.push(s)); await Promise.resolve();
  const progress = gb.addProgressListener.mock.calls[0].arguments[0];
  a.label = "Updated title"; gb.tabContainer.dispatchEvent(new Event("TabAttrModified"));
  gb.selectedBrowser.currentURI = uri("https://example.org/#updated"); progress.onLocationChange({ isTopLevel: true });
  await Promise.resolve(); assert.equal(views.length, 2);
  assert.equal(views[1].tabs[0].label, "Updated title"); assert.equal(views[1].url, "https://example.org/#updated");
  host.back(); host.forward(); assert.equal(gb.goBack.mock.callCount(), 1); assert.equal(gb.goForward.mock.callCount(), 0);
  gb.selectedBrowser.canGoForward = true; host.forward(); assert.equal(gb.goForward.mock.callCount(), 1);
  host.nativeAddressBar(); assert.equal(raw.gURLBar.select.mock.callCount(), 1);
  progress.onLocationChange({ isTopLevel: false }); await Promise.resolve(); assert.equal(views.length, 2);
  gb.tabContainer.dispatchEvent(new Event("TabSelect")); stop(); raw.dispatchEvent(new Event("ZenWorkspacesUIUpdate"));
  await Promise.resolve(); assert.equal(views.length, 2);
  assert.deepEqual(gb.removeProgressListener.mock.calls[0].arguments, [progress]);
});
