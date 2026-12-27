/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/boosts/actors/ZenBoostsChild.sys.mjs (MPL-2.0). */

const STYLE_ID = "zenith-boost-style";
const ZAP_OVERLAY_ID = "zenith-boost-zap-overlay";

function escapeIdent(str) {
  return String(str).replace(/([^\w-])/g, "\\$1");
}

function buildSelector(el) {
  if (!el || el.nodeType !== 1) return "";
  if (el.id && /^[A-Za-z][\w-]{0,60}$/.test(el.id)) {
    return `#${escapeIdent(el.id)}`;
  }
  const parts = [];
  let node = el;
  for (let depth = 0; depth < 4 && node && node.nodeType === 1 && node.tagName !== "HTML"; depth++) {
    let part = node.tagName.toLowerCase();
    const classes = Array.from(node.classList || [])
      .filter(c => /^[A-Za-z_-][\w-]{0,40}$/.test(c))
      .slice(0, 2);
    if (classes.length) {
      part += "." + classes.map(escapeIdent).join(".");
    } else if (node.parentElement) {
      const sameTag = Array.from(node.parentElement.children).filter(
        c => c.tagName === node.tagName
      );
      if (sameTag.length > 1) {
        part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
    }
    parts.unshift(part);
    if (node.id && /^[A-Za-z][\w-]{0,60}$/.test(node.id)) {
      parts[0] = `#${escapeIdent(node.id)}`;
      break;
    }
    node = node.parentElement;
  }
  return parts.join(" > ");
}

function compileBoostCss(boost) {
  if (!boost || !boost.enabled) return "";
  const chunks = [];

  const f = boost.colorFilter || {};
  const filters = [];
  if (f.brightness != null && f.brightness !== 100) filters.push(`brightness(${f.brightness}%)`);
  if (f.contrast != null && f.contrast !== 100) filters.push(`contrast(${f.contrast}%)`);
  if (f.saturate != null && f.saturate !== 100) filters.push(`saturate(${f.saturate}%)`);
  if (f.hueRotate != null && f.hueRotate !== 0) filters.push(`hue-rotate(${f.hueRotate}deg)`);
  if (f.invert) filters.push("invert(1) hue-rotate(180deg)");
  if (filters.length) {
    chunks.push(`html { filter: ${filters.join(" ")} !important; }`);
    if (f.invert) {
      chunks.push(`img, video, picture, canvas { filter: invert(1) hue-rotate(180deg) !important; }`);
    }
  }

  if (boost.fontFamily && boost.fontFamily.trim()) {
    const safeFont = boost.fontFamily.replace(/[;{}<>]/g, "");
    chunks.push(`body, p, li, a, span, div, h1, h2, h3, h4 { font-family: ${safeFont} !important; }`);
  }

  if (boost.fontSizePct && boost.fontSizePct !== 100) {
    chunks.push(`html { font-size: ${boost.fontSizePct}% !important; }`);
  }

  if (Array.isArray(boost.zappedSelectors) && boost.zappedSelectors.length) {
    chunks.push(`${boost.zappedSelectors.join(",\n")} { display: none !important; }`);
  }

  if (boost.css && boost.css.trim()) {
    chunks.push(boost.css);
  }

  return chunks.join("\n\n");
}

export class ZenithBoostsChild extends JSWindowActorChild {
  #zapping = false;
  #zapOverlay = null;
  #hoveredEl = null;
  #executedJsHash = "";

  async handleEvent(event) {
    if (event.type === "DOMContentLoaded") {
      try {
        const boost = await this.sendQuery("ZenithBoosts:GetForHost");
        if (boost) {
          this.#applyBoost(boost, true);
        }
      } catch {}
    }
  }

  receiveMessage(message) {
    if (message.name === "ZenithBoosts:Apply") {
      this.#applyBoost(message.data?.boost || null, Boolean(message.data?.runJsNow));
    } else if (message.name === "ZenithBoosts:SetZapMode") {
      this.#setZapMode(Boolean(message.data?.enabled));
    }
  }

  #applyBoost(boost, allowJsRun) {
    const doc = this.contentWindow?.document;
    if (!doc || !doc.documentElement) return;

    const css = compileBoostCss(boost);
    let styleEl = doc.getElementById(STYLE_ID);
    if (!css) {
      styleEl?.remove();
    } else {
      if (!styleEl) {
        styleEl = doc.createElement("style");
        styleEl.id = STYLE_ID;
        styleEl.setAttribute("data-zenith-boost", "true");
        (doc.head || doc.documentElement).appendChild(styleEl);
      }
      styleEl.textContent = css;
    }

    // Security boundary: only execute custom JS when explicitly opted-in,
    // strictly inside a page-principal sandbox (no chrome privileges).
    if (allowJsRun && boost?.enabled && boost?.jsEnabled && boost?.js?.trim()) {
      const code = boost.js;
      if (code !== this.#executedJsHash) {
        this.#executedJsHash = code;
        try {
          const sandbox = Cu.Sandbox(this.contentWindow, {
            sandboxPrototype: this.contentWindow,
            wantXrays: false,
            sameZoneAs: this.contentWindow,
          });
          Cu.evalInSandbox(code, sandbox, "1.8", `zenith-boost://${boost.host || "page"}`, 1);
        } catch (err) {
          console.error("[ZenithBoosts] custom JS error:", err);
        }
      }
    }
  }

  #onZapMove = event => {
    if (!this.#zapping || !this.#zapOverlay) return;
    const target = event.target;
    if (!target || target === this.#zapOverlay || target.nodeType !== 1) return;
    this.#hoveredEl = target;
    const rect = target.getBoundingClientRect();
    Object.assign(this.#zapOverlay.style, {
      display: "block",
      top: `${rect.top}px`,
      left: `${rect.left}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
  };

  #onZapClick = event => {
    if (!this.#zapping) return;
    event.preventDefault();
    event.stopPropagation();
    const target = this.#hoveredEl || event.target;
    const selector = buildSelector(target);
    if (selector) {
      this.sendAsyncMessage("ZenithBoosts:ZapElement", { selector });
    }
    if (this.#zapOverlay) this.#zapOverlay.style.display = "none";
  };

  #onZapKey = event => {
    if (this.#zapping && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.#setZapMode(false);
    }
  };

  #setZapMode(enabled) {
    const win = this.contentWindow;
    const doc = win?.document;
    if (!doc || !doc.documentElement) return;
    if (enabled === this.#zapping) return;
    this.#zapping = enabled;

    if (enabled) {
      let box = doc.getElementById(ZAP_OVERLAY_ID);
      if (!box) {
        box = doc.createElement("div");
        box.id = ZAP_OVERLAY_ID;
        Object.assign(box.style, {
          position: "fixed",
          zIndex: "2147483646",
          pointerEvents: "none",
          display: "none",
          border: "2px dashed #ff5c7c",
          background: "rgba(255, 92, 124, 0.16)",
          borderRadius: "4px",
          boxSizing: "border-box",
        });
        doc.documentElement.appendChild(box);
      }
      this.#zapOverlay = box;
      doc.addEventListener("mousemove", this.#onZapMove, true);
      doc.addEventListener("click", this.#onZapClick, true);
      win.addEventListener("keydown", this.#onZapKey, true);
    } else {
      doc.removeEventListener("mousemove", this.#onZapMove, true);
      doc.removeEventListener("click", this.#onZapClick, true);
      win.removeEventListener("keydown", this.#onZapKey, true);
      this.#zapOverlay?.remove();
      this.#zapOverlay = null;
      this.#hoveredEl = null;
    }
  }
}
