import { invoke } from "@tauri-apps/api/core";

// Count every row in the snapshot; root rows have depth 1. Oversized lazy bookmark
// folders can keep the HTML renderer without constructing an unbounded HMENU tree.
export const NATIVE_MENU_MAX_ITEMS = 2048;
export const NATIVE_MENU_MAX_DEPTH = 16;

export interface NativeMenuItem {
  separator?: boolean;
  /** Positive caller-local command ID, only for leaves with an action. */
  id?: number;
  label?: string;
  hint?: string;
  disabled?: boolean;
  checked?: boolean;
  children?: NativeMenuItem[];
}

export interface NativeMenuSelection {
  id: number;
  mods: { ctrl: boolean; shift: boolean; alt: boolean; middle: boolean };
}

/** Opens a system popup at chrome-client CSS coordinates. Dismissing returns null.
 * The trusted CEF bridge supplies the owner; no HWND, callback or action name crosses IPC. */
export function popupNativeMenu(x: number, y: number, items: NativeMenuItem[]): Promise<NativeMenuSelection | null> {
  return invoke("chrome_popup_menu", { x, y, items });
}
