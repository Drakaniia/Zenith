/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Adapted from Zen Browser's ZenSpaceLock.sys.mjs (MPL-2.0).
// Authentication state belongs to this process. Never write it to the profile.
const TOPICS = ["screen_lock_notification", "screensaver_start_notification", "sleep_notification"];
const IDLE = "zenith.workspaces.lock.idleMinutes";
const open = new Set();
let generation = 0;
let pending;
let seconds = 0;
export const windows = new Set();

function notify() {
  for (const win of windows) {
    if (!win.closed) win.ZenithWorkspaces.refreshLock();
  }
}

function observeIdle(minutes) {
  const service = Cc["@mozilla.org/widget/useridleservice;1"].getService(Ci.nsIUserIdleService);
  if (seconds) service.removeIdleObserver(locks, seconds);
  seconds = Math.max(0, Math.min(1440, minutes)) * 60;
  if (seconds) service.addIdleObserver(locks, seconds);
}

export const locks = {
  get supported() {
    return ["WINNT", "Darwin"].includes(Services.appinfo.OS) &&
      "@mozilla.org/security/osreauthenticator;1" in Cc;
  },
  get idleMinutes() { return Services.prefs.getIntPref(IDLE, 5); },
  set idleMinutes(value) { Services.prefs.setIntPref(IDLE, value); },
  locked(space) { return !!space?.locked && !open.has(space.id); },
  enable(id) { open.add(id); },
  lockAll() {
    generation++;
    open.clear();
    notify();
  },
  observe(subject, topic) {
    if (topic === "nsPref:changed") observeIdle(this.idleMinutes);
    else if (topic !== "active") this.lockAll();
  },
  attach(win) {
    if (windows.size === 0) {
      for (const topic of TOPICS) Services.obs.addObserver(this, topic);
      Services.prefs.addObserver(IDLE, this);
      observeIdle(this.idleMinutes);
    }
    windows.add(win);
    win.addEventListener("unload", () => {
      windows.delete(win);
      if (!windows.size) {
        observeIdle(0);
        for (const topic of TOPICS) Services.obs.removeObserver(this, topic);
        Services.prefs.removeObserver(IDLE, this);
        generation++;
        open.clear();
      }
    }, { once: true });
  },
  async unlock(win) {
    if (pending) return pending;
    const start = generation;
    pending = (async () => {
      try {
        const auth = Cc["@mozilla.org/security/osreauthenticator;1"].getService(Ci.nsIOSReauthenticator);
        const result = await auth.asyncReauthenticateUser(
          "Verify your identity to unlock your workspaces.", "Zenith", win);
        if ((Array.isArray(result) ? result[0] : result) !== true ||
            start !== generation || win.closed) return false;
        for (const space of win.ZenithWorkspaces.spaces) {
          if (space.locked) open.add(space.id);
        }
        notify();
        return true;
      } catch (error) {
        console.error("[zenith] Workspace authentication failed", error);
        return false;
      }
    })().finally(() => { pending = null; });
    return pending;
  },
};

