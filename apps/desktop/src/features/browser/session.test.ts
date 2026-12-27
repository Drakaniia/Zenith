import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { restoreOrder } from "./session-order.ts";
import type { Space, Tab } from "./types.ts";

// Exercise restore -> activate -> wake with the native layout acknowledgement held back.
test("restore starts the selected page before layout and leaves other tabs asleep until selected", async () => {
  const created: string[] = [];
  let finishLayout!: () => void;
  const layout = new Promise<void>((resolve) => { finishLayout = resolve; });
  const deps = {
    restoreOrder,
    makeTab: (_url: string, _space: string, tab: Tab) => tab,
    needsWebview: () => true,
    settings: { value: { siteZoom: {} } },
    hostOf: () => "example.org", siteOf: () => "example.org",
    layoutApplied: () => layout,
    scheduleLayout() {}, focusAfterLayout() {},
    tabsApi: {
      tabCreate: async ({ id }: Tab) => { created.push(id); },
      tabCommand: async () => {},
    },
  };
  function load(file: string) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const js = ts.transpileModule(source.replace(/^import .*;\r?\n/gm, ""), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    return new Function("exports", ...Object.keys(deps), js + "\nreturn exports;")({}, ...Object.values(deps));
  }
  const tabs = load("./tabs.ts");
  const store = {
    restored: false, tabs: {} as Record<string, Tab>, spaces: [] as Space[], hiddenAt: new Map(),
    get activeSpace() { return this.spaces[0]; },
    get activeTab() { return this.tabs[this.activeSpace.activeTabId!]; },
    get visibleIds() { return [this.activeTab.id]; },
    activate(id: string) { tabs.activate(this, id); },
    wake(tab: Tab) { return tabs.wake(this, tab); },
  };
  const ids = ["one", "selected", "three"];
  load("./session.ts").restore(store, JSON.stringify({
    activeSpaceId: "home",
    spaces: [{ id: "home", activeTabId: "selected", tabIds: ids }],
    tabs: ids.map((id) => ({ id, spaceId: "home", url: "https://example.org/search?q=" + id })),
  }), true);
  assert.deepEqual(store.activeSpace.tabIds, ids);
  assert.deepEqual(created, ["selected"]);
  store.activate("three");
  assert.deepEqual(created, ["selected"]);
  finishLayout();
  await layout;
  assert.deepEqual(created, ["selected", "three"]);
  assert.equal(store.tabs.one.live, false);
});
