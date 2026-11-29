<script lang="ts">
  import Toggle from '$shared/ui/Toggle.svelte';
  import { ui } from '$shared/ui/ui.svelte';
  import { settings } from '$features/settings/settings.svelte';
  import { downloadsApi } from '../api';
  import type { MediaToolName } from '../types';
  import { deliveryText, toolLabels, toolStatus } from './media-tools';
  import { watchTools } from './watch-tools.svelte';

  const helpers = [
    { name: 'ffmpeg', enabled: 'useFfmpeg', path: 'ffmpegPath', description: 'Convert audio formats and combine tracks that Zenith cannot merge itself.' },
    { name: 'ytdlp', enabled: 'useYtdlp', path: 'ytdlpPath', description: 'Look for video on supported sites when Zenith cannot find a direct stream.' },
  ] as const;
  const s = $derived(settings.value);
  let expanded = $state(false);
  const status = watchTools(() => expanded);
  const tools = $derived(status.snapshot);

  async function pick(tool: MediaToolName) {
    try {
      const path = await (tool === 'ffmpeg' ? downloadsApi.mediaPickFfmpeg() : downloadsApi.mediaPickYtdlp());
      if (path) settings.update({ [`${tool}Path`]: path });
    } catch (e) {
      ui.toast(String(e), { icon: 'alert' });
    }
  }

  async function remove(tool: MediaToolName) {
    try {
      await downloadsApi.mediaRemoveTool(tool);
      status.refresh();
      ui.toast(`Removed the legacy ${toolLabels[tool]} copy`, { icon: 'check' });
    } catch (e) {
      ui.toast(String(e), { icon: 'alert' });
    }
  }
</script>

<p class="intro">Direct files, HLS and DASH use the built-in downloader. On first normal launch, Zenith downloads enabled video helpers on an unmetered connection.</p>
<details bind:open={expanded}>
  <summary>Advanced</summary>
  {#each helpers as helper (helper.name)}
    {@const tool = helper.name}
    {@const enabled = s[helper.enabled]}
    {@const custom = s[helper.path]}
    <div class="helper">
      <div class="heading">
        <b>{toolLabels[tool]}</b>
        <Toggle checked={enabled} label="Use {toolLabels[tool]}" onchange={(v) => settings.update({ [helper.enabled]: v })} />
      </div>
      <p>{helper.description}</p>
      <p>{toolStatus(tool, tools, enabled)}</p>
      {#if enabled && tools?.[tool] && tools[`${tool}Delivery`].state !== 'ready'}
        <p>{deliveryText(tool, tools[`${tool}Delivery`])}</p>
      {/if}
      {#if custom && (!enabled || tools?.[`${tool}Source`] !== 'custom')}
        <p>Saved custom path: {custom}</p>
      {/if}
      <div class="buttons">
        <button class="btn" onclick={() => void pick(tool)} aria-label="Choose custom {toolLabels[tool]} executable">Choose executable…</button>
        {#if custom}<button class="btn ghost" onclick={() => settings.update({ [helper.path]: null })}>Use automatic path</button>{/if}
        {#if tools?.[`${tool}Managed`]}
          <button class="btn ghost" onclick={() => void remove(tool)} aria-label="Remove legacy {toolLabels[tool]} copy">Remove legacy copy</button>
        {/if}
      </div>
    </div>
  {/each}
</details>

<style>
  summary { padding: 12px 0; font-weight: 500; cursor: pointer; }
  .intro, .helper p { margin: 3px 0; color: var(--text-3); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; }
  .helper { padding: 10px 0; border-top: 1px solid var(--line); }
  .intro { margin: 12px 0 0; }
  .heading, .buttons { display: flex; align-items: center; gap: 6px; }
  .heading { justify-content: space-between; }
  .heading b { font-weight: 500; }
  .buttons { flex-wrap: wrap; margin-top: 8px; }
</style>
