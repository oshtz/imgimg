import { memo, useRef, useEffect, useState, useCallback } from "react";
import { Group, Image, Rect, Text, Line } from "react-konva";
import { KonvaLockIcon } from "./KonvaLockIcon";
import type Konva from "konva";
import type { ApiBaseUrl } from "../client";
import { resolveStorageUrl } from "../utils/assets";
import type { CanvasNode, CanvasEditMode } from "./types";
import { KonvaShimmerRect } from "./KonvaShimmerRect";
import { thumbnailCandidate } from "./imageVariant";

/** Resolve a durable asset URL for the desktop runtime. */
export function resolvedAssetUrl(apiBaseUrl: ApiBaseUrl, node: CanvasNode): string | null {
  if (node.asset?.url) return resolveStorageUrl(apiBaseUrl, node.asset.url);
  return node.src ?? null;
}

// ─── Shared Image Cache ────────────────────────────────────────────────────
// Prevents re-fetching images when nodes leave and re-enter the viewport
// (viewport culling unmounts/remounts ImageNode components).
// LRU eviction keeps memory bounded.

const IMAGE_CACHE_MAX = 200;

type CacheEntry = {
  objectUrl: string;
  image: HTMLImageElement;
  lastAccess: number;
};

const imageCache = new Map<string, CacheEntry>();

function imageCacheGet(key: string): CacheEntry | undefined {
  const entry = imageCache.get(key);
  if (entry) entry.lastAccess = Date.now();
  return entry;
}

function imageCacheSet(key: string, objectUrl: string, image: HTMLImageElement): void {
  imageCache.set(key, { objectUrl, image, lastAccess: Date.now() });
  // Evict oldest entries when over limit
  if (imageCache.size > IMAGE_CACHE_MAX) {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [k, v] of imageCache) {
      if (v.lastAccess < oldestTime) {
        oldestTime = v.lastAccess;
        oldestKey = k;
      }
    }
    if (oldestKey) {
      const evicted = imageCache.get(oldestKey);
      if (evicted) URL.revokeObjectURL(evicted.objectUrl);
      imageCache.delete(oldestKey);
    }
  }
}

/** Cache key for a canvas node's image source */
export function imageCacheKey(node: CanvasNode): string {
  // Prefer asset ID for stable identity; fall back to src URL
  if (node.asset?.id) return `asset:${node.asset.id}`;
  return `src:${node.src ?? node.id}`;
}

/** Cache key for the thumbnail variant of a node's image. */
function thumbCacheKey(node: CanvasNode): string {
  return `thumb:${imageCacheKey(node)}`;
}

/** Fetch an image URL into a same-origin object URL and decode it. */
async function fetchDecodedImage(url: string): Promise<{ objectUrl: string; image: HTMLImageElement }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Fetch failed: ${res.status}`);
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve({ objectUrl, image: img });
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Image decode failed"));
    };
    img.src = objectUrl;
  });
}

// ─── Batch Prefetch ───────────────────────────────────────────────────────
// Pre-warm the image cache for a set of nodes with controlled concurrency,
// so images are already available when ImageNode components mount.

const PREFETCH_CONCURRENCY = 8;

export async function prefetchCanvasImages(
  nodes: CanvasNode[],
  apiBaseUrl: ApiBaseUrl,
): Promise<void> {
  const imageNodes = nodes.filter(n => (n.type === "image" || !n.type) && n.src);
  // Skip nodes already in cache
  const uncached = imageNodes.filter(n => !imageCacheGet(imageCacheKey(n)) && !imageCacheGet(thumbCacheKey(n)));
  if (uncached.length === 0) return;

  let idx = 0;
  async function next(): Promise<void> {
    while (idx < uncached.length) {
      const node = uncached[idx++];
      const cacheKey = imageCacheKey(node);
      // Double-check (another worker may have cached it)
      if (imageCacheGet(cacheKey) || imageCacheGet(thumbCacheKey(node))) continue;
      const imageUrl = resolvedAssetUrl(apiBaseUrl, node);
      const fetchUrl = imageUrl ?? node.src!;
      // Warm the cache with the thumbnail where one exists: a board opens
      // zoomed out, and thumbnails keep a large board cheap to open. The
      // original is fetched on demand when a node is viewed large.
      const thumbUrl = thumbnailCandidate(fetchUrl, { lowRes: true, hasCrop: Boolean(node.crop) });
      if (thumbUrl) {
        try {
          const thumb = await fetchDecodedImage(thumbUrl);
          imageCacheSet(thumbCacheKey(node), thumb.objectUrl, thumb.image);
          continue;
        } catch {
          // No thumbnail on disk — fall through to the original.
        }
      }
      try {
        const full = await fetchDecodedImage(fetchUrl);
        imageCacheSet(cacheKey, full.objectUrl, full.image);
      } catch {
        // Skip failed images
      }
    }
  }

  // Launch workers up to concurrency limit
  const workers = Array.from({ length: Math.min(PREFETCH_CONCURRENCY, uncached.length) }, () => next());
  await Promise.all(workers);
}

type LoadState = "loading" | "loaded" | "error";

type Props = {
  node: CanvasNode;
  isSelected: boolean;
  editMode: CanvasEditMode;
  panActive?: boolean;
  apiBaseUrl: ApiBaseUrl;
  onSelect: (nodeId: string, additive: boolean) => void;
  onDragStart: (nodeId: string) => void;
  onDragMove: (nodeId: string, dx: number, dy: number) => void;
  onDragEnd: (nodeId: string, dx: number, dy: number) => void;
  onContextMenu: (nodeId: string, e: Konva.KonvaEventObject<MouseEvent>) => void;
  /** Callback to register/unregister this node's Konva Group ref for the shared Transformer */
  onGroupRef?: (id: string, ref: Konva.Group | null) => void;
  /** Double-click to enter crop mode */
  onDblClick?: (nodeId: string) => void;
  /**
   * True when the node is drawn small enough that its stored thumbnail is as
   * sharp as the original. The original is then only loaded on zoom-in.
   */
  lowRes?: boolean;
};

/** Duration (seconds) for the fade-in tween when an image finishes loading. */
const FADE_IN_DURATION = 0.3;

export const ImageNode = memo(function ImageNode({
  node, isSelected, editMode, panActive, apiBaseUrl,
  onSelect, onDragStart, onDragMove, onDragEnd,
  onContextMenu, onGroupRef, onDblClick, lowRes = false,
}: Props) {
  const groupRef = useRef<Konva.Group>(null);
  const imageRef = useRef<Konva.Image>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  /** True when image was already cached at mount — skip fade-in animation */
  const wasCachedAtMount = useRef(false);
  const dragStartPos = useRef<{ x: number; y: number } | null>(null);
  const isDark = document.documentElement.classList.contains("dark");

  // Register group ref with parent for shared Transformer
  useEffect(() => {
    onGroupRef?.(node.id, groupRef.current);
    return () => onGroupRef?.(node.id, null);
  }, [node.id, onGroupRef]);

  // Load images via the native asset URL resolver and shared cache.
  // The cache prevents re-fetching when viewport culling unmounts/remounts this component.
  // When node.src is undefined (loading skeleton), stay in "loading" state until src arrives.
  //
  // Two variants exist per image: the original, and (for stored images) a
  // thumbnail. While the node is drawn small the thumbnail is enough; when the
  // user zooms in the original replaces it. `shownKeyRef` records which image
  // identity is on screen so a variant upgrade never flashes back to a shimmer.
  const shownKeyRef = useRef<string | null>(null);
  const shownFullRef = useRef(false);
  const hadImageRef = useRef(false);
  const hasCrop = Boolean(node.crop);
  useEffect(() => {
    // No src yet — this is a loading skeleton node; stay in loading state
    if (!node.src) {
      shownKeyRef.current = null;
      shownFullRef.current = false;
      setLoadState(node.loadingStatus === "failed" ? "error" : "loading");
      setImage(null);
      return;
    }

    let active = true;
    const cacheKey = imageCacheKey(node);
    const thumbKey = thumbCacheKey(node);
    const sameIdentity = shownKeyRef.current === cacheKey;

    // Already showing the original for this image: nothing can improve on it.
    if (sameIdentity && shownFullRef.current) return;

    const show = (img: HTMLImageElement, isFull: boolean) => {
      shownKeyRef.current = cacheKey;
      shownFullRef.current = isFull;
      setImage(img);
      setLoadState("loaded");
    };

    if (!sameIdentity) {
      shownFullRef.current = false;
      setLoadState("loading");
      setImage(null);
    }

    // Check shared cache first
    const cachedFull = imageCacheGet(cacheKey);
    if (cachedFull) {
      if (!sameIdentity) wasCachedAtMount.current = true;
      show(cachedFull.image, true);
      return;
    }

    // Prefer the durable asset URL when metadata is available.
    const imageUrl = resolvedAssetUrl(apiBaseUrl, node);
    const fetchUrl = imageUrl ?? node.src;
    const thumbUrl = thumbnailCandidate(fetchUrl, { lowRes: true, hasCrop });
    const cachedThumb = thumbUrl ? imageCacheGet(thumbKey) : undefined;
    if (cachedThumb && !sameIdentity) {
      // Show the thumbnail immediately; the original (if needed) loads behind it.
      wasCachedAtMount.current = true;
      show(cachedThumb.image, false);
    }
    // Small on screen and a thumbnail is already up: the original is not needed yet.
    if (lowRes && (cachedThumb || (sameIdentity && !shownFullRef.current))) return;

    (async () => {
      if (lowRes && thumbUrl) {
        try {
          const thumb = await fetchDecodedImage(thumbUrl);
          imageCacheSet(thumbKey, thumb.objectUrl, thumb.image);
          if (active) show(thumb.image, false);
          return;
        } catch {
          // No thumbnail stored for this image — use the original.
        }
      }
      try {
        const full = await fetchDecodedImage(fetchUrl!);
        // Cache even if the component unmounted before the load finished.
        imageCacheSet(cacheKey, full.objectUrl, full.image);
        if (active) show(full.image, true);
      } catch {
        // Fallback: load directly via <img> tag
        if (!active) return;
        let fallbackSrc = node.src!;
        if (node.asset?.url?.startsWith("/storage/")) {
          const resolved = resolveStorageUrl(apiBaseUrl, node.asset.url);
          if (resolved) fallbackSrc = resolved;
        }
        const img = new window.Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
          if (active) show(img, true);
        };
        img.onerror = () => {
          // Keep a thumbnail that is already on screen rather than showing an error.
          if (active && shownKeyRef.current !== cacheKey) setLoadState("error");
        };
        img.src = fallbackSrc;
      }
    })();

    return () => {
      active = false;
      // Do NOT revoke object URLs here — they are owned by the shared cache
    };
  }, [node.src, node.loadingStatus, apiBaseUrl, node.asset, node.generationId, lowRes, hasCrop]);

  // Fade-in tween when the image first becomes available (skip if prefetched/cached)
  useEffect(() => {
    const imgNode = imageRef.current;
    const replacingVisibleImage = hadImageRef.current;
    hadImageRef.current = Boolean(image);
    if (!imgNode || !image) return;
    if (wasCachedAtMount.current || replacingVisibleImage) {
      // Image was already in cache, or this is the original replacing its
      // thumbnail — show instantly rather than fading through transparent.
      imgNode.opacity(1);
      return;
    }
    // Start transparent and tween to full opacity
    imgNode.opacity(0);
    imgNode.to({ opacity: 1, duration: FADE_IN_DURATION, easing: (t: number, b: number, c: number, d: number) => {
      // Ease-out quad
      const t2 = t / d;
      return -c * t2 * (t2 - 2) + b;
    }});
  }, [image]);

  const handleClick = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      if (e.evt.button !== 0 || panActive) return;
      onSelect(node.id, e.evt.shiftKey || e.evt.metaKey || e.evt.ctrlKey);
    },
    [node.id, onSelect, panActive]
  );

  const handleContextMenu = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      onContextMenu(node.id, e);
    },
    [node.id, onContextMenu]
  );

  const handleDragStart = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      dragStartPos.current = { x: e.evt.clientX, y: e.evt.clientY };
      onDragStart(node.id);
    },
    [node.id, onDragStart]
  );

  const handleDragMove = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      if (!dragStartPos.current) return;
      // Compute delta from raw mouse coords / stage scale — bypasses
      // Konva's setAbsolutePosition matrix inversion entirely.
      const scale = e.target.getStage()!.scaleX();
      const dx = (e.evt.clientX - dragStartPos.current.x) / scale;
      const dy = (e.evt.clientY - dragStartPos.current.y) / scale;
      // Reset Konva's native drag position so processDragFrame owns ALL positioning
      e.target.position({ x: node.x, y: node.y });
      onDragMove(node.id, dx, dy);
    },
    [node.id, node.x, node.y, onDragMove]
  );

  const handleDragEnd = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      if (!dragStartPos.current) { onDragEnd(node.id, 0, 0); return; }
      const scale = e.target.getStage()!.scaleX();
      const dx = (e.evt.clientX - dragStartPos.current.x) / scale;
      const dy = (e.evt.clientY - dragStartPos.current.y) / scale;
      dragStartPos.current = null;
      onDragEnd(node.id, dx, dy);
    },
    [node.id, onDragEnd]
  );

  const draggable = editMode === "select" && !node.locked && !panActive;

  // Error state: X icon dimensions relative to node size
  const errIconSize = Math.min(node.width, node.height) * 0.15;
  const errCx = node.width / 2;
  const errCy = node.height / 2 - 8;

  return (
    <Group
      ref={groupRef}
      x={node.x}
      y={node.y}
      width={node.width}
      height={node.height}
      draggable={draggable}
      onClick={handleClick}
      onTap={handleClick}
      onDblClick={() => onDblClick?.(node.id)}
      onDblTap={() => onDblClick?.(node.id)}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragEnd={handleDragEnd}
      onContextMenu={handleContextMenu}
    >
      {/* ── Loaded image (fades in) ─────────────────────────────── */}
      {image && (
        <Image
          ref={imageRef}
          image={image}
          width={node.width}
          height={node.height}
          crop={node.crop}
        />
      )}

      {/* ── Loading placeholder: shimmer ────────────────────────── */}
      {loadState === "loading" && !image && (
        <KonvaShimmerRect
          width={node.width}
          height={node.height}
          baseColor={isDark ? "#27272a" : "#d4d4d8"}
          highlightColor={isDark ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.4)"}
          opacity={0.75}
        />
      )}

      {/* ── Error state ─────────────────────────────────────────── */}
      {loadState === "error" && !image && (
        <>
          <Rect
            width={node.width}
            height={node.height}
            fill={isDark ? "#27272a" : "#fafafa"}
            cornerRadius={4}
          />
          {/* X icon */}
          <Line
            points={[
              errCx - errIconSize / 2, errCy - errIconSize / 2,
              errCx + errIconSize / 2, errCy + errIconSize / 2,
            ]}
            stroke="#ef4444"
            strokeWidth={2.5}
            lineCap="round"
            listening={false}
          />
          <Line
            points={[
              errCx + errIconSize / 2, errCy - errIconSize / 2,
              errCx - errIconSize / 2, errCy + errIconSize / 2,
            ]}
            stroke="#ef4444"
            strokeWidth={2.5}
            lineCap="round"
            listening={false}
          />
          <Text
            text={node.loadingLabel || "Failed to load"}
            x={0}
            y={errCy + errIconSize / 2 + 6}
            width={node.width}
            align="center"
            fontSize={Math.min(12, node.width * 0.04)}
            fill={isDark ? "#fca5a5" : "#991b1b"}
            height={Math.max(1, node.height - errCy - errIconSize / 2 - 8)}
            ellipsis
            listening={false}
          />
        </>
      )}

      {/* Caption (model name, variable values, tool) */}
      {node.caption && (
        <Text
          text={node.caption}
          x={0}
          y={node.height + 6}
          width={node.width}
          fontSize={12}
          fill={isDark ? "#a1a1aa" : "#71717a"}
          wrap="none"
          ellipsis
          listening={false}
        />
      )}

      {/* Selection border */}
      {isSelected && (
        <Rect
          width={node.width}
          height={node.height}
          stroke="#3b82f6"
          strokeWidth={2}
          listening={false}
        />
      )}
      {/* Lock icon */}
      {node.locked && <KonvaLockIcon x={4} y={4} size={14} />}
    </Group>
  );
});
