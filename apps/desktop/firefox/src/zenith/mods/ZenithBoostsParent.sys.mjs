/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ZenithBoostsService } from "resource://zenith/mods/ZenithBoostsService.sys.mjs";

export class ZenithBoostsParent extends JSWindowActorParent {
  actorCreated() {
    ZenithBoostsService.registerActor(this);
  }

  didDestroy() {
    ZenithBoostsService.unregisterActor(this);
  }

  async receiveMessage(message) {
    const host = this.browsingContext?.currentWindowGlobal?.documentURI?.host || "";
    switch (message.name) {
      case "ZenithBoosts:GetForHost":
        return await ZenithBoostsService.getBoost(host);

      case "ZenithBoosts:ZapElement":
        if (host && message.data?.selector) {
          await ZenithBoostsService.addZappedSelector(host, message.data.selector);
        }
        return { ok: true };

      default:
        return null;
    }
  }
}
