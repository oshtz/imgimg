import { describe, expect, it } from "vitest";
import { balancedColumns, frameTitleFromPrompt, layoutGrid } from "../gridLayout";

describe("layoutGrid", () => {
  it("places cells row by row inside a frame that contains them", () => {
    const layout = layoutGrid({
      count: 5,
      cols: 3,
      cellWidth: 200,
      cellHeight: 100,
      origin: { x: 1000, y: 500 },
      gap: 20,
      padding: 30,
      titleHeight: 40,
      captionHeight: 20,
    });
    expect(layout.rows).toBe(2);
    expect(layout.cols).toBe(3);
    expect(layout.cells[0]).toEqual({ x: 1030, y: 570, width: 200, height: 100, row: 0, col: 0 });
    expect(layout.cells[2]).toMatchObject({ x: 1030 + 2 * 220, row: 0, col: 2 });
    expect(layout.cells[3]).toMatchObject({ x: 1030, y: 570 + 140, row: 1, col: 0 });
    expect(layout.frame).toEqual({ x: 1000, y: 500, width: 60 + 600 + 40, height: 40 + 60 + 2 * 120 + 20 });
    for (const cell of layout.cells) {
      expect(cell.x).toBeGreaterThanOrEqual(layout.frame.x);
      expect(cell.x + cell.width).toBeLessThanOrEqual(layout.frame.x + layout.frame.width);
      expect(cell.y + cell.height).toBeLessThanOrEqual(layout.frame.y + layout.frame.height);
    }
  });

  it("shrinks the frame when there are fewer cells than columns", () => {
    const layout = layoutGrid({ count: 2, cols: 4, cellWidth: 100, cellHeight: 100, origin: { x: 0, y: 0 } });
    expect(layout.cols).toBe(2);
    expect(layout.rows).toBe(1);
    expect(layout.frame.width).toBe(32 * 2 + 200 + 24);
  });

  it("copes with empty and degenerate input", () => {
    const empty = layoutGrid({ count: 0, cols: 3, cellWidth: 100, cellHeight: 100, origin: { x: 0, y: 0 } });
    expect(empty.cells).toEqual([]);
    expect(empty.rows).toBe(0);
    expect(empty.frame.width).toBeGreaterThan(0);

    const oneCol = layoutGrid({ count: 3, cols: 0, cellWidth: 50, cellHeight: 50, origin: { x: 0, y: 0 } });
    expect(oneCol.cols).toBe(1);
    expect(oneCol.rows).toBe(3);
  });
});

describe("balancedColumns", () => {
  it("keeps blocks roughly square up to the column cap", () => {
    expect(balancedColumns(0)).toBe(1);
    expect(balancedColumns(1)).toBe(1);
    expect(balancedColumns(2)).toBe(2);
    expect(balancedColumns(4)).toBe(2);
    expect(balancedColumns(5)).toBe(3);
    expect(balancedColumns(9)).toBe(3);
    expect(balancedColumns(30)).toBe(4);
    expect(balancedColumns(30, 6)).toBe(6);
  });
});

describe("frameTitleFromPrompt", () => {
  it("collapses whitespace, truncates with an ellipsis and names blank prompts", () => {
    expect(frameTitleFromPrompt("  a   red\ncar ")).toBe("a red car");
    expect(frameTitleFromPrompt("")).toBe("Untitled");
    const long = frameTitleFromPrompt("x".repeat(100), 20);
    expect(long).toHaveLength(20);
    expect(long.endsWith("…")).toBe(true);
  });
});
