/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/mods/actors/ZenModsMarketplaceChild.sys.mjs (MPL-2.0). */

export class ZenithModsMarketplaceChild extends JSWindowActorChild {
  handleEvent(event) {
    if (event.type !== "DOMContentLoaded") return;

    const verifier = this.contentWindow?.document?.querySelector(
      'meta[name="zen-content-verified"]'
    );
    if (verifier) {
      verifier.setAttribute("content", "verified");
    }

    this.contentWindow?.setTimeout(() => {
      this.#wireButtons();
      this.#injectAPI();
    }, 0);

    this.contentWindow?.document?.addEventListener("ZenCheckForModUpdates", ev => {
      ev.preventDefault();
      this.sendAsyncMessage("ZenModsMarketplace:CheckForUpdates");
    });
  }

  get #installBtn() {
    return this.contentWindow?.document?.getElementById("install-theme") || null;
  }

  get #uninstallBtn() {
    return this.contentWindow?.document?.getElementById("install-theme-uninstall") || null;
  }

  async #isInstalled(themeId) {
    if (!themeId) return false;
    return await this.sendQuery("ZenModsMarketplace:IsModInstalled", { themeId });
  }

  async receiveMessage(message) {
    if (message.name === "ZenModsMarketplace:ModChanged") {
      const modId = message.data?.modId;
      const installBtn = this.#installBtn;
      const uninstallBtn = this.#uninstallBtn;
      if (installBtn && uninstallBtn) {
        installBtn.disabled = false;
        uninstallBtn.disabled = false;
        if (await this.#isInstalled(modId)) {
          installBtn.classList.add("hidden");
          uninstallBtn.classList.remove("hidden");
        } else {
          installBtn.classList.remove("hidden");
          uninstallBtn.classList.add("hidden");
        }
      }
    } else if (message.name === "ZenModsMarketplace:CheckForUpdatesFinished") {
      this.contentWindow?.document?.dispatchEvent(
        new this.contentWindow.CustomEvent("ZenModsMarketplace:CheckForUpdatesFinished", {
          detail: { updates: message.data?.updates || [] },
        })
      );
    }
  }

  #injectAPI() {
    if (!this.contentWindow) return;
    try {
      Cu.exportFunction(
        payload => this.#handleInstall(payload),
        this.contentWindow,
        { defineAs: "ZenInstallMod" }
      );
    } catch {}
  }

  async #wireButtons() {
    const installBtn = this.#installBtn;
    const uninstallBtn = this.#uninstallBtn;
    if (!installBtn || !uninstallBtn) return;

    const errorEl = this.contentWindow?.document?.getElementById("install-theme-error");
    errorEl?.classList.add("hidden");

    const themeId = installBtn.getAttribute("zen-theme-id");
    if (await this.#isInstalled(themeId)) {
      uninstallBtn.classList.remove("hidden");
      installBtn.classList.add("hidden");
    } else {
      installBtn.classList.remove("hidden");
      uninstallBtn.classList.add("hidden");
    }

    installBtn.addEventListener("click", ev => this.#handleInstall(ev));
    uninstallBtn.addEventListener("click", ev => this.#handleUninstall(ev));
  }

  #handleInstall(eventOrPayload) {
    let modId = null;
    if (eventOrPayload?.target) {
      eventOrPayload.target.disabled = true;
      modId = eventOrPayload.target.getAttribute("zen-theme-id");
    } else if (typeof eventOrPayload === "string") {
      modId = eventOrPayload;
    } else if (eventOrPayload && typeof eventOrPayload === "object") {
      modId = eventOrPayload.themeId ?? eventOrPayload.modId ?? eventOrPayload.id;
    }
    if (!modId) return;
    this.sendAsyncMessage("ZenModsMarketplace:InstallMod", { modId });
  }

  #handleUninstall(event) {
    const btn = event?.target;
    if (!btn) return;
    btn.disabled = true;
    const modId = btn.getAttribute("zen-theme-id");
    if (!modId) return;
    this.sendAsyncMessage("ZenModsMarketplace:UninstallMod", { modId });
  }
}
