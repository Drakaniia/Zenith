export const zoomPresets = [25, 50, 75, 100, 125, 150, 200, 300, 400, 500] as const;

/** A native select also displays the live percentage after stepped zoom or fit-to-width. */
export function zoomChoice(value: string): number | 'fit' | undefined {
  if (value === 'fit') return 'fit';
  const percent = zoomPresets.find((preset) => String(preset) === value);
  return percent === undefined ? undefined : percent / 100;
}

export type PdfCommand = 'previous-page' | 'next-page' | 'zoom-out' | 'zoom-in' | 'fit-width' | 'toggle-pages'
  | 'tool-select' | 'tool-text' | 'tool-draw' | 'tool-highlight' | 'sign' | 'undo' | 'save' | 'save-as';

/** The host can request an existing viewer action, never invoke an arbitrary method by name.
 * Recheck eligibility in this document: its state may have changed while the menu was open. */
export function dispatchPdfCommand(detail: unknown, actions: Readonly<Record<PdfCommand, () => void>>, available: boolean) {
  if (available && typeof detail === 'string' && Object.hasOwn(actions, detail)) actions[detail as PdfCommand]();
}
