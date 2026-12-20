import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { needsAwakePage } from "./sleep-policy.ts";

test("an idle page can sleep until an edit or capture protects it", () => {
  const tab = { loading: false, edited: false, capturing: false };
  assert.equal(needsAwakePage(tab), false);
  assert.equal(needsAwakePage({ ...tab, edited: true }), true);
  assert.equal(needsAwakePage({ ...tab, capturing: true }), true);
  assert.equal(needsAwakePage({ ...tab, loading: true }), true);
  assert.equal(needsAwakePage({ ...tab, creating: true }), true);
});

test("ending a call does not discard the draft left in the page", () => {
  const page = { loading: false, edited: true, capturing: true };
  page.capturing = false;
  assert.equal(needsAwakePage(page), true);
  page.edited = false;
  assert.equal(needsAwakePage(page), false);
});

test("a quick space switch waits for native close and restores the captured scroll once", async () => {
  const source = readFileSync(new URL("./tabs.ts", import.meta.url), "utf8");
  const js = ts.transpileModule(source.replace(/^import .*;\r?\n/gm, ""), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const tab = { id: "page", url: "https://example.org", live: true, loading: false, zoom: 1 };
  const store = {
    tabs: { page: tab }, hiddenAt: new Map(), isVisible: () => false, recentlyAudible: () => false,
  };
  const creations: { scrollY: number }[] = [];
  let finishClose!: (scroll: { x: number; y: number }) => void;
  let downloading = true;
  const deps = {
    needsAwakePage,
    downloads: { busyTab: () => downloading },
    isSplitAnywhere: () => false,
    settings: { value: { siteZoom: {} } },
    hostOf: () => "example.org", siteOf: () => "example.org", needsWebview: () => true,
    scheduleLayout: () => {}, layoutApplied: async () => {},
    tabsApi: {
      tabSleep: () => new Promise<{ x: number; y: number }>((resolve) => { finishClose = resolve; }),
      tabCreate: async (args: { scrollY: number }) => { creations.push(args); },
      tabCommand: async () => {},
    },
  };
  const api = new Function("exports", ...Object.keys(deps), js + "\nreturn exports;")({}, ...Object.values(deps));
  assert.equal(await api.sleep(store, tab.id), false);
  downloading = false;
  const sleeping = api.sleep(store, tab.id);
  const waking = api.wake(store, tab);
  await api.wake(store, tab);
  assert.equal(creations.length, 0);
  finishClose({ x: 0, y: 237 });
  await Promise.all([sleeping, waking]);
  assert.equal(tab.live, true);
  assert.deepEqual(creations.map((c) => c.scrollY), [237]);
});
