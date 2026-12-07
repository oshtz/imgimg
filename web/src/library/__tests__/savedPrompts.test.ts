import { describe, expect, it } from "vitest";
import type { SavedPrompt } from "../../types";
import { filterSavedPrompts, isDraftValid, removePrompt, saveDraft } from "../savedPrompts";

const prompts: SavedPrompt[] = [
  { id: "a", name: "Product shot", text: "a [PRODUCT] on a marble table, soft light", createdAt: "t0", updatedAt: "t0" },
  { id: "b", name: "Portrait", text: "close portrait, 85mm, golden hour", createdAt: "t0", updatedAt: "t0" },
];

describe("filterSavedPrompts", () => {
  it("returns everything for an empty query", () => {
    expect(filterSavedPrompts(prompts, "  ")).toBe(prompts);
  });

  it("matches on name or text, ignoring case, and needs every word", () => {
    expect(filterSavedPrompts(prompts, "MARBLE").map((p) => p.id)).toEqual(["a"]);
    expect(filterSavedPrompts(prompts, "portrait golden").map((p) => p.id)).toEqual(["b"]);
    expect(filterSavedPrompts(prompts, "portrait marble")).toEqual([]);
  });
});

describe("saveDraft", () => {
  it("adds a new prompt at the top, trimmed", () => {
    const next = saveDraft(prompts, { name: "  Poster ", text: " bold poster " }, "t1", () => "c");
    expect(next[0]).toEqual({ id: "c", name: "Poster", text: "bold poster", createdAt: "t1", updatedAt: "t1" });
    expect(next).toHaveLength(3);
  });

  it("updates an existing prompt in place and keeps when it was created", () => {
    const next = saveDraft(prompts, { id: "b", name: "Portrait v2", text: "tight portrait" }, "t1");
    expect(next.map((p) => p.id)).toEqual(["a", "b"]);
    expect(next[1]).toEqual({ id: "b", name: "Portrait v2", text: "tight portrait", createdAt: "t0", updatedAt: "t1" });
  });

  it("ignores a draft without a name or without text", () => {
    expect(isDraftValid({ name: " ", text: "x" })).toBe(false);
    expect(isDraftValid({ name: "x", text: "" })).toBe(false);
    expect(saveDraft(prompts, { name: "", text: "x" })).toBe(prompts);
  });
});

describe("removePrompt", () => {
  it("removes only the named prompt", () => {
    expect(removePrompt(prompts, "a").map((p) => p.id)).toEqual(["b"]);
    expect(removePrompt(prompts, "zz")).toHaveLength(2);
  });
});
