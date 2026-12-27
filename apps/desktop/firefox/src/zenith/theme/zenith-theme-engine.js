/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/spaces/ZenGradientGenerator.mjs (MPL-2.0). */

(() => {
  const root = document.documentElement;

  function parseHex(hex) {
    if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) {
      return [114, 137, 218];
    }
    return [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
  }

  function relativeLuminance([r, g, b]) {
    const linear = [r, g, b].map(channel => {
      const s = channel / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  }

  function computeEffectiveDark(stops, opacityPct) {
    const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? true;
    const baseRgb = systemDark ? [24, 24, 28] : [238, 238, 242];
    const alpha = Math.max(0, Math.min(1, (opacityPct ?? 40) / 100));

    let totalLum = 0;
    const list = stops?.length ? stops : ["#7289da"];
    for (const hex of list) {
      const fg = parseHex(hex);
      const blended = [
        fg[0] * alpha + baseRgb[0] * (1 - alpha),
        fg[1] * alpha + baseRgb[1] * (1 - alpha),
        fg[2] * alpha + baseRgb[2] * (1 - alpha),
      ];
      totalLum += relativeLuminance(blended);
    }
    const avgLum = totalLum / list.length;
    return avgLum < 0.34;
  }

  function buildGradient(space) {
    const stops = space?.stops?.length ? space.stops : [space?.color || "#7289da"];
    const amount = space?.opacity ?? 40;
    const angle = space?.angle ?? 155;
    const mix = color => `color-mix(in srgb, ${color} ${amount}%, transparent)`;

    if (space?.style === "radial" && stops.length >= 2) {
      const anchors = [
        "18% 18%",
        "84% 26%",
        "22% 82%",
        "82% 80%",
      ];
      const layers = stops.slice(0, 4).map(
        (color, i) => `radial-gradient(circle at ${anchors[i]}, ${mix(color)} 0%, transparent 72%)`
      );
      return layers.join(", ");
    }

    const layers = stops.map(mix);
    if (layers.length === 1) layers.push(mix(stops[0]));
    return `linear-gradient(${angle}deg, ${layers.join(", ")})`;
  }

  function applySpace(space) {
    if (!space) return;
    const accent = space.color || "#7289da";
    const stops = space.stops?.length ? space.stops : [accent];
    const gradient = buildGradient(space);
    const grain = Math.max(0, Math.min(100, space.grain || 0)) / 300;
    const isDark = computeEffectiveDark(stops, space.opacity ?? 40);

    root.style.setProperty("--zw-accent", accent);
    root.style.setProperty("--zw-theme", gradient);
    root.style.setProperty("--zw-grain", String(grain));

    // Sync canonical Zenith + Zen Mod tokens
    root.style.setProperty("--zenith-primary-color", accent);
    root.style.setProperty("--zen-primary-color", accent);
    root.style.setProperty("--zenith-workspace-gradient", gradient);
    root.style.setProperty("--zen-main-browser-background", gradient);
    root.style.setProperty("--zenith-contrast-fg", isDark ? "#f4f4f8" : "#18181c");

    root.setAttribute("zenith-theme-dark", String(isDark));
    root.setAttribute("zen-should-be-dark-mode", String(isDark));
  }

  window.ZenithThemeEngine = {
    applySpace,
    buildGradient,
    computeEffectiveDark,
  };
})();
