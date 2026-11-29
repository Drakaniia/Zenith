import { strict as assert } from "node:assert";
import { test } from "node:test";
import { popupNativeMenu } from "./native-menu.ts";

test("native popup forwards client coordinates and snapshot, returning selection, dismissal or error", async (t) => {
  const items = [{ label: "Folder", children: [{ id: 1, label: "Open" }] }];
  const selection = { id: 1, mods: { ctrl: true, shift: false, alt: false, middle: false } };
  let reply: typeof selection | null = selection;
  let fail = false;
  const invoke = t.mock.fn(async (cmd: string, args: unknown) => {
    assert.equal(cmd, "chrome_popup_menu");
    assert.deepEqual(args, { x: 49.5, y: 26, items });
    if (fail) throw new Error("menu unavailable");
    return reply;
  });
  const prev = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
  t.after(() => {
    if (prev) Object.defineProperty(globalThis, "window", prev);
    else Reflect.deleteProperty(globalThis, "window");
  });
  assert.deepEqual(await popupNativeMenu(49.5, 26, items), selection);
  reply = null;
  assert.equal(await popupNativeMenu(49.5, 26, items), null);
  fail = true;
  await assert.rejects(popupNativeMenu(49.5, 26, items), /menu unavailable/);
  assert.equal(invoke.mock.callCount(), 3);
});
