import { SvelteMap } from "svelte/reactivity";

// Window-local drafts stay outside the browser session, so autosave never sees them.
const drafts = new SvelteMap<string, string>();

export const accentPreview = {
  set(spaceId: string, color: string) {
    drafts.set(spaceId, color);
  },
  clear(spaceId: string) {
    drafts.delete(spaceId);
  },
  colorFor(space: { id: string; color: string } | null | undefined): string {
    const draft = space && drafts.get(space.id);
    return draft ?? space?.color ?? "#8b7cf6";
  },
};
