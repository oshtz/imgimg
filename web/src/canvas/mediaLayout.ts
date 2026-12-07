import type { MediaKind } from "../utils/media";

/** Default on-canvas size for a freshly placed node of each media kind. */
export const DEFAULT_MEDIA_SIZE: Record<MediaKind, { width: number; height: number }> = {
  image: { width: 400, height: 400 },
  video: { width: 400, height: 225 },
  audio: { width: 320, height: 96 },
};

/** Longest edge a newly placed image or video is scaled down to. */
const PLACEMENT_MAX_EDGE = 400;

/**
 * Size a node for placement. Images and videos keep their aspect ratio and are
 * scaled down (never up) to fit the placement box; audio is always a fixed
 * card. Missing or invalid source dimensions fall back to the default size.
 */
export function placementSize(
  kind: MediaKind,
  sourceWidth?: number | null,
  sourceHeight?: number | null,
): { width: number; height: number } {
  if (kind === "audio") return { ...DEFAULT_MEDIA_SIZE.audio };
  const valid =
    typeof sourceWidth === "number" && typeof sourceHeight === "number" &&
    Number.isFinite(sourceWidth) && Number.isFinite(sourceHeight) &&
    sourceWidth > 0 && sourceHeight > 0;
  if (!valid) return { ...DEFAULT_MEDIA_SIZE[kind] };
  const scale = Math.min(PLACEMENT_MAX_EDGE / sourceWidth!, PLACEMENT_MAX_EDGE / sourceHeight!, 1);
  return {
    width: Math.max(1, Math.round(sourceWidth! * scale)),
    height: Math.max(1, Math.round(sourceHeight! * scale)),
  };
}

/**
 * Resize a node to a new aspect ratio while keeping its on-canvas area, so a
 * video that turns out to be portrait does not jump in visual weight.
 */
export function refitToAspect(
  current: { width: number; height: number },
  naturalWidth: number,
  naturalHeight: number,
): { width: number; height: number } {
  if (!(naturalWidth > 0) || !(naturalHeight > 0)) return { ...current };
  const area = Math.max(1, current.width * current.height);
  const aspect = naturalWidth / naturalHeight;
  const height = Math.sqrt(area / aspect);
  return { width: Math.max(1, Math.round(height * aspect)), height: Math.max(1, Math.round(height)) };
}

/**
 * Deterministic pseudo-waveform for an audio card: `count` bar heights in
 * (0, 1], seeded by the node id so a node always draws the same shape.
 * It is decoration, not the real signal.
 */
export function audioBars(seed: string, count: number): number[] {
  const bars: number[] = [];
  const total = Math.max(0, Math.floor(count));
  let state = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    state ^= seed.charCodeAt(i);
    state = Math.imul(state, 16777619);
  }
  for (let i = 0; i < total; i++) {
    // xorshift32
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const noise = ((state >>> 0) % 1000) / 1000;
    // Shape the noise with a soft envelope so the card reads as a waveform.
    const envelope = 0.55 + 0.45 * Math.sin((i / Math.max(1, total - 1)) * Math.PI);
    bars.push(Math.max(0.12, Math.min(1, (0.25 + 0.75 * noise) * envelope)));
  }
  return bars;
}

/**
 * Screen-space rectangle for the HTML player overlay of a media node.
 * Video covers the node exactly; audio gets a control strip along the node's
 * bottom edge, at least `minAudioWidth` wide so native controls stay usable.
 */
export function playerOverlayRect(
  node: { x: number; y: number; width: number; height: number },
  viewport: { x: number; y: number; scale: number },
  kind: "video" | "audio",
  minAudioWidth = 260,
): { left: number; top: number; width: number; height: number } {
  const left = node.x * viewport.scale + viewport.x;
  const top = node.y * viewport.scale + viewport.y;
  const width = node.width * viewport.scale;
  const height = node.height * viewport.scale;
  if (kind === "video") return { left, top, width, height };
  const overlayWidth = Math.max(minAudioWidth, width);
  return { left: left + (width - overlayWidth) / 2, top: top + height + 8, width: overlayWidth, height: 40 };
}
