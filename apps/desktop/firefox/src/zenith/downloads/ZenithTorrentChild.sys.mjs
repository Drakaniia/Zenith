export class ZenithTorrentChild extends JSWindowActorChild {
  handleEvent(event) {
    if (!event.isTrusted || event.button !== 0 || event.defaultPrevented ||
        event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
        !Services.prefs.getBoolPref("zenith.torrents.enabled", true)) return;
    const link = event.composedPath().find(node => node.localName === "a" && typeof node.href === "string");
    if (!link || !/^(magnet:\?|https?:\/\/[^?#]+\.torrent(?:[?#]|$))/i.test(link.href)) return;
    event.preventDefault();
    this.sendAsyncMessage("Open", link.href);
  }
}
