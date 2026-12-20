import type { Tab } from "./types";

/** Applies to both suspension and unloading, including when leaving a space. */
export function needsAwakePage(tab: Pick<Tab, "edited" | "capturing" | "creating" | "loading">): boolean {
  return !!(tab.edited || tab.capturing || tab.creating || tab.loading);
}
