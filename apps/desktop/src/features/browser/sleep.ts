// Tab sleeping (plan section 5): background tabs are first suspended (cheap, state kept in the
// renderer), then fully unloaded after the configured timeout. Tabs playing audio, downloading,
// or shown in split view / Glance are exempt. Under system memory pressure the least recently
// used background tabs are unloaded early.
import { settingsApi } from "../settings/api";
import { tabsApi } from "./api";
import { browser } from "./browser.svelte";
import { settings } from "../settings/settings.svelte";
import { canSleep } from "./tabs";

const SUSPEND_AFTER_MS = 60_000;
const TICK_MS = 30_000;
const PRESSURE_LOAD = 88;

let timer: ReturnType<typeof setInterval> | undefined;

export function startSleepScheduler() {
  clearInterval(timer);
  timer = setInterval(() => void tick(), TICK_MS);
}

export async function tick(now = Date.now()) {
  const s = settings.value;
  const sleepAfter = s.sleepMinutes > 0 ? s.sleepMinutes * 60_000 : Infinity;
  const idle: { id: string; since: number }[] = [];
  for (const tab of Object.values(browser.tabs)) {
    if (!canSleep(browser, tab.id)) continue;
    let since = browser.hiddenAt.get(tab.id);
    if (since === undefined) {
      since = now;
      browser.hiddenAt.set(tab.id, now);
    }
    const hiddenFor = now - since;
    if (hiddenFor >= sleepAfter) {
      await browser.sleep(tab.id);
      continue;
    }
    if (s.suspendHidden && !tab.suspended && hiddenFor >= SUSPEND_AFTER_MS) {
      tab.suspended = true;
      void tabsApi
        .tabCommand(tab.id, "suspend")
        .catch(() => (tab.suspended = false));
    }
    idle.push({ id: tab.id, since });
  }
  if (s.memoryPressure && idle.length) {
    const load = await settingsApi.systemMemoryLoad().catch(() => 0);
    if (load >= PRESSURE_LOAD) {
      idle.sort((a, b) => a.since - b.since);
      // A tab can become visible or start a download while the memory probe is in flight.
      let slept = 0;
      for (const { id, since } of idle) {
        if (browser.hiddenAt.get(id) !== since || !canSleep(browser, id)) continue;
        if (await browser.sleep(id) && ++slept === 3) break;
      }
    }
  }
}
