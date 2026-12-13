import { describe, expect, it } from "vitest";
import { pickHomeCanvas } from "../starterBoard";

describe("pickHomeCanvas", () => {
  const canvases = [{ id: "a" }, { id: "b" }];

  it("reopens the last board when it still exists", () => {
    expect(pickHomeCanvas(canvases, "b")).toBe("b");
  });

  it("falls back to the first board", () => {
    expect(pickHomeCanvas(canvases, "deleted")).toBe("a");
    expect(pickHomeCanvas(canvases, null)).toBe("a");
  });

  it("has nothing to open without boards", () => {
    expect(pickHomeCanvas([], "a")).toBeNull();
  });
});
