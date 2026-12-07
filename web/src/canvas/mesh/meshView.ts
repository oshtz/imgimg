/**
 * The camera and light of a 3D model on the board.
 *
 * Every model is first seen through the board's fixed isometric camera. The
 * board itself never turns; a model can be orbited inside its own frame, and
 * given a real lens when it is being framed as a shot.
 */

/** "iso" is the board's orthographic camera; a number is a focal length in mm (full frame). */
export type MeshLens = "iso" | 24 | 35 | 50 | 85;

/** Where the camera sits around the model, in degrees. */
export type MeshView = { yaw: number; pitch: number; lens: MeshLens };

/** The key light: where it comes from (degrees) and how strong it is. */
export type MeshLight = { azimuth: number; elevation: number; intensity: number };

export const MESH_LENSES: readonly MeshLens[] = ["iso", 24, 35, 50, 85];

/** True isometric: the three axes are equally foreshortened. */
export const ISO_PITCH = (Math.atan(1 / Math.SQRT2) * 180) / Math.PI;
export const ISO_VIEW: MeshView = { yaw: 45, pitch: ISO_PITCH, lens: "iso" };
/** From the upper left of the isometric camera, as in a product shot. */
export const DEFAULT_LIGHT: MeshLight = { azimuth: 0, elevation: 50, intensity: 1 };

export const PITCH_LIMIT = 85;
export const LIGHT_INTENSITY_RANGE = { min: 0.2, max: 2.5 } as const;

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Keep an angle in [-180, 180). */
export function wrapDegrees(degrees: number): number {
  const wrapped = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return wrapped === 0 ? 0 : wrapped; // no negative zero
}

export function isMeshLens(value: unknown): value is MeshLens {
  return MESH_LENSES.includes(value as MeshLens);
}

export function lensLabel(lens: MeshLens): string {
  return lens === "iso" ? "Isometric" : `${lens} mm`;
}

export function isIsoView(view: MeshView): boolean {
  return view.lens === "iso" && Math.abs(wrapDegrees(view.yaw - ISO_VIEW.yaw)) < 0.01 && Math.abs(view.pitch - ISO_VIEW.pitch) < 0.01;
}

/**
 * Turn the model by a pointer drag. Dragging right turns the model to the
 * right (the camera goes left); dragging down tips it toward the viewer.
 */
export function orbitBy(view: MeshView, dx: number, dy: number, degreesPerPixel = 0.4): MeshView {
  return {
    ...view,
    yaw: wrapDegrees(view.yaw - dx * degreesPerPixel),
    pitch: clamp(view.pitch + dy * degreesPerPixel, -PITCH_LIMIT, PITCH_LIMIT),
  };
}

/** Unit vector from the model's centre toward a point at these angles (y is up). */
export function directionFor(yaw: number, pitch: number): { x: number; y: number; z: number } {
  const y = toRadians(yaw);
  const p = toRadians(pitch);
  return { x: Math.sin(y) * Math.cos(p), y: Math.sin(p), z: Math.cos(y) * Math.cos(p) };
}

/** Vertical field of view, in degrees, of a full-frame lens (24 mm tall sensor). */
export function verticalFov(focalLength: number): number {
  return (2 * Math.atan(12 / focalLength) * 180) / Math.PI;
}

export type Framing =
  | { kind: "orthographic"; halfWidth: number; halfHeight: number; distance: number }
  | { kind: "perspective"; fov: number; distance: number };

/**
 * How to place the camera so a model of the given bounding radius fills a
 * frame of this aspect ratio (width / height) with a little air around it.
 */
export function framingFor(lens: MeshLens, aspect: number, radius = 1, margin = 1.12): Framing {
  const safeAspect = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
  const reach = radius * margin;
  if (lens === "iso") {
    // The shorter side of the frame must still hold the whole model.
    const halfHeight = safeAspect >= 1 ? reach : reach / safeAspect;
    return { kind: "orthographic", halfWidth: halfHeight * safeAspect, halfHeight, distance: radius * 10 };
  }
  const fov = verticalFov(lens);
  const halfVertical = toRadians(fov) / 2;
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * safeAspect);
  return { kind: "perspective", fov, distance: reach / Math.sin(Math.min(halfVertical, halfHorizontal)) };
}

/** A stored view made safe to use: unknown lens, wild angles and junk fall back to isometric. */
export function sanitizeView(raw: unknown): MeshView {
  if (!raw || typeof raw !== "object") return { ...ISO_VIEW };
  const value = raw as Record<string, unknown>;
  return {
    yaw: isNumber(value.yaw) ? wrapDegrees(value.yaw) : ISO_VIEW.yaw,
    pitch: isNumber(value.pitch) ? clamp(value.pitch, -PITCH_LIMIT, PITCH_LIMIT) : ISO_VIEW.pitch,
    lens: isMeshLens(value.lens) ? value.lens : "iso",
  };
}

export function sanitizeLight(raw: unknown): MeshLight {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_LIGHT };
  const value = raw as Record<string, unknown>;
  return {
    azimuth: isNumber(value.azimuth) ? wrapDegrees(value.azimuth) : DEFAULT_LIGHT.azimuth,
    elevation: isNumber(value.elevation) ? clamp(value.elevation, 5, 90) : DEFAULT_LIGHT.elevation,
    intensity: isNumber(value.intensity)
      ? clamp(value.intensity, LIGHT_INTENSITY_RANGE.min, LIGHT_INTENSITY_RANGE.max)
      : DEFAULT_LIGHT.intensity,
  };
}

// ─── Which way is up ─────────────────────────────────────────────────────────
// Files disagree about the up axis, so a model can arrive lying on its side.
// "Fix orientation" steps through the six ways of standing it up.

/** Rotation (radians, XYZ order) for each orientation; 0 is as exported. */
const ORIENTATIONS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],
  [-Math.PI / 2, 0, 0],
  [Math.PI, 0, 0],
  [Math.PI / 2, 0, 0],
  [0, 0, Math.PI / 2],
  [0, 0, -Math.PI / 2],
];

export const ORIENTATION_COUNT = ORIENTATIONS.length;

export function sanitizeOrientation(raw: unknown): number {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw < ORIENTATION_COUNT ? raw : 0;
}

export function orientationRotation(orientation: number): readonly [number, number, number] {
  return ORIENTATIONS[sanitizeOrientation(orientation)]!;
}

export function nextOrientation(orientation: number | undefined): number {
  return (sanitizeOrientation(orientation) + 1) % ORIENTATION_COUNT;
}

/** Frame a newly dropped model gets on the board. */
export const DEFAULT_MESH_FRAME = { width: 360, height: 360 } as const;

// ─── Stills ──────────────────────────────────────────────────────────────────

/** Pixel size to draw a model at: the frame's shape, longest edge `maxEdge`. */
export function stillSize(width: number, height: number, maxEdge = 1024): { width: number; height: number } {
  const w = width > 0 && Number.isFinite(width) ? width : 1;
  const h = height > 0 && Number.isFinite(height) ? height : 1;
  const scale = maxEdge / Math.max(w, h);
  return { width: Math.max(2, Math.round(w * scale)), height: Math.max(2, Math.round(h * scale)) };
}

export type MeshLook = { view: MeshView; light: MeshLight; orientation: number };

/** The look of a model item, with defaults filled in. */
export function lookOf(node: { meshView?: unknown; meshLight?: unknown; meshOrientation?: unknown }): MeshLook {
  return {
    view: sanitizeView(node.meshView),
    light: sanitizeLight(node.meshLight),
    orientation: sanitizeOrientation(node.meshOrientation),
  };
}

/** Changes exactly when the picture of the model would. */
export function stillKey(url: string, look: MeshLook, size: { width: number; height: number }, backdrop: string | null = null): string {
  const { view, light, orientation } = look;
  const round = (value: number) => Math.round(value * 100) / 100;
  return [
    url,
    orientation,
    round(view.yaw), round(view.pitch), view.lens,
    round(light.azimuth), round(light.elevation), round(light.intensity),
    size.width, size.height,
    backdrop ?? "",
  ].join("|");
}
