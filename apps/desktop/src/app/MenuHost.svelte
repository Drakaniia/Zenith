<script lang="ts">
  import { untrack } from 'svelte';
  import { popupNativeMenu } from '$platform/native-menu';
  import { menuSnapshot } from '$shared/ui/menu-snapshot';
  import { ui } from '$shared/ui/ui.svelte';
  import Menu from './Menu.svelte';

  const preview = import.meta.env.DEV && document.documentElement.hasAttribute('data-preview');
  let fallback = $state.raw<typeof ui.menu>(null);

  async function show(menu: NonNullable<typeof ui.menu>) {
    let action: (() => void) | undefined;
    try {
      const snapshot = menuSnapshot(menu.items);
      const choice = await popupNativeMenu(menu.x, menu.y, snapshot.items);
      if (choice) {
        const run = snapshot.actions.get(choice.id);
        if (run) action = () => run(choice.mods);
      }
    } catch (error) {
      // Keep commands reachable if Windows can't create the popup, or a bookmark tree is
      // too large to materialize at once. The DOM menu opens subfolders only on demand.
      if (ui.menu === menu) {
        console.warn('Using the in-window menu:', error);
        fallback = menu;
      }
      return;
    }
    if (ui.menu !== menu) return; // Closed or superseded while Windows was tracking it.
    ui.closeMenu();
    action?.();
  }

  $effect(() => {
    const menu = ui.menu;
    fallback = null;
    if (menu && !preview) untrack(() => void show(menu));
  });
</script>

{#if preview || (fallback && fallback === ui.menu)}
  <Menu />
{/if}
