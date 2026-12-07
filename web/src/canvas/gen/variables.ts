import { extractVariables, replaceVariables } from "../../utils/promptVariables";

/** Hard ceiling on how many generations one variable grid may start. */
export const MAX_GRID_CELLS = 24;

export type VariableValues = Record<string, string[]>;

export type GridCell = {
  /** The value chosen for each variable in this cell. */
  values: Record<string, string>;
  /** The prompt with every variable substituted. */
  prompt: string;
  /** Short label for the cell, e.g. "red · night". */
  caption: string;
  row: number;
  col: number;
};

export type VariableGrid = {
  variables: string[];
  cells: GridCell[];
  rows: number;
  cols: number;
  /** Variable laid out across columns (the first one), if any. */
  colVariable: string | null;
  colValues: string[];
  /** One label per row, combining the values of every other variable. */
  rowLabels: string[];
  /** Number of combinations before the cap was applied. */
  totalCombinations: number;
  truncated: boolean;
};

/**
 * Parse the values typed for one variable. One value per line; a single line
 * may instead separate values with "|" or, failing that, commas. Blank entries
 * and duplicates are dropped.
 */
export function parseVariableValues(raw: string): string[] {
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let parts: string[];
  if (lines.length > 1) {
    parts = lines;
  } else {
    const line = lines[0] ?? "";
    parts = line.includes("|") ? line.split("|") : line.split(",");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const value = part.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** Variables in a prompt that still have no values. */
export function missingVariables(prompt: string, values: VariableValues): string[] {
  return extractVariables(prompt).filter((name) => (values[name]?.length ?? 0) === 0);
}

/** Number of prompts a set of values expands to (0 if any variable is empty). */
export function combinationCount(prompt: string, values: VariableValues): number {
  const variables = extractVariables(prompt);
  if (variables.length === 0) return 1;
  let total = 1;
  for (const name of variables) total *= values[name]?.length ?? 0;
  return total;
}

/**
 * Expand a prompt with `[VARIABLE]` placeholders into a grid of prompts.
 *
 * The first variable runs across the columns; every other variable multiplies
 * the rows. Cells are produced row by row and capped at `maxCells`. Returns
 * null when the prompt has no variables or one of them has no values.
 */
export function expandVariableGrid(
  prompt: string,
  values: VariableValues,
  maxCells: number = MAX_GRID_CELLS,
): VariableGrid | null {
  const variables = extractVariables(prompt);
  if (variables.length === 0) return null;
  if (variables.some((name) => (values[name]?.length ?? 0) === 0)) return null;

  const [colVariable, ...rowVariables] = variables as [string, ...string[]];
  const colValues = values[colVariable]!;

  // Cartesian product of the row variables, first variable varying slowest.
  let rowCombos: Record<string, string>[] = [{}];
  for (const name of rowVariables) {
    const next: Record<string, string>[] = [];
    for (const combo of rowCombos) {
      for (const value of values[name]!) next.push({ ...combo, [name]: value });
    }
    rowCombos = next;
  }

  const totalCombinations = rowCombos.length * colValues.length;
  const limit = Math.max(1, Math.floor(maxCells));
  const cells: GridCell[] = [];
  outer: for (let row = 0; row < rowCombos.length; row++) {
    for (let col = 0; col < colValues.length; col++) {
      if (cells.length >= limit) break outer;
      const cellValues = { [colVariable]: colValues[col]!, ...rowCombos[row]! };
      cells.push({
        values: cellValues,
        prompt: replaceVariables(prompt, cellValues),
        caption: variables.map((name) => cellValues[name]).join(" · "),
        row,
        col,
      });
    }
  }

  const rows = cells.length === 0 ? 0 : cells[cells.length - 1]!.row + 1;
  return {
    variables,
    cells,
    rows,
    cols: Math.min(colValues.length, cells.length),
    colVariable,
    colValues,
    rowLabels: rowCombos.slice(0, rows).map((combo) => rowVariables.map((name) => combo[name]).join(" · ")),
    totalCombinations,
    truncated: totalCombinations > cells.length,
  };
}
