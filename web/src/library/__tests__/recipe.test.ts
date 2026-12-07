import { describe, expect, it } from "vitest";
import type { Generation } from "../../types";
import {
  addTags,
  buildRecipe,
  EMPTY_FILTER,
  filterParams,
  formatCost,
  formatDate,
  formatDurationMs,
  formatMoney,
  isFilterActive,
  isImported,
  modelKeyOf,
  parsePriceInput,
  parseTagInput,
} from "../recipe";

function generation(overrides: Partial<Generation> = {}): Generation {
  return {
    id: "gen_1",
    jobId: null,
    modelId: "",
    prompt: "a red car",
    seed: 42,
    workflowUsed: "replicate-image",
    status: "succeeded",
    createdAt: "2026-03-04T10:00:00Z",
    updatedAt: "2026-03-04T10:00:10Z",
    error: null,
    assets: [],
    ...overrides,
  };
}

describe("modelKeyOf", () => {
  it("prefers the provider model, in the backend's order", () => {
    expect(modelKeyOf(generation())).toBe("replicate-image");
    expect(modelKeyOf(generation({ workflowParams: { _fal_model: " fal-ai/x " } }))).toBe("fal-ai/x");
    expect(modelKeyOf(generation({ workflowParams: { _fal_model: "f", _replicate_model: "r/m" } }))).toBe("r/m");
    expect(modelKeyOf(generation({ workflowParams: { _openrouter_model: "g/x", _replicate_model: "  " } }))).toBe("g/x");
    expect(modelKeyOf(generation({ workflowParams: null }))).toBe("replicate-image");
  });
});

describe("formatters", () => {
  it("formats cost by magnitude and source", () => {
    expect(formatCost(0.04)).toBe("$0.04");
    expect(formatCost(0.0425)).toBe("$0.043");
    expect(formatCost(0.004)).toBe("<$0.01");
    expect(formatCost(0)).toBe("$0");
    expect(formatCost(1.5, "provider")).toBe("$1.50");
    expect(formatCost(0.04, "estimate")).toBe("≈ $0.04 (your estimate)");
    expect(formatCost(null)).toBeNull();
    expect(formatCost(-1)).toBeNull();
    expect(formatCost(Number.NaN)).toBeNull();
  });

  it("formats totals", () => {
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(0.004)).toBe("<$0.01");
    expect(formatMoney(12.345)).toBe("$12.35");
    expect(formatMoney(Number.NaN)).toBe("$0.00");
  });

  it("formats durations", () => {
    expect(formatDurationMs(450)).toBe("450 ms");
    expect(formatDurationMs(4200)).toBe("4.2 s");
    expect(formatDurationMs(42_000)).toBe("42 s");
    expect(formatDurationMs(125_000)).toBe("2 min 5 s");
    expect(formatDurationMs(null)).toBeNull();
    expect(formatDurationMs(-5)).toBeNull();
  });

  it("formats dates and rejects junk", () => {
    expect(formatDate("2026-03-04T10:00:00Z")).toMatch(/2026/);
    expect(formatDate("not a date")).toBeNull();
  });
});

describe("buildRecipe", () => {
  it("lists what made a generation, omitting unknowns", () => {
    const rows = buildRecipe(
      generation({
        width: 1024,
        height: 768,
        workflowParams: { _replicate_model: "bfl/flux", aspect_ratio: "4:3", guidance: 3.5, raw: true, nested: ["a"] },
        durationMs: 8200,
        costUsd: 0.04,
        costSource: "estimate",
        toolId: "relight",
        imageInputUrl: "data:…",
        parentGenerationId: "gen_0",
      }),
      { workflowLabel: "Replicate Image", toolLabel: "Relight" },
    );
    const map = Object.fromEntries(rows.map((row) => [row.label, row.value]));
    expect(map).toMatchObject({
      Model: "bfl/flux",
      Workflow: "Replicate Image",
      Tool: "Relight",
      "Aspect ratio": "4:3",
      Size: "1024 × 768",
      Seed: "42",
      "Input image": "From another item",
      Guidance: "3.5",
      Raw: "true",
      Took: "8.2 s",
      Cost: "≈ $0.04 (your estimate)",
    });
    expect(map).not.toHaveProperty("Nested");
    expect(Object.keys(map).some((label) => label.startsWith("_"))).toBe(false);
    expect(rows[0]!.label).toBe("Model");
    expect(rows[rows.length - 1]!.label).toBe("Created");
  });

  it("falls back to ids and skips what is absent", () => {
    const rows = buildRecipe(generation({ seed: 0, imageInputUrl: "x" }));
    const labels = rows.map((row) => row.label);
    expect(labels).toEqual(["Workflow", "Input image", "Created"]);
    expect(rows[0]!.value).toBe("replicate-image");
    expect(rows[1]!.value).toBe("Yes");
  });

  it("describes imported files as such", () => {
    const imported = generation({ workflowUsed: "import", prompt: "photo.png", width: 800, height: 600 });
    expect(isImported(imported)).toBe(true);
    expect(isImported(generation())).toBe(false);
    expect(buildRecipe(imported).map((row) => [row.label, row.value]).slice(0, 3)).toEqual([
      ["Source", "Imported file"],
      ["File", "photo.png"],
      ["Size", "800 × 600"],
    ]);
  });
});

describe("tags and prices", () => {
  it("parses typed tags", () => {
    expect(parseTagInput("Hero, #Product\nhero,, ")).toEqual(["hero", "product"]);
    expect(parseTagInput("")).toEqual([]);
  });

  it("adds tags without duplicating", () => {
    expect(addTags(["hero"], "Hero, final")).toEqual(["hero", "final"]);
    expect(addTags([], " ")).toEqual([]);
  });

  it("parses prices", () => {
    expect(parsePriceInput("0.04")).toBe(0.04);
    expect(parsePriceInput(" $1.5 ")).toBe(1.5);
    expect(parsePriceInput("")).toBeNull();
    expect(parsePriceInput("abc")).toBeUndefined();
    expect(parsePriceInput("-1")).toBeUndefined();
    expect(parsePriceInput("5000")).toBeUndefined();
  });
});

describe("filters", () => {
  it("detects an active filter", () => {
    expect(isFilterActive(EMPTY_FILTER)).toBe(false);
    expect(isFilterActive({ ...EMPTY_FILTER, query: "  " })).toBe(false);
    expect(isFilterActive({ ...EMPTY_FILTER, query: "car" })).toBe(true);
    expect(isFilterActive({ ...EMPTY_FILTER, favoritesOnly: true })).toBe(true);
    expect(isFilterActive({ ...EMPTY_FILTER, tag: "hero" })).toBe(true);
    expect(isFilterActive({ ...EMPTY_FILTER, collectionId: "c1" })).toBe(true);
  });

  it("builds gallery parameters", () => {
    expect(filterParams(EMPTY_FILTER)).toEqual({ q: undefined, favoritesOnly: undefined, tag: undefined, collectionId: undefined });
    expect(filterParams({ query: " car ", favoritesOnly: true, tag: "hero", collectionId: "c1" })).toEqual({
      q: "car",
      favoritesOnly: true,
      tag: "hero",
      collectionId: "c1",
    });
  });
});
