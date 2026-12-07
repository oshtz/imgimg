import { describe, expect, it } from "vitest";
import { audioBars, DEFAULT_MEDIA_SIZE, placementSize, playerOverlayRect, refitToAspect } from "../mediaLayout";

describe("placementSize", () => {
  it("scales images and videos down to the placement box, keeping aspect", () => {
    expect(placementSize("image", 2048, 1024)).toEqual({ width: 400, height: 200 });
    expect(placementSize("video", 1080, 1920)).toEqual({ width: 225, height: 400 });
  });

  it("never scales up and falls back to defaults for bad dimensions", () => {
    expect(placementSize("image", 200, 100)).toEqual({ width: 200, height: 100 });
    expect(placementSize("video", null, undefined)).toEqual(DEFAULT_MEDIA_SIZE.video);
    expect(placementSize("image", 0, 100)).toEqual(DEFAULT_MEDIA_SIZE.image);
    expect(placementSize("image", Number.NaN, 100)).toEqual(DEFAULT_MEDIA_SIZE.image);
  });

  it("gives audio a fixed card regardless of source dimensions", () => {
    expect(placementSize("audio", 1024, 1024)).toEqual(DEFAULT_MEDIA_SIZE.audio);
  });

  it("returns fresh objects so callers cannot mutate the defaults", () => {
    const size = placementSize("audio");
    size.width = 1;
    expect(DEFAULT_MEDIA_SIZE.audio.width).toBe(320);
  });
});

describe("refitToAspect", () => {
  it("keeps the area while adopting the new aspect ratio", () => {
    const next = refitToAspect({ width: 400, height: 225 }, 1080, 1920);
    expect(next.width / next.height).toBeCloseTo(1080 / 1920, 1);
    expect(next.width * next.height).toBeGreaterThan(400 * 225 * 0.97);
    expect(next.width * next.height).toBeLessThan(400 * 225 * 1.03);
  });

  it("leaves the size alone for invalid natural dimensions", () => {
    expect(refitToAspect({ width: 400, height: 225 }, 0, 100)).toEqual({ width: 400, height: 225 });
  });
});

describe("audioBars", () => {
  it("is deterministic per seed and bounded", () => {
    const a = audioBars("node-1", 24);
    expect(a).toEqual(audioBars("node-1", 24));
    expect(a).not.toEqual(audioBars("node-2", 24));
    expect(a).toHaveLength(24);
    expect(a.every((bar) => bar > 0 && bar <= 1)).toBe(true);
  });

  it("handles zero, negative and fractional counts", () => {
    expect(audioBars("x", 0)).toEqual([]);
    expect(audioBars("x", -4)).toEqual([]);
    expect(audioBars("x", 3.9)).toHaveLength(3);
    expect(audioBars("", 1)).toHaveLength(1);
  });
});

describe("playerOverlayRect", () => {
  const node = { x: 100, y: 50, width: 400, height: 200 };

  it("covers a video node exactly in screen space", () => {
    expect(playerOverlayRect(node, { x: 10, y: 20, scale: 0.5 }, "video")).toEqual({
      left: 60,
      top: 45,
      width: 200,
      height: 100,
    });
  });

  it("puts audio controls under the node and keeps them usable when zoomed out", () => {
    const rect = playerOverlayRect(node, { x: 0, y: 0, scale: 0.25 }, "audio");
    expect(rect.width).toBe(260);
    expect(rect.top).toBe(50 * 0.25 + 200 * 0.25 + 8);
    // Centred under the (narrower) node.
    expect(rect.left + rect.width / 2).toBeCloseTo(100 * 0.25 + (400 * 0.25) / 2);

    const wide = playerOverlayRect(node, { x: 0, y: 0, scale: 2 }, "audio");
    expect(wide.width).toBe(800);
    expect(wide.left).toBe(200);
  });
});
