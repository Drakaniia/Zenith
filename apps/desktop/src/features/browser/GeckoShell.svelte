<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { GeckoHost } from "$platform/gecko-host";

  let { host }: { host: GeckoHost } = $props();
  let view = $state.raw(untrack(() => host.snapshot()));
  let draft = $state<string | null>(null);
  let error = $state("");
  let address: HTMLInputElement;
  function reset() { draft = null; error = ""; }

  onMount(() => host.subscribe(next => {
    // Do not overwrite typing on title/progress updates. Never carry a draft
    // across a tab switch or a committed location change (including redirects).
    if (next.selected !== view.selected || next.url !== view.url) reset();
    view = next;
  }));

  function submit(event: SubmitEvent) {
    event.preventDefault(); // no default navigation of browser.xhtml, even for synthetic events
    if (!event.isTrusted || event.target !== event.currentTarget) return;
    try {
      if (host.navigate(address.value, view.selected)) reset();
      else error = "Enter a full http:// or https:// URL without credentials.";
    } catch {
      error = "Gecko could not open this address.";
    }
  }
</script>

<nav aria-label="Zenith browser controls">
  <div class="controls">
    <button type="button" data-action="back" disabled={!view.canGoBack} onclick={e => e.isTrusted && host.back()}>Back</button>
    <button type="button" data-action="forward" disabled={!view.canGoForward} onclick={e => e.isTrusted && host.forward()}>Forward</button>
    <form onsubmit={submit} aria-label="Open a web address" autocomplete="off">
      <input data-address="" aria-label="Web address" dir="ltr" type="text" spellcheck="false" placeholder="https://example.com"
        bind:this={address} value={draft ?? view.url} oninput={() => { draft = address.value; error = ""; }}
        onkeydown={e => { if (e.key === "Escape") reset(); }} />
      <button type="submit" data-action="go">Go</button>
    </form>
    <button type="button" data-action="native-address" onclick={e => e.isTrusted && host.nativeAddressBar()}>Native address bar</button>
    <button type="button" data-action="new-tab" onclick={e => e.isTrusted && host.create()}>New tab</button>
    <button type="button" data-action="close-tab" disabled={!view.canClose} onclick={e => e.isTrusted && host.close(view.selected)}>Close tab</button>
  </div>
  {#if error}<span role="status">{error}</span>{/if}
  <div class="tabs" role="group" aria-label="Visible tabs">
    {#each view.tabs as tab (tab.id)}
      <button type="button" data-tab={tab.id} aria-pressed={tab.id === view.selected} title={tab.label}
        onclick={e => e.isTrusted && host.select(tab.id)}><bdi>{tab.label}</bdi></button>
    {/each}
  </div>
</nav>

<style>
  :global(#zenith-shell) { flex: none; min-width: 0; }
  :global(:root[inDOMFullscreen] #zenith-shell), :global(:root[customizing] #zenith-shell) { display: none; }
  nav { display: grid; gap: 3px; padding: 4px 8px; font: menu; background: Canvas; color: CanvasText; border-bottom: 1px solid GrayText; }
  .controls, .tabs, form { display: flex; gap: 4px; align-items: center; min-width: 0; }
  .controls { flex-wrap: wrap; }
  form { flex: 1 1 18em; }
  input { flex: 1; min-width: 0; }
  .tabs { overflow-x: auto; }
  .tabs button { flex: none; max-width: 16em; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  button[aria-pressed="true"] { font-weight: bold; border-bottom: 2px solid AccentColor; }
</style>
