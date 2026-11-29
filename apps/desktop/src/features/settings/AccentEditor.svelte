<script lang="ts">
  import { untrack } from 'svelte';
  import { hexToRgb, hsvToRgb, normalizeHex, rgbToHex, rgbToHsv, type Hsv, type Rgb } from './accent-color';

  let { initial, spaceName, recents, onpreview, onapply, oncancel }: {
    initial: string; spaceName: string; recents: string[];
    onpreview: (color: string) => void; onapply: (color: string) => void; oncancel: () => void;
  } = $props();
  const original = untrack(() => normalizeHex(initial) ?? '#8b7cf6');
  const hintId = $props.id();
  const channelNames = ['Red', 'Green', 'Blue'];
  let hsv = $state(rgbToHsv(hexToRgb(original)));
  let hexText = $state(original.toUpperCase());
  let channels = $state(hexToRgb(original).map(String));
  const color = $derived(rgbToHex(hsvToRgb(hsv)));
  const validChannel = (s: string) => /^\d{1,3}$/.test(s) && Number(s) <= 255;
  const hexValid = $derived(normalizeHex(hexText) !== null);
  const rgbValid = $derived(channels.every(validChannel));
  const limit = (n: number) => Math.max(0, Math.min(1, n));

  function paint(next: Hsv, source: 'hex' | 'rgb' | 'picker' = 'picker') {
    hsv = next;
    const rgb = hsvToRgb(next), hex = rgbToHex(rgb);
    if (source !== 'hex') hexText = hex.toUpperCase();
    if (source !== 'rgb') channels = rgb.map(String);
    onpreview(hex);
  }

  function typeHex(raw: string) {
    hexText = raw;
    const hex = normalizeHex(raw);
    if (hex) paint(rgbToHsv(hexToRgb(hex), hsv.h), 'hex');
  }

  function typeChannel(index: number, raw: string) {
    channels[index] = raw;
    if (channels.every(validChannel)) {
      const [r, g, b] = channels.map(Number);
      const rgb: Rgb = [r, g, b];
      paint(rgbToHsv(rgb, hsv.h), 'rgb');
    }
  }

  function pickPoint(e: PointerEvent & { currentTarget: HTMLElement }) {
    const r = e.currentTarget.getBoundingClientRect();
    paint({ h: hsv.h, s: limit((e.clientX - r.left) / r.width), v: limit(1 - (e.clientY - r.top) / r.height) });
  }

  function movePoint(e: KeyboardEvent) {
    const step = e.shiftKey ? .1 : .01;
    let { s, v } = hsv;
    switch (e.key) {
      case 'ArrowLeft': s -= step; break;
      case 'ArrowRight': s += step; break;
      case 'ArrowUp': v += step; break;
      case 'ArrowDown': v -= step; break;
      case 'Home': s = 0; break;
      case 'End': s = 1; break;
      default: return;
    }
    e.preventDefault();
    paint({ h: hsv.h, s: limit(s), v: limit(v) });
  }
</script>

<form onsubmit={(e) => { e.preventDefault(); if (hexValid && rgbValid) onapply(color); }}>
  <header>
    <div><h3>Custom accent</h3><span class="space">{spaceName} space</span></div>
    <span class="sample" style:--before={original} style:--after={color} title={`Saved: ${original} · Preview: ${color}`}></span>
  </header>

  <span hidden id={hintId}>Left and right adjust saturation. Up and down adjust brightness. Hold Shift for larger steps.</span>
  <div class="plane" data-plane role="slider" tabindex="0" aria-label="Saturation and brightness"
    aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(hsv.s * 100)}
    aria-valuetext={`${Math.round(hsv.s * 100)}% saturation, ${Math.round(hsv.v * 100)}% brightness`}
    aria-describedby={hintId}
    style:--h={hsv.h} onkeydown={movePoint}
    onpointerdown={(e) => { if (e.button === 0 && e.isPrimary) { e.currentTarget.setPointerCapture(e.pointerId); pickPoint(e); } }}
    onpointermove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) pickPoint(e); }}>
    <span class="marker" style:left={`${hsv.s * 100}%`} style:top={`${(1 - hsv.v) * 100}%`} style:background={color}></span>
  </div>

  <label class="hue">Hue <span>{Math.round(hsv.h)}°</span>
    <input aria-label="Hue" type="range" min="0" max="360" step="1" value={hsv.h} style:--h={hsv.h}
      aria-valuetext={`${Math.round(hsv.h)} degrees`} oninput={(e) => paint({ ...hsv, h: e.currentTarget.valueAsNumber })} />
  </label>

  <div class="values">
    <label>Hex<input class="field" type="text" aria-label="Hex colour" aria-invalid={!hexValid}
      value={hexText} spellcheck="false" autocomplete="off" oninput={(e) => typeHex(e.currentTarget.value)} /></label>
    {#each channelNames as name, i (name)}
      <label>{name[0]}<input class="field" type="text" inputmode="numeric" aria-label={name} aria-invalid={!validChannel(channels[i])}
        value={channels[i]} autocomplete="off" oninput={(e) => typeChannel(i, e.currentTarget.value)} /></label>
    {/each}
  </div>
  {#if !hexValid || !rgbValid}
    <span class="error" role="status">{!hexValid ? 'Enter a 3- or 6-digit hex colour.' : 'Enter a whole number from 0 to 255.'}</span>
  {/if}

  <div class="recents">
    <span>Recent colours</span>
    {#if recents.length}
      <div class="chips">
        {#each recents as c (c)}
          <button type="button" class:current={color === c} style:background={c} aria-label={`Use ${c}`} title={c.toUpperCase()}
            onclick={() => paint(rgbToHsv(hexToRgb(c), hsv.h))}></button>
        {/each}
      </div>
    {:else}
      <small>Applied colours appear here.</small>
    {/if}
  </div>
  <footer>
    <button type="button" class="btn ghost" onclick={oncancel}>Cancel</button>
    <button type="submit" class="btn apply" disabled={!hexValid || !rgbValid}>Apply</button>
  </footer>
</form>

<style>
  form { display: grid; gap: 12px; padding: 16px; }
  header, footer, .hue { display: flex; align-items: center; justify-content: space-between; }
  header > div { min-width: 0; }
  h3 { margin: 0; font: 600 16px/1.3 var(--font-display); }
  .space { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--text-2); font-size: 12px; }
  .sample {
    flex: none; width: 32px; height: 24px; margin-left: 8px; border-radius: 6px;
    background: linear-gradient(90deg, var(--before) 50%, var(--after) 50%);
    box-shadow: inset 0 0 0 1px rgb(128 128 128 / .55);
  }
  .plane {
    position: relative; width: 100%; aspect-ratio: 1; max-height: clamp(110px, 29vh, 260px);
    border-radius: 6px; overflow: clip; touch-action: none; cursor: crosshair;
    background: linear-gradient(to top, black, transparent), linear-gradient(to right, white, transparent), hsl(var(--h) 100% 50%);
  }
  .marker { position: absolute; width: 14px; height: 14px; transform: translate(-50%, -50%); pointer-events: none; }
  .marker, .hue input::-webkit-slider-thumb { border: 2px solid white; border-radius: 50%; box-shadow: 0 0 0 1px rgb(0 0 0 / .6), 0 1px 3px #0008; }
  .hue, .values label, .recents { font-size: 12px; font-weight: 500; }
  .hue { flex-wrap: wrap; gap: 3px; }
  .hue span { color: var(--text-2); font-variant-numeric: tabular-nums; }
  .hue input { appearance: none; width: 100%; height: 18px; margin: 0; background: transparent; cursor: pointer; }
  .hue input::-webkit-slider-runnable-track { height: 8px; border-radius: 10px; background: linear-gradient(to right, red, yellow, lime, cyan, blue, magenta, red); }
  .hue input::-webkit-slider-thumb { appearance: none; width: 14px; height: 14px; margin-top: -3px; background: hsl(var(--h) 100% 50%); }
  .values { display: grid; grid-template-columns: 1.9fr repeat(3, 1fr); gap: 6px; }
  .values label, .recents { display: grid; gap: 4px; }
  .field { width: 100%; min-width: 0; padding: 0 6px; font: 12px var(--mono); }
  .field[aria-invalid='true'] { border-color: var(--danger); }
  .error { margin-top: -6px; color: var(--danger); font-size: 12px; }
  .recents small { font-size: 12px; font-weight: 400; color: var(--text-2); }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 3px; }
  .chips button { width: 21px; height: 21px; border-radius: 50%; box-shadow: inset 0 0 0 1px #8888; }
  .chips .current { outline: 1px solid var(--text-2); outline-offset: 2px; }
  footer { justify-content: flex-end; gap: 6px; padding-top: 10px; border-top: 1px solid var(--line); }
  .apply { background: var(--text); color: var(--panel-bg); }
  .apply:hover { background: color-mix(in srgb, var(--text) 90%, var(--panel-bg)); }
  :is(.field, .plane, input, button):focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
</style>
