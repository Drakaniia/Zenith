import { routeTorrent } from "./ZenithTorrents.sys.mjs";

export class ZenithTorrentParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top.embedderElement;
    const principal = this.manager.documentPrincipal;
    if (!browser || !principal.isContentPrincipal || name !== "Open" ||
        typeof data !== "string" || data.length > 65536 ||
        !/^(magnet:\?|https?:\/\/[^?#]+\.torrent(?:[?#]|$))/i.test(data)) return;
    routeTorrent(browser, data, principal);
  }
}
