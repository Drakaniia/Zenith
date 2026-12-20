import assert from "node:assert/strict";
import { test } from "node:test";
import { NATIVE_MENU_MAX_DEPTH, NATIVE_MENU_MAX_ITEMS } from "../platform/native-menu.ts";
import type { MenuItem } from "../shared/ui/menu";
import { menuSnapshot } from "./menu-snapshot.ts";

test("native rows preserve presentation and dispatch same-named nested actions by ID, not label", () => {
  const calls: unknown[] = [];
  const snapshot = menuSnapshot([
    { label: "Open", checked: true, hint: "Ctrl+O", run: () => calls.push("first") },
    { separator: true },
    { label: "Folder", children: () => [{ label: "Open", run: (mods) => calls.push(mods) }] },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.items)), [
    { label: "Open", checked: true, hint: "Ctrl+O", id: 1 }, { separator: true },
    { label: "Folder", children: [{ label: "Open", id: 2 }] },
  ]);
  assert.deepEqual(calls, []);
  const mods = { ctrl: true, shift: false, alt: false, middle: false };
  snapshot.actions.get(2)!(mods);
  assert.deepEqual(calls, [mods]);
});

test("headings, disabled items, empty submenus and their descendants cannot dispatch", () => {
  const unexpected = () => assert.fail("should never be called");
  const snapshot = menuSnapshot([
    { label: "Section", heading: true, run: unexpected },
    { label: "Inactive", disabled: true, children: unexpected },
    { label: "Empty", children: [] },
  ]);
  assert.equal(snapshot.actions.size, 0);
  assert.ok(snapshot.items.every((item) => item.disabled && !item.id));
});

test("large or cyclic lazy trees stop before reaching IPC rather than silently losing commands", () => {
  const items: MenuItem[] = [{ label: "Loop", children: () => items }];
  assert.throws(() => menuSnapshot(items), RangeError);
  assert.throws(() => menuSnapshot(Array(NATIVE_MENU_MAX_ITEMS + 1).fill({ separator: true })), RangeError);
  let nested: MenuItem[] = [{ label: "Last", run: () => {} }];
  for (let i = 1; i < NATIVE_MENU_MAX_DEPTH; ++i) nested = [{ children: nested }];
  assert.equal(menuSnapshot(nested).actions.size, 1);
});
