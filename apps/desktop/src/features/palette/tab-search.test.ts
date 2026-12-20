import { test } from "node:test";
import assert from "node:assert/strict";
import { searchTabs } from "./tab-search.ts";
import type { Tab, ClosedTab, Space } from "../browser/types";

const spaces = [{ id: "a", name: "Work" }, { id: "b", name: "Reading" }] as Space[];
const tabs = Array.from({ length: 20 }, (_, i) => ({
  id: String(i), url: `https://example.org/${i}`, title: `Page ${i}`, spaceId: "a", lastActive: i,
})) as Tab[];

test("shows every open tab by recency except the transient Glance view", () => {
  const { open } = searchTabs("", tabs, [], spaces, "19");
  assert.deepEqual(open.map((hit) => hit.tab.id), tabs.slice(0, 19).reverse().map((t) => t.id));
  assert.equal(searchTabs("example.org/17", tabs, [], spaces).open[0].tab.id, "17");
});

test("matches nicknames, original titles, space names and internal page labels", () => {
  const tab = { ...tabs[0], customTitle: "Invoices", spaceId: "b" };
  for (const q of ["invoices", "Reading", "Page 0"]) {
    const { open } = searchTabs(q, [tab], [], spaces);
    assert.equal(open[0].title, "Invoices");
    assert.equal(open[0].space, "Reading");
  }
  const blank = { ...tabs[1], title: "", url: "zenith://newtab" };
  assert.equal(searchTabs("New Tab", [blank], [], spaces).open[0].tab, blank);
  assert.equal(searchTabs("missing", [blank], [], spaces).open.length, 0);
});

test("filtered closed results keep the exact record even for duplicates and removed spaces", () => {
  const first = { url: "https://example.org", title: "Docs", spaceId: "gone", closedAt: 7 } as ClosedTab;
  const second = { ...first, spaceId: "b" };
  const closed = [first, second];
  const { recent } = searchTabs("Reading", [], closed, spaces);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].tab, second);
  assert.equal(recent[0].index, 1);
  assert.deepEqual(searchTabs("", [], closed, spaces).recent.map((r) => r.tab), closed);
});
