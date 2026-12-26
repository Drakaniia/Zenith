// Preview only: ?helpers=metered|downloading|failed|ready. No network requests or disk writes.
import type { RuntimeConfig } from '../../features/settings/api';
import type { MediaItem, MediaToolDelivery, MediaToolName, MediaTools, MediaToolSource } from '../../features/downloads/types';
import { params } from './fixtures';
import { UNHANDLED } from './handler';

let config: Pick<RuntimeConfig, 'useFfmpeg' | 'useYtdlp' | 'ffmpegPath' | 'ytdlpPath' | 'dataSaver'> = {
  useFfmpeg: true, useYtdlp: true, ffmpegPath: null, ytdlpPath: null, dataSaver: false,
};
const sampleUrl = 'https://media.example.test/clip.mp4';
const sample: MediaItem = {
  id: 1, kind: 'file', url: sampleUrl, title: 'Preview clip', ext: 'mp4', audioOnly: false,
  live: false, protected: false, foundBy: 'network', detected: 0, variants: [], audioTracks: [], note: '',
};

function status(tool: MediaToolName) {
  const enabled = config[tool === 'ffmpeg' ? 'useFfmpeg' : 'useYtdlp'];
  const custom = config[`${tool}Path`];
  const delivery: MediaToolDelivery = { state: 'ready', received: 0, total: null, reason: null };
  let path = null, source: MediaToolSource | null = null;
  if (!enabled) delivery.state = 'disabled';
  else if (custom) { path = custom; source = 'custom'; }
  else if (config.dataSaver || params.get('helpers') === 'metered') {
    delivery.state = 'deferred'; delivery.reason = config.dataSaver ? 'dataSaver' : 'metered';
  } else if (params.get('helpers') === 'downloading') {
    delivery.state = 'downloading'; delivery.received = 2 * 1024 ** 2; delivery.total = 8 * 1024 ** 2;
  } else if (params.get('helpers') === 'failed') {
    delivery.state = 'failed'; delivery.reason = 'retry';
  } else {
    path = `C:\\Preview\\tools\\${tool === 'ffmpeg' ? 'ffmpeg' : 'yt-dlp'}.exe`; source = 'pinned';
  }
  return { path, source, delivery };
}

export function handleMedia(cmd: string, a: Record<string, unknown>) {
  switch (cmd) {
    case 'apply_settings': config = a.config as RuntimeConfig; return null;
    case 'media_pick_ffmpeg': return 'C:\\Preview\\custom\\ffmpeg.exe';
    case 'media_pick_ytdlp': return 'C:\\Preview\\custom\\yt-dlp.exe';
    case 'media_tools': {
      const f = status('ffmpeg'), y = status('ytdlp');
      return {
        ffmpeg: f.path, ffmpegSource: f.source, ffmpegDelivery: f.delivery, ffmpegManaged: false,
        ytdlp: y.path, ytdlpSource: y.source, ytdlpDelivery: y.delivery, ytdlpManaged: false,
      } satisfies MediaTools;
    }
    case 'media_list': return { items: params.has('helpers') ? [sample] : [], blobs: 0, drm: 0, ffmpeg: !!status('ffmpeg').path, ytdlp: !!status('ytdlp').path };
    case 'media_probe_url': {
      const direct = a.url === sampleUrl;
      return { probeId: direct ? 'sample' : '', engine: direct ? 'native' : 'none', items: direct ? [sample] : [],
        ffmpeg: !!status('ffmpeg').path, ytdlp: !!status('ytdlp').path, hint: 'Preview mode cannot probe external URLs.' };
    }
    case 'media_thumbnail':
    case 'download_thumbnail':
      return null;
    default: return UNHANDLED;
  }
}
