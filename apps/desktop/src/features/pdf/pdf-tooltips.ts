import { tooltipTarget } from '../../shared/ui/tooltip-label.ts';

// Register actual viewer-owned regions, not class names an authored PDF might also render.
const scopes = new Set<HTMLElement>();
export function pdfTooltipScope(node: HTMLElement) {
  scopes.add(node);
  return { destroy: () => { scopes.delete(node); } };
}

export function pdfTooltipTarget(el: Element): HTMLElement | null {
  for (const scope of scopes) {
    if (!scope.contains(el)) continue;
    const trigger = tooltipTarget(el);
    // The page spinner, file picker, signature text/canvas and any document controls are not triggers.
    if (trigger && scope.contains(trigger) && trigger.matches('button, select[title], input[type="color"][title]')) return trigger;
  }
  return null;
}
