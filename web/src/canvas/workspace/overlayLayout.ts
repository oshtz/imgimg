/** Where the floating pieces of the canvas sit, so they never cover each other. */

export const COMPOSER_MAX_WIDTH = 720;
export const MINIMAP_WIDTH = 200;
export const LAYERS_PANEL_WIDTH = 224;
/** The zoom control in the bottom-left corner. */
export const ZOOM_CONTROL = { width: 152, height: 32 };

/** Distance from the canvas edge at which corner panels rest. */
export const CORNER_EDGE = 16;
const EDGE = CORNER_EDGE;
const GAP = 12;

/** The "Agent" button in the bottom-right corner while the agent panel is closed. */
export const AGENT_BUTTON_WIDTH = 80;

/**
 * Space left on each side of the prompt bar. The Agent button lives in the
 * bottom-right corner while the agent panel is closed, so the bar keeps clear
 * of it (the same on both sides, so the bar stays centred).
 */
export function composerSidePadding(chatOpen: boolean): number {
  return chatOpen ? EDGE : EDGE + AGENT_BUTTON_WIDTH + 8;
}

export function composerWidth(visibleWidth: number, sidePadding: number): number {
  return Math.max(0, Math.min(COMPOSER_MAX_WIDTH, visibleWidth - sidePadding * 2));
}

type CornerInput = {
  containerWidth: number;
  /** Pixels covered on the left (library drawer) and right (agent panel). */
  leftInset: number;
  rightInset: number;
  sidePadding: number;
  /** Rendered height of the prompt bar; 0 when it is not shown. */
  composerHeight: number;
  /** Width of the thing anchored in the bottom-left corner. */
  panelWidth: number;
};

/**
 * Distance from the bottom edge for something anchored bottom-left (the zoom
 * control). It rests in the corner when the prompt bar leaves room beside it,
 * and moves up above the bar when it does not.
 */
export function cornerBottomOffset({ containerWidth, leftInset, rightInset, sidePadding, composerHeight, panelWidth }: CornerInput): number {
  if (composerHeight <= 0) return EDGE;
  const visible = Math.max(0, containerWidth - leftInset - rightInset);
  // Corner panels start at the edge of the visible canvas, beside the library drawer when it is open.
  const roomBesideBar = (visible - composerWidth(visible, sidePadding)) / 2;
  if (roomBesideBar >= EDGE + panelWidth + GAP) return EDGE;
  return EDGE + composerHeight + GAP;
}

/** Gap between things stacked in the bottom-left corner. */
export const CORNER_GAP = 8;
