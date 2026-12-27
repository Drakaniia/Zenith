/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/glance/ZenGlanceManager.mjs (MPL-2.0). */

(() => {
  if (!window.gBrowser) return;

  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";

  // Register content-side Alt+Click link preview actor once per process
  try {
    ChromeUtils.registerWindowActor("ZenithGlance", {
      parent: {
        esModuleURI: "resource://zenith/tabs/ZenithGlanceParent.sys.mjs",
      },
      child: {
        esModuleURI: "resource://zenith/tabs/ZenithGlanceChild.sys.mjs",
        events: {
          click: { capture: true },
        },
      },
      matches: ["http://*/*", "https://*/*"],
      allFrames: true,
    });
  } catch {
    // Already registered by another window
  }

  let backdrop = null;
  let glanceBrowser = null;
  let urlLabel = null;
  let currentUrl = "";
  let containerId = 0;
  let closeTimer = null;

  function makeSvgIcon(pathD) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.6");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", pathD);
    svg.appendChild(path);
    return svg;
  }

  function ensureDom() {
    if (backdrop) return;

    backdrop = document.createElementNS(XHTML_NS, "div");
    backdrop.id = "zenith-glance-backdrop";
    backdrop.hidden = true;
    backdrop.addEventListener("mousedown", event => {
      if (event.target === backdrop) {
        close();
      }
    });

    const shell = document.createElementNS(XHTML_NS, "div");
    shell.id = "zenith-glance-shell";

    const card = document.createElementNS(XHTML_NS, "div");
    card.id = "zenith-glance-card";

    const header = document.createElementNS(XHTML_NS, "div");
    header.id = "zenith-glance-header";

    urlLabel = document.createElementNS(XHTML_NS, "span");
    urlLabel.id = "zenith-glance-url";
    header.appendChild(urlLabel);

    const body = document.createElementNS(XHTML_NS, "div");
    body.id = "zenith-glance-body";

    card.append(header, body);

    const rail = document.createElementNS(XHTML_NS, "div");
    rail.id = "zenith-glance-rail";

    const mkRailBtn = (title, iconPath, onClick, extraClass = "") => {
      const btn = document.createElementNS(XHTML_NS, "button");
      btn.type = "button";
      btn.className = "zenith-glance-rail-btn" + (extraClass ? " " + extraClass : "");
      btn.title = title;
      btn.setAttribute("aria-label", title);
      btn.appendChild(makeSvgIcon(iconPath));
      btn.addEventListener("click", event => {
        event.stopPropagation();
        onClick();
      });
      return btn;
    };

    const expandBtn = mkRailBtn(
      "Expand to full tab",
      "M9.5 2.5h4v4M13.5 2.5l-5 5M6.5 13.5h-4v-4M2.5 13.5l5-5",
      expandToTab
    );
    const splitBtn = mkRailBtn(
      "Open in Split View",
      "M2.5 3h11v10h-11zM8 3v10",
      openInSplit
    );
    const copyBtn = mkRailBtn(
      "Copy URL",
      "M5.5 5.5h7v7h-7zM3.5 10.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v.5",
      () => {
        if (!currentUrl) return;
        try {
          Cc["@mozilla.org/widget/clipboardhelper;1"]
            .getService(Ci.nsIClipboardHelper)
            .copyString(currentUrl);
        } catch {}
      }
    );
    const closeBtn = mkRailBtn(
      "Close Glance (Esc)",
      "M4 4l8 8M12 4l-8 8",
      close,
      "zenith-glance-close"
    );

    rail.append(expandBtn, splitBtn, copyBtn, closeBtn);
    shell.append(card, rail);
    backdrop.appendChild(shell);
    document.getElementById("main-window")?.appendChild(backdrop);
  }

  function getActiveUrl() {
    try {
      const spec = glanceBrowser?.currentURI?.spec;
      if (spec && /^https?:\/\//i.test(spec)) return spec;
    } catch {}
    return currentUrl;
  }

  function expandToTab() {
    const url = getActiveUrl();
    const ctx = containerId;
    close();
    if (url && window.gBrowser) {
      gBrowser.selectedTab = gBrowser.addTrustedTab(url, {
        userContextId: ctx,
        inBackground: false,
      });
    }
  }

  function openInSplit() {
    const url = getActiveUrl();
    const ctx = containerId;
    const baseTab = gBrowser.selectedTab;
    close();
    if (!url || !window.gBrowser) return;
    const newTab = gBrowser.addTrustedTab(url, {
      userContextId: ctx,
      inBackground: true,
    });
    if (window.ZenithSplitView && baseTab && !baseTab.pinned) {
      window.ZenithSplitView.createSplit([baseTab, newTab]);
    } else {
      gBrowser.selectedTab = newTab;
    }
  }

  function open(url) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    ensureDom();
    clearTimeout(closeTimer);
    currentUrl = url;
    containerId = gBrowser.selectedTab?.userContextId || 0;
    urlLabel.textContent = url;

    if (glanceBrowser) {
      try {
        glanceBrowser.remove();
      } catch {}
      glanceBrowser = null;
    }

    const host = backdrop.querySelector("#zenith-glance-body");
    const browser = document.createXULElement("browser");
    browser.setAttribute("type", "content");
    if (containerId) browser.setAttribute("usercontextid", containerId);
    browser.setAttribute("remote", "true");
    browser.setAttribute("maychangeremoteness", "true");
    browser.setAttribute("disableglobalhistory", "true");
    browser.setAttribute("flex", "1");
    browser.classList.add("zenith-glance-browser");
    host.appendChild(browser);
    glanceBrowser = browser;

    backdrop.hidden = false;
    backdrop.removeAttribute("open");
    requestAnimationFrame(() => {
      if (backdrop && !backdrop.hidden) {
        backdrop.setAttribute("open", "true");
      }
    });

    try {
      const uri = Services.io.newURI(url);
      browser.loadURI(uri, {
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      });
    } catch (err) {
      console.error("[zenith] glance load failed:", err);
      close();
    }
  }

  function close() {
    if (!backdrop || backdrop.hidden) return;
    backdrop.removeAttribute("open");
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      if (!backdrop) return;
      backdrop.hidden = true;
      if (glanceBrowser) {
        try {
          glanceBrowser.remove();
        } catch {}
        glanceBrowser = null;
      }
      currentUrl = "";
    }, 180);
  }

  function isOpen() {
    return Boolean(backdrop && !backdrop.hidden);
  }

  // Add "Open Link in Glance" to page link context menu (#contentAreaContextMenu)
  const contentMenu = document.getElementById("contentAreaContextMenu");
  if (contentMenu && !document.getElementById("zenith-context-open-glance")) {
    const item = document.createXULElement("menuitem");
    item.id = "zenith-context-open-glance";
    item.setAttribute("label", "Open Link in Glance");
    item.addEventListener("command", () => {
      const link = window.gContextMenu?.linkURL;
      if (link && /^https?:\/\//i.test(link)) {
        open(link);
      }
    });

    contentMenu.addEventListener("popupshowing", event => {
      if (event.target !== contentMenu) return;
      const link = window.gContextMenu?.linkURL;
      item.hidden = !window.gContextMenu?.onLink || !link || !/^https?:\/\//i.test(link);
      const openLinkItem = document.getElementById("context-openlinkintab");
      if (openLinkItem && openLinkItem.parentElement === contentMenu) {
        openLinkItem.after(item);
      } else {
        contentMenu.prepend(item);
      }
    });
  }

  window.addEventListener(
    "keydown",
    event => {
      if (event.key === "Escape" && isOpen()) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    },
    true
  );

  window.ZenithGlance = {
    open,
    close,
    isOpen,
    expandToTab,
    openInSplit,
  };
})();
