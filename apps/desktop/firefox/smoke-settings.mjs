// Smoke test for Zenith Settings (adapted from Zen Browser's settings architecture).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const bin = process.env.ZENITH_FIREFOX_BIN || "apps/desktop/engine/obj-zenith/dist/bin/firefox.exe";
const profile = await mkdtemp(join(tmpdir(), "zenith-settings-"));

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
    const evaluate = script => command("WebDriver:ExecuteScript", {
      script: "const w = window.wrappedJSObject; " + script,
      args: [], sandbox: "system", newSandbox: true,
    });
    for (let i = 0; i < 50 && !(await evaluate("return !!w.ZenithChrome?.openSettings")); i++) await wait(100);
    assert.ok(await evaluate("return !!w.ZenithChrome?.openSettings"), "ZenithChrome.openSettings missing");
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
    'user_pref("toolkit.telemetry.shutdownPingSender.enabled", false);',
    'user_pref("browser.newtabpage.enabled", false);',
    'user_pref("extensions.enabledScopes", 1);',
    'user_pref("browser.newtabpage.disableNewTabAsAddon", true);',
    'user_pref("zenith.welcome.seen", true);',
  ].join("\n"));

  await run(async evaluate => {
    await evaluate("w.openPreferences(); return true;");
    for (let i = 0; i < 60 && !(await evaluate("return !!Services.wm.getMostRecentWindow('Zenith:Settings')?.gZenithSettingsWindow")); i++) {
      await wait(100);
    }
    const state = await evaluate(`
      return (async () => {
        const sw = Services.wm.getMostRecentWindow("Zenith:Settings");
        const ctrl = sw?.gZenithSettingsWindow;
        if (!ctrl) return null;
        ctrl.showPane("workspaces");
        const activePane = ctrl.activePane;
        const toggle = sw.document.querySelector('[data-pref="zenith.workspaces.routeContainers"]');
        await toggle.updateComplete;
        const before = Services.prefs.getBoolPref("zenith.workspaces.routeContainers");
        (toggle.buttonEl || toggle).click();
        await toggle.updateComplete;
        const after = Services.prefs.getBoolPref("zenith.workspaces.routeContainers");
        const filter = sw.document.getElementById("zenith-settings-filter");
        filter.value = "widevine";
        filter.dispatchEvent(new sw.Event("input"));
        const mediaVisible = !sw.document.getElementById("zenith-settings-pane-media").hidden;
        filter.value = "";
        filter.dispatchEvent(new sw.Event("input"));
        ctrl.showPane("advanced");
        const { ZenithUpdateService } = ChromeUtils.importESModule(
          "resource://zenith/updates/ZenithUpdateService.sys.mjs"
        );
        const updateBtn = sw.document.getElementById("zenith-settings-update-btn");
        const buildInfo = sw.document.getElementById("zenith-settings-build-info").textContent;
        const updateStatus = sw.document.getElementById("zenith-settings-update-status").textContent;
        sw.close();
        return {
          activePane,
          before,
          after,
          mediaVisible,
          updateVersion: ZenithUpdateService.currentVersion,
          hasUpdateBtn: !!updateBtn,
          buildInfoHasZenith: buildInfo.startsWith("Zenith " + ZenithUpdateService.currentVersion),
          hasUpdateStatus: updateStatus.includes(ZenithUpdateService.currentVersion),
        };
      })();
    `);
    const branding = await readFile(
      "apps/desktop/firefox/src/browser/branding/zenith/pref/firefox-branding.js",
      "utf8"
    );
    const expectedVersion = branding.match(/pref\("zenith\.app\.version",\s*"([^"]+)"\)/)?.[1];
    assert.ok(expectedVersion, "Could not read zenith.app.version from firefox-branding.js");
    assert.deepEqual(state, {
      activePane: "workspaces",
      before: false,
      after: true,
      mediaVisible: true,
      updateVersion: expectedVersion,
      hasUpdateBtn: true,
      buildInfoHasZenith: true,
      hasUpdateStatus: true,
    });
    console.log("PASS Zenith Settings window, pane switching, pref toggle, search filter, and Updates card");
  });
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
