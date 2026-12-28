// End-to-end Marionette smoke test for ported Zen Browser features in Zenith
// (Milestones 1, 2, and 3).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const bin = process.env.ZENITH_FIREFOX_BIN || "apps/desktop/engine/obj-zenith/dist/bin/firefox.exe";
const profile = await mkdtemp(join(tmpdir(), "zenith-zen-features-"));
const sampleModDir = join(profile, "sample-zen-mod");

async function run(test) {
  const proc = spawn(bin, ["-headless", "-no-remote", "-profile", profile, "-marionette"], {
    windowsHide: true,
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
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
    const evaluate = (script, args = []) =>
      command("WebDriver:ExecuteScript", {
        script: "const w = window.wrappedJSObject; const b = w.gBrowser; " + script,
        args,
        sandbox: "system",
        newSandbox: true,
      });
    for (let i = 0; i < 60 && !(await evaluate("return !!w.ZenithBoosts && !!w.ZenithMods")); i++) {
      await wait(100);
    }
    assert.ok(await evaluate("return !!w.ZenithCompactMode && !!w.ZenithSplitView && !!w.ZenithMods && !!w.ZenithBoosts"), "Zenith feature controllers missing");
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
  await mkdir(sampleModDir, { recursive: true });
  await writeFile(
    join(sampleModDir, "theme.json"),
    JSON.stringify({
      id: "smoke-test-mod",
      name: "Smoke Test Mod",
      description: "Verifies Zen Mod loader CSS & preferences",
      author: "ZenithTest",
      version: "1.0.0",
    })
  );
  await writeFile(
    join(sampleModDir, "chrome.css"),
    ":root { --zen-smoke-mod-loaded: 42px; }\n"
  );
  await writeFile(
    join(sampleModDir, "preferences.json"),
    JSON.stringify([
      {
        property: "zen.mod.smoke.enabled",
        label: "Smoke Toggle",
        type: "checkbox",
        defaultValue: true,
      },
      {
        property: "zen.mod.smoke.size",
        label: "Smoke Size",
        type: "string",
        defaultValue: "14px",
      },
    ])
  );

  await writeFile(
    join(profile, "user.js"),
    [
      'user_pref("marionette.port", 0);',
      'user_pref("browser.shell.checkDefaultBrowser", false);',
      'user_pref("browser.startup.homepage", "about:blank");',
      'user_pref("toolkit.telemetry.shutdownPingSender.enabled", false);',
      'user_pref("browser.newtabpage.enabled", false);',
      'user_pref("extensions.enabledScopes", 1);',
      'user_pref("browser.newtabpage.disableNewTabAsAddon", true);',
      'user_pref("zenith.welcome.seen", true);',
    ].join("\n")
  );

  await run(async evaluate => {
    // 1. Milestone 1: Compact Mode, sidebar placement, Mica/tokens, Floating URL bar
    const m1 = await evaluate(`
      const root = w.document.documentElement;
      const cs = w.getComputedStyle(root);
      const tokenOk = Boolean(cs.getPropertyValue("--zen-primary-color").trim()) &&
                      Boolean(cs.getPropertyValue("--zen-native-inner-radius").trim());
      w.ZenithCompactMode.enable();
      const compactOn = root.getAttribute("zenith-compact-mode") === "true" &&
                        root.getAttribute("zen-compact-mode") === "true";
      w.ZenithCompactMode.toggleSidebarSide();
      const rightSide = root.getAttribute("zenith-right-side") === "true" &&
                        root.getAttribute("zen-right-side") === "true";
      w.ZenithCompactMode.toggleSidebarSide();
      w.ZenithCompactMode.disable();
      const compactOff = !root.hasAttribute("zenith-compact-mode");
      const hasUrlbarScrim = !!w.document.getElementById("zenith-urlbar-scrim");
      const hasCopyBtn = !!w.document.getElementById("zenith-copy-url-btn");
      return { tokenOk, compactOn, rightSide, compactOff, hasUrlbarScrim, hasCopyBtn };
    `);
    assert.deepEqual(m1, {
      tokenOk: true,
      compactOn: true,
      rightSide: true,
      compactOff: true,
      hasUrlbarScrim: true,
      hasCopyBtn: true,
    });

    // Regression: floating URL bar must promote #urlbar itself to the top layer,
    // center on the window, stack .urlbarView below the input, and render one
    // unified 15px rounded card (no split-popover square top corners).
    const floatingUrlbar = await evaluate(`
      return (async () => {
        const urlbar = w.gURLBar;
        const input = urlbar.querySelector(".urlbar-input-container");
        const view = urlbar.querySelector(".urlbarView");
        const bg = urlbar.querySelector(".urlbar-background");
        const viewBg = urlbar.querySelector(".urlbarView-background");
        const scrim = w.document.getElementById("zenith-urlbar-scrim");

        urlbar.focus();
        urlbar.value = "zen";
        urlbar.startQuery({ allowAutofill: false });
        for (let i = 0; i < 40 && !urlbar.hasAttribute("open"); i++) {
          await new Promise(r => w.setTimeout(r, 50));
        }
        await new Promise(r => w.requestAnimationFrame(() => w.requestAnimationFrame(r)));
        w.ZenithUrlbar.refresh();
        await new Promise(r => w.requestAnimationFrame(() => w.requestAnimationFrame(r)));

        const rect = urlbar.getBoundingClientRect();
        const inputRect = input.getBoundingClientRect();
        const viewRect = view.getBoundingClientRect();
        const bgStyle = w.getComputedStyle(bg);
        const viewBgStyle = w.getComputedStyle(viewBg);
        const viewVisible = w.getComputedStyle(view).display !== "none" && !urlbar.hasAttribute("noresults");

        const openState = {
          isOpen: urlbar.hasAttribute("open"),
          isFloating: urlbar.getAttribute("zenith-floating") === "true",
          urlbarInTopLayer: urlbar.matches(":popover-open"),
          viewNotSplitPopover: !view.hasAttribute("popover"),
          scrimActive: scrim.getAttribute("active") === "true",
          centeredOnWindow: Math.abs((rect.left + rect.width / 2) - w.innerWidth / 2) <= 3,
          inputVisibleAndTall: inputRect.height >= 58,
          viewStackedBelowInput: !viewVisible || viewRect.top >= inputRect.bottom - 1,
          bgNoClip: bgStyle.clipPath === "none",
          bgTopRadius: bgStyle.borderTopLeftRadius,
          bgBottomRadius: bgStyle.borderBottomLeftRadius,
          splitViewBgHidden: viewBgStyle.display === "none",
        };

        urlbar.view.close();
        urlbar.blur();
        await new Promise(r => w.requestAnimationFrame(r));
        const closedState = {
          urlbarClosed: !urlbar.matches(":popover-open"),
          urlbarPopoverRemoved: !urlbar.hasAttribute("popover"),
          viewPopoverRestored: view.getAttribute("popover") === "manual",
          scrimInactive: !scrim.hasAttribute("active"),
        };

        return { openState, closedState, debug: { rect: { left: rect.left, width: rect.width, top: rect.top }, winW: w.innerWidth, inputH: inputRect.height, viewTop: viewRect.top, inputBottom: inputRect.bottom } };
      })();
    `);
    assert.deepEqual(
      floatingUrlbar.openState,
      {
        isOpen: true,
        isFloating: true,
        urlbarInTopLayer: true,
        viewNotSplitPopover: true,
        scrimActive: true,
        centeredOnWindow: true,
        inputVisibleAndTall: true,
        viewStackedBelowInput: true,
        bgNoClip: true,
        bgTopRadius: "15px",
        bgBottomRadius: "15px",
        splitViewBgHidden: true,
      },
      JSON.stringify(floatingUrlbar.debug)
    );
    assert.deepEqual(floatingUrlbar.closedState, {
      urlbarClosed: true,
      urlbarPopoverRemoved: true,
      viewPopoverRestored: true,
      scrimInactive: true,
    });

    // Regression: fresh-profile vertical sidebar must actually collapse in width
    // (no inline width stuck on <sidebar-main>) and re-expand cleanly.
    const sidebarCollapse = await evaluate(`
      return (async () => {
        const root = w.document.documentElement;
        const sc = w.document.getElementById("sidebar-container");
        const sm = sc.querySelector("sidebar-main");
        const initialExpanded = sm.hasAttribute("expanded") && root.getAttribute("zen-sidebar-expanded") === "true";
        const initialWidth = Math.round(sc.getBoundingClientRect().width);
        await w.SidebarController.handleToolbarButtonClick();
        await w.SidebarController.waitUntilStable();
        const collapsedExpandedAttr = sm.hasAttribute("expanded");
        const collapsedRootAttr = root.hasAttribute("zen-sidebar-expanded");
        const collapsedInlineWidth = sm.style.width;
        const collapsedWidth = Math.round(sc.getBoundingClientRect().width);
        await w.SidebarController.handleToolbarButtonClick();
        await w.SidebarController.waitUntilStable();
        const reexpanded = sm.hasAttribute("expanded") && root.getAttribute("zen-sidebar-expanded") === "true";
        const reexpandedWidth = Math.round(sc.getBoundingClientRect().width);
        return {
          initialExpanded,
          initialWidthOk: initialWidth >= 200,
          collapsedExpandedAttr,
          collapsedRootAttr,
          collapsedInlineWidth,
          collapsedWidthOk: collapsedWidth > 0 && collapsedWidth < 110,
          reexpanded,
          reexpandedWidthOk: reexpandedWidth >= 200,
        };
      })();
    `);
    assert.deepEqual(sidebarCollapse, {
      initialExpanded: true,
      initialWidthOk: true,
      collapsedExpandedAttr: false,
      collapsedRootAttr: false,
      collapsedInlineWidth: "",
      collapsedWidthOk: true,
      reexpanded: true,
      reexpandedWidthOk: true,
    });
    console.log("PASS Milestone 1: tokens/aliases, Compact Mode, sidebar collapse/expand, right-side sidebar, floating URL bar chrome");

    // 2. Milestone 2: <zen-folder>, 4-pane Split View, Glance, Tab Unloader
    await evaluate(`
      w._m2t1 = b.addTrustedTab("about:robots");
      w._m2t2 = b.addTrustedTab("about:mozilla");
      w._m2t3 = b.addTrustedTab("about:buildconfig");
      w._m2t4 = b.addTrustedTab("about:license");
      return true;
    `);
    for (let i = 0; i < 60 && !(await evaluate("return w._m2t4.linkedBrowser.currentURI.spec === 'about:license'")); i++) {
      await wait(50);
    }
    const m2 = await evaluate(`
      const t1 = w._m2t1, t2 = w._m2t2, t3 = w._m2t3, t4 = w._m2t4;

      const folder = w.ZenithFolders.createFolder([t1, t2], { label: "Docs" });
      const folderTag = folder?.tagName;
      const folderHasIcon = !!folder?.querySelector(".zen-folder-icon svg");
      const folderCount = folder?.querySelector(".zen-folder-count")?.textContent;
      const tabGroupLink = t1.group === folder;

      const split = w.ZenithSplitView.createSplit([t1, t2, t3, t4], "grid");
      const splitCount = split?.tabs.length;
      const splitAttr = w.document.getElementById("tabbrowser-tabpanels").getAttribute("zenith-split-view") === "true";
      const splitters = w.document.querySelectorAll(".zenith-split-splitter").length;
      w.ZenithSplitView.setLayout(split, "horizontal");
      const horizSplitters = w.document.querySelectorAll(".zenith-split-splitter").length;
      w.ZenithSplitView.unsplitGroup(split);
      const unsplitOk = !w.document.getElementById("tabbrowser-tabpanels").hasAttribute("zenith-split-view");

      w.ZenithGlance.open("https://example.com/");
      const glanceOpened = w.ZenithGlance.isOpen();
      const railBtns = w.document.querySelectorAll(".zenith-glance-rail-btn").length;
      w.ZenithGlance.close();

      b.selectedTab = t1;
      const unloaded = w.ZenithTabUnloader.unloadTab(t4);
      const unloadedAttr = t4.getAttribute("zenith-unloaded") === "true";

      return {
        folderTag,
        folderHasIcon,
        folderCount,
        tabGroupLink,
        splitCount,
        splitAttr,
        splitters,
        horizSplitters,
        unsplitOk,
        glanceOpened,
        railBtns,
        unloaded,
        unloadedAttr,
      };
    `);
    assert.deepEqual(m2, {
      folderTag: "zen-folder",
      folderHasIcon: true,
      folderCount: "2",
      tabGroupLink: true,
      splitCount: 4,
      splitAttr: true,
      splitters: 2,
      horizSplitters: 3,
      unsplitOk: true,
      glanceOpened: true,
      railBtns: 4,
      unloaded: true,
      unloadedAttr: true,
    });
    console.log("PASS Milestone 2: <zen-folder>, 4-pane grid/horizontal Split View, Glance rail, Tab Unloader");

    // 3. Milestone 3: Theme Engine contrast/mesh, Zen Mods local import + CSS/prefs, Per-site Boosts
    const m3 = await evaluate(
      `
      return (async () => {
        const modDir = arguments[0];
        w.ZenithThemeEngine.applySpace({
          color: "#1b2a4a",
          stops: ["#1b2a4a", "#4a2545"],
          opacity: 65,
          grain: 30,
          style: "radial",
        });
        const root = w.document.documentElement;
        const themeDark = root.getAttribute("zen-should-be-dark-mode") === "true";
        const radialApplied = root.style.getPropertyValue("--zw-theme").includes("radial-gradient");

        const installed = await w.ZenithMods.installFromLocalDir(modDir);
        const modCssVal = w.getComputedStyle(root).getPropertyValue("--zen-smoke-mod-loaded").trim();
        const prefBool = Services.prefs.getBoolPref("zen.mod.smoke.enabled", false);
        const prefVar = root.style.getPropertyValue("--zen-mod-smoke-size").trim();

        // Verify Mods pane renders inside Zenith Settings
        w.ZenithChrome.openSettings("mods");
        for (let i = 0; i < 50 && !Services.wm.getMostRecentWindow("Zenith:Settings")?.gZenithSettingsWindow; i++) {
          await new Promise(r => w.setTimeout(r, 100));
        }
        const sw = Services.wm.getMostRecentWindow("Zenith:Settings");
        await new Promise(r => w.setTimeout(r, 200));
        const modRenderedInSettings = sw.document.getElementById("zenith-mods-list").textContent.includes("Smoke Test Mod");
        sw.close();

        await w.ZenithMods.setModEnabled(installed.id, false);
        const modCssAfterDisable = w.getComputedStyle(root).getPropertyValue("--zen-smoke-mod-loaded").trim();
        await w.ZenithMods.removeMod(installed.id);

        // Per-site Boosts persistence
        await w.ZenithBoosts.service.saveBoost("example.com", {
          enabled: true,
          css: "body { background: #111; }",
          js: "console.log('hi');",
          jsEnabled: false,
          zappedSelectors: ["#ad-banner"],
        });
        const loadedBoost = await w.ZenithBoosts.service.getBoost("example.com");
        await w.ZenithBoosts.service.deleteBoost("example.com");
        const deletedBoost = await w.ZenithBoosts.service.getBoost("example.com");

        return {
          themeDark,
          radialApplied,
          modCssVal,
          prefBool,
          prefVar,
          modRenderedInSettings,
          modCssAfterDisable,
          boostCss: loadedBoost?.css,
          boostZaps: loadedBoost?.zappedSelectors?.length,
          boostJsOptIn: loadedBoost?.jsEnabled,
          deletedBoost: deletedBoost === null,
        };
      })();
      `,
      [sampleModDir]
    );
    assert.deepEqual(m3, {
      themeDark: true,
      radialApplied: true,
      modCssVal: "42px",
      prefBool: true,
      prefVar: "14px",
      modRenderedInSettings: true,
      modCssAfterDisable: "",
      boostCss: "body { background: #111; }",
      boostZaps: 1,
      boostJsOptIn: false,
      deletedBoost: true,
    });
    console.log("PASS Milestone 3: Theme Engine contrast/mesh, Zen Mods CSS/prefs/Settings UI, Per-Site Boosts");
  });
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
