import { describe, expect, it } from "vitest";
import {
  combinationCount,
  expandVariableGrid,
  MAX_GRID_CELLS,
  missingVariables,
  parseVariableValues,
} from "../variables";

describe("parseVariableValues", () => {
  it("takes one value per line when there are several lines", () => {
    expect(parseVariableValues("red, glossy\n blue \n\nred, glossy")).toEqual(["red, glossy", "blue"]);
  });

  it("splits a single line on pipes, falling back to commas", () => {
    expect(parseVariableValues("red, glossy | blue |  ")).toEqual(["red, glossy", "blue"]);
    expect(parseVariableValues("red, blue,red , green")).toEqual(["red", "blue", "green"]);
  });

  it("returns nothing for blank input", () => {
    expect(parseVariableValues("")).toEqual([]);
    expect(parseVariableValues("  \n \n")).toEqual([]);
    expect(parseVariableValues(" , ,")).toEqual([]);
    expect(parseVariableValues(" | ")).toEqual([]);
  });
});

describe("missingVariables / combinationCount", () => {
  const prompt = "a [COLOR] car at [TIME]";

  it("lists variables without values", () => {
    expect(missingVariables(prompt, { COLOR: ["red"] })).toEqual(["TIME"]);
    expect(missingVariables(prompt, { COLOR: ["red"], TIME: [] })).toEqual(["TIME"]);
    expect(missingVariables(prompt, { COLOR: ["red"], TIME: ["dusk"] })).toEqual([]);
    expect(missingVariables("no variables", {})).toEqual([]);
  });

  it("multiplies value counts", () => {
    expect(combinationCount(prompt, { COLOR: ["red", "blue"], TIME: ["dusk", "noon", "night"] })).toBe(6);
    expect(combinationCount(prompt, { COLOR: ["red"] })).toBe(0);
    expect(combinationCount("no variables", {})).toBe(1);
  });
});

describe("expandVariableGrid", () => {
  it("returns null without variables or with a variable left empty", () => {
    expect(expandVariableGrid("plain prompt", {})).toBeNull();
    expect(expandVariableGrid("a [COLOR] car", {})).toBeNull();
    expect(expandVariableGrid("a [COLOR] car at [TIME]", { COLOR: ["red"], TIME: [] })).toBeNull();
  });

  it("lays one variable out as a single row", () => {
    const grid = expandVariableGrid("a [COLOR] car", { COLOR: ["red", "blue", "green"] })!;
    expect(grid.rows).toBe(1);
    expect(grid.cols).toBe(3);
    expect(grid.colVariable).toBe("COLOR");
    expect(grid.rowLabels).toEqual([""]);
    expect(grid.cells.map((cell) => cell.prompt)).toEqual(["a red car", "a blue car", "a green car"]);
    expect(grid.cells.map((cell) => cell.caption)).toEqual(["red", "blue", "green"]);
    expect(grid.truncated).toBe(false);
  });

  it("puts the first variable on columns and the rest on rows", () => {
    const grid = expandVariableGrid("a [COLOR] car at [TIME] in [PLACE]", {
      COLOR: ["red", "blue"],
      TIME: ["dusk", "noon"],
      PLACE: ["Paris"],
    })!;
    expect(grid.rows).toBe(2);
    expect(grid.cols).toBe(2);
    expect(grid.totalCombinations).toBe(4);
    expect(grid.rowLabels).toEqual(["dusk · Paris", "noon · Paris"]);
    expect(grid.cells.map((cell) => [cell.row, cell.col, cell.prompt])).toEqual([
      [0, 0, "a red car at dusk in Paris"],
      [0, 1, "a blue car at dusk in Paris"],
      [1, 0, "a red car at noon in Paris"],
      [1, 1, "a blue car at noon in Paris"],
    ]);
    expect(grid.cells[3]!.caption).toBe("blue · noon · Paris");
    expect(grid.cells[3]!.values).toEqual({ COLOR: "blue", TIME: "noon", PLACE: "Paris" });
  });

  it("substitutes every occurrence of a repeated variable", () => {
    const grid = expandVariableGrid("[X] and [X] again", { X: ["a"] })!;
    expect(grid.cells[0]!.prompt).toBe("a and a again");
  });

  it("caps the number of cells and reports truncation", () => {
    const values = Array.from({ length: 10 }, (_, i) => `v${i}`);
    const grid = expandVariableGrid("[A] [B]", { A: values, B: values })!;
    expect(grid.totalCombinations).toBe(100);
    expect(grid.cells).toHaveLength(MAX_GRID_CELLS);
    expect(grid.truncated).toBe(true);
    expect(grid.rows).toBe(3);
    expect(grid.rowLabels).toHaveLength(3);

    const tiny = expandVariableGrid("[A]", { A: values }, 3)!;
    expect(tiny.cells).toHaveLength(3);
    expect(tiny.cols).toBe(3);
    expect(tiny.rows).toBe(1);
    // A nonsensical cap still yields at least one cell.
    expect(expandVariableGrid("[A]", { A: values }, 0)!.cells).toHaveLength(1);
  });
});
