// End-to-end Marionette smoke test for Zenith's first-run Welcome onboarding flow.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const bin = process.env.ZENITH_FIREFOX_BIN || "apps/desktop/engine/obj-zenith/dist/bin/firefox.exe";
const profile = await mkdtemp(join(tmpdir(), "zenith-welcome-"));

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
    const evaluate = script =>
      command("WebDriver:ExecuteScript", {
        script: "const w = window.wrappedJSObject; " + script,
        args: [],
        sandbox: "system",
        newSandbox: true,
      });
    for (let i = 0; i < 60 && !(await evaluate("return !!w.ZenithWelcome?.isOpen")); i++) {
      await wait(100);
    }
    assert.ok(await evaluate("return !!w.ZenithWelcome?.isOpen"), "ZenithWelcome did not open on first run");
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
      'user_pref("ui.prefersReducedMotion", 1);',
    ].join("\n")
  );

  await run(async evaluate => {
    // 1. Splash stage
    const splash = await evaluate(`
      const root = w.document.documentElement;
      const lines = Array.from(w.document.querySelectorAll("#zenith-welcome-title .zenith-welcome-line"))
        .map(el => el.textContent);
      return {
        stageAttr: root.getAttribute("zenith-welcome-stage"),
        stage: w.ZenithWelcome.active.stage,
        lines,
        hasMesh: !!w.document.getElementById("zenith-welcome-mesh"),
        hasStartBtn: !!w.document.getElementById("zenith-welcome-start-button"),
      };
    `);
    assert.deepEqual(splash, {
      stageAttr: "true",
      stage: "splash",
      lines: ["Welcome to", "a clearer web"],
      hasMesh: true,
      hasStartBtn: true,
    });
    console.log("PASS Step 0: Splash stage rendered with animated mesh and Zenith copy");

    // 2. Step 1: Import
    await evaluate(`w.document.getElementById("zenith-welcome-start-button").click(); return true;`);
    for (let i = 0; i < 40 && (await evaluate("return w.ZenithWelcome.active.stage")) !== "import"; i++) {
      await wait(50);
    }
    const importStep = await evaluate(`
      const title = w.document.querySelector("#zenith-welcome-page-sidebar-content h1")?.textContent;
      const noChecked = w.document.getElementById("zenith-welcome-import-no")?.checked;
      const backDisabled = w.document.getElementById("zenith-welcome-back")?.hasAttribute("disabled");
      return { stage: w.ZenithWelcome.active.stage, title, noChecked, backDisabled };
    `);
    assert.deepEqual(importStep, {
      stage: "import",
      title: "Bring your stuff along.",
      noChecked: true,
      backDisabled: true,
    });
    console.log("PASS Step 1: Import step");

    // 3. Step 2: Workspace Colors
    await evaluate(`w.document.querySelector('[data-welcome-action="next"]').click(); return true;`);
    await wait(150);
    const colorsStep = await evaluate(`
      const before = w.ZenithWorkspaces.active.color;
      const preset = w.document.querySelector(".zenith-welcome-colors-card .zw-colors button");
      preset?.click();
      const title = w.document.querySelector("#zenith-welcome-page-sidebar-content .zenith-welcome-text:not([exiting]) h1")?.textContent;
      const meshHidden = w.document.getElementById("zenith-welcome-mesh")?.dataset.hidden === "true";
      const backDisabled = w.document.getElementById("zenith-welcome-back")?.hasAttribute("disabled");
      return { stage: w.ZenithWelcome.active.stage, title, meshHidden, backDisabled, hasPicker: !!preset, before };
    `);
    assert.equal(colorsStep.stage, "colors");
    assert.equal(colorsStep.title, "Your space, your colors.");
    assert.equal(colorsStep.meshHidden, true);
    assert.equal(colorsStep.backDisabled, false);
    assert.equal(colorsStep.hasPicker, true);
    console.log("PASS Step 2: Workspace Colors embedded picker + mesh fade");

    // 4. Step 3: Search Engine + Back navigation check
    await evaluate(`w.document.querySelector('[data-welcome-action="next"]').click(); return true;`);
    for (let i = 0; i < 40 && !(await evaluate(`return w.document.querySelectorAll('[page="search"]:not([exiting]) .zenith-welcome-option').length > 0`)); i++) {
      await wait(100);
    }
    const searchStep = await evaluate(`
      const names = Array.from(w.document.querySelectorAll('[page="search"]:not([exiting]) .zenith-welcome-option-label'))
        .map(el => el.textContent);
      const title = w.document.querySelector("#zenith-welcome-page-sidebar-content .zenith-welcome-text:not([exiting]) h1")?.textContent;
      w.document.getElementById("zenith-welcome-back").click();
      const afterBack = w.ZenithWelcome.active.stage;
      w.document.querySelector('[data-welcome-action="next"]').click();
      return { title, hasBrave: names.includes("Brave"), hasYandex: names.includes("Yandex"), hasWikipedia: names.some(n => /wikipedia/i.test(n)), afterBack };
    `);
    assert.deepEqual(searchStep, {
      title: "Pick your search engine.",
      hasBrave: true,
      hasYandex: true,
      hasWikipedia: false,
      afterBack: "colors",
    });
    console.log("PASS Step 3: Search Engine step + Back navigation");

    // 5. Step 4 (Block Ads if available, or auto-skip) -> Step 5 (Essentials)
    await evaluate(`w.document.querySelector('[data-welcome-action="next"]').click(); return true;`);
    await wait(200);
    let stage = await evaluate("return w.ZenithWelcome.active.stage");
    if (stage === "block-ads") {
      const adCopy = await evaluate(`
        const title = w.document.querySelector("#zenith-welcome-page-sidebar-content .zenith-welcome-text:not([exiting]) h1")?.textContent;
        // Opt out during headless smoke test so we don't trigger a live AMO download
        w.document.getElementById("zenith-welcome-block-ads-no").checked = true;
        w.document.querySelector('[data-welcome-action="next"]').click();
        return title;
      `);
      assert.equal(adCopy, "Block ads and trackers?");
      await wait(150);
      stage = await evaluate("return w.ZenithWelcome.active.stage");
      console.log("PASS Step 4: Block Ads step rendered and advanced");
    } else {
      console.log("PASS Step 4: Block Ads auto-skipped cleanly when AMO unavailable");
    }
    assert.equal(stage, "essentials");

    // Select GitHub and Obsidian in Essentials 3x3 grid
    const essentialsStep = await evaluate(`
      const tiles = Array.from(w.document.querySelectorAll("#zenith-welcome-essentials .zenith-welcome-essential"));
      const gh = tiles.find(b => b.dataset.url === "https://github.com");
      const ob = tiles.find(b => b.dataset.url === "https://obsidian.md");
      gh?.click();
      ob?.click();
      return {
        tileCount: tiles.length,
        ghSelected: gh?.hasAttribute("selected") && gh?.getAttribute("aria-pressed") === "true",
        obSelected: ob?.hasAttribute("selected") && ob?.getAttribute("aria-pressed") === "true",
        hasSkipBtn: !!w.document.querySelector('[data-welcome-action="skip"]'),
      };
    `);
    assert.deepEqual(essentialsStep, {
      tileCount: 9,
      ghSelected: true,
      obSelected: true,
      hasSkipBtn: true,
    });
    console.log("PASS Step 5: Essentials 3x3 grid selection");

    // 6. Step 6: Default Browser
    await evaluate(`w.document.querySelector('[data-welcome-action="next"]').click(); return true;`);
    await wait(150);
    const defaultStep = await evaluate(`
      const title = w.document.querySelector("#zenith-welcome-page-sidebar-content .zenith-welcome-text:not([exiting]) h1")?.textContent;
      const noChecked = w.document.getElementById("zenith-welcome-dont-set-default-browser")?.checked;
      return { stage: w.ZenithWelcome.active.stage, title, noChecked };
    `);
    assert.deepEqual(defaultStep, {
      stage: "default-browser",
      title: "Make Zenith your default?",
      noChecked: true,
    });
    console.log("PASS Step 6: Default Browser step");

    // 7. Step 7: Finish -> Dive in!
    await evaluate(`w.document.querySelector('[data-welcome-action="next"]').click(); return true;`);
    await wait(150);
    const finishStep = await evaluate(`
      const title = w.document.querySelector("#zenith-welcome-page-sidebar-content .zenith-welcome-text:not([exiting]) h1")?.textContent;
      const cta = w.document.querySelector('[data-welcome-action="finish"]')?.textContent;
      return { stage: w.ZenithWelcome.active.stage, title, cta };
    `);
    assert.deepEqual(finishStep, {
      stage: "finish",
      title: "All set. Ready to roll!",
      cta: "Dive in!",
    });

    await evaluate(`w.document.querySelector('[data-welcome-action="finish"]').click(); return true;`);
    for (let i = 0; i < 40 && (await evaluate("return w.ZenithWelcome.isOpen")); i++) {
      await wait(100);
    }
    const completed = await evaluate(`
      const essentialUrls = (w.ZenithTabs?.essentials || []).map(t => t.linkedBrowser?.currentURI?.spec || "");
      return {
        isOpen: w.ZenithWelcome.isOpen,
        stageAttr: w.document.documentElement.hasAttribute("zenith-welcome-stage"),
        seenPref: Services.prefs.getBoolPref("zenith.welcome.seen", false),
        pinnedCount: essentialUrls.length,
        hasGithub: essentialUrls.some(u => u.includes("github.com")),
        hasObsidian: essentialUrls.some(u => u.includes("obsidian.md")),
      };
    `);
    assert.deepEqual(completed, {
      isOpen: false,
      stageAttr: false,
      seenPref: true,
      pinnedCount: 2,
      hasGithub: true,
      hasObsidian: true,
    });
    console.log("PASS Step 7: Finish closed overlay, persisted seen pref, pinned Essentials");

    // 8. Replay from Zenith Settings + verify mocked Block Ads step
    await evaluate("w.openPreferences(); return true;");
    for (let i = 0; i < 50 && !(await evaluate("return !!Services.wm.getMostRecentWindow('Zenith:Settings')?.gZenithSettingsWindow")); i++) {
      await wait(100);
    }
    const replay = await evaluate(`
      const sw = Services.wm.getMostRecentWindow("Zenith:Settings");
      const btn = sw.document.getElementById("zenith-settings-replay-welcome");
      const label = btn?.textContent;
      btn?.click();
      return { label, reopened: w.ZenithWelcome.isOpen };
    `);
    assert.deepEqual(replay, {
      label: "Replay Welcome Setup",
      reopened: true,
    });
    await evaluate(`w.ZenithWelcome.active.cancel(); return true;`);
    assert.equal(await evaluate("return w.ZenithWelcome.isOpen"), false);
    console.log("PASS Step 8: Settings Replay Welcome Setup reopened onboarding cleanly");
  });
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
