/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/glance/ZenGlanceManager.mjs (MPL-2.0). */

const PREF_ENABLED = "zenith.glance.enabled";
const PREF_MODIFIER = "zenith.glance.activationModifier";

export class ZenithGlanceChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type !== "click" || event.button !== 0 || event.defaultPrevented) {
      return;
    }
    if (!Services.prefs.getBoolPref(PREF_ENABLED, true)) {
      return;
    }

    const modifier = Services.prefs.getStringPref(PREF_MODIFIER, "alt");
    if (modifier === "none") return;

    const matched =
      (modifier === "alt" && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) ||
      (modifier === "shift" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) ||
      (modifier === "ctrl" && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey);
    if (!matched) return;

    const anchor = event.composedTarget?.closest?.("a[href]") || event.target?.closest?.("a[href]");
    if (!anchor || !anchor.href || !/^https?:\/\//i.test(anchor.href)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.sendAsyncMessage("ZenithGlance:OpenLink", { url: anchor.href });
  }
}
