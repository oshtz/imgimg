import { describe, expect, it } from "vitest";
import { isLowResEnough, thumbnailCandidate, THUMBNAIL_MAX_EDGE } from "../imageVariant";

describe("isLowResEnough", () => {
  it("is true while the on-screen longest edge fits inside a thumbnail", () => {
    expect(isLowResEnough({ width: 400, height: 300 }, 1)).toBe(true);
    expect(isLowResEnough({ width: THUMBNAIL_MAX_EDGE, height: 10 }, 1)).toBe(true);
    expect(isLowResEnough({ width: 300, height: 513 }, 1)).toBe(false);
    expect(isLowResEnough({ width: 400, height: 300 }, 2)).toBe(false);
  });

  it("accounts for display density and ignores bogus ratios below 1", () => {
    expect(isLowResEnough({ width: 300, height: 300 }, 1, 2)).toBe(false);
    expect(isLowResEnough({ width: 250, height: 250 }, 1, 2)).toBe(true);
    expect(isLowResEnough({ width: 400, height: 400 }, 1, 0)).toBe(true);
  });
});

describe("thumbnailCandidate", () => {
  const url = "/storage/gen_1_asset_a.png";

  it("offers the thumbnail only for small, uncropped storage images", () => {
    expect(thumbnailCandidate(url, { lowRes: true, hasCrop: false })).toBe("/storage/gen_1_asset_a.thumb.jpg");
    expect(thumbnailCandidate(url, { lowRes: false, hasCrop: false })).toBeNull();
    // A crop rectangle is in the original's pixel space.
    expect(thumbnailCandidate(url, { lowRes: true, hasCrop: true })).toBeNull();
    expect(thumbnailCandidate("blob:abc", { lowRes: true, hasCrop: false })).toBeNull();
    expect(thumbnailCandidate(null, { lowRes: true, hasCrop: false })).toBeNull();
  });
});
