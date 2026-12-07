import { describe, expect, it } from "vitest";
import { AGENT_BUTTON_WIDTH, CORNER_EDGE, composerSidePadding, composerWidth, cornerBottomOffset, MINIMAP_WIDTH } from "../overlayLayout";

describe("composerSidePadding", () => {
  it("keeps clear of the chat button only while that button is shown", () => {
    expect(composerSidePadding(false)).toBeGreaterThan(composerSidePadding(true));
  });

  it("leaves the whole Agent button clear, with a gap", () => {
    expect(composerSidePadding(false)).toBeGreaterThan(CORNER_EDGE + AGENT_BUTTON_WIDTH);
  });
});

describe("composerWidth", () => {
  it("is capped on wide canvases and shrinks on narrow ones", () => {
    expect(composerWidth(1600, 64)).toBe(720);
    expect(composerWidth(600, 16)).toBe(568);
    expect(composerWidth(20, 16)).toBe(0);
  });
});

describe("cornerBottomOffset", () => {
  const base = { leftInset: 0, rightInset: 0, sidePadding: 64, composerHeight: 90, panelWidth: MINIMAP_WIDTH };

  it("rests in the corner when the prompt bar leaves room beside it", () => {
    expect(cornerBottomOffset({ ...base, containerWidth: 1400 })).toBe(16);
  });

  it("moves above the prompt bar when the two would overlap", () => {
    expect(cornerBottomOffset({ ...base, containerWidth: 950 })).toBe(16 + 90 + 12);
  });

  it("accounts for the agent panel narrowing the visible canvas", () => {
    expect(cornerBottomOffset({ ...base, containerWidth: 1400, rightInset: 380, sidePadding: 16 })).toBe(16 + 90 + 12);
  });

  it("measures room from the edge of the visible canvas when the library drawer is open", () => {
    expect(cornerBottomOffset({ ...base, containerWidth: 1400, leftInset: 352 })).toBe(16 + 90 + 12);
    expect(cornerBottomOffset({ ...base, containerWidth: 1800, leftInset: 352 })).toBe(16);
  });

  it("rests in the corner when the prompt bar is hidden", () => {
    expect(cornerBottomOffset({ ...base, containerWidth: 600, composerHeight: 0 })).toBe(16);
  });
});
