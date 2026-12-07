import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

/**
 * How far to move a span [start, start + size) so it lies inside [min, max].
 * Too big to fit: line its start up with min, so the top or left edge, where
 * the controls start, is the part that stays visible.
 */
export function fitShift(start: number, size: number, min: number, max: number): number {
  if (size > max - min || start < min) return min - start;
  if (start + size > max) return max - (start + size);
  return 0;
}

/**
 * Keeps a floating panel inside the canvas (the element marked
 * data-canvas-bounds, or else the panel's positioned parent). Panels are
 * placed next to an item on the board, and nothing else stops them hanging off
 * the edge when that item is near it, wider than the screen, or zoomed in on.
 *
 * Measures after every render, since the panel moves whenever the board pans,
 * and nudges it with a margin, so its own transforms keep working.
 */
export function useKeepInView<T extends HTMLElement>(margin = 8) {
  const ref = useRef<T>(null);
  const [shift, setShift] = useState({ x: 0, y: 0 });

  useLayoutEffect(() => {
    const element = ref.current;
    // A menu sits inside its button, so the canvas, not the nearest positioned parent, is the limit.
    const parent = element?.closest("[data-canvas-bounds]") ?? element?.offsetParent;
    if (!element || !parent) return;
    const bounds = parent.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    // Where the panel would sit without the current nudge.
    const left = rect.left - shift.x;
    const top = rect.top - shift.y;
    const x = Math.round(fitShift(left, rect.width, bounds.left + margin, bounds.right - margin));
    const y = Math.round(fitShift(top, rect.height, bounds.top + margin, bounds.bottom - margin));
    if (x !== shift.x || y !== shift.y) setShift({ x, y });
  });

  const style: CSSProperties = { marginLeft: shift.x, marginTop: shift.y };
  return { ref, style };
}
