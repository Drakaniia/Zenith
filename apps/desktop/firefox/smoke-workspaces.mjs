// Run against a built Zenith with a disposable Firefox profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const bin = process.env.ZENITH_FIREFOX_BIN || "apps/desktop/engine/obj-zenith/dist/bin/firefox.exe";
const profile = await mkdtemp(join(tmpdir(), "zenith-workspaces-"));

// Marionette exposes a local, length-prefixed JSON protocol. Use the port
// announced by this child only, never attach to an existing browser.
async function run(test) {
  const proc = spawn(bin, ["-headless", "-no-remote", "-profile", profile,
    "-marionette"], {
    windowsHide: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
  });
  let socket;
  const exited = once(proc, "exit");
  const timeout = setTimeout(() => proc.kill(), 90000);
  try {
    let log = "";
    let port;
    const scan = chunk => {
      log = (log + chunk).slice(-6000);
      port ||= log.match(/Marionette\s+INFO\s+Listening on port (\d+)/)?.[1];
    };
    proc.stdout.on("data", scan);
    proc.stderr.on("data", scan);
    for (let i = 0; i < 300 && !port && proc.exitCode === null; i++) await wait(50);
    assert.ok(port, "Marionette did not start. " + log);
    socket = createConnection({ host: "127.0.0.1", port: Number(port) });
    const packets = socket[Symbol.asyncIterator]();
    let bytes = Buffer.alloc(0);
    async function receive() {
      for (;;) {
        const colon = bytes.indexOf(58);
        if (colon >= 0) {
          const length = Number(bytes.subarray(0, colon).toString());
          const end = colon + 1 + length;
          if (bytes.length >= end) {
            const packet = JSON.parse(bytes.subarray(colon + 1, end).toString());
            bytes = bytes.subarray(end);
            return packet;
          }
        }
        const chunk = await packets.next();
        if (chunk.done) throw new Error("Browser disconnected. " + log);
        bytes = Buffer.concat([bytes, chunk.value]);
      }
    }
    let seq = 0;
    async function command(name, params = {}) {
      const json = JSON.stringify([0, ++seq, name, params]);
      socket.write(Buffer.byteLength(json) + ":" + json);
      const [, id, error, result] = await receive();
      assert.equal(id, seq);
      if (error) throw new Error(error.message + "\n" + error.stacktrace);
      return result?.value;
    }
    await receive();
    await command("WebDriver:NewSession", { capabilities: { alwaysMatch: {} } });
    await command("Marionette:SetContext", { value: "chrome" });
    const evaluate = script => command("WebDriver:ExecuteScript", {
      script: "const w = window.wrappedJSObject; const ws = w.ZenithWorkspaces, b = w.gBrowser; " + script,
      args: [], sandbox: "system", newSandbox: true,
    });
    for (let i = 0; i < 50 && !(await evaluate("return !!ws")); i++) await wait(100);
    assert.ok(await evaluate("return !!ws"), await evaluate(`return JSON.stringify([
      !!w.ZenithChrome, w.document.readyState, Services.console.getMessageArray()
        .map(m => m.message).filter(m => /zenith|workspace/i.test(m)).slice(-5)])`));
    await test(evaluate);
    await command("Marionette:Quit", { flags: ["eAttemptQuit"] });
    const [code] = await exited;
    assert.equal(code, 0, "Firefox did not shut down cleanly. " + log.slice(-1200));
  } finally {
    clearTimeout(timeout);
    socket?.destroy();
    if (proc.exitCode === null) proc.kill();
    await exited;
  }
}

try {
  await writeFile(join(profile, "user.js"), [
    'user_pref("marionette.port", 0);',
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("browser.startup.homepage", "about:blank");',
    'user_pref("browser.sessionstore.interval", 500);',
    'user_pref("toolkit.telemetry.shutdownPingSender.enabled", false);',
    'user_pref("browser.newtabpage.enabled", false);',
    // Keep the test profile isolated from system add-ons. The built-in New
    // Tab extension can block headless shutdown during its first startup.
    'user_pref("extensions.enabledScopes", 1);',
    'user_pref("browser.newtabpage.disableNewTabAsAddon", true);',
    'user_pref("zenith.welcome.seen", true);',
  ].join("\n"));
  await run(async evaluate => {
    assert.deepEqual(await evaluate(`
      const add = w.document.querySelector(".zw-plus");
      const visible = add?.getBoundingClientRect().width > 0;
      const iconRect = w.document.querySelector(".zw-header .zw-mark .zw-glyph:first-child").getBoundingClientRect();
      const nameEl = w.document.querySelector(".zw-header .zw-name");
      const nameRect = nameEl.getBoundingClientRect();
      const aligned = Math.abs((iconRect.y + iconRect.height / 2) - (nameRect.y + nameRect.height / 2)) <= 1;
      add.click();
      return [ws.active.name, ws.spaces.length, visible, aligned, nameEl.textContent];
    `), ["Default", 1, true, true, "Default"]);
    await wait(300);
    assert.equal(await evaluate(`
      const panel = w.document.querySelector(".zw-editor");
      const name = panel.querySelector("input.zw-name");
      name.value = "Research";
      name.dispatchEvent(new w.Event("input"));
      panel.querySelector("select").value = "2";
      panel.querySelector(".zw-icon").click();
      w.document.querySelector('.zw-icons [data-icon="book.svg"]').click();
      panel.querySelectorAll(".zw-colors button")[5].click();
      const visible = panel.querySelector(".zw-primary").getBoundingClientRect().width > 0;
      panel.querySelector(".zw-primary").click();
      return visible;
    `), true);
    await wait(250);
    assert.deepEqual(await evaluate(`
      return [ws.active.name, ws.active.icon, ws.active.color, b.selectedTab.userContextId,
        b.visibleTabs.length, b.tabs.length, Services.prefs.getIntPref("browser.startup.page")];
    `), ["Research", "book.svg", "#57a87a", 2, 1, 2, 3]);
    assert.deepEqual(await evaluate(`
      w.BrowserCommands.openTab();
      const fromCommand = b.selectedTab;
      const explicit = b.addTrustedTab("about:blank", { userContextId: 0 });
      b.pinTab(explicit);
      const shared = b.addTrustedTab("about:blank");
      ws.toggleEssential(shared);
      b.selectedTab = fromCommand;
      w.document.querySelector(".zw-space").click();
      return [ws.active.name, fromCommand.userContextId, explicit.userContextId,
        explicit.hidden, shared.pinned, shared.hidden, b.visibleTabs.length];
    `), ["Default", 2, 0, true, true, false, 2]);
    assert.deepEqual(await evaluate(`
      w.dispatchEvent(new w.KeyboardEvent("keydown", {key:"e", altKey:true, ctrlKey:true}));
      const selected = b.selectedTab;
      const localPin = Array.from(b.tabs).find(t => t.pinned && !ws.essential(t));
      const other = b.addTrustedTab("about:blank");
      b.hideTab(other, "another-owner");
      w.document.querySelector("sidebar-main").dispatchEvent(new w.WheelEvent("wheel", {
        deltaX: -160, bubbles: true, cancelable: true,
      }));
      const back = ws.active.name;
      ws.select(ws.spaces[1].id);
      return [back, ws.active.name, b.selectedTab === selected, !localPin.hidden, other.hidden];
    `), ["Default", "Research", true, true, true]);
    assert.deepEqual(await evaluate(`
      const current = b.selectedTab;
      const dest = ws.spaces[0].id;
      ws.move([current], dest);
      const moved = current.hidden && ws.owner(current) === dest && !b.selectedTab.hidden;
      b.selectedTab = current;
      return [moved, ws.active.id, current.userContextId, b.selectedTab === current];
    `), [true, "default", 2, true]);
    assert.deepEqual(await evaluate(`
      const temp = ws.edit({name: "Temp"});
      const tab = b.selectedTab;
      ws.edit({id:temp, name:"Other"});
      ws.reorder(temp, "default");
      const first = ws.spaces[0].name;
      ws.remove(temp);
      ws.select(ws.spaces[1].id);
      return [first, ws.owner(tab), tab.isOpen, tab.hidden, ws.active.name, ws.spaces.length];
    `), ["Other", "default", true, true, "Research", 2]);
    await evaluate(`
      b.selectedTab = b.addTrustedTab("about:robots");
      return true;
    `);
    await wait(1500);
    console.log("PASS sidebar, editor, containers, pins, shortcuts, wheel, moves and deletion");
  });
  await run(async evaluate => {
    assert.deepEqual(await evaluate(`
      const pins = Array.from(b.tabs).filter(t => t.pinned);
      const name = ws.active.name;
      const original = b.selectedTab;
      ws.select("default");
      const hidden = pins.filter(t => t.hidden).length;
      const shared = pins.filter(t => ws.essential(t) && !t.hidden).length;
      ws.step(1);
      return [name, ws.active.color, pins.length, hidden, shared, b.selectedTab === original,
        original.linkedBrowser.currentURI.spec];
    `), ["Research", "#57a87a", 2, 1, 1, true, "about:robots"]);
    console.log("PASS restart restores workspaces, selected tab, local pins and shared Essentials");
    assert.deepEqual(await evaluate(`
      ws.select("default");
      ws.routeContainers = true;
      w.routedTab = b.addTrustedTab("about:mozilla", {userContextId:2, inBackground:true});
      return [ws.active.name, ws.routeContainers];
    `), ["Default", true]);
    assert.deepEqual(await evaluate(`
      const tab = w.routedTab;
      delete w.routedTab;
      const background = tab?.hidden;
      b.selectedTab = b.addTrustedTab("about:blank", {userContextId:2});
      ws.routeContainers = false;
      return [background, ws.active.name, !tab?.hidden];
    `), [true, "Research", true]);
    assert.deepEqual(await evaluate(`
      const a = b.addTrustedTab("about:blank"), c = b.addTrustedTab("about:blank");
      const group = b.addTabGroup([a, c], {label:"Pair"});
      ws.move([a], "default");
      const grouped = a.hidden && c.hidden && group.tabs.length === 2;
      const first = b.addTrustedTab("about:blank"), second = b.addTrustedTab("about:blank");
      const split = b.addTabSplitView([first, second]);
      ws.move([first], "default");
      const together = first.hidden && second.hidden && split.tabs.length === 2;
      ws.select("default");
      return [grouped, together, !first.hidden && !second.hidden, !a.hidden && !c.hidden];
    `), [true, true, true, true]);
    assert.deepEqual(await evaluate(`
      const shared = Array.from(b.tabs).find(ws.essential);
      ws.toggleEssential(shared);
      const empty = ws.edit({name:"Solo"});
      b.removeTab(b.selectedTab, {animate:false});
      return [ws.active.id === empty, b.visibleTabs.length, b.selectedTab.hidden, ws.hasInactiveTabs];
    `), [true, 1, false, true]);
    console.log("PASS container routing, group and split moves, closing the last visible tab");
    await evaluate("w.testWindow = w.OpenBrowserWindow(); return true;");
    for (let i = 0; i < 80 && !(await evaluate("return !!w.testWindow.ZenithWorkspaces")); i++) {
      await wait(100);
    }
    assert.deepEqual(await evaluate(`
      const second = w.testWindow.ZenithWorkspaces;
      const before = second.active.name;
      const tab = b.selectedTab;
      const project = ws.edit({name:"Writing"}, [tab]);
      const sharedName = second.find(project).name;
      const independent = second.active.name === before && ws.active.id === project;
      const moved = b.selectedTab === tab && b.visibleTabs.length === 1;
      second.remove(project);
      const retained = tab.isOpen && ws.owner(tab) === "default" && !tab.hidden;
      w.testWindow.close();
      delete w.testWindow;
      return [sharedName, independent, moved, retained];
    `), ["Writing", true, true, true]);
    console.log("PASS shared workspace edits, per-window selections and moving into a new workspace");
    await evaluate(`
      const menu = w.document.getElementById("tabContextMenu");
      menu.openPopup(b.selectedTab, "after_start", 0, 0, true);
      return true;
    `);
    await wait(300);
    assert.deepEqual(await evaluate(`
      const item = w.document.getElementById("zenith-toggle-essential");
      const targets = w.document.querySelectorAll("#zenith-move-workspace menuitem").length;
      const visible = item.getBoundingClientRect().height > 0;
      item.doCommand();
      w.document.getElementById("tabContextMenu").hidePopup();
      return [visible, targets, ws.essential(b.selectedTab)];
    `), [true, 4, true]);
    assert.deepEqual(await evaluate(`
      const tab = b.addTrustedTab("about:blank");
      const target = w.document.querySelectorAll(".zw-space")[1];
      const dataTransfer = new w.DataTransfer();
      dataTransfer.mozSetDataAt(w.TAB_DROP_TYPE, tab, 0);
      target.dispatchEvent(new w.DragEvent("drop", {bubbles:true,cancelable:true,dataTransfer}));
      return [ws.owner(tab) === target.dataset.workspace, tab.hidden];
    `), [true, true]);
    console.log("PASS native tab menu and dropping a tab onto a workspace icon");
    assert.deepEqual(await evaluate(`
      const d = w.document;
      d.querySelector(".zw-plus").click();
      d.querySelector(".zw-theme-link").click();
      d.querySelector('.zw-stops [title="Add color"]').click();
      const count = d.querySelectorAll(".zw-dot").length;
      const texture = d.querySelectorAll(".zw-slider input")[3];
      texture.value = 48;
      texture.dispatchEvent(new w.Event("input"));
      d.querySelector(".zw-theme-picker .zw-primary").click();
      const name = d.querySelector(".zw-editor input.zw-name");
      name.value = "Studio";
      name.dispatchEvent(new w.Event("input"));
      d.querySelector(".zw-editor .zw-primary").click();
      return [count, ws.active.stops.length, ws.active.grain,
        Object.keys(w.ZenithWorkspaceAssets.icons).filter(k=>!k.startsWith("ui-")).length,
        w.ZenithWorkspaceAssets.emojis.length];
    `), [2, 2, 48, 87, 1915]);
    assert.deepEqual(await evaluate(`
      const sidebar = w.document.querySelector("sidebar-main");
      function swipe(type, delta) {
        const event = new w.Event("MozSwipeGesture"+type, {cancelable:true});
        Object.assign(event,{DIRECTION_LEFT:1,DIRECTION_RIGHT:2,direction:1,delta});
        sidebar.dispatchEvent(event);
      }
      swipe("Start",0);
      swipe("Update",.4);
      const preview = !!w.document.querySelector(".zw-neighbor");
      swipe("",0);
      swipe("End",0);
      const switched = ws.active.name !== "Studio";
      ws.select(ws.spaces.at(-1).id);
      return [preview || w.matchMedia("(prefers-reduced-motion: reduce)").matches, switched,
        !w.document.querySelector(".zw-neighbor")];
    `), [true,true,true]);
    console.log("PASS icon catalog, gradient editor, grain, swipe preview and commit");
    // Use a unique page title so the library check can distinguish this tab
    // from the earlier restored about:robots tab in Research.
    await evaluate(`w.liveTab = b.selectedTab = b.addTrustedTab("about:buildconfig"); return true;`);
    for (let i = 0; i < 80 && !await evaluate("return w.liveTab.linkedBrowser.currentURI.spec === 'about:buildconfig'"); i++) await wait(100);
    await evaluate(`
      w.contextID = w.liveTab.linkedBrowser.browsingContext.id;
      w.other = w.OpenBrowserWindow();
      return true;
    `);
    for (let i = 0; i < 80 && !await evaluate("return !!w.other.ZenithMirror"); i++) await wait(100);
    assert.deepEqual(await evaluate(`
      const other = w.other;
      other.ZenithMirror.activate();
      const t = other.gBrowser.selectedTab;
      const result = [other.ZenithWorkspaces.active.name, t.linkedBrowser.browsingContext.id === w.contextID,
        t.linkedBrowser.currentURI.spec, w.liveTab.linkedBrowser.currentURI.spec];
      w.ZenithMirror.activate();
      result.push(w.liveTab.linkedBrowser.browsingContext.id === w.contextID);
      return result;
    `), ["Studio", true, "about:buildconfig", "about:blank", true]);
    await evaluate(`
      const a = b.addTrustedTab("about:blank"), c = b.addTrustedTab("about:blank");
      w.group = b.addTabGroup([a,c], {label:"Mirrored"});
      w.extra = b.addTrustedTab("about:blank");
      b.pinTab(w.extra);
      ws.toggleEssential(w.extra);
      return true;
    `);
    await wait(350);
    assert.deepEqual(await evaluate(`
      const peer = w.other.ZenithMirror.find(w.SessionStore.getCustomTabValue(w.extra,"zenith-mirror-id"));
      const grouped = w.other.gBrowser.tabGroups.find(t=>t.label === "Mirrored");
      const state = [!!peer?.pinned, w.other.ZenithWorkspaces.essential(peer), grouped?.tabs.length];
      b.removeTab(w.extra, {animate:false});
      state.push(!peer.isOpen);
      w.other.ZenithMirror.activate();
      w.other.close();
      return state;
    `), [true,true,2,true]);
    await wait(650);
    assert.equal(await evaluate("return w.liveTab.linkedBrowser.browsingContext.id === w.contextID"), true);
    console.log("PASS single live browsing context across focus and window close, mirrored pins and groups");
    assert.deepEqual(await evaluate(`
      const id = ws.active.id;
      ws.edit({id, locked:true});
      ws.locks.observe(null, "idle");
      const protectedTab = w.liveTab.hidden;
      const blocked = ws.edit({id, locked:false}) === null;
      const screen = w.document.querySelector(".zw-locked-screen").clientWidth > 0;
      ws.select("default");
      b.selectedTab = w.liveTab;
      return [ws.locked(id), protectedTab, blocked, screen, b.selectedTab !== w.liveTab,
        w.document.documentElement.hasAttribute("zenith-locked")];
    `), [true,true,true,true,true,true]);
    console.log("PASS idle lock and protected tab selection without invoking OS credentials");
    assert.deepEqual(await evaluate(`
      const d = w.document;
      d.querySelector(".zw-library").click();
      const rows = d.querySelector(".zw-library-list");
      const hidden = !Array.from(rows.querySelectorAll("button:not(.zw-library-heading)"))
        .some(node => node.title === w.liveTab.label);
      const locked = rows.querySelector('button[title="Studio"]')?.textContent;
      d.getElementById("zenith-workspace-panel").hidePopup();
      return [hidden, locked];
    `), [true, "Studio"]);
  });
  await run(async evaluate => {
    assert.deepEqual(await evaluate(`
      const space = ws.spaces.find(item => item.name === "Studio");
      ws.select(space.id);
      return [space.stops.length, space.grain, ws.locked(space.id),
        b.selectedTab.hasAttribute("zenith-guard"), w.document.querySelector(".zw-locked-screen").clientHeight > 0];
    `), [2, 48, true, true, true]);
    console.log("PASS lock and custom theme persist across restart");
  });
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
