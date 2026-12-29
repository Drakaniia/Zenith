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
    const browser = topBc?.embedderElement || null;
    return { browserId, userContextId, pageUrl, browser };
  }

  async receiveMessage(msg) {
    const { browserId, pageUrl, browser } = this._tabMeta();
    const data = msg.data || {};

    switch (msg.name) {
      case "ZenithMedia:GetState":
        return {
          settings: ZenithMediaService.getSettings(),
          streams: ZenithMediaService.getStreams(browserId),
          subtitles: ZenithMediaService.getSubtitles(browserId),
          playbackSeen: ZenithMediaService.hasPlaybackSeen(browserId),
          jobs: ZenithMediaService.getJobsForPage(browserId, pageUrl),
          topPageUrl: pageUrl,
          helper: ZenithMediaService.getHelperStatus(),
        };

      case "ZenithMedia:VideoDetected":
        if (browserId) {
          ZenithMediaService.markPlaybackSeen(browserId);
          ZenithMediaService.recordVideoMeta(browserId, {
            src: /^https?:\/\//i.test(data.src || "") ? data.src : "",
            title: data.title || "",
            thumbnail: data.thumbnail || "",
            duration: data.duration || 0,
            width: data.width || 0,
            height: data.height || 0,
          });
        }
        if (browserId && data.src && /^https?:\/\//i.test(data.src)) {
          ZenithMediaService.recordStream(browserId, {
            url: data.src,
            title: data.title || "",
            thumbnail: data.thumbnail || "",
            duration: data.duration || 0,
            width: data.width || 0,
            height: data.height || 0,
            source: "video-element",
          });
        } else if (browserId && data.pageUrl && /^https?:\/\//i.test(data.pageUrl)) {
          ZenithMediaService._notifyWindows();
        }
        return {
          streams: ZenithMediaService.getStreams(browserId),
          subtitles: ZenithMediaService.getSubtitles(browserId),
          playbackSeen: ZenithMediaService.hasPlaybackSeen(browserId),
        };

      case "ZenithMedia:OpenPanel": {
        if (browserId && data.videoMeta) {
          ZenithMediaService.recordVideoMeta(browserId, data.videoMeta);
        }
        const win = browser?.ownerGlobal;
        if (win?.ZenithMediaHeader?.openPanelFromVideo) {
          let chromeAnchor = null;
          if (data.anchor && browser?.getBoundingClientRect) {
            const bRect = browser.getBoundingClientRect();
            const zoom = Number(browser.fullZoom) || 1;
            chromeAnchor = {
              left: Math.round(bRect.left + data.anchor.left * zoom),
              top: Math.round(bRect.top + data.anchor.top * zoom),
              right: Math.round(bRect.left + data.anchor.right * zoom),
              bottom: Math.round(bRect.top + data.anchor.bottom * zoom),
            };
          }
          win.ZenithMediaHeader.openPanelFromVideo(chromeAnchor, data.videoMeta || null);
        }
        return { ok: true };
      }

      case "ZenithMedia:HideHost":
        ZenithMediaService.hideHost(data.host);
        return { ok: true };

      default:
        return null;
    }
  }
}
