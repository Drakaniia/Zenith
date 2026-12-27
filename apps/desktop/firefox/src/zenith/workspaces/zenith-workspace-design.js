/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

(() => {
  const { icons, emojis, themes } = window.ZenithWorkspaceAssets;
  const root = document.documentElement;
  const masks = new Map();
  function glyph(value) {
    const node = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
    node.className = "zw-glyph";
    node.setAttribute("aria-hidden", "true");
    const key = value.replace(/\.svg$/, "");
    if (value.endsWith(".svg") && Object.hasOwn(icons, key)) {
      if (!masks.has(key)) masks.set(key, 'url("data:image/svg+xml,' + encodeURIComponent(icons[key]) + '")');
      node.style.maskImage = masks.get(key);
      node.classList.add("zw-svg");
    } else node.textContent = value;
    return node;
  }

  function tint(space) {
    if (window.ZenithThemeEngine?.applySpace) {
      window.ZenithThemeEngine.applySpace(space);
      return;
    }
    const stops = space.stops || [space.color];
    const amount = space.opacity ?? 40;
    const mix = color => "color-mix(in srgb," + color + " " + amount + "%,transparent)";
    const layers = stops.map(mix);
    if (layers.length === 1) layers.push(mix(stops[0]));
    root.style.setProperty("--zw-accent", space.color);
    root.style.setProperty("--zw-theme", "linear-gradient(" + (space.angle ?? 155) + "deg," + layers.join(",") + ")");
    root.style.setProperty("--zw-grain", (space.grain || 0) / 300);
  }

  function iconPicker({ el, button }, draft, change) {
    const picker = el("div", "zw-picker");
    const query = el("input", "zw-search");
    query.placeholder = "Search icons and emoji";
    query.setAttribute("aria-label", query.placeholder);
    query.type = "search";
    const results = el("div", "zw-icons");
    const modes = el("div", "zw-row zw-modes");
    let mode = "Icons";
    const symbols = Object.keys(icons).filter(key => !key.startsWith("ui-"))
      .map(key => [key + ".svg", key.replaceAll("-", " ")]);
    const choices = { Icons: symbols, Emoji: emojis };
    function render() {
      results.replaceChildren();
      for (const option of modes.children) option.setAttribute("aria-pressed", String(mode === option.title));
      const term = query.value.trim().toLowerCase();
      const matches = (term ? [...symbols, ...emojis] : choices[mode]).filter(([value, name]) =>
        name.toLowerCase().includes(term) || value.includes(term));
      let shown = 0;
      function page() {
        const end = Math.min(shown + 96, matches.length);
        for (; shown < end; shown++) {
          const [value, label] = matches[shown];
          const node = button(label, "", () => change(value));
          node.dataset.icon = value;
          node.append(glyph(value));
          node.setAttribute("aria-pressed", String(value === draft.icon));
          results.append(node);
        }
        if (shown < matches.length) results.append(button("More emoji", "More", event => {
          event.currentTarget.remove();
          page();
        }, "zw-next"));
      }
      page();
      if (!shown) results.append(el("span", "zw-empty", "No matching icons"));
      results.scrollTop = 0;
    }
    for (const key of Object.keys(choices)) modes.append(button(key, key, () => {
      mode = key;
      query.value = "";
      render();
    }));
    query.addEventListener("input", render);
    picker.append(query, modes, results);
    render();
    return picker;
  }

  function hsv(hex) {
    const [r, g, b] = hex.match(/../g).slice(0, 3).map(x => parseInt(x, 16) / 255);
    const v = Math.max(r, g, b);
    const d = v - Math.min(r, g, b);
    const hue = !d ? 0 : v === r ? (g - b) / d : v === g ? 2 + (b - r) / d : 4 + (r - g) / d;
    return [(hue * 60 + 360) % 360, v ? d / v : 0, v];
  }
  function rgb(h, s, v) {
    return "#" + [5, 3, 1].map(n => {
      const k = (n + h / 60) % 6;
      return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))).toString(16).padStart(2, "0");
    }).join("");
  }

  function themePicker({ el, button, control }, draft, done) {
    const view = el("div", "zw-theme-picker");
    const preview = el("div", "zw-preview");
    const wheel = el("div", "zw-wheel");
    const palette = el("div", "zw-colors");
    const stops = el("div", "zw-row zw-stops");
    const add = button("Add color", "+", () => {
      const [h, s, v] = hsv(draft.stops[index].slice(1));
      draft.stops.push(rgb(h + 65, Math.max(.3, s), v));
      index = draft.stops.length - 1;
      draw();
    });
    const remove = button("Remove color", "−", () => {
      draft.stops.splice(index, 1);
      index = 0;
      draw();
    });
    const custom = el("input", "zw-custom");
    custom.type = "color";
    custom.setAttribute("aria-label", "Custom color");
    const hex = el("input", "zw-hex");
    hex.setAttribute("aria-label", "Hex color");
    hex.maxLength = 7;
    let index = 0;
    let page = 0;
    function range(label, key, min, max) {
      const slider = el("input");
      slider.type = "range";
      slider.min = min;
      slider.max = max;
      slider.value = draft[key];
      const row = control(label, slider);
      row.classList.add("zw-slider");
      slider.oninput = () => {
        draft[key] = Number(slider.value);
        tint(draft);
      };
      return row;
    }
    const light = el("input");
    light.type = "range";
    light.min = 0;
    light.max = 100;
    light.oninput = () => {
      const [h, s] = hsv(draft.stops[index].slice(1));
      set(rgb(h, s, light.value / 100));
    };
    function set(value) {
      draft.stops[index] = value;
      draw();
    }
    hex.oninput = () => {
      if (/^#[a-f0-9]{6}$/i.test(hex.value)) set(hex.value);
    };
    custom.oninput = () => set(custom.value);
    function draw() {
      draft.color = draft.stops[0];
      tint(draft);
      custom.value = hex.value = draft.stops[index];
      light.value = Math.round(hsv(hex.value.slice(1))[2] * 100);
      wheel.replaceChildren();
      stops.replaceChildren();
      draft.stops.forEach((color, i) => {
        const [h, s] = hsv(color.slice(1));
        const swatch = button("Color " + (i + 1), "", () => { index = i; draw(); });
        const dot = el("span", "zw-dot");
        dot.dataset.index = i;
        dot.style.left = 50 + 50 * s * Math.sin(h * Math.PI / 180) + "%";
        dot.style.top = 50 - 50 * s * Math.cos(h * Math.PI / 180) + "%";
        dot.style.background = swatch.style.background = color;
        dot.toggleAttribute("selected", index === i);
        swatch.setAttribute("aria-pressed", String(index === i));
        stops.append(swatch);
        wheel.append(dot);
      });
      add.disabled = draft.stops.length >= 4;
      remove.disabled = draft.stops.length < 2;
      stops.append(add, remove, custom, hex);
    }
    function drag(event) {
      const box = wheel.getBoundingClientRect();
      const x = 2 * (event.clientX - box.left) / box.width - 1;
      const y = 2 * (event.clientY - box.top) / box.height - 1;
      const hue = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
      set(rgb(hue, Math.min(1, Math.hypot(x, y)), light.value / 100));
    }
    wheel.onpointerdown = event => {
      wheel.setPointerCapture(event.pointerId);
      if (event.target.dataset.index != null) {
        index = Number(event.target.dataset.index);
        draw();
      } else drag(event);
    };
    wheel.onpointermove = event => { if (wheel.hasPointerCapture(event.pointerId)) drag(event); };
    const modes = el("div", "zw-row zw-modes");
    for (const [label, offsets] of Object.entries({
      Analogous: [0, 30, 330], Opposite: [0, 180], Triad: [0, 120, 240],
    })) modes.append(button(label, label, () => {
      const [h, s, v] = hsv(draft.color.slice(1));
      draft.stops = offsets.map(offset => rgb(h + offset, s, v));
      index = 0;
      draw();
    }));
    const styleModes = el("div", "zw-row zw-modes");
    for (const [styleKey, label] of [["linear", "Linear"], ["radial", "Mesh"]]) {
      const styleBtn = button(label + " gradient", label, () => {
        draft.style = styleKey;
        for (const child of styleModes.children) {
          child.setAttribute("aria-pressed", String(child.dataset.style === styleKey));
        }
        tint(draft);
      });
      styleBtn.dataset.style = styleKey;
      styleBtn.setAttribute("aria-pressed", String((draft.style || "linear") === styleKey));
      styleModes.append(styleBtn);
    }
    function presets() {
      palette.replaceChildren();
      for (const colors of themes.slice(page, page + 9)) {
        const swatch = button(colors.join(", "), "", () => {
          draft.stops = [...colors];
          index = 0;
          draw();
        });
        swatch.style.background = colors.length > 1 ? "linear-gradient(125deg," + colors.join(",") + ")" : colors[0];
        palette.append(swatch);
      }
      palette.append(button("Next presets", "›", () => { page = (page + 9) % themes.length; presets(); }));
    }
    presets();
    const brightness = control("Brightness", light);
    brightness.classList.add("zw-slider");
    view.append(preview, wheel, stops, modes, styleModes, palette, brightness, range("Angle", "angle", 0, 360),
      range("Opacity", "opacity", 25, 80), range("Texture", "grain", 0, 100),
      button("Done", "Done", done, "zw-primary"));
    draw();
    return view;
  }
  window.ZenithDesign = { glyph, tint, iconPicker, themePicker };
})();
