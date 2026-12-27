<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { downloadsApi } from './api';
  import { fly, fade } from 'svelte/transition';
  import Icon from '$shared/ui/Icon.svelte';
  import { on } from '$platform/ipc';
  import { browser } from '$features/browser/browser.svelte';
  import { settings } from '$features/settings/settings.svelte';
  import { ui, type MediaAnchor } from '$shared/ui/ui.svelte';
  import { overlayLease, overlaySurface, paneRectOf } from '$platform/layout.svelte';
  import { flights } from './flights.svelte';
  import { copyText } from '$shared/clipboard';
  import { openInternal } from '$features/browser/target';
  import { kindLabel, mediaMeta, mediaTitle } from './media';
  import { canConvertAudio, helperHint, toolAvailable } from './video/media-tools';
  import { watchTools } from './video/watch-tools.svelte';
  import { displayHost } from '$shared/url';
  import type { AudioFormat, MediaItem, MediaReport } from './types';
  import type { IconName } from '$shared/ui/icons';

  const open = $derived(ui.media);
  const tab = $derived(open ? browser.tabs[open.tabId] : undefined);
  const tabHost = $derived(tab && /^https?:/i.test(tab.url) ? displayHost(tab.url).toLowerCase() : '');
  const siteHidden = $derived(
    !!tabHost && settings.value.mediaDisabledSites.some((s) => s.toLowerCase() === tabHost),
  );

  let report = $state<MediaReport | null>(null);
  let probed = $state<{ probeId: string; items: MediaItem[] } | null>(null);
  let loading = $state(false);
  let probing = $state(false);
  let autoProbed = $state(false);
  let error = $state('');
  let picks = $state<Record<string, { variant: string; audio: string; audioFormat: '' | AudioFormat }>>({});
  let started = $state<Record<string, boolean>>({});
  let busy = $state<Record<string, boolean>>({});
  let resolvedThumbs = $state<Record<string, string>>({});
  let thumbPending = new Set<string>();
  let anchor = $state<{ left: number; top: number; inline: boolean } | null>(null);
  let listEl: HTMLDivElement | undefined = $state();
  const tools = watchTools(() => !!open);
  const ffmpeg = $derived(toolAvailable('ffmpeg', tools.snapshot, settings.value.useFfmpeg, !!report?.ffmpeg));
  const ytdlp = $derived(toolAvailable('ytdlp', tools.snapshot, settings.value.useYtdlp, !!report?.ytdlp));
  $effect(() => {
    if (!ffmpeg) for (const p of Object.values(picks)) if (p.audioFormat) p.audioFormat = '';
  });
  let seq = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  const shownItems = $derived.by(() => {
    const direct: { key: string; item: MediaItem; probeId: string | null }[] = [];
    const mse: { key: string; item: MediaItem; probeId: string | null }[] = [];
    for (const item of report?.items ?? []) {
      const row = { key: `n:${item.id}`, item, probeId: null };
      if (item.kind === 'mse') mse.push(row);
      else direct.push(row);
    }
    const ytdlpRows: { key: string; item: MediaItem; probeId: string | null }[] = [];
    if (probed) {
      for (const item of probed.items) {
        ytdlpRows.push({ key: `p:${probed.probeId}:${item.id}`, item, probeId: probed.probeId });
      }
    }
    return [...direct, ...ytdlpRows, ...mse];
  });

  function ensurePick(key: string, item: MediaItem) {
    if (!picks[key]) {
      picks[key] = {
        variant: item.variants[0]?.id ?? '',
        audio: item.audioTracks[0]?.id ?? '',
        audioFormat: '',
      };
    }
  }

  function resolveItemThumb(item: MediaItem, tabId: string, referer: string | null) {
    const raw = item.thumbnail;
    if (!raw || !/^https?:/i.test(raw) || raw in resolvedThumbs || thumbPending.has(raw)) return;
    thumbPending.add(raw);
    const mine = seq;
    void downloadsApi
      .mediaThumbnail(raw, referer, tabId)
      .then((data) => {
        if (mine === seq && data && data.startsWith('data:image/')) {
          resolvedThumbs[raw] = data;
        }
      })
      .catch(() => {});
  }

  function thumbSrc(item: MediaItem): string | null {
    const raw = item.thumbnail;
    if (!raw) return null;
    if (raw.startsWith('data:image/')) return raw;
    return resolvedThumbs[raw] ?? null;
  }

  async function load(scan: boolean) {
    const target = ui.media;
    if (!target) return;
    const mine = ++seq;
    loading = true;
    error = '';
    try {
      const r = await downloadsApi.mediaList(target.tabId, scan);
      if (mine !== seq) return;
      const referer = tab && /^https?:/i.test(tab.url) ? tab.url : null;
      for (const item of r.items) {
        ensurePick(`n:${item.id}`, item);
        resolveItemThumb(item, target.tabId, referer);
      }

      report = r;
      if (target.hint) {
        await tick();
        listEl?.querySelector('.item.hinted')?.scrollIntoView({ block: 'nearest' });
      }
      const hasDirect = r.items.some((i) => i.kind !== 'mse' && !i.protected);
      const ytdlpReady = toolAvailable('ytdlp', tools.snapshot, settings.value.useYtdlp, !!r.ytdlp);
      if (scan && !autoProbed && !probed && !hasDirect && r.drm === 0 && ytdlpReady && tab && /^https?:/i.test(tab.url)) {
        autoProbed = true;
        void inspectWithYtdlp(true);
      }
    } catch (e) {
      if (mine === seq) {
        error = String(e);
        report = null;
      }
    } finally {
      if (mine === seq) loading = false;
    }
  }

  async function inspectWithYtdlp(silent = false) {
    const target = ui.media;
    if (!target || !tab || !/^https?:/i.test(tab.url) || probing) return;
    const mine = seq;
    probing = true;
    error = '';
    try {
      const r = await downloadsApi.mediaProbeUrl(tab.url, true, target.tabId);
      if (mine !== seq) return;
      if (!r.items.length) {
        if (!silent) {
          ui.toast(r.hint || 'No downloadable video found on this page', { icon: 'alert', timeout: 5000 });
        }
        return;
      }
      for (const item of r.items) {
        ensurePick(`p:${r.probeId}:${item.id}`, item);
        resolveItemThumb(item, target.tabId, tab.url);
      }
      probed = { probeId: r.probeId, items: r.items };
    } catch (e) {
      if (mine === seq && !silent) {
        ui.toast(String(e), { icon: 'alert', timeout: 6000 });
      }
    } finally {
      if (mine === seq) probing = false;
    }
  }

  function placement(tabId: string, videoAnchor?: MediaAnchor | null) {
    const panelW = Math.min(410, window.innerWidth - 24);
    if (videoAnchor) {
      const pane = paneRectOf(tabId);
      if (pane) {
        const scale = videoAnchor.dpr / (window.devicePixelRatio || 1);
        const right = pane.x + (videoAnchor.x + videoAnchor.w) * scale - 12;
        const left = Math.max(8, Math.min(right - panelW, window.innerWidth - panelW - 8));
        const top = Math.max(8, Math.min(pane.y + videoAnchor.y * scale + 48, window.innerHeight - 260));
        anchor = { left, top, inline: true };
        return;
      }
    }
    const pill = document.querySelector<HTMLElement>('.sidebar:not(.floating) .pill');
    if (pill && !settings.value.compact) {
      const r = pill.getBoundingClientRect();
      anchor = { left: Math.max(8, r.left), top: r.bottom + 8, inline: false };
    } else {
      anchor = null;
    }
  }

  $effect(() => {
    const target = open;
    seq++;
    report = null;
    probed = null;
    autoProbed = false;
    picks = {};
    started = {};
    busy = {};
    resolvedThumbs = {};
    thumbPending = new Set();
    error = '';
    if (!target) return;
    placement(target.tabId, target.anchor);
    if (!browser.tabs[target.tabId]?.live) {
      report = { items: [], blobs: 0, drm: 0, ffmpeg: false, ytdlp: false };
      error = 'This tab is asleep. Open it, play the video, then look again.';
      return;
    }
    void load(true);
  });

  onMount(() => {
    const unlisten = on('media-changed', (e) => {
      if (ui.media && e.tabId === ui.media.tabId) {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => void load(false), 250);
      }
    });
    return () => {
      clearTimeout(refreshTimer);
      void unlisten.then((f) => f());
    };
  });

  function close() {
    ui.media = null;
  }

  function hinted(item: MediaItem): boolean {
    const hint = open?.hint ?? '';
    return !!hint && /^https?:/i.test(hint) && item.url === hint;
  }

  function iconFor(item: MediaItem, fmt: '' | AudioFormat): IconName {
    if (item.live) return 'radio';
    return item.audioOnly || !!fmt ? 'music' : 'film';
  }

  function variantIsAudio(key: string, item: MediaItem): boolean {
    if (picks[key]?.audioFormat) return true;
    const id = picks[key]?.variant;
    return !!item.variants.find((v) => v.id === id)?.audioOnly;
  }

  async function download(key: string, item: MediaItem, probeId: string | null, button: HTMLElement) {
    const target = ui.media;
    if (!target || busy[key]) return;
    busy[key] = true;
    const thumb = button.closest('.item')?.querySelector<HTMLElement>('.thumb')?.getBoundingClientRect();
    try {
      const p = picks[key];
      const fmt: AudioFormat | null = p?.audioFormat || null;
      const audioOnly = variantIsAudio(key, item);
      const track = audioOnly && !fmt ? null : p?.audio || null;
      if (probeId) {
        await downloadsApi.mediaDownloadProbed(probeId, item.id, p?.variant || null, track, fmt, target.tabId);
      } else {
        await downloadsApi.mediaDownload(target.tabId, item.id, p?.variant || null, track, fmt);
      }
      started[key] = true;
      if (thumb) {
        flights.launch(
          { x: thumb.left, y: thumb.top, w: thumb.width, h: thumb.height },
          {
            icon: iconFor(item, fmt ?? ''),
            label: (fmt || (audioOnly ? '' : item.ext)).slice(0, 4).toUpperCase(),
            color: null,
            thumbnail: !fmt && !audioOnly ? thumbSrc(item) : null,
          },
        );
      }
    } catch (e) {
      const message = String(e);
      const already = message.startsWith('Already downloaded');

      ui.toast(message, {
        icon: already ? 'check' : 'alert',
        timeout: already ? 4000 : 6500,
      });
    } finally {
      busy[key] = false;
    }
  }

  async function copyLink(item: MediaItem) {
    await copyText(item.url);
    ui.toast('Media address copied', { icon: 'link' });
  }

  function toggleHideOnSite() {
    if (!tabHost) return;
    const list = settings.value.mediaDisabledSites;
    if (siteHidden) {
      settings.update({ mediaDisabledSites: list.filter((s) => s.toLowerCase() !== tabHost) });
      ui.toast(`Video button enabled on ${tabHost}`, { icon: 'check' });
    } else {
      settings.update({ mediaDisabledSites: [...list, tabHost] });
      close();
      ui.toast(`Video button hidden on ${tabHost}`, {
        icon: 'eyeOff',
        timeout: 5500,
        action: {
          label: 'Undo',
          run: () =>
            settings.update({
              mediaDisabledSites: settings.value.mediaDisabledSites.filter((s) => s.toLowerCase() !== tabHost),
            }),
        },
      });
    }
  }
</script>

{#if open}
  <div class="root" use:overlayLease>
    <div class="catcher" role="presentation" transition:fade={{ duration: 100 }} onpointerdown={close}></div>
    <div
      class="panel glass"
      use:overlaySurface={10}
      class:centered={!anchor}
      class:inline={anchor?.inline}
      style:left={anchor ? `${anchor.left}px` : null}
      style:top={anchor ? `${anchor.top}px` : null}
      transition:fly={{ y: -8, duration: 160 }}
      role="dialog"
      aria-label="Videos on this page"
    >
      <header>
        <div class="heading">
          <h3>{anchor?.inline ? 'Download video' : 'Videos on this page'}</h3>
          <span class="sub ellipsis">{tabHost}</span>
        </div>
        {#if ytdlp && tabHost && shownItems.some(({ item }) => !item.protected) && !probed}
          <button class="btn ghost sm" title="Check the page URL for other formats with yt-dlp" disabled={probing} onclick={() => void inspectWithYtdlp()}>
            {probing ? 'Checking…' : 'More formats'}
          </button>
        {/if}
        <button class="icon-btn sm" title="Search the page again" disabled={loading} onclick={() => void load(true)}>
          <span class:spin={loading}><Icon name="reload" size={14} /></span>
        </button>
        <button class="icon-btn sm" title="Close (Esc)" onclick={close}><Icon name="close" size={14} /></button>
      </header>

      {#if (!report && loading) || (probing && !shownItems.length)}
        <div class="state"><span class="spinner"></span><p>{probing ? 'Checking the page URL…' : 'Looking for videos…'}</p></div>
      {:else if error}
        <div class="state"><Icon name="alert" size={22} /><p>{error}</p></div>
      {:else if shownItems.length}
        <div class="list" bind:this={listEl}>
          {#each shownItems as { key, item, probeId } (key)}
            {@const p = picks[key]}
            {@const src = thumbSrc(item)}
            <div class="item" class:hinted={hinted(item)} class:locked={item.protected}>
              <div class="thumb" class:video={!!src} class:live={item.live}>
                {#if src}
                  <img {src} alt="" draggable="false" />
                  {#if item.live}<span class="live-dot" aria-hidden="true"></span>{/if}
                {:else}
                  <Icon name={iconFor(item, p?.audioFormat ?? '')} size={18} />
                {/if}
              </div>
              <div class="info">
                <div class="name ellipsis" title={item.url}>{mediaTitle(item)}</div>
                <div class="meta ellipsis" title={mediaMeta(item)}>{mediaMeta(item)}</div>
                {#if !item.protected && p}
                  <div class="choices">
                    {#if item.variants.length > 1 && !p.audioFormat}
                      <select class="field" aria-label="Quality" bind:value={p.variant}>
                        {#each item.variants as v (v.id)}<option value={v.id}>{v.label}</option>{/each}
                      </select>
                    {/if}
                    {#if item.audioTracks.length > 1 && (!variantIsAudio(key, item) || p.audioFormat)}
                      <select class="field" aria-label="Audio language" bind:value={p.audio}>
                        {#each item.audioTracks as a (a.id)}<option value={a.id}>{a.label}</option>{/each}
                      </select>
                    {/if}
                    {#if canConvertAudio(item, ffmpeg)}
                      <select class="field" aria-label="Format" bind:value={p.audioFormat}>
                        <option value="">{item.audioOnly ? 'Original audio' : 'Video'}</option>
                        <option value="m4a">Audio · M4A</option>
                        <option value="mp3">Audio · MP3</option>
                        <option value="opus">Audio · Opus</option>
                      </select>
                    {/if}
                  </div>
                {/if}
                {#if item.protected}
                  <p class="warn"><Icon name="shield" size={12} /> DRM-protected: it can't be saved</p>
                {:else if item.note}
                  <p class="note">{item.note}</p>
                {/if}
              </div>
              <div class="actions">
                <button class="icon-btn sm" title="Copy media address" onclick={() => void copyLink(item)}><Icon name="link" size={14} /></button>
                <button
                  class="btn primary go"
                  disabled={item.protected || busy[key] || (item.kind === 'ytdlp' && !ytdlp) || (item.live && item.kind === 'dash')}
                  title={
                    item.kind === 'mse'
                      ? 'Capture the playing stream directly into Downloads — click Stop there to save'
                      : item.live
                        ? 'Record from now until you stop it in Downloads'
                        : `Download ${p?.audioFormat ? p.audioFormat.toUpperCase() + ' audio' : kindLabel(item).toLowerCase()}`
                  }
                  onclick={(e) => void download(key, item, probeId, e.currentTarget)}
                >
                  {#if started[key]}
                    <Icon name="check" size={14} />{item.kind === 'mse' ? 'Capturing' : item.live ? 'Recording' : 'Started'}
                  {:else if item.kind === 'mse'}
                    <Icon name="dot" size={14} />Capture
                  {:else if item.live}
                    <Icon name="dot" size={14} />Record
                  {:else}
                    <Icon name="download" size={14} />Download
                  {/if}
                </button>
              </div>
            </div>
          {/each}
        </div>
        {#if !ffmpeg && shownItems.some(({ item }) => !item.protected && !item.live)}
          <p class="foot-note">Audio conversion needs FFmpeg. {helperHint('ffmpeg', tools.snapshot, settings.value.useFfmpeg)}</p>
        {/if}
        {#if !ytdlp && tabHost && shownItems.some(({ item }) => !item.protected)}
          <p class="foot-note">Checking the page URL for more formats needs yt-dlp. {helperHint('ytdlp', tools.snapshot, settings.value.useYtdlp)}</p>
        {/if}
        {#if report && report.drm > 0}
          <p class="foot-note"><Icon name="shield" size={12} /> A player on this page uses DRM; its video can't be saved.</p>
        {/if}
      {:else}
        <div class="state">
          <Icon name="film" size={24} />
          {#if report && report.drm > 0}
            <p>This video is DRM-protected, so it can't be saved.</p>
          {:else if report && report.blobs > 0}
            <p>Play the video briefly, then search again for its stream.</p>
          {:else}
            <p>No direct streams found yet. Start playing the video, then search again.</p>
          {/if}
          {#if report && !report.drm && tabHost && !ytdlp}
            <p>Page URL lookup needs yt-dlp. {helperHint('ytdlp', tools.snapshot, settings.value.useYtdlp)}</p>
          {/if}
          <div class="state-actions">
            {#if report && ytdlp && !report.drm && tabHost}
              <button class="btn primary" disabled={probing} onclick={() => void inspectWithYtdlp()}>
                <Icon name="film" size={14} />Check page URL
              </button>
            {/if}
            <button class="btn" disabled={loading} onclick={() => void load(true)}><Icon name="reload" size={14} />Search again</button>
          </div>
        </div>
      {/if}

      <footer>
        <div class="foot-left">
          <button
            class="btn ghost sm"
            onclick={() => {
              close();
              openInternal('downloads');
            }}><Icon name="download" size={14} />Downloads</button
          >
          {#if settings.value.mediaButton && tabHost}
            <button class="hint" title={siteHidden ? `Show the hover button on ${tabHost} again` : `Hide the floating video button on ${tabHost}`} onclick={toggleHideOnSite}>
              {siteHidden ? `Show on ${tabHost}` : `Hide on ${tabHost}`}
            </button>
          {/if}
        </div>

      </footer>
    </div>
  </div>
{/if}

<style>
  .root { position: fixed; inset: 0; z-index: 86; }
  .catcher { position: absolute; inset: 0; }
  .panel {
    position: absolute;
    width: min(430px, calc(100vw - 24px));
    max-height: calc(100vh - 110px);
    display: flex;
    flex-direction: column;
    border-radius: var(--radius-xl);
    padding: 10px;
  }
  .panel.inline { width: min(410px, calc(100vw - 24px)); }
  .panel.centered { left: 50%; top: 56px; transform: translateX(-50%); }
  header { display: flex; align-items: center; gap: 4px; padding: 2px 2px 8px 8px; }
  .heading { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  h3 { margin: 0; font: 600 14px/1.2 var(--font-display); }
  .sub { font-size: 11.5px; color: var(--text-3); }
  .spin { display: grid; animation: spin 0.9s linear infinite; }
  .list { display: flex; flex-direction: column; gap: 2px; overflow-y: auto; min-height: 0; }
  .item { display: flex; align-items: flex-start; gap: 10px; padding: 8px 6px 8px 8px; border-radius: var(--radius); }
  .item:hover { background: var(--hover); }
  .item.hinted { background: color-mix(in srgb, var(--accent) 14%, transparent); }
  .item.locked .thumb, .item.locked .name { opacity: 0.6; }
  .thumb {
    width: 34px; height: 34px; flex: none; border-radius: 9px;
    display: grid; place-items: center; background: var(--field); color: var(--text-2);
  }
  .thumb.video {
    position: relative; width: 64px; height: 36px; border-radius: 7px;
    overflow: hidden; background: #0d0d10; border: 1px solid var(--line);
  }
  .thumb.video img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .live-dot {
    position: absolute; top: 4px; left: 4px; width: 7px; height: 7px; border-radius: 50%;
    background: var(--danger); box-shadow: 0 0 0 1.5px rgba(0, 0, 0, 0.55);
  }
  .thumb.live { color: var(--danger); }
  .info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .name { font-size: 13px; }
  .meta { font-size: 11.5px; color: var(--text-3); }
  .choices { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
  .choices select { height: 28px; max-width: 100%; padding: 0 8px; font-size: 12px; }
  .warn, .note, .foot-note { display: flex; align-items: center; gap: 5px; margin: 2px 0 0; font-size: 11.5px; }
  .warn { color: var(--warn); }
  .note { color: var(--text-3); }
  .foot-note { padding: 8px 8px 0; color: var(--text-3); }
  .actions { display: flex; align-items: center; gap: 4px; padding-top: 2px; }
  .go { height: 28px; padding: 0 10px; font-size: 12.5px; gap: 5px; }
  .state {
    display: flex; flex-direction: column; align-items: center; gap: 10px;
    padding: 22px 18px 24px; text-align: center; color: var(--text-3);
  }
  .state p { margin: 0; max-width: 320px; line-height: 1.45; }
  .state-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
  .spinner {
    width: 22px; height: 22px; border-radius: 50%;
    border: 2px solid var(--line-strong); border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  footer {
    display: flex; align-items: center; justify-content: space-between;
    gap: 8px; padding: 8px 2px 0; margin-top: 6px; border-top: 1px solid var(--line);
  }
  .foot-left { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .btn.sm { height: 28px; padding: 0 10px; font-size: 12.5px; }
  .hint { font-size: 11.5px; color: var(--text-3); padding: 4px 6px; border-radius: var(--radius-sm); }
  .hint:hover { color: var(--text); background: var(--hover); }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
