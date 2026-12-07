import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Circle, Group, Image, Line, Rect, RegularPolygon, Text } from "react-konva";
import type Konva from "konva";
import type { ApiBaseUrl } from "../client";
import { formatDuration } from "../utils/media";
import { KonvaLockIcon } from "./KonvaLockIcon";
import { KonvaShimmerRect } from "./KonvaShimmerRect";
import { resolvedAssetUrl } from "./ImageNode";
import { audioBars } from "./mediaLayout";
import type { CanvasEditMode, CanvasNode } from "./types";

/**
 * Video and audio nodes.
 *
 * The canvas draws a still: a poster frame for video, a waveform card for
 * audio. Playback happens in an HTML overlay (see MediaPlayerOverlay) so the
 * user gets native controls and sound, while the Konva node keeps selection,
 * dragging, z-order and export working like any other node.
 */

type Poster = {
  /** Same-origin still frame, or null when one could not be captured. */
  image: HTMLImageElement | null;
  width: number;
  height: number;
  duration: number | null;
};

const POSTER_MAX_EDGE = 640;
const POSTER_TIMEOUT_MS = 8000;
const posterCache = new Map<string, Promise<Poster>>();

function waitForEvent(target: EventTarget, okEvent: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${okEvent}`));
    }, timeoutMs);
    const onOk = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("Media failed to load"));
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      target.removeEventListener(okEvent, onOk);
      target.removeEventListener("error", onError);
    };
    target.addEventListener(okEvent, onOk, { once: true });
    target.addEventListener("error", onError, { once: true });
  });
}

async function capturePoster(url: string, anonymous: boolean): Promise<Poster> {
  const video = document.createElement("video");
  if (anonymous) video.crossOrigin = "anonymous";
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  try {
    await waitForEvent(video, "loadeddata", POSTER_TIMEOUT_MS);
    const duration = Number.isFinite(video.duration) ? video.duration : null;
    const width = video.videoWidth || 16;
    const height = video.videoHeight || 9;
    // A frame slightly into the clip avoids the black first frame many encoders emit.
    const target = duration ? Math.min(0.15, duration / 2) : 0;
    if (target > 0) {
      video.currentTime = target;
      await waitForEvent(video, "seeked", POSTER_TIMEOUT_MS).catch(() => {});
    }

    let image: HTMLImageElement | null = null;
    if (anonymous) {
      const scale = Math.min(1, POSTER_MAX_EDGE / Math.max(width, height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext("2d");
      try {
        context?.drawImage(video, 0, 0, canvas.width, canvas.height);
        // toDataURL throws if the frame tainted the canvas. Going through a
        // data URL guarantees the Konva stage itself can never be tainted,
        // which would break PNG export for the whole board.
        const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
        const still = new window.Image();
        still.src = dataUrl;
        await waitForEvent(still, "load", POSTER_TIMEOUT_MS);
        image = still;
      } catch {
        image = null;
      }
    }
    return { image, width, height, duration };
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}

function loadPoster(url: string): Promise<Poster> {
  const cached = posterCache.get(url);
  if (cached) return cached;
  const pending = capturePoster(url, true)
    // Without CORS approval we cannot read pixels, but we can still learn the
    // clip's dimensions and duration.
    .catch(() => capturePoster(url, false))
    .catch((): Poster => ({ image: null, width: 16, height: 9, duration: null }));
  posterCache.set(url, pending);
  if (posterCache.size > 120) {
    const oldest = posterCache.keys().next().value;
    if (oldest !== undefined) posterCache.delete(oldest);
  }
  return pending;
}

type Props = {
  node: CanvasNode;
  isSelected: boolean;
  editMode: CanvasEditMode;
  panActive?: boolean;
  apiBaseUrl: ApiBaseUrl;
  /** True while the HTML player overlay is showing for this node. */
  isPlaying?: boolean;
  onSelect: (nodeId: string, additive: boolean) => void;
  onDragStart: (nodeId: string) => void;
  onDragMove: (nodeId: string, dx: number, dy: number) => void;
  onDragEnd: (nodeId: string, dx: number, dy: number) => void;
  onContextMenu: (nodeId: string, e: Konva.KonvaEventObject<MouseEvent>) => void;
  onGroupRef?: (id: string, ref: Konva.Group | null) => void;
  onDblClick?: (nodeId: string) => void;
  /** Reports the clip's real dimensions once known, so the node can adopt its aspect ratio. */
  onNaturalSize?: (nodeId: string, width: number, height: number) => void;
};

export const MediaNode = memo(function MediaNode({
  node, isSelected, editMode, panActive, apiBaseUrl, isPlaying,
  onSelect, onDragStart, onDragMove, onDragEnd,
  onContextMenu, onGroupRef, onDblClick, onNaturalSize,
}: Props) {
  const groupRef = useRef<Konva.Group>(null);
  const dragStartPos = useRef<{ x: number; y: number } | null>(null);
  const isVideo = node.type === "video";
  const isDark = document.documentElement.classList.contains("dark");
  const url = resolvedAssetUrl(apiBaseUrl, node);
  const [poster, setPoster] = useState<Poster | null>(null);

  useEffect(() => {
    onGroupRef?.(node.id, groupRef.current);
    return () => onGroupRef?.(node.id, null);
  }, [node.id, onGroupRef]);

  useEffect(() => {
    if (!isVideo || !url) {
      setPoster(null);
      return;
    }
    let active = true;
    setPoster(null);
    void loadPoster(url).then((result) => {
      if (!active) return;
      setPoster(result);
      if (result.width > 16 && result.height > 9) onNaturalSize?.(node.id, result.width, result.height);
    });
    return () => {
      active = false;
    };
  }, [isVideo, url, node.id, onNaturalSize]);

  const handleClick = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      if (e.evt.button !== 0 || panActive) return;
      onSelect(node.id, e.evt.shiftKey || e.evt.metaKey || e.evt.ctrlKey);
    },
    [node.id, onSelect, panActive],
  );
  const handleContextMenu = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => onContextMenu(node.id, e),
    [node.id, onContextMenu],
  );
  const handleDragStart = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      dragStartPos.current = { x: e.evt.clientX, y: e.evt.clientY };
      onDragStart(node.id);
    },
    [node.id, onDragStart],
  );
  const handleDragMove = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      if (!dragStartPos.current) return;
      const scale = e.target.getStage()!.scaleX();
      const dx = (e.evt.clientX - dragStartPos.current.x) / scale;
      const dy = (e.evt.clientY - dragStartPos.current.y) / scale;
      e.target.position({ x: node.x, y: node.y });
      onDragMove(node.id, dx, dy);
    },
    [node.id, node.x, node.y, onDragMove],
  );
  const handleDragEnd = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      if (!dragStartPos.current) {
        onDragEnd(node.id, 0, 0);
        return;
      }
      const scale = e.target.getStage()!.scaleX();
      const dx = (e.evt.clientX - dragStartPos.current.x) / scale;
      const dy = (e.evt.clientY - dragStartPos.current.y) / scale;
      dragStartPos.current = null;
      onDragEnd(node.id, dx, dy);
    },
    [node.id, onDragEnd],
  );

  const draggable = editMode === "select" && !node.locked && !panActive;
  const { width, height } = node;
  const badge = Math.max(18, Math.min(width, height) * 0.16);
  const cardFill = isDark ? "#18181b" : "#f4f4f5";
  const cardStroke = isDark ? "#3f3f46" : "#d4d4d8";
  const inkStrong = isDark ? "#e4e4e7" : "#27272a";
  const inkSoft = isDark ? "#a1a1aa" : "#71717a";
  const bars = useMemo(() => (isVideo ? [] : audioBars(node.id, Math.max(12, Math.floor((width - 76) / 6)))), [isVideo, node.id, width]);
  const durationLabel = formatDuration(poster?.duration);
  const title = node.title?.trim() || node.prompt?.trim() || (isVideo ? "Video" : "Audio");

  return (
    <Group
      ref={groupRef}
      x={node.x}
      y={node.y}
      width={width}
      height={height}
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
      {isVideo ? (
        <>
          {poster?.image ? (
            <Image image={poster.image} width={width} height={height} />
          ) : poster ? (
            <Rect width={width} height={height} fill="#09090b" cornerRadius={4} />
          ) : (
            <KonvaShimmerRect
              width={width}
              height={height}
              baseColor={isDark ? "#27272a" : "#d4d4d8"}
              highlightColor={isDark ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.4)"}
              opacity={0.75}
            />
          )}
          {/* Play badge — hidden while the HTML player is covering the node */}
          {!isPlaying && (
            <>
              <Circle x={width / 2} y={height / 2} radius={badge} fill="rgba(0,0,0,0.55)" listening={false} />
              <RegularPolygon
                x={width / 2 + badge * 0.08}
                y={height / 2}
                sides={3}
                radius={badge * 0.5}
                rotation={90}
                fill="#ffffff"
                listening={false}
              />
            </>
          )}
          {durationLabel && !isPlaying && (
            <>
              <Rect
                x={width - 46}
                y={height - 24}
                width={40}
                height={18}
                cornerRadius={4}
                fill="rgba(0,0,0,0.6)"
                listening={false}
              />
              <Text
                text={durationLabel}
                x={width - 46}
                y={height - 20}
                width={40}
                align="center"
                fontSize={11}
                fill="#ffffff"
                listening={false}
              />
            </>
          )}
        </>
      ) : (
        <>
          <Rect
            width={width}
            height={height}
            cornerRadius={8}
            fill={cardFill}
            stroke={cardStroke}
            strokeWidth={1}
            shadowColor="#000"
            shadowBlur={8}
            shadowOpacity={0.12}
            shadowOffsetY={2}
          />
          <Circle x={32} y={height / 2} radius={18} fill={inkStrong} listening={false} />
          <RegularPolygon
            x={33.5}
            y={height / 2}
            sides={3}
            radius={8}
            rotation={90}
            fill={cardFill}
            listening={false}
          />
          <Text
            text={title}
            x={62}
            y={10}
            width={Math.max(10, width - 72)}
            height={16}
            fontSize={12}
            fill={inkStrong}
            wrap="none"
            ellipsis
            listening={false}
          />
          {bars.map((bar, index) => {
            const available = Math.max(8, height - 44);
            const barHeight = Math.max(2, bar * available);
            const x = 64 + index * 6;
            const centerY = 30 + available / 2;
            return (
              <Line
                key={index}
                points={[x, centerY - barHeight / 2, x, centerY + barHeight / 2]}
                stroke={inkSoft}
                strokeWidth={3}
                lineCap="round"
                listening={false}
              />
            );
          })}
        </>
      )}

      {node.caption && (
        <Text
          text={node.caption}
          x={0}
          y={height + 6}
          width={width}
          fontSize={12}
          fill={inkSoft}
          wrap="none"
          ellipsis
          listening={false}
        />
      )}

      {isSelected && (
        <Rect width={width} height={height} stroke="#3b82f6" strokeWidth={2} cornerRadius={isVideo ? 0 : 8} listening={false} />
      )}
      {node.locked && <KonvaLockIcon x={4} y={4} size={14} />}
    </Group>
  );
});
