import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canConvertAudio, deliveryText, helperHint, toolAvailable, toolStatus } from './media-tools.ts';
import type { MediaToolDelivery, MediaTools } from '../types.ts';

const state = (state: MediaToolDelivery['state'], reason: MediaToolDelivery['reason'] = null): MediaToolDelivery => ({
  state, reason, received: 0, total: null,
});
const tools: MediaTools = {
  ffmpeg: null, ffmpegSource: null, ffmpegManaged: true, ffmpegDelivery: state('failed', 'retry'),
  ytdlp: null, ytdlpSource: null, ytdlpManaged: false, ytdlpDelivery: state('deferred', 'metered'),
};

test('readiness follows resolved path, not transfer state or the presence of a legacy file', () => {
  assert.equal(toolAvailable('ffmpeg', tools, true, true), false);
  const usable = { ...tools, ffmpeg: 'C:\\Tools\\ffmpeg.exe' };
  for (const [source, label] of [['custom', 'Custom executable'], ['pinned', 'Verified download'], ['managed', 'Legacy managed copy'], ['bundled', 'Existing Zenith copy'], ['path', 'Found on PATH']] as const) {
    assert.equal(toolAvailable('ffmpeg', { ...usable, ffmpegSource: source }, true, false), true);
    assert.equal(toolStatus('ffmpeg', { ...usable, ffmpegSource: source }, true), `${label}: ${usable.ffmpeg}`);
  }
  assert.equal(toolAvailable('ffmpeg', usable, false, true), false);
  assert.equal(toolStatus('ffmpeg', usable, false), 'FFmpeg is turned off.');
  assert.equal(toolAvailable('ffmpeg', undefined, true, true), true, 'use the media report until there is a snapshot');
});

test('byte progress remains honest for an unknown total, and verification is not a byte transfer', () => {
  const downloading = { ...state('downloading'), received: 2048 };
  assert.equal(deliveryText('ffmpeg', { ...downloading, total: 8192 }), 'Downloading FFmpeg: 2.0 KB of 8.0 KB.');
  assert.equal(deliveryText('ffmpeg', downloading), 'Downloading FFmpeg: 2.0 KB received.');
  assert.equal(deliveryText('ffmpeg', { ...downloading, state: 'verifying' }), 'Verifying FFmpeg…');
});

test('network and policy waits explain the actual reason; failure and opt-out have a recovery path', () => {
  for (const [reason, text] of [['offline', /internet connection/], ['metered', /unmetered/], ['unknownNetwork', /Windows can confirm/], ['dataSaver', /Data saver/]] as const) {
    const hint = helperHint('ytdlp', { ...tools, ytdlpDelivery: state('deferred', reason) }, true);
    assert.match(hint, text);
    assert.match(hint, /Try the page URL again/);
  }
  assert.match(helperHint('ffmpeg', tools, true), /download failed.*retry.*Advanced/);
  assert.match(helperHint('ytdlp', tools, false), /turned off.*Enable it/);
  assert.match(helperHint('ytdlp', { ...tools, ytdlpDelivery: state('failed', 'unsupported') }, true), /unavailable on this system.*Advanced/);
});

test('pickers offer audio conversion only for unprotected, non-live media with a usable FFmpeg', () => {
  for (const live of [true, false]) for (const protectedMedia of [true, false]) {
    const item = { live, protected: protectedMedia };
    assert.equal(canConvertAudio(item, false), false);
    assert.equal(canConvertAudio(item, true), !live && !protectedMedia);
  }
});
