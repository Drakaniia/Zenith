import { settings } from '$features/settings/settings.svelte';
import { downloadsApi } from '../api';
import type { ToolsSnapshot } from './media-tools';

/** Delivery starts in the backend, not when a picker opens. Read the current snapshot on open
 * and poll only while this surface is visible. Never overlap requests or apply a late reply. */
export function watchTools(active: () => boolean) {
  let snapshot = $state<ToolsSnapshot>();
  let trigger: (() => void) | undefined;
  $effect(() => {
    snapshot = undefined;
    if (!active()) { trigger = undefined; return; }
    const { useFfmpeg, ffmpegPath, useYtdlp, ytdlpPath, dataSaver } = settings.value;
    void [useFfmpeg, ffmpegPath, useYtdlp, ytdlpPath, dataSaver];
    let closed = false, fetching = false, again = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      clearTimeout(timer);
      if (closed || document.hidden) return;
      if (fetching) { again = true; return; }
      fetching = true;
      try {
        const tools = await downloadsApi.mediaTools();
        if (!closed) snapshot = tools;
      } catch {
        if (!closed) snapshot = null;
      } finally {
        fetching = false;
        if (again && !closed && !document.hidden) { again = false; void poll(); }
        else if (!closed && !document.hidden) timer = setTimeout(poll, 2000);
      }
    }
    trigger = () => void poll();
    void poll();
    document.addEventListener('visibilitychange', poll);
    return () => {
      closed = true;
      trigger = undefined;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  });
  return { get snapshot() { return snapshot; }, refresh: () => trigger?.() };
}
