/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/welcome/ZenWelcome.mjs (MPL-2.0). */

(() => {
  const SEEN_PREF = "zenith.welcome.seen";
  const AD_BLOCKER_ID = "uBlock0@raymondhill.net";
  const DEFAULT_BRAND_IMAGE = "chrome://global/skin/icons/defaultFavicon.svg";
  const SIZE_LOCK_PROPS = ["min-width", "max-width", "min-height", "max-height"];

  const lazy = {};
  ChromeUtils.defineESModuleGetters(lazy, {
    AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
    AddonRepository: "resource://gre/modules/addons/AddonRepository.sys.mjs",
    CustomizableUI: "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
    MigrationUtils: "moz-src:///browser/components/migration/MigrationUtils.sys.mjs",
    PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
    SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
    TabStateCache: "moz-src:///browser/components/sessionstore/TabStateCache.sys.mjs",
  });

  const reducedMotion = () =>
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;

  function anim(el, keyframes, opts = {}) {
    if (!el || reducedMotion()) {
      const last = Array.isArray(keyframes) ? keyframes[keyframes.length - 1] : null;
      if (el && last) {
        if ("opacity" in last) el.style.opacity = String(last.opacity);
        if ("transform" in last) el.style.transform = String(last.transform);
        if ("filter" in last) el.style.filter = String(last.filter);
      }
      return Promise.resolve();
    }
    try {
      const a = el.animate(keyframes, { fill: "forwards", ...opts });
      return a.finished.then(
        () => {
          try {
            a.commitStyles();
            a.cancel();
          } catch {}
        },
        () => {}
      );
    } catch {
      return Promise.resolve();
    }
  }

  function h(tag, className, text) {
    const node = document.createElementNS("http://www.w3.org/1999/xhtml", tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function svgStrokeIcon(size, viewBox, strokeWidth, paths) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", String(strokeWidth));
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) {
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    return svg;
  }

  function createIconWrapper(url) {
    const wrap = h("div", "zenith-welcome-icon-wrap");
    const backdrop = h("img", "zenith-welcome-icon-backdrop");
    backdrop.setAttribute("aria-hidden", "true");
    const icon = h("img", "zenith-welcome-icon");
    icon.alt = "";
    icon.width = icon.height = 40;
    if (url) {
      icon.src = url;
      backdrop.src = url;
    } else {
      icon.hidden = true;
      backdrop.hidden = true;
    }
    wrap.append(backdrop, icon);
    return wrap;
  }

  function createOption({ id, group, checked, lead, rest, text, extra }) {
    const label = h("label", "zenith-welcome-option");
    label.setAttribute("for", id);
    const input = h("input");
    input.type = "radio";
    input.id = id;
    input.name = group;
    input.checked = Boolean(checked);
    const radio = h("span", "zenith-welcome-option-radio");
    radio.setAttribute("aria-hidden", "true");
    const textWrap = h("span", "zenith-welcome-option-label");
    if (lead != null) {
      textWrap.append(h("strong", "", lead), document.createTextNode(rest || ""));
    } else {
      textWrap.textContent = text || "";
    }
    label.append(input, radio);
    if (extra) label.append(extra);
    label.append(textWrap);
    return label;
  }

  let activeRun = null;

  class ZenithWelcomeSession {
    #options;
    #copy;
    #apps;
    #root = null;
    #mesh = null;
    #pagesEl = null;
    #sidebarContent = null;
    #sidebarButtons = null;
    #pageContent = null;
    #backButton = null;
    #progressEl = null;
    #pages = [];
    #index = -1;
    #currentContent = null;
    #renderToken = 0;
    #buttonsToken = 0;
    #adBlocker = undefined;
    #adBlockerPromise = null;
    #startedInstalls = new Set();
    #windowLocked = false;
    #colorDraft = null;
    #colorTouched = false;
    #choices = {
      setDefaultBrowser: false,
      essentials: new Set(),
      blockAds: true,
    };

    constructor(options = {}) {
      this.#options = options;
      this.#copy = window.ZenithWelcomeCopy.COPY;
      this.#apps = window.ZenithWelcomeCopy.ESSENTIAL_APPS;
    }

    get stage() {
      if (!this.#root) return "closed";
      return this.#index < 0 ? "splash" : this.#pages[this.#index]?.id || "finishing";
    }

    get currentPage() {
      return this.#pages[this.#index] || null;
    }

    get content() {
      return this.#currentContent;
    }

    start() {
      this.#adBlockerPromise = this.#fetchAdBlocker();
      this.#mountOverlay();
      if (!this.#options.replay && !this.#options.skipWindowSizing) {
        this.#centerWindowOnScreen();
      }
      this.#animateSplash();
    }

    async #fetchAdBlocker() {
      if (this.#options.mockAdBlocker !== undefined) {
        this.#adBlocker = this.#options.mockAdBlocker;
        return this.#adBlocker;
      }
      try {
        const [found, installed] = await Promise.all([
          lazy.AddonRepository.getAddonsByIDs([AD_BLOCKER_ID]),
          lazy.AddonManager.getAddonsByIDs([AD_BLOCKER_ID]),
        ]);
        this.#adBlocker = installed[0] || !found[0]?.sourceURI ? null : found[0];
      } catch (err) {
        console.error("[zenith] welcome ad-blocker lookup failed:", err);
        this.#adBlocker = null;
      }
      return this.#adBlocker;
    }

    #mountOverlay() {
      document.documentElement.setAttribute("zenith-welcome-stage", "true");
      const root = h("div");
      root.id = "zenith-welcome";
      root.setAttribute("role", "dialog");
      root.setAttribute("aria-modal", "true");
      root.setAttribute("aria-label", "Zenith Welcome Setup");

      const mesh = h("div");
      mesh.id = "zenith-welcome-mesh";
      mesh.setAttribute("aria-hidden", "true");
      mesh.append(
        h("div", "zenith-welcome-orb zenith-welcome-orb-1"),
        h("div", "zenith-welcome-orb zenith-welcome-orb-2"),
        h("div", "zenith-welcome-orb zenith-welcome-orb-3"),
        h("div", "zenith-welcome-grain")
      );

      const start = h("div");
      start.id = "zenith-welcome-start";
      const title = h("h1");
      title.id = "zenith-welcome-title";
      const startBtn = h("button");
      startBtn.type = "button";
      startBtn.id = "zenith-welcome-start-button";
      startBtn.setAttribute("aria-label", this.#copy.splash.startLabel);
      startBtn.append(svgStrokeIcon(22, "0 0 24 24", 2.2, ["M5 12h14", "m13 6 6 6-6 6"]));
      start.append(title, startBtn);

      const pages = h("div");
      pages.id = "zenith-welcome-pages";

      const sidebar = h("div");
      sidebar.id = "zenith-welcome-page-sidebar";

      const topRow = h("div", "zenith-welcome-sidebar-top");
      const backBtn = h("button");
      backBtn.type = "button";
      backBtn.id = "zenith-welcome-back";
      backBtn.append(
        svgStrokeIcon(14, "0 0 16 16", 2, ["M10 3.5 5.5 8 10 12.5"]),
        h("span", "", this.#copy.nav.back)
      );
      const progress = h("span", "zenith-welcome-progress");
      topRow.append(backBtn, progress);

      const sidebarContent = h("div");
      sidebarContent.id = "zenith-welcome-page-sidebar-content";
      const sidebarButtons = h("div");
      sidebarButtons.id = "zenith-welcome-page-sidebar-buttons";
      sidebar.append(topRow, sidebarContent, sidebarButtons);

      const pageContent = h("div");
      pageContent.id = "zenith-welcome-page-content";

      pages.append(sidebar, pageContent);
      root.append(mesh, start, pages);
      (document.getElementById("main-window") || document.body).appendChild(root);

      this.#root = root;
      this.#mesh = mesh;
      this.#pagesEl = pages;
      this.#backButton = backBtn;
      this.#progressEl = progress;
      this.#sidebarContent = sidebarContent;
      this.#sidebarButtons = sidebarButtons;
      this.#pageContent = pageContent;

      backBtn.addEventListener("click", () => this.back());
    }

    async #animateSplash() {
      const titleEl = this.#root.querySelector("#zenith-welcome-title");
      const lines = [this.#copy.splash.line1, this.#copy.splash.line2];
      const chars = [];
      for (const line of lines) {
        const lineEl = h("span", "zenith-welcome-line");
        for (const ch of line) {
          if (ch === " ") {
            lineEl.append(document.createTextNode(" "));
            continue;
          }
          const span = h("span", "zenith-welcome-char", ch);
          lineEl.append(span);
          chars.push(span);
        }
        titleEl.append(lineEl);
      }

      const startBtn = this.#root.querySelector("#zenith-welcome-start-button");
      const beginWizard = async () => {
        const targets = [...chars, startBtn];
        await Promise.all(
          targets.map((node, i) =>
            anim(
              node,
              [
                { opacity: 1, transform: "translateY(0)" },
                { opacity: 0, transform: "translateY(-14px)" },
              ],
              { duration: 240, delay: Math.min(i * 10, 180), easing: "ease-in" }
            )
          )
        );
        this.#enterPages();
      };
      startBtn.addEventListener("click", beginWizard, { once: true });

      const baseDelay = this.#options.instant ? 0 : 280;
      const charStagger = this.#options.instant ? 0 : 26;
      await Promise.all(
        chars.map((node, i) =>
          anim(
            node,
            [
              { opacity: 0, transform: "translateY(38px)" },
              { opacity: 1, transform: "translateY(0)" },
            ],
            {
              duration: this.#options.instant ? 1 : 420,
              delay: baseDelay + i * charStagger,
              easing: "cubic-bezier(0.22, 1.25, 0.36, 1)",
            }
          )
        )
      );

      await anim(
        startBtn,
        [
          { opacity: 0, transform: "translateY(18px)", filter: "blur(2px)" },
          { opacity: 1, transform: "translateY(0)", filter: "blur(0px)" },
        ],
        {
          duration: this.#options.instant ? 1 : 360,
          delay: this.#options.instant ? 0 : 80,
          easing: "cubic-bezier(0.22, 1.2, 0.36, 1)",
        }
      );
      startBtn.focus();
    }

    #enterPages() {
      this.#root.querySelector("#zenith-welcome-start")?.remove();
      this.#pages = this.#buildPages();
      this.#pagesEl.style.display = "flex";
      anim(this.#pagesEl, [{ opacity: 0 }, { opacity: 1 }], {
        duration: this.#options.instant ? 1 : 380,
        easing: "ease-out",
      });
      this.next();
    }

    #fadeOutMesh() {
      if (!this.#mesh || this.#mesh.dataset.hidden === "true") return;
      this.#mesh.dataset.hidden = "true";
      anim(this.#mesh, [{ opacity: 1 }, { opacity: 0 }], {
        duration: this.#options.instant ? 1 : 520,
        easing: "ease-out",
      }).then(() => {
        if (this.#mesh) this.#mesh.style.display = "none";
      });
    }

    next() {
      this.currentPage?.commit?.(this.#currentContent);
      this.#show(this.#index + 1, 1);
    }

    back() {
      if (this.#index <= 0) return;
      this.#show(this.#index - 1, -1);
    }

    #show(index, direction) {
      const previous = this.currentPage;
      while (this.#pages[index]?.skip?.()) {
        index += direction;
      }
      if (index < 0) return;
      this.#index = index;
      const page = this.currentPage;
      if (!page) {
        this.finish();
        return;
      }
      previous?.leave?.();
      this.#exitChildren(this.#sidebarContent, direction);
      this.#exitChildren(this.#pageContent, 0);

      const firstVisible = this.#pages.findIndex(p => !p.skip?.());
      this.#backButton.toggleAttribute("disabled", index <= firstVisible);
      this.#updateProgress();
      this.#renderButtons(page);
      this.#renderText(page, direction);
      this.#renderContent(page);
    }

    #updateProgress() {
      const visible = this.#pages.filter(p => !p.skip?.());
      const pos = visible.indexOf(this.currentPage) + 1;
      this.#progressEl.textContent =
        pos > 0 ? this.#copy.nav.stepProgress(pos, visible.length) : "";
    }

    #exitChildren(container, direction) {
      for (const el of Array.from(container.children)) {
        if (el.hasAttribute("exiting")) continue;
        el.setAttribute("exiting", "");
        const frames = direction
          ? [
              { opacity: 1, transform: "translateX(0)" },
              { opacity: 0, transform: `translateX(${-60 * direction}px)` },
            ]
          : [{ opacity: 1 }, { opacity: 0 }];
        anim(el, frames, {
          duration: this.#options.instant ? 1 : 130,
          easing: "ease-in",
        }).then(() => el.remove());
      }
    }

    #renderText(page, direction) {
      const token = ++this.#renderToken;
      const box = h("div", "zenith-welcome-text");
      const title = h("h1", "", page.title);
      box.append(title);
      for (const text of page.descriptions || []) {
        box.append(h("p", "", text));
      }
      if (token !== this.#renderToken) return;
      this.#sidebarContent.append(box);
      const kids = Array.from(box.children);
      kids.forEach((child, i) => {
        anim(
          child,
          [
            { opacity: 0, transform: `translateX(${80 * direction}px)` },
            { opacity: 1, transform: "translateX(0)" },
          ],
          {
            duration: this.#options.instant ? 1 : 300,
            delay: this.#options.instant ? 0 : i * 35,
            easing: "cubic-bezier(0.22, 1.2, 0.36, 1)",
          }
        );
      });
    }

    #renderContent(page) {
      const content = h("div", "zenith-welcome-page");
      content.setAttribute("page", page.id);
      page.render(content, this);
      this.#pageContent.append(content);
      this.#currentContent = content;
      anim(content, [{ opacity: 0 }, { opacity: 1 }], {
        duration: this.#options.instant ? 1 : 240,
        easing: "ease-out",
      });
    }

    #renderButtons(page) {
      const token = ++this.#buttonsToken;
      const frag = document.createDocumentFragment();
      for (const btnSpec of page.buttons) {
        const btn = h(
          "button",
          btnSpec.primary ? "zenith-welcome-btn primary" : "zenith-welcome-btn",
          btnSpec.label
        );
        btn.type = "button";
        btn.dataset.welcomeAction = btnSpec.action || (btnSpec.primary ? "next" : "secondary");
        btn.addEventListener("click", () => {
          if (btnSpec.onclick?.(this) !== false) {
            this.next();
          }
        });
        frag.append(btn);
      }
      if (token === this.#buttonsToken) {
        this.#sidebarButtons.replaceChildren(frag);
      }
    }

    async finish() {
      ++this.#buttonsToken;
      this.#sidebarButtons.replaceChildren();
      this.#backButton.toggleAttribute("disabled", true);
      Services.prefs.setBoolPref(SEEN_PREF, true);

      const work = this.#applyChoices();
      await anim(this.#root, [{ opacity: 1 }, { opacity: 0 }], {
        duration: this.#options.instant ? 1 : 260,
        easing: "ease-out",
      });
      await work;
      this.#teardown();
      window.dispatchEvent(new CustomEvent("ZenithWelcomeComplete"));
    }

    cancel() {
      this.#teardown();
    }

    #teardown() {
      this.#root?.remove();
      this.#root = null;
      document.documentElement.removeAttribute("zenith-welcome-stage");
      if (this.#windowLocked) {
        this.#unlockWindowSize();
      }
      window.requestAnimationFrame(() => {
        window.dispatchEvent(new window.Event("resize"));
      });
      activeRun = null;
    }

    async #applyChoices() {
      await this.#pinEssentials();
    }

    async #pinEssentials() {
      const apps = this.#apps.filter(app => this.#choices.essentials.has(app.url));
      if (!apps.length || !window.gBrowser) return;

      const existing = new Set(
        (window.ZenithTabs?.essentials || []).map(tab => {
          try {
            return new URL(tab.linkedBrowser?.currentURI?.spec || "").origin;
          } catch {
            return "";
          }
        })
      );

      const toAdd = apps.filter(app => {
        try {
          return !existing.has(new URL(app.url).origin);
        } catch {
          return true;
        }
      });
      if (!toAdd.length) return;

      try {
        await lazy.PlacesUtils.history.insertMany(
          toAdd.map(app => ({
            url: app.url,
            visits: [{ transition: lazy.PlacesUtils.history.TRANSITIONS.TYPED }],
          }))
        );
      } catch (err) {
        console.error("[zenith] welcome history seed failed:", err);
      }

      for (const app of toAdd) {
        try {
          const tab = window.gBrowser.addTrustedTab(app.url, {
            inBackground: true,
            createLazyBrowser: true,
          });
          lazy.TabStateCache.update(tab.linkedBrowser.permanentKey, {
            history: { entries: [{ url: app.url, title: app.name }], index: 0 },
            image: app.icon,
          });
          window.gBrowser.setIcon(tab, app.icon);
          tab.removeAttribute("pending");
          if (window.ZenithWorkspaces && !window.ZenithWorkspaces.essential(tab)) {
            window.ZenithWorkspaces.toggleEssential(tab);
          } else if (!tab.pinned) {
            window.gBrowser.pinTab(tab);
          }
        } catch (err) {
          console.error(`[zenith] failed to pin Essential ${app.url}:`, err);
        }
      }
    }

    #installAddon(addon) {
      if (!addon?.id || !addon?.sourceURI?.spec || this.#startedInstalls.has(addon.id)) {
        return;
      }
      this.#startedInstalls.add(addon.id);
      (async () => {
        try {
          const install = await lazy.AddonManager.getInstallForURL(addon.sourceURI.spec, {
            name: addon.name,
            icons: addon.icons,
          });
          await install.install();
          const widgetId =
            addon.id.toLowerCase().replace(/[^a-z0-9_-]/g, "_") + "-browser-action";
          if (lazy.CustomizableUI.getPlacementOfWidget(widgetId)) {
            lazy.CustomizableUI.addWidgetToArea(widgetId, lazy.CustomizableUI.AREA_ADDONS);
          }
        } catch (err) {
          console.error(`[zenith] welcome failed to install ${addon.id}:`, err);
        }
      })();
    }

    async #getImportableBrowsers() {
      const l10n = new Localization(["branding/brand.ftl", "browser/migrationWizard.ftl"]);
      const sources = [];
      const keys = lazy.MigrationUtils?.availableMigratorKeys || [];
      await Promise.all(
        keys.map(async key => {
          try {
            const migrator = await lazy.MigrationUtils.getMigrator(key);
            if (!migrator?.enabled) return;
            const hasPerm = await migrator.hasPermissions();
            if (!hasPerm && !(await migrator.canGetPermissions())) return;
            let profiles = hasPerm ? await migrator.getSourceProfiles() : [null];
            if (Array.isArray(profiles) && !profiles.length) return;
            if (!Array.isArray(profiles)) profiles = [null];
            const nameId = migrator.constructor.displayNameL10nID;
            let displayName = key;
            try {
              displayName = (await l10n.formatValue(nameId)) || key;
            } catch {}
            const lastUsed = (await migrator.getLastUsedDate()).getTime();
            sources.push({
              key,
              name: displayName,
              image: migrator.constructor.brandImage || DEFAULT_BRAND_IMAGE,
              lastUsed,
              profiles,
            });
          } catch (err) {
            console.error(`[zenith] welcome migrator check failed (${key}):`, err);
          }
        })
      );
      return sources.sort((a, b) => b.lastUsed - a.lastUsed);
    }

    #createImportSource(source, index) {
      const wrap = h("div", "zenith-welcome-import-source");
      const option = createOption({
        id: `zenith-welcome-import-${index}`,
        group: "zenith-welcome-import",
        text: source.name,
        extra: createIconWrapper(source.image),
      });
      option.querySelector("input").dataset.sourceIndex = String(index);
      wrap.append(option);

      if (source.profiles.length > 1) {
        const profiles = h("div", "zenith-welcome-import-profiles");
        const list = h("div", "zenith-welcome-import-profiles-list");
        source.profiles.forEach((profile, profileIndex) => {
          const row = h("label", "zenith-welcome-import-profile");
          const input = h("input");
          input.type = "radio";
          input.name = `zenith-welcome-import-profile-${index}`;
          input.value = String(profileIndex);
          input.checked = profileIndex === 0;
          const check = h("span", "zenith-welcome-import-profile-check");
          check.setAttribute("aria-hidden", "true");
          const text = h(
            "span",
            "zenith-welcome-import-profile-name",
            profile?.name || profile?.id || source.name
          );
          row.append(input, check, text);
          list.append(row);
        });
        profiles.append(list);
        wrap.append(profiles);
      }
      return wrap;
    }

    async #setDefaultBrowser() {
      try {
        const shellSvc = AppConstants.HAVE_SHELL_SERVICE && window.getShellService?.();
        if (shellSvc) {
          await shellSvc.setDefaultBrowser(false);
        }
      } catch (err) {
        console.error("[zenith] setDefaultBrowser failed:", err);
      }
    }

    #lockWindowSize(width, height) {
      const style = document.documentElement.style;
      style.setProperty("min-width", `${width}px`, "important");
      style.setProperty("max-width", `${width}px`, "important");
      style.setProperty("min-height", `${height}px`, "important");
      style.setProperty("max-height", `${height}px`, "important");
      this.#windowLocked = true;
    }

    #unlockWindowSize() {
      const style = document.documentElement.style;
      for (const prop of SIZE_LOCK_PROPS) {
        style.removeProperty(prop);
      }
      this.#windowLocked = false;
    }

    #centerWindowOnScreen() {
      if (window.windowState === window.STATE_MAXIMIZED || window.fullScreen) return;
      window.addEventListener(
        "MozAfterPaint",
        () => {
          if (!this.#root) return;
          const width = Math.min(1200, screen.availWidth);
          const height = Math.min(720, screen.availHeight);
          try {
            window.resizeTo(width, height);
            window.moveTo(
              screen.availLeft + (screen.availWidth - width) / 2,
              screen.availTop + (screen.availHeight - height) / 2
            );
            this.#lockWindowSize(width, height);
          } catch {}
        },
        { once: true }
      );
    }

    #buildPages() {
      const nextBtn = { label: this.#copy.nav.next, primary: true, action: "next" };
      const steps = this.#copy.steps;

      return [
        {
          id: "import",
          title: steps.import.title,
          descriptions: steps.import.descriptions,
          buttons: [nextBtn],
          render: async content => {
            content.append(
              createOption({
                id: "zenith-welcome-import-no",
                group: "zenith-welcome-import",
                lead: steps.import.noLead,
                rest: steps.import.noRest,
                checked: true,
              })
            );
            const sources = await this.#getImportableBrowsers();
            if (!content.isConnected) return;
            content._importSources = sources;
            sources.forEach((source, i) => {
              content.append(this.#createImportSource(source, i));
            });
            const syncExpanded = () => {
              for (const el of content.querySelectorAll(".zenith-welcome-import-source")) {
                const checked = el.querySelector("input[name='zenith-welcome-import']")?.checked;
                el.toggleAttribute("expanded", Boolean(checked));
              }
            };
            content.addEventListener("change", event => {
              if (event.target.name === "zenith-welcome-import") syncExpanded();
            });
            syncExpanded();
          },
          commit: content => {
            const checked = content?.querySelector("input[name='zenith-welcome-import']:checked");
            const source = content?._importSources?.[Number(checked?.dataset.sourceIndex)];
            if (!source) return;
            const profileIndex = Number(
              checked
                .closest(".zenith-welcome-import-source")
                ?.querySelector("input[type='radio'][value]:checked")?.value ?? 0
            );
            const profile = source.profiles[profileIndex];
            lazy.MigrationUtils.showMigrationWizard(window, {
              entrypoint: lazy.MigrationUtils.MIGRATION_ENTRYPOINTS.FIRSTRUN,
              isStartupMigration: true,
              migratorKey: source.key,
              profileId: profile?.id,
            });
          },
        },
        {
          id: "colors",
          title: steps.colors.title,
          descriptions: steps.colors.descriptions,
          buttons: [nextBtn],
          render: content => {
            this.#fadeOutMesh();
            const ws = window.ZenithWorkspaces;
            const design = window.ZenithDesign;
            const active = ws?.active;
            if (!this.#colorDraft) {
              const color = active?.color || "#7289da";
              this.#colorDraft = {
                id: active?.id,
                name: active?.name || "Default",
                icon: active?.icon || "circle.svg",
                color,
                stops: [...(active?.stops || [color])],
                angle: active?.angle ?? 155,
                opacity: active?.opacity ?? 45,
                grain: active?.grain ?? 18,
                style: active?.style || "linear",
              };
            }

            if (design?.themePicker) {
              const card = h("div", "zenith-welcome-colors-card");
              const controls = {
                el: h,
                button: (label, text, action, className = "") => {
                  const node = h("button", className, text);
                  node.type = "button";
                  node.title = label;
                  node.setAttribute("aria-label", label);
                  if (action) {
                    node.addEventListener("click", event => {
                      this.#colorTouched = true;
                      action(event);
                    });
                  }
                  return node;
                },
                control: (label, input) => {
                  const wrapper = h("label", "zw-label", label);
                  wrapper.append(input);
                  return wrapper;
                },
              };
              const picker = design.themePicker(controls, this.#colorDraft, () => this.next());
              // Sidebar "Next" button handles advancing; remove the embedded "Done" button.
              picker.querySelector(".zw-primary")?.remove();
              picker.addEventListener("input", () => {
                this.#colorTouched = true;
              });
              picker.addEventListener("pointerdown", () => {
                this.#colorTouched = true;
              });
              card.append(picker);
              content.append(card);
            }
          },
          commit: () => {
            if (this.#colorTouched && this.#colorDraft && window.ZenithWorkspaces?.active) {
              window.ZenithWorkspaces.edit({
                ...window.ZenithWorkspaces.active,
                color: this.#colorDraft.color,
                stops: [...this.#colorDraft.stops],
                angle: this.#colorDraft.angle,
                opacity: this.#colorDraft.opacity,
                grain: this.#colorDraft.grain,
                style: this.#colorDraft.style,
              });
            }
          },
        },
        {
          id: "search",
          title: steps.search.title,
          descriptions: steps.search.descriptions,
          buttons: [nextBtn],
          render: async content => {
            try {
              await window.ZenithSearchDefaultsReady;
            } catch {}
            await lazy.SearchService.init();
            const [engines, defaultEngine] = await Promise.all([
              lazy.SearchService.getVisibleEngines(),
              lazy.SearchService.getDefault(),
            ]);
            if (!content.isConnected) return;
            const filtered = engines.filter(engine => {
              const lower = engine.name.toLowerCase();
              return !lower.includes("wikipedia") && !lower.includes("ebay");
            });
            for (const engine of filtered) {
              const iconWrap = createIconWrapper();
              engine
                .getIconURL?.(96)
                ?.then(url => {
                  if (!url) return;
                  for (const img of iconWrap.children) {
                    img.src = url;
                    img.hidden = false;
                  }
                })
                .catch(() => {});
              const option = createOption({
                id: "zenith-welcome-engine-" + engine.name.replace(/\s+/g, "-").toLowerCase(),
                group: "zenith-welcome-search-engine",
                text: engine.name,
                checked: engine.name === defaultEngine?.name,
                extra: iconWrap,
              });
              option.querySelector("input").addEventListener("change", () => {
                lazy.SearchService.setDefault(engine, lazy.SearchService.CHANGE_REASON.USER).catch(
                  err => console.error("[zenith] welcome setDefault engine failed:", err)
                );
              });
              content.append(option);
            }
          },
        },
        {
          id: "block-ads",
          title: steps.blockAds.title,
          descriptions: steps.blockAds.descriptions,
          buttons: [nextBtn],
          skip: () => this.#adBlocker === null,
          render: async (content, session) => {
            content.append(
              createOption({
                id: "zenith-welcome-block-ads-yes",
                group: "zenith-welcome-block-ads",
                lead: steps.blockAds.yesLead,
                rest: steps.blockAds.yesRest,
                checked: this.#choices.blockAds,
              }),
              createOption({
                id: "zenith-welcome-block-ads-no",
                group: "zenith-welcome-block-ads",
                lead: steps.blockAds.noLead,
                rest: steps.blockAds.noRest,
                checked: !this.#choices.blockAds,
              })
            );
            const addon = await this.#adBlockerPromise;
            if (addon === null && content.isConnected) {
              session.next();
            }
          },
          commit: content => {
            const yes = content?.querySelector("#zenith-welcome-block-ads-yes");
            if (!yes) return;
            this.#choices.blockAds = yes.checked;
            if (this.#choices.blockAds && this.#adBlocker) {
              this.#installAddon(this.#adBlocker);
            }
          },
        },
        {
          id: "essentials",
          title: steps.essentials.title,
          descriptions: steps.essentials.descriptions,
          buttons: [
            nextBtn,
            {
              label: this.#copy.nav.skip,
              action: "skip",
              onclick: session => {
                for (const btn of session.content?.querySelectorAll(
                  ".zenith-welcome-essential[selected]"
                ) || []) {
                  btn.removeAttribute("selected");
                  btn.setAttribute("aria-pressed", "false");
                }
              },
            },
          ],
          render: content => {
            const mock = h("div", "zenith-welcome-mock-browser");
            const sidebar = h("div", "zenith-welcome-mock-sidebar");
            const dots = h("div", "zenith-welcome-mock-dots");
            dots.append(h("div"), h("div"), h("div"));
            const grid = h("div");
            grid.id = "zenith-welcome-essentials";

            for (const app of this.#apps) {
              const btn = h("button", "zenith-welcome-essential");
              btn.type = "button";
              btn.dataset.url = app.url;
              btn.title = app.name;
              btn.setAttribute("aria-label", app.name);
              btn.style.setProperty("--zenith-welcome-app-color", app.color);
              btn.style.setProperty("--zenith-welcome-app-icon", `url("${app.icon}")`);
              const selected = this.#choices.essentials.has(app.url);
              btn.toggleAttribute("selected", selected);
              btn.setAttribute("aria-pressed", String(selected));
              btn.addEventListener("click", () => {
                const next = btn.toggleAttribute("selected");
                btn.setAttribute("aria-pressed", String(next));
              });
              grid.append(btn);
            }

            sidebar.append(
              dots,
              grid,
              h("div", "zenith-welcome-mock-tab"),
              h("div", "zenith-welcome-mock-tab")
            );
            mock.append(sidebar);
            content.append(mock);
          },
          commit: content => {
            this.#choices.essentials = new Set(
              Array.from(content?.querySelectorAll(".zenith-welcome-essential[selected]") || []).map(
                btn => btn.dataset.url
              )
            );
          },
        },
        {
          id: "default-browser",
          title: steps.defaultBrowser.title,
          descriptions: steps.defaultBrowser.descriptions,
          buttons: [nextBtn],
          render: content => {
            content.append(
              createOption({
                id: "zenith-welcome-set-default-browser",
                group: "zenith-welcome-default-browser",
                lead: steps.defaultBrowser.yesLead,
                rest: steps.defaultBrowser.yesRest,
                checked: this.#choices.setDefaultBrowser,
              }),
              createOption({
                id: "zenith-welcome-dont-set-default-browser",
                group: "zenith-welcome-default-browser",
                lead: steps.defaultBrowser.noLead,
                rest: steps.defaultBrowser.noRest,
                checked: !this.#choices.setDefaultBrowser,
              })
            );
          },
          commit: content => {
            const yes = content?.querySelector("#zenith-welcome-set-default-browser");
            if (!yes) return;
            this.#choices.setDefaultBrowser = yes.checked;
            if (this.#choices.setDefaultBrowser) {
              this.#setDefaultBrowser();
            }
          },
        },
        {
          id: "finish",
          title: steps.finish.title,
          descriptions: steps.finish.descriptions,
          buttons: [{ label: steps.finish.cta, primary: true, action: "finish" }],
          render: content => {
            const emblem = h("div", "zenith-welcome-finish-badge");
            const logo = h("img", "zenith-welcome-finish-logo");
            logo.src = "chrome://branding/content/about-logo.svg";
            logo.alt = "Zenith";
            logo.width = logo.height = 88;
            emblem.append(logo);
            content.append(emblem);
          },
        },
      ];
    }
  }

  function start(options = {}) {
    if (activeRun) return activeRun;
    if (!window.toolbar.visible || PrivateBrowsingUtils.isWindowPrivate(window)) {
      return null;
    }
    activeRun = new ZenithWelcomeSession(options);
    activeRun.start();
    return activeRun;
  }

  function maybeStartFirstRun() {
    if (Services.prefs.getBoolPref(SEEN_PREF, false)) return;
    if (!window.toolbar.visible || PrivateBrowsingUtils.isWindowPrivate(window)) return;
    start({ replay: false });
  }

  window.ZenithWelcome = {
    SEEN_PREF,
    start,
    maybeStartFirstRun,
    get active() {
      return activeRun;
    },
    get isOpen() {
      return Boolean(activeRun);
    },
  };
})();
