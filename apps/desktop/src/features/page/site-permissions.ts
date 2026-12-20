import { tabsApi } from "../browser/api";
import { browser } from "../browser/browser.svelte";
import type { Tab } from "../browser/types";
import type { MenuItem } from "../../shared/ui/menu";
import { ui } from "../../shared/ui/ui.svelte";

const names = {
  camera: "Camera",
  microphone: "Microphone",
  location: "Location",
  notifications: "Notifications",
  clipboard: "Clipboard",
  downloads: "Automatic downloads",
  localFonts: "Local fonts",
  midi: "MIDI devices",
  sensors: "Motion sensors",
  windowManagement: "Window management",
};
type Kind = keyof typeof names;
type States = Record<Kind, "Ask" | "Allowed" | "Blocked">;

export async function showSitePermissions(tab: Tab, x: number, y: number) {
  const origin = new URL(tab.url).origin;
  async function show(reset?: Kind) {
    if (browser.activeTab !== tab || !tab.live) return;
    try {
      const states = await tabsApi.tabCommand<States>(tab.id, "sitePermissions", { origin, reset });
      if (browser.activeTab !== tab || !tab.live || new URL(tab.url).origin !== origin) return;
      if (!states) throw new Error("Missing site context");
      const items = (Object.keys(names) as Kind[]).map((key): MenuItem => ({
        label: names[key],
        hint: states[key],
        disabled: states[key] === "Ask",
        children: [{ label: "Reset to default", run: () => void show(key) }],
      }));
      ui.openMenu(x, y, [
        { label: origin, heading: true },
        { separator: true },
        ...items,
        ...(reset ? [{ separator: true }, { label: "Reload to apply changes", run: () => {
          if (browser.activeTab === tab && new URL(tab.url).origin === origin) {
            void tabsApi.tabCommand(tab.id, "reload");
          }
        } }] : []),
      ]);
    } catch {
      ui.toast("Couldn’t read or update this site’s permissions", { icon: "alert" });
    }
  }
  await show();
}
