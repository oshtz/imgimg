/** The interface typeface: a system sans-serif, or the original monospace. */
export type UiFont = "sans" | "mono";

export const UI_FONT_STORAGE_KEY = "imgimg.uiFont.v1";
export const DEFAULT_UI_FONT: UiFont = "sans";

export function sanitizeUiFont(value: unknown): UiFont {
  return value === "mono" || value === "sans" ? value : DEFAULT_UI_FONT;
}

type ReadableStorage = Pick<Storage, "getItem">;
type WritableStorage = Pick<Storage, "setItem">;

export function loadUiFont(storage: ReadableStorage | null | undefined): UiFont {
  try {
    return sanitizeUiFont(storage?.getItem(UI_FONT_STORAGE_KEY));
  } catch {
    return DEFAULT_UI_FONT;
  }
}

export function saveUiFont(storage: WritableStorage | null | undefined, font: UiFont): void {
  try {
    storage?.setItem(UI_FONT_STORAGE_KEY, font);
  } catch {
    // Storage can be unavailable; the choice then lasts for this session only.
  }
}

/** Mark the document so the stylesheet can swap the font variables. */
export function applyUiFont(root: { dataset: Record<string, string | undefined> } | null | undefined, font: UiFont): void {
  if (root) root.dataset.uiFont = font;
}

const CANVAS_FONT_FAMILY: Record<UiFont, string> = {
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  mono: '"Azeret Mono Variable", ui-monospace, Menlo, Consolas, monospace',
};

/**
 * The typeface for text drawn on the canvas (notes, frame titles, shape
 * labels), so it matches the interface around it.
 */
export function canvasFontFamily(root?: { dataset: Record<string, string | undefined> } | null): string {
  const source = root === undefined ? (typeof document === "undefined" ? null : document.documentElement) : root;
  return CANVAS_FONT_FAMILY[sanitizeUiFont(source?.dataset.uiFont)];
}
