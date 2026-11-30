import { mount, unmount } from "svelte";
import GeckoShell from "../features/browser/GeckoShell.svelte";
import { createGeckoHost, isBrowserChrome } from "../platform/gecko-host.ts";
import type { GeckoServices } from "../platform/gecko-types.ts";

// Supplied by Gecko to system-principal chrome scripts, never imported from Node.
declare const Services: GeckoServices;

async function start() {
  if (!isBrowserChrome(window)) return;
  await window.gZenStartup.promiseInitialized; // layout + SessionStore restore (Zen 1.25b)
  if (window.closed || !isBrowserChrome(window) || document.getElementById("zenith-shell")) return;
  const root = document.documentElement;
  const wrapper = document.getElementById("zen-main-app-wrapper");
  if (!wrapper || wrapper.parentElement !== document.body || root.hasAttribute("zen-little-window")) return;
  if (root.getAttribute("chromehidden")?.split(/\s+/).includes("toolbar")) return;
  const host = createGeckoHost(window, Services);
  const target = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
  target.id = "zenith-shell";
  wrapper.before(target); // sibling of the browser chrome, never inside a <browser>
  try {
    const ui = mount(GeckoShell, { target, props: { host } });
    window.addEventListener("unload", () => { void unmount(ui); }, { once: true });
  } catch (e) {
    target.remove();
    throw e;
  }
}

const run = () => { void start().catch(error => console.error("Zenith chrome shell:", error)); };
if (isBrowserChrome(window)) {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run, { once: true });
  else run();
}
