/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/mods/actors/ZenModsMarketplaceParent.sys.mjs (MPL-2.0). */

import { ZenithModsService } from "resource://zenith/mods/ZenithModsService.sys.mjs";

export class ZenithModsMarketplaceParent extends JSWindowActorParent {
  async receiveMessage(message) {
    switch (message.name) {
      case "ZenModsMarketplace:InstallMod": {
        const modId = message.data?.modId;
        if (!modId) return;
        try {
          const installed = await ZenithModsService.installFromStore(modId);
          this.sendAsyncMessage("ZenModsMarketplace:ModChanged", { modId: installed.id });
        } catch (err) {
          console.error("[ZenithModsMarketplace] install failed:", err);
          this.sendAsyncMessage("ZenModsMarketplace:ModChanged", { modId });
        }
        return;
      }

      case "ZenModsMarketplace:UninstallMod": {
        const modId = message.data?.modId;
        if (!modId) return;
        try {
          await ZenithModsService.removeMod(modId);
        } catch (err) {
          console.error("[ZenithModsMarketplace] uninstall failed:", err);
        }
        this.sendAsyncMessage("ZenModsMarketplace:ModChanged", { modId });
        return;
      }

      case "ZenModsMarketplace:CheckForUpdates": {
        const updates = await ZenithModsService.checkForUpdates();
        this.sendAsyncMessage("ZenModsMarketplace:CheckForUpdatesFinished", { updates });
        return;
      }

      case "ZenModsMarketplace:IsModInstalled": {
        const themeId = message.data?.themeId;
        return await ZenithModsService.isModInstalled(themeId);
      }
    }
    return undefined;
  }
}
