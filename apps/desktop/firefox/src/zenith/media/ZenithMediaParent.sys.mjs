/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ZenithMediaService } from "resource://zenith/media/ZenithMediaService.sys.mjs";

export class ZenithMediaParent extends JSWindowActorParent {
  actorCreated() {
    ZenithMediaService.registerActor(this);
  }

  didDestroy() {
    ZenithMediaService.unregisterActor(this);
  }

  _tabMeta() {
    const topBc = this.browsingContext?.top;
    const browserId = topBc?.browserId || 0;
    const userContextId = this.browsingContext?.originAttributes?.userContextId || 0;
    const pageUrl = topBc?.currentWindowGlobal?.documentURI?.spec || "";
    return { browserId, userContextId, pageUrl };
  }

  async receiveMessage(msg) {
    const { browserId, userContextId, pageUrl } = this._tabMeta();
    const data = msg.data || {};

    switch (msg.name) {
      case "ZenithMedia:GetState":
        return {
          settings: ZenithMediaService.getSettings(),
          streams: ZenithMediaService.getStreams(browserId),
          subtitles: ZenithMediaService.getSubtitles(browserId),
          playbackSeen: ZenithMediaService.hasPlaybackSeen(browserId),
          jobs: ZenithMediaService.getJobs(),
          helper: ZenithMediaService.getHelperStatus(),
        };

      case "ZenithMedia:VideoDetected":
        if (browserId) {
          ZenithMediaService.markPlaybackSeen(browserId);
        }
        if (browserId && data.src && /^https?:\/\//i.test(data.src)) {
          ZenithMediaService.recordStream(browserId, {
            url: data.src,
            title: data.title || "",
            source: "video-element",
          });
        } else if (browserId && data.pageUrl && /^https?:\/\//i.test(data.pageUrl)) {
          // Notify chrome windows that an active playing <video> exists on this tab (e.g. blob/MSE).
          ZenithMediaService._notifyWindows();
        }
        return {
          streams: ZenithMediaService.getStreams(browserId),
          subtitles: ZenithMediaService.getSubtitles(browserId),
          playbackSeen: ZenithMediaService.hasPlaybackSeen(browserId),
        };

      case "ZenithMedia:HideHost":
        ZenithMediaService.hideHost(data.host);
        return { ok: true };

      case "ZenithMedia:Probe":
        try {
          return await ZenithMediaService.probeUrl({
            url: data.url || pageUrl,
            title: data.title,
            referer: data.referer || pageUrl,
            userContextId,
            preferYtdlp: Boolean(data.preferYtdlp),
          });
        } catch (err) {
          return { ok: false, error: err?.message || String(err) };
        }

      case "ZenithMedia:StartDownload":
        try {
          return await ZenithMediaService.startDownload({
            url: data.url,
            probeId: data.probeId,
            variantId: data.variantId,
            audioId: data.audioId,
            outputFormat: data.outputFormat,
            title: data.title,
            qualityLabel: data.qualityLabel,
            referer: data.referer || pageUrl,
            userContextId,
            forceYtdlp: Boolean(data.forceYtdlp),
            isLive: Boolean(data.isLive),
            subtitles: Array.isArray(data.subtitles) ? data.subtitles : [],
          });
        } catch (err) {
          return { ok: false, error: err?.message || String(err) };
        }

      case "ZenithMedia:JobAction":
        try {
          return await ZenithMediaService.jobAction(data.cmd, data.params || {});
        } catch (err) {
          return { ok: false, error: err?.message || String(err) };
        }

      default:
        return null;
    }
  }
}
