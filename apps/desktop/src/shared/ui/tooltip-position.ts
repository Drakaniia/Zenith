type Size = { w: number; h: number };
export type TooltipRect = Size & { x: number; y: number };
const gap = 6;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

export function overlaps(a: TooltipRect, b: TooltipRect) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Prefer below, then above, then beside the anchor, avoiding any occluding surfaces. */
export function placeTooltip(anchor: TooltipRect, tip: Size, viewport: Size, obstacles: readonly TooltipRect[] = []): TooltipRect | null {
  if (!anchor.w || !anchor.h || !overlaps(anchor, { x: 0, y: 0, ...viewport })) return null;
  const { x, y, w, h } = anchor;
  const cx = x + (w - tip.w) / 2;
  const cy = y + (h - tip.h) / 2;
  for (const [left, top] of [[cx, y + h + gap], [cx, y - tip.h - gap], [x + w + gap, cy], [x - tip.w - gap, cy]]) {
    const box = {
      x: clamp(Math.round(left), gap, viewport.w - tip.w - gap),
      y: clamp(Math.round(top), gap, viewport.h - tip.h - gap),
      ...tip,
    };
    if (!overlaps(box, anchor) && !obstacles.some((r) => overlaps(box, r))) return box;
  }
  return null;
}
