import { describe, expect, it } from "vitest";
import { fitShift } from "../useKeepInView";

describe("fitShift", () => {
  it("leaves a panel that already fits where it is", () => {
    expect(fitShift(100, 200, 8, 992)).toBe(0);
  });

  it("pulls a panel back in from the left or top edge", () => {
    expect(fitShift(-50, 200, 8, 992)).toBe(58);
  });

  it("pulls a panel back in from the right or bottom edge", () => {
    expect(fitShift(900, 200, 8, 992)).toBe(-108);
  });

  it("keeps the start of a panel too big to fit in view", () => {
    expect(fitShift(-300, 2000, 8, 992)).toBe(308);
    expect(fitShift(500, 2000, 8, 992)).toBe(-492);
  });
});
