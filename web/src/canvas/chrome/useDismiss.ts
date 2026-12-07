import { useEffect, type RefObject } from "react";

/** Close a popover on a click outside it or on Escape. */
export function useDismiss(open: boolean, ref: RefObject<HTMLElement | null>, close: () => void): void {
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKey);
    };
    // `close` is recreated each render by callers; only `open` should re-arm the listeners.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ref]);
}
