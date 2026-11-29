import { formatBytes } from "../../../shared/format.ts";
import type { MediaItem, MediaToolDelivery, MediaToolName, MediaTools } from "../types";

/** Original files and audio-only qualities remain selectable independently of conversion. */
export function canConvertAudio(item: Pick<MediaItem, "live" | "protected">, ffmpeg: boolean): boolean {
  return ffmpeg && !item.live && !item.protected;
}

export const toolLabels = { ffmpeg: "FFmpeg", ytdlp: "yt-dlp" } as const;
const sourceLabels = {
  custom: "Custom executable",
  pinned: "Verified download",
  bundled: "Existing Zenith copy",
  managed: "Legacy managed copy",
  path: "Found on PATH",
} as const;

export type ToolsSnapshot = MediaTools | null | undefined;

/** A transfer isn't a capability. A usable custom/legacy copy may exist during a transfer. */
export function toolAvailable(tool: MediaToolName, tools: ToolsSnapshot, enabled: boolean, reported: boolean): boolean {
  return enabled && (tools ? !!tools[tool] : reported);
}

export function deliveryText(tool: MediaToolName, d: MediaToolDelivery): string {
  const name = toolLabels[tool];
  if (d.reason === 'unsupported') return `Automatic ${name} download is unavailable on this system.`;
  switch (d.state) {
    case 'pending': return `Waiting to prepare ${name}.`;
    case 'checking': return `Checking ${name}…`;
    case 'verifying': return `Verifying ${name}…`;
    case 'downloading': {
      const count = d.total && d.total > 0 ? `${formatBytes(d.received)} of ${formatBytes(d.total)}` : `${formatBytes(d.received)} received`;
      return `Downloading ${name}: ${count}.`;
    }
    case 'deferred':
      if (d.reason === 'dataSaver') return `${name} download is waiting while Data saver is on.`;
      if (d.reason === 'offline') return `${name} download is waiting for an internet connection.`;
      if (d.reason === 'unknownNetwork') return `${name} download is waiting until Windows can confirm an unmetered connection.`;
      return `${name} download is waiting for an unmetered connection.`;
    case 'failed': return `${name} download failed. Zenith will retry on an unmetered connection.`;
    case 'disabled': return `${name} is turned off.`;
    case 'ready': return `${name} is ready.`;
  }
}

export function toolStatus(tool: MediaToolName, tools: ToolsSnapshot, enabled: boolean): string {
  const name = toolLabels[tool];
  if (!enabled) return `${name} is turned off.`;
  if (tools === undefined) return `Checking ${name}…`;
  if (!tools) return `Could not check ${name}.`;
  const path = tools[tool];
  const source = tools[`${tool}Source`];
  if (path) return `${source ? sourceLabels[source] : 'Available'}: ${path}`;
  const delivery = tools[`${tool}Delivery`];
  return delivery.state === 'ready' ? `No usable ${name} executable found.` : deliveryText(tool, delivery);
}

/** Inline guidance for a helper-dependent action. Never imply the action has been queued. */
export function helperHint(tool: MediaToolName, tools: ToolsSnapshot, enabled: boolean): string {
  const status = toolStatus(tool, tools, enabled);
  const advanced = 'Settings › Downloads › Video downloader › Advanced';
  if (!enabled) return `${status} Enable it in ${advanced} to use this option.`;
  const d = tools?.[`${tool}Delivery`];
  if (!d || d.state === 'failed' || d.reason === 'unsupported' || d.state === 'ready') {
    return `${status} Check ${advanced} or choose your own executable there.`;
  }
  return `${status} ${tool === 'ffmpeg' ? 'Choose an audio format when it’s ready.' : 'Try the page URL again when it’s ready.'}`;
}
