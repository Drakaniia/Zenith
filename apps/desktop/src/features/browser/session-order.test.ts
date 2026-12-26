import assert from "node:assert/strict";
import { test } from "node:test";
import type { Space, Tab } from "./types.ts";
import { restoreOrder } from "./session-order.ts";

function space(id: string, tabIds: string[]): Space {
  return { id, name: id, color: "", icon: "", pinnedIds: [], tabIds };
}

function tab(id: string, extra: Partial<Tab> = {}): Tab {
  return { id, spaceId: "home", url: "https://example.org/", ...extra } as Tab;
}

test("duplicate popup references collapse without losing adjacent tabs or matching URLs", () => {
  const home = space("home", ["a", "w1", "w1", "b"]);
  const tabs = { a: tab("a"), w1: tab("w1"), b: tab("b") };
  restoreOrder([home], tabs, []);
  assert.deepEqual(home.tabIds, ["a", "w1", "b"]);
  assert.deepEqual(home.tabIds.filter((id) => id !== "w1"), ["a", "b"]);
});

test("restore keeps each tab in its own space and recovers unlisted pages", () => {
  const home = space("home", ["other", "missing", "pin", "star"]);
  const work = space("work", ["other"]);
  home.pinnedIds = ["pin", "pin"];
  const tabs = {
    other: tab("other", { spaceId: "work" }),
    pin: tab("pin", { pinned: true }),
    star: tab("star", { essential: true }),
    lost: tab("lost"),
  };
  assert.deepEqual(restoreOrder([home, work], tabs, ["star", "star"]), ["star"]);
  assert.deepEqual(home.pinnedIds, ["pin"]);
  assert.deepEqual(home.tabIds, ["lost"]);
  assert.deepEqual(work.tabIds, ["other"]);
});
