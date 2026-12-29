/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Zenith default browser preferences (vertical tabs, split view, spaces/containers,
// DRM/Widevine, and clean privacy-first defaults).

pref("startup.homepage_override_url", "");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");
pref("browser.aboutwelcome.enabled", false);
pref("zenith.welcome.seen", false);

// Zenith workspace layout: vertical sidebar, native split view, tab groups, containers.
pref("sidebar.revamp", true);
pref("sidebar.verticalTabs", true);
pref("sidebar.visibility", "always-show");
pref("browser.tabs.splitView.enabled", true);
pref("browser.tabs.groups.enabled", true);
pref("privacy.userContext.enabled", true);
pref("privacy.userContext.ui.enabled", true);
pref("browser.tabs.unloadOnLowMemory", true);
pref("browser.tabs.closeWindowWithLastTab", false);
// Restore each window's workspace tabs unless the user chooses a fresh start.
pref("browser.startup.page", 3);
// Disable Firefox's stock horizontal pre-XUL skeleton and blank startup window
// so cold start never flashes non-Zenith chrome (artifact-build safe).
pref("browser.startup.preXulSkeletonUI", false);
pref("browser.startup.blankWindow", false);
pref("zenith.workspaces.routeContainers", false);

// Windows 11 Mica translucency & recessed rounded chrome (Artifact Build safe).
pref("widget.windows.mica", true);
pref("widget.windows.mica.toplevel-backdrop", 2);
pref("browser.tabs.allow_transparent_browser", true);
pref("zenith.theme.mica", true);
pref("zenith.theme.roundedWebview", true);
pref("zenith.theme.frameGap", 7);
pref("zenith.theme.contentRadius", 10);

// Compact Mode, vertical sidebar & Single Toolbar preferences.
pref("zenith.compact.enabled", true);
pref("zenith.compact.hideSidebar", true);
pref("zenith.compact.hideToolbar", true);
pref("zenith.compact.showOnHover", true);
pref("zenith.sidebar.hoverExpand", false);
pref("zenith.sidebar.pinnedWidth", 240);
pref("zenith.layout.singleToolbar", true);

// Floating URL bar preferences ("always" | "on-type" | "off").
pref("zenith.urlbar.floating", "always");
pref("zenith.urlbar.acrylic", true);
pref("zenith.urlbar.replaceNewtab", true);

// Tab management, Split View (up to 4 panes), Glance, and Tab Unloading.
pref("zenith.splitView.defaultLayout", "vertical");
pref("zenith.splitView.enableDragToSplit", true);
pref("zenith.glance.enabled", true);
pref("zenith.glance.activationModifier", "alt");
pref("zenith.tabs.autoUnloadMinutes", 0);

// Zen Mods & Per-Site Boosts preferences.
pref("zenith.mods.disableAll", false);
pref("zenith.boosts.enabled", true);
pref("zen.themes.disable-all", false);
pref("zen.mods.updated-value-observer", false);

// Zen Mods compatibility preference mirrors.
pref("zen.view.compact.hide-tabbar", true);
pref("zen.view.compact.hide-toolbar", true);
pref("zen.view.use-single-toolbar", true);
pref("zen.urlbar.replace-newtab", true);
pref("zen.theme.acrylic-urlbar", true);
pref("zen.theme.acrylic-sidebar", true);
pref("zen.theme.content-element-separation", 7);

// Media & DRM: H.264/AAC (WMF) + Widevine CDM enabled out of the box.
pref("media.eme.enabled", true);
// Zenith Video Downloader: docked above-video pill enabled by default, per-site overrides in JSON.
pref("zenith.media.aboveVideoEnabled", true);
pref("zenith.media.hiddenHosts", "[]");
pref("zenith.media.downloadDir", "");
pref("zenith.media.maxConcurrent", 2);
pref("zenith.media.preferredQuality", "best");
pref("zenith.media.preferredContainer", "auto");
pref("zenith.media.autoSubtitles", false);
pref("zenith.media.panelTheme", "auto");

// Privacy & clean new tab defaults (no Mozilla telemetry or sponsored clutter).
pref("browser.preferences.moreFromMozilla", false);
pref("datareporting.healthreport.uploadEnabled", false);
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("toolkit.telemetry.enabled", false);
pref("toolkit.telemetry.unified", false);
pref("browser.newtabpage.activity-stream.showSponsored", false);
pref("browser.newtabpage.activity-stream.showSponsoredTopSites", false);
pref("browser.newtabpage.activity-stream.feeds.section.topstories", false);
pref("browser.newtabpage.activity-stream.feeds.telemetry", false);
pref("browser.newtabpage.activity-stream.telemetry", false);

// Disable Mozilla Account sign-in / Sync for now (reversible via about:config).
pref("identity.fxaccounts.enabled", false);
pref("identity.fxaccounts.pairing.enabled", false);
pref("identity.fxaccounts.commands.remoteTabManagement.enabled", false);

// Disable all Firefox AI & ML features for now (reversible via about:config).
pref("browser.ai.control.default", "blocked");
pref("browser.ai.control.sidebarChatbot", "blocked");
pref("browser.ai.control.translations", "blocked");
pref("browser.ai.control.pdfjsAltText", "blocked");
pref("browser.ai.control.linkPreviewKeyPoints", "blocked");
pref("browser.ai.control.smartTabGroups", "blocked");
pref("browser.ai.control.smartWindow", "blocked");
pref("browser.ai.control.speechRecognition", "blocked");
pref("browser.ai.control.generatedWidgets", "blocked");
pref("browser.ml.enable", false);
pref("browser.ml.chat.enabled", false);
pref("browser.ml.chat.page", false);
pref("browser.ml.chat.sidebar", false);
pref("browser.ml.chat.menu", false);
pref("browser.ml.chat.shortcuts", false);
pref("browser.ml.linkPreview.enabled", false);
pref("browser.ml.pageAssist.enabled", false);
pref("browser.smartwindow.enabled", false);
pref("browser.tabs.groups.smart.enabled", false);
pref("browser.tabs.groups.smart.userEnabled", false);
pref("browser.translations.enable", false);
pref("pdfjs.enableAltText", false);
pref("extensions.ml.enabled", false);

// Allow userChrome.css customizations for power users.
pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);

pref("zenith.app.version", "0.8.10");
pref("zenith.updates.enabled", true);
pref("zenith.updates.checkIntervalSec", 21600);
pref("zenith.updates.apiUrl", "https://api.github.com/repos/Drakaniia/Zenith/releases/latest");
pref("zenith.updates.releasesUrl", "https://github.com/Drakaniia/Zenith/releases");
pref("app.update.auto", true);
pref("app.update.service.enabled", true);
pref("app.update.staging.enabled", true);
pref("app.update.interval", 86400);
pref("app.update.promptWaitTime", 86400);
pref("app.update.badgeWaitTime", 0);
pref("app.update.url.manual", "https://github.com/Drakaniia/Zenith/releases");
pref("app.update.url.details", "https://github.com/Drakaniia/Zenith/releases");
pref("devtools.selfxss.count", 5);
