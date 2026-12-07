import { useEffect } from "react";
import type { ApiBaseUrl } from "../client";
import { resolvedAssetUrl } from "./ImageNode";
import { playerOverlayRect } from "./mediaLayout";
import type { CanvasNode, CanvasViewport } from "./types";

type Props = {
  node: CanvasNode;
  viewport: CanvasViewport;
  apiBaseUrl: ApiBaseUrl;
  onClose: () => void;
};

/**
 * Native HTML player positioned over a video/audio canvas node. Rendering the
 * real element (rather than painting frames into Konva) gives sound, scrubbing
 * and accessible controls for free.
 */
export function MediaPlayerOverlay({ node, viewport, apiBaseUrl, onClose }: Props) {
  const kind = node.type === "audio" ? "audio" : "video";
  const src = resolvedAssetUrl(apiBaseUrl, node);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  if (!src) return null;
  const rect = playerOverlayRect(node, viewport, kind);
  const label = node.prompt?.trim() || (kind === "video" ? "Video" : "Audio");

  return (
    <div
      className="pointer-events-auto absolute z-30"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
    >
      {kind === "video" ? (
        <video
          key={src}
          src={src}
          className="h-full w-full bg-black object-contain"
          controls
          autoPlay
          playsInline
          aria-label={label}
          onEnded={onClose}
        />
      ) : (
        <audio key={src} src={src} className="h-full w-full" controls autoPlay aria-label={label} onEnded={onClose} />
      )}
    </div>
  );
}
