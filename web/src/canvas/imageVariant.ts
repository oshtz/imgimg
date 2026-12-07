import { thumbnailUrl } from "../utils/media";

/** Longest edge of a stored thumbnail, in pixels (mirrors the backend). */
export const THUMBNAIL_MAX_EDGE = 512;

/**
 * Whether a node is drawn small enough on screen that its thumbnail is as
 * sharp as the original. `scale` is the canvas zoom; `devicePixelRatio`
 * accounts for high-density displays.
 */
export function isLowResEnough(
  node: { width: number; height: number },
  scale: number,
  devicePixelRatio = 1,
): boolean {
  const longestEdge = Math.max(node.width, node.height) * scale * Math.max(1, devicePixelRatio);
  return longestEdge <= THUMBNAIL_MAX_EDGE;
}

/**
 * The thumbnail URL to try for a node's image, or null when the original must
 * be used. A cropped node always needs the original: its crop rectangle is in
 * the original's pixel space and would select the wrong region of a thumbnail.
 */
export function thumbnailCandidate(
  fullUrl: string | null | undefined,
  options: { lowRes: boolean; hasCrop: boolean },
): string | null {
  if (!options.lowRes || options.hasCrop) return null;
  return thumbnailUrl(fullUrl);
}
