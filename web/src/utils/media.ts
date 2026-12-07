import type { Asset } from "../types";

export type MediaKind = "image" | "video" | "audio";

const VIDEO_EXTENSIONS = ["mp4", "webm", "mov", "m4v", "mkv"];
const AUDIO_EXTENSIONS = ["mp3", "wav", "m4a", "flac", "ogg", "aac", "opus"];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp"];

/** Lower-cased file extension of a URL or path, ignoring query and hash. */
export function urlExtension(url: string): string {
  const clean = url.split("#")[0]!.split("?")[0]!;
  const lastSegment = clean.slice(clean.lastIndexOf("/") + 1);
  const dot = lastSegment.lastIndexOf(".");
  if (dot <= 0) return "";
  return lastSegment.slice(dot + 1).toLowerCase();
}

/** Classify a URL (or data URL) by what kind of media it points at. */
export function mediaKindForUrl(url: string | null | undefined): MediaKind {
  if (!url) return "image";
  if (url.startsWith("data:")) {
    if (url.startsWith("data:video/")) return "video";
    if (url.startsWith("data:audio/")) return "audio";
    return "image";
  }
  const extension = urlExtension(url);
  if (VIDEO_EXTENSIONS.includes(extension)) return "video";
  if (AUDIO_EXTENSIONS.includes(extension)) return "audio";
  return "image";
}

/**
 * Classify an asset. Providers store video and audio output under the generic
 * "image" asset type, so the file extension is the more reliable signal.
 */
export function mediaKindForAsset(asset: Pick<Asset, "type" | "url">): MediaKind {
  if (asset.type === "video") return "video";
  if (asset.type === "audio") return "audio";
  return mediaKindForUrl(asset.url);
}

/** Classify a browser File by MIME type, falling back to its extension. */
export function mediaKindForFile(file: Pick<File, "type" | "name">): MediaKind | null {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  const extension = urlExtension(file.name);
  if (IMAGE_EXTENSIONS.includes(extension)) return "image";
  if (VIDEO_EXTENSIONS.includes(extension)) return "video";
  if (AUDIO_EXTENSIONS.includes(extension)) return "audio";
  return null;
}

/**
 * URL of the thumbnail the backend stores next to an image asset
 * (`<stem>.thumb.jpg`). Returns null for anything that has no thumbnail:
 * non-storage URLs, video/audio, and thumbnails themselves. The thumbnail may
 * still be absent on disk (small or transparent originals), so callers must
 * fall back to the original on a load error.
 */
export function thumbnailUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const queryIndex = url.search(/[?#]/);
  const base = queryIndex >= 0 ? url.slice(0, queryIndex) : url;
  const suffix = queryIndex >= 0 ? url.slice(queryIndex) : "";
  if (base.endsWith(".thumb.jpg")) return null;
  // Only files in local storage have thumbnails. In the desktop runtime the
  // storage path is percent-encoded inside an asset:// URL.
  const inStorage = base.includes("/storage/") || /%2Fstorage%2F/i.test(base) || /%5Cstorage%5C/i.test(base);
  if (!inStorage) return null;
  const extension = urlExtension(base);
  if (!["png", "jpg", "jpeg", "webp"].includes(extension)) return null;
  return `${base.slice(0, base.length - extension.length - 1)}.thumb.jpg${suffix}`;
}

/** "1:05" style label for a duration in seconds. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}
