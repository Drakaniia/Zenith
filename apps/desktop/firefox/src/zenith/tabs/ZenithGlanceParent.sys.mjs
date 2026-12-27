/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/glance/ZenGlanceManager.mjs (MPL-2.0). */

export class ZenithGlanceParent extends JSWindowActorParent {
  receiveMessage(message) {
    if (message.name !== "ZenithGlance:OpenLink") return;
    const url = message.data?.url;
    if (!url || !/^https?:\/\//i.test(url)) return;
    const browser = this.browsingContext?.top?.embedderElement;
    const win = browser?.ownerGlobal;
    if (win && !win.closed && win.ZenithGlance) {
      win.ZenithGlance.open(url);
    }
  }
}
