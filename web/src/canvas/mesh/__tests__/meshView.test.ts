import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIGHT,
  ISO_PITCH,
  ISO_VIEW,
  ORIENTATION_COUNT,
  directionFor,
  framingFor,
  isIsoView,
  lensLabel,
  lookOf,
  nextOrientation,
  orbitBy,
  orientationRotation,
  sanitizeLight,
  sanitizeOrientation,
  sanitizeView,
  stillKey,
  stillSize,
  verticalFov,
  wrapDegrees,
} from "../meshView";

describe("the isometric view", () => {
  it("looks down at the angle where all three axes foreshorten equally", () => {
    expect(ISO_PITCH).toBeCloseTo(35.264, 3);
    const d = directionFor(ISO_VIEW.yaw, ISO_VIEW.pitch);
    expect(d.x).toBeCloseTo(d.y, 6);
    expect(d.y).toBeCloseTo(d.z, 6);
    expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(1, 6);
  });

  it("is recognised, and stops being isometric once turned or given a lens", () => {
    expect(isIsoView(ISO_VIEW)).toBe(true);
    expect(isIsoView({ ...ISO_VIEW, yaw: 45 + 360 })).toBe(true);
    expect(isIsoView(orbitBy(ISO_VIEW, 10, 0))).toBe(false);
    expect(isIsoView({ ...ISO_VIEW, lens: 50 })).toBe(false);
  });
});

describe("orbitBy", () => {
  it("turns the model with the drag and keeps the lens", () => {
    const view = orbitBy({ yaw: 0, pitch: 0, lens: 35 }, 50, -25);
    expect(view).toEqual({ yaw: -20, pitch: -10, lens: 35 });
  });

  it("wraps all the way round but never flips over the top", () => {
    expect(orbitBy({ yaw: 170, pitch: 0, lens: "iso" }, -100, 0).yaw).toBe(-150);
    expect(orbitBy(ISO_VIEW, 0, 5000).pitch).toBe(85);
    expect(orbitBy(ISO_VIEW, 0, -5000).pitch).toBe(-85);
  });
});

describe("wrapDegrees", () => {
  it("keeps angles in [-180, 180)", () => {
    expect(wrapDegrees(180)).toBe(-180);
    expect(wrapDegrees(-181)).toBe(179);
    expect(wrapDegrees(720)).toBe(0);
    expect(Object.is(wrapDegrees(-360), 0)).toBe(true);
  });
});

describe("framingFor", () => {
  it("fits the model in an orthographic frame of any shape", () => {
    expect(framingFor("iso", 1)).toMatchObject({ kind: "orthographic", halfWidth: 1.12, halfHeight: 1.12 });
    const wide = framingFor("iso", 2);
    expect(wide).toMatchObject({ halfHeight: 1.12, halfWidth: 2.24 });
    const tall = framingFor("iso", 0.5);
    expect(tall).toMatchObject({ kind: "orthographic", halfWidth: 1.12 });
    expect(tall.kind === "orthographic" && tall.halfHeight).toBeCloseTo(2.24, 6);
  });

  it("moves a longer lens further back, and a narrow frame further still", () => {
    const wide = framingFor(24, 1);
    const long = framingFor(85, 1);
    expect(wide.kind).toBe("perspective");
    expect(long.distance).toBeGreaterThan(wide.distance);
    expect(framingFor(50, 0.5).distance).toBeGreaterThan(framingFor(50, 1).distance);
    // The whole bounding sphere is inside the cone of view.
    const fov = verticalFov(50);
    expect(Math.asin(1 / framingFor(50, 1).distance)).toBeLessThan((fov * Math.PI) / 360);
  });

  it("treats a nonsense aspect ratio as square", () => {
    expect(framingFor("iso", 0)).toEqual(framingFor("iso", 1));
    expect(framingFor(35, Number.NaN)).toEqual(framingFor(35, 1));
  });

  it("uses full-frame fields of view", () => {
    expect(verticalFov(50)).toBeCloseTo(26.99, 1);
    expect(verticalFov(24)).toBeCloseTo(53.13, 1);
  });
});

describe("stored looks", () => {
  it("fall back to isometric and the default light when missing or junk", () => {
    expect(sanitizeView(undefined)).toEqual(ISO_VIEW);
    expect(sanitizeView({ yaw: "x", pitch: null, lens: 17 })).toEqual(ISO_VIEW);
    expect(sanitizeLight("nope")).toEqual(DEFAULT_LIGHT);
    expect(lookOf({})).toEqual({ view: ISO_VIEW, light: DEFAULT_LIGHT, orientation: 0 });
  });

  it("clamp values that are out of range", () => {
    expect(sanitizeView({ yaw: 400, pitch: 200, lens: 85 })).toEqual({ yaw: 40, pitch: 85, lens: 85 });
    expect(sanitizeLight({ azimuth: 270, elevation: -40, intensity: 99 })).toEqual({ azimuth: -90, elevation: 5, intensity: 2.5 });
    expect(sanitizeLight({ azimuth: 0, elevation: 45, intensity: 0 }).intensity).toBe(0.2);
  });

  it("name each lens", () => {
    expect(lensLabel("iso")).toBe("Isometric");
    expect(lensLabel(35)).toBe("35 mm");
  });
});

describe("orientation", () => {
  it("steps through every way up and comes back to the start", () => {
    let orientation = 0;
    const seen = new Set<number>();
    for (let i = 0; i < ORIENTATION_COUNT; i++) {
      seen.add(orientation);
      orientation = nextOrientation(orientation);
    }
    expect(seen.size).toBe(ORIENTATION_COUNT);
    expect(orientation).toBe(0);
    expect(nextOrientation(undefined)).toBe(1);
  });

  it("ignores values that are not an orientation", () => {
    expect(sanitizeOrientation(2.5)).toBe(0);
    expect(sanitizeOrientation(-1)).toBe(0);
    expect(sanitizeOrientation(99)).toBe(0);
    expect(orientationRotation(99)).toEqual([0, 0, 0]);
    expect(orientationRotation(1)[0]).toBeCloseTo(-Math.PI / 2, 9);
  });
});

describe("stills", () => {
  it("are drawn in the frame's shape with a fixed longest edge", () => {
    expect(stillSize(400, 400)).toEqual({ width: 1024, height: 1024 });
    expect(stillSize(400, 200)).toEqual({ width: 1024, height: 512 });
    expect(stillSize(100, 300, 600)).toEqual({ width: 200, height: 600 });
    expect(stillSize(0, Number.NaN)).toEqual({ width: 1024, height: 1024 });
  });

  it("have a key that changes only when the picture would", () => {
    const look = lookOf({});
    const size = { width: 512, height: 512 };
    const key = stillKey("a.glb", look, size);
    expect(stillKey("a.glb", lookOf({ meshView: { ...ISO_VIEW } }), size)).toBe(key);
    expect(stillKey("a.glb", { ...look, view: orbitBy(look.view, 5, 0) }, size)).not.toBe(key);
    expect(stillKey("a.glb", { ...look, light: { ...look.light, intensity: 1.5 } }, size)).not.toBe(key);
    expect(stillKey("a.glb", { ...look, orientation: 1 }, size)).not.toBe(key);
    expect(stillKey("b.glb", look, size)).not.toBe(key);
    expect(stillKey("a.glb", look, { width: 512, height: 256 })).not.toBe(key);
    expect(stillKey("a.glb", look, size, "#eee")).not.toBe(key);
  });
});
