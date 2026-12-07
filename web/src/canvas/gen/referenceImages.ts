import type { ApiBaseUrl } from "../../api";
import { resolveStorageUrl } from "../../utils/assets";
import type { CanvasNode } from "../types";

type ImageSource = Pick<CanvasNode, "src" | "asset">;

/** The URL to read a node's full-resolution image from, or null if it has none. */
export function nodeImageUrl(apiBaseUrl: ApiBaseUrl, node: ImageSource): string | null {
  // An empty result means the storage path is not known yet; fall back to src.
  if (node.asset?.url) return resolveStorageUrl(apiBaseUrl, node.asset.url) || node.src || null;
  return node.src ?? null;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read image"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Read a node's image as a data URL — the form every provider accepts as an
 * input image (local asset URLs mean nothing outside the app).
 */
export async function nodeImageDataUrl(apiBaseUrl: ApiBaseUrl, node: ImageSource): Promise<string> {
  const url = nodeImageUrl(apiBaseUrl, node);
  if (!url) throw new Error("This item has no image yet.");
  if (url.startsWith("data:")) return url;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not read the image (${response.status}).`);
  return blobToDataUrl(await response.blob());
}

/** Whether a node can be used as an image input. */
export function isReferenceCandidate(node: Pick<CanvasNode, "type" | "src" | "loadingStatus">): boolean {
  return (!node.type || node.type === "image") && Boolean(node.src) && !node.loadingStatus;
}

/**
 * Scale an image down so its longest edge is at most `maxEdge`, as a JPEG data
 * URL. Used to show the agent what is on the canvas without sending originals.
 */
export async function downscaledDataUrl(dataUrl: string, maxEdge: number, quality = 0.8): Promise<string> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode image"));
    img.src = dataUrl;
  });
  const { width, height } = fitWithin(image.naturalWidth, image.naturalHeight, maxEdge);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable");
  // Flatten transparency onto white: JPEG has no alpha channel.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", quality);
}

/** Largest size with the same aspect ratio whose longest edge is `maxEdge`; never upscales. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (!(longest > 0) || !(maxEdge > 0)) return { width: 1, height: 1 };
  const scale = Math.min(1, maxEdge / longest);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Grab a frame of a video as a JPEG data URL. `at` is "first", "last" or a
 * time in seconds. The video is fetched into a same-origin blob first so
 * drawing it never taints the canvas.
 */
export async function captureVideoFrame(url: string, at: "first" | "last" | number = "last"): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not read the video (${response.status}).`);
  const objectUrl = URL.createObjectURL(await response.blob());
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("Could not decode the video."));
      video.src = objectUrl;
    });
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const time = frameTime(at, duration);
    await new Promise<void>((resolve, reject) => {
      video.onseeked = () => resolve();
      video.onerror = () => reject(new Error("Could not seek the video."));
      video.currentTime = time;
    });
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context || canvas.width === 0 || canvas.height === 0) throw new Error("Could not read a frame from the video.");
    context.drawImage(video, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.92);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** The time to seek to for a frame request, kept just inside the clip. */
export function frameTime(at: "first" | "last" | number, duration: number): number {
  const end = Math.max(0, duration - 0.05);
  if (at === "first") return Math.min(0.01, end);
  if (at === "last") return end;
  return Math.min(Math.max(0, at), end);
}
