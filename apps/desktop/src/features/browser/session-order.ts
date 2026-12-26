import type { Space, Tab, TabId } from "./types.ts";

/** Old popup IDs could be reused after restart. Rebuild the sidebar from the
 * surviving tab records, keeping the first position of each ID and appending
 * unlisted tabs. Two distinct tabs with the same URL must stay distinct. */
export function restoreOrder(spaces: Space[], tabs: Record<TabId, Tab>, essentials: TabId[]) {
  const listed = new Set<TabId>();
  function take(ids: TabId[], belongs: (tab: Tab) => boolean) {
    return ids.filter((id) => {
      if (listed.has(id) || !Object.hasOwn(tabs, id) || !belongs(tabs[id])) return false;
      listed.add(id);
      return true;
    });
  }

  const global = take(essentials, (t) => t.essential);
  const byId = new Map(spaces.map((space) => [space.id, space]));
  for (const space of spaces) {
    const belongs = (t: Tab) => !t.essential && (t.spaceId === space.id || !byId.has(t.spaceId));
    space.pinnedIds = take(space.pinnedIds, (t) => belongs(t) && t.pinned);
    space.tabIds = take(space.tabIds, (t) => belongs(t) && !t.pinned);
    for (const id of [...space.pinnedIds, ...space.tabIds]) tabs[id].spaceId = space.id;
  }
  for (const tab of Object.values(tabs)) {
    if (listed.has(tab.id)) continue;
    if (tab.essential) global.push(tab.id);
    else {
      const space = byId.get(tab.spaceId) ?? spaces[0];
      tab.spaceId = space.id;
      (tab.pinned ? space.pinnedIds : space.tabIds).push(tab.id);
    }
  }
  return global;
}
