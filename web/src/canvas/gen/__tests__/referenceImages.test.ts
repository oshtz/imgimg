// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fitWithin, frameTime, isReferenceCandidate, nodeImageUrl } from "../referenceImages";

describe("fitWithin", () => {
  it("scales the longest edge down and never upscales", () => {
    expect(fitWithin(2000, 1000, 500)).toEqual({ width: 500, height: 250 });
    expect(fitWithin(1000, 2000, 500)).toEqual({ width: 250, height: 500 });
    expect(fitWithin(300, 200, 500)).toEqual({ width: 300, height: 200 });
  });

  it("returns a 1×1 box for degenerate input", () => {
    expect(fitWithin(0, 0, 500)).toEqual({ width: 1, height: 1 });
    expect(fitWithin(100, 100, 0)).toEqual({ width: 1, height: 1 });
    expect(fitWithin(10000, 1, 100)).toEqual({ width: 100, height: 1 });
  });
});

describe("isReferenceCandidate", () => {
  it("accepts loaded image nodes only", () => {
    expect(isReferenceCandidate({ src: "a.png" })).toBe(true);
    expect(isReferenceCandidate({ type: "image", src: "a.png" })).toBe(true);
    expect(isReferenceCandidate({ type: "video", src: "a.mp4" })).toBe(false);
    expect(isReferenceCandidate({ type: "frame", src: "" })).toBe(false);
    expect(isReferenceCandidate({})).toBe(false);
    expect(isReferenceCandidate({ src: "a.png", loadingStatus: "running" })).toBe(false);
  });
});

describe("nodeImageUrl", () => {
  it("prefers the durable asset URL and falls back to src", () => {
    expect(nodeImageUrl("http://api", { src: "blob:x" })).toBe("blob:x");
    expect(nodeImageUrl("http://api", {})).toBeNull();
    expect(
      nodeImageUrl("http://api", {
        src: "blob:x",
        asset: { id: "a", url: "https://cdn.example/a.png" } as never,
      }),
    ).toBe("https://cdn.example/a.png");
    expect(
      nodeImageUrl("http://api", { asset: { id: "a", url: "/storage/a.png" } as never }),
    ).toBe("http://api/storage/a.png");
  });
});

describe("frameTime", () => {
  it("stays inside the clip", () => {
    expect(frameTime("last", 5)).toBeCloseTo(4.95);
    expect(frameTime("first", 5)).toBeCloseTo(0.01);
    expect(frameTime(2, 5)).toBe(2);
    expect(frameTime(99, 5)).toBeCloseTo(4.95);
    expect(frameTime(-1, 5)).toBe(0);
    expect(frameTime("last", 0)).toBe(0);
    expect(frameTime("first", 0)).toBe(0);
  });
});
