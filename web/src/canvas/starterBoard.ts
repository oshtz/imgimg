export const STARTER_BOARD_NAME = "Start here";

/**
 * The board to open at launch: the one the user was last on if it still
 * exists, otherwise their first. Null when they have none.
 */
export function pickHomeCanvas(canvases: ReadonlyArray<{ id: string }>, lastActiveId: string | null): string | null {
  if (canvases.length === 0) return null;
  if (lastActiveId && canvases.some((canvas) => canvas.id === lastActiveId)) return lastActiveId;
  return canvases[0]!.id;
}
