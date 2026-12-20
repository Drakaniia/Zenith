import { NATIVE_MENU_MAX_DEPTH, NATIVE_MENU_MAX_ITEMS, type NativeMenuItem } from "../platform/native-menu.ts";
import type { MenuItem } from "../shared/ui/menu";

/** Windows gets only display data and per-popup IDs. Actions (including any captured tab,
 * bookmark or selection) stay here. Oversized trees can still use the lazy DOM renderer. */
export function menuSnapshot(items: MenuItem[]) {
  const actions = new Map<number, NonNullable<MenuItem["run"]>>();
  let count = 0;
  function rows(items: MenuItem[], depth: number): NativeMenuItem[] {
    if (depth > NATIVE_MENU_MAX_DEPTH || count + items.length > NATIVE_MENU_MAX_ITEMS) {
      throw new RangeError("Menu exceeds native popup limits");
    }
    count += items.length;
    return items.map((item) => {
      if (item.separator) return { separator: true };
      const row: NativeMenuItem = { label: item.label, hint: item.hint, checked: item.checked };
      if (item.disabled || item.heading) row.disabled = true;
      else if (item.children) {
        const children = typeof item.children === "function" ? item.children() : item.children;
        if (children.length) row.children = rows(children, depth + 1);
        else row.disabled = true;
      } else if (item.run) {
        row.id = actions.size + 1;
        actions.set(row.id, item.run);
      } else row.disabled = true;
      return row;
    });
  }
  return { items: rows(items, 1), actions };
}
