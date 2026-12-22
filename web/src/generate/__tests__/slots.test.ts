import { describe, expect, it } from "vitest";
import { slotKeysFor, withKey, withoutKeys } from "../slots";

describe("generation slots", () => {
  it("keys assets by item index, or by type when they have none", () => {
    expect(slotKeysFor("g1", [{ itemIndex: 0, type: "item" }, { itemIndex: null, type: "background" }]))
      .toEqual(["g1:0", "g1:background"]);
  });

  it("returns the same set when nothing changes", () => {
    const slots = new Set(["g1:0"]);
    expect(withKey(slots, "g1:0")).toBe(slots);
    expect(withoutKeys(slots, ["g1:1"])).toBe(slots);
  });

  it("adds and removes without changing the original", () => {
    const slots = new Set(["g1:0"]);
    expect([...withKey(slots, "g1:1")]).toEqual(["g1:0", "g1:1"]);
    expect([...withoutKeys(slots, ["g1:0"])]).toEqual([]);
    expect([...slots]).toEqual(["g1:0"]);
  });
});
