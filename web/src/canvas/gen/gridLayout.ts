/** Layout maths for laying generated results out as a framed grid. */

export type GridLayoutInput = {
  /** Number of cells to lay out. */
  count: number;
  cols: number;
  cellWidth: number;
  cellHeight: number;
  /** Top-left of the frame, in canvas coordinates. */
  origin: { x: number; y: number };
  gap?: number;
  /** Inner padding between the frame edge and the cells. */
  padding?: number;
  /** Space reserved above the cells for the frame title. */
  titleHeight?: number;
  /** Space reserved under each cell for its caption. */
  captionHeight?: number;
};

export type GridLayout = {
  frame: { x: number; y: number; width: number; height: number };
  cells: { x: number; y: number; width: number; height: number; row: number; col: number }[];
  rows: number;
  cols: number;
};

export function layoutGrid(input: GridLayoutInput): GridLayout {
  const count = Math.max(0, Math.floor(input.count));
  const cols = Math.max(1, Math.min(Math.floor(input.cols) || 1, Math.max(1, count)));
  const rows = count === 0 ? 0 : Math.ceil(count / cols);
  const gap = input.gap ?? 24;
  const padding = input.padding ?? 32;
  const titleHeight = input.titleHeight ?? 36;
  const captionHeight = input.captionHeight ?? 24;
  const stepX = input.cellWidth + gap;
  const stepY = input.cellHeight + captionHeight + gap;

  const cells: GridLayout["cells"] = [];
  for (let index = 0; index < count; index++) {
    const row = Math.floor(index / cols);
    const col = index % cols;
    cells.push({
      x: input.origin.x + padding + col * stepX,
      y: input.origin.y + titleHeight + padding + row * stepY,
      width: input.cellWidth,
      height: input.cellHeight,
      row,
      col,
    });
  }

  const usedCols = Math.min(cols, Math.max(1, count));
  const width = padding * 2 + usedCols * input.cellWidth + (usedCols - 1) * gap;
  const height =
    titleHeight + padding * 2 + Math.max(1, rows) * (input.cellHeight + captionHeight) + Math.max(0, rows - 1) * gap;
  return {
    frame: { x: input.origin.x, y: input.origin.y, width, height },
    cells,
    rows,
    cols: usedCols,
  };
}

/**
 * Pick a column count for `count` same-sized results that keeps the block
 * roughly as wide as it is tall, capped at `maxCols`.
 */
export function balancedColumns(count: number, maxCols = 4): number {
  if (count <= 1) return 1;
  return Math.max(1, Math.min(maxCols, Math.ceil(Math.sqrt(count))));
}

/** Truncate a prompt for use as a frame title. */
export function frameTitleFromPrompt(prompt: string, maxLength = 48): string {
  const collapsed = prompt.trim().replace(/\s+/g, " ");
  if (!collapsed) return "Untitled";
  return collapsed.length > maxLength ? `${collapsed.slice(0, maxLength - 1).trimEnd()}…` : collapsed;
}
