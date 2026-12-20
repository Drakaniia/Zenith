import { scoreAny } from "./fuzzy.ts";
import { titleFor } from "../../shared/url.ts";
import type { ClosedTab, Space, Tab } from "../browser/types";

/** Keep duplicate addresses distinct, even when several tabs were closed in one batch. */
export function searchTabs(
  query: string,
  tabs: Tab[],
  closed: ClosedTab[],
  spaces: Space[],
  glanceId?: string,
) {
  const names = new Map(spaces.map((s) => [s.id, s.name]));
  function match<T extends Tab | ClosedTab>(tab: T, index: number) {
    const space = "essential" in tab && tab.essential ? "Essentials" : names.get(tab.spaceId);
    const title = ("customTitle" in tab && tab.customTitle) || titleFor(tab.url, tab.title);
    const score = scoreAny(query, title, tab.title, tab.url, space);
    return { tab, title, space, score, index };
  }
  const open = tabs
    .filter((t) => t.id !== glanceId)
    .map(match)
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || b.tab.lastActive - a.tab.lastActive);
  const recent = closed
    .map(match)
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score);
  return { open, recent };
}
