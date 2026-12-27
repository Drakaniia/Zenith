/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

(() => {
  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const BANNER_ID = "zenith-update-banner";

  let service = null;
  let unsubscribe = null;
  let latestState = null;

  function createArrowIcon() {
    const badge = document.createElementNS(XHTML_NS, "span");
    badge.className = "zenith-update-banner-icon";
    badge.setAttribute("aria-hidden", "true");

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "12");
    svg.setAttribute("height", "12");

    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M8 13V3.5M8 3.5L4.25 7.25M8 3.5L11.75 7.25");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.9");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");

    svg.appendChild(path);
    badge.appendChild(svg);
    return badge;
  }

  function ensureBanner() {
    const mainView =
      window.PanelMultiView?.getViewNode(document, "appMenu-mainView") ||
      document.getElementById("appMenu-mainView");
    const body = mainView?.querySelector(".panel-subview-body");
    if (!body) {
      return null;
    }

    let banner = body.querySelector(`#${BANNER_ID}`);
    if (!banner) {
      banner = document.createElementNS(XHTML_NS, "div");
      banner.id = BANNER_ID;
      banner.hidden = true;
      banner.setAttribute("role", "status");

      const content = document.createElementNS(XHTML_NS, "div");
      content.className = "zenith-update-banner-content";

      const message = document.createElementNS(XHTML_NS, "p");
      message.className = "zenith-update-banner-text";
      message.textContent =
        "Restart Zenith to finish updating it. Your windows and tabs will be restored.";

      const restartBtn = document.createElementNS(XHTML_NS, "button");
      restartBtn.id = "zenith-update-restart-btn";
      restartBtn.className = "zenith-update-banner-btn";
      restartBtn.type = "button";
      restartBtn.textContent = "Restart";
      restartBtn.addEventListener("click", () => {
        restartBtn.disabled = true;
        service?.restartToUpdate().then(started => {
          if (!started) {
            restartBtn.disabled = false;
          }
        });
      });

      content.append(message, restartBtn);
      banner.append(createArrowIcon(), content);
      body.prepend(banner);
    }
    return banner;
  }

  function render(state) {
    latestState = state;
    const isReady = state?.status === "ready";
    const menuBtn = document.getElementById("PanelUI-menu-button");
    if (menuBtn) {
      if (isReady) {
        menuBtn.setAttribute("zenith-update-status", "ready");
      } else {
        menuBtn.removeAttribute("zenith-update-status");
      }
    }

    const banner = ensureBanner();
    if (banner) {
      banner.hidden = !isReady;
      const btn = banner.querySelector("#zenith-update-restart-btn");
      if (btn) {
        btn.disabled = false;
      }
    }
  }

  function onPopupShowing() {
    if (latestState) {
      render(latestState);
    }
  }

  window.ZenithInitUpdates = () => {
    if (unsubscribe) {
      return;
    }
    try {
      ({ ZenithUpdateService: service } = ChromeUtils.importESModule(
        "resource://zenith/updates/ZenithUpdateService.sys.mjs"
      ));
      service.init();
      unsubscribe = service.subscribe(render);

      const popup = document.getElementById("appMenu-popup");
      popup?.addEventListener("popupshowing", onPopupShowing);

      window.addEventListener(
        "unload",
        () => {
          popup?.removeEventListener("popupshowing", onPopupShowing);
          unsubscribe?.();
          unsubscribe = null;
        },
        { once: true }
      );
    } catch (err) {
      console.error("[zenith] updates init failed:", err);
    }
  };
})();
