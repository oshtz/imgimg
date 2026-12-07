import type { CanvasNode } from "../types";
import type { Bounds } from "./exportTargets";

/** How much to shrink the board so its longest edge fits `maxEdge` pixels. Never enlarges past `maxScale`. */
export function overviewScale(bounds: Pick<Bounds, "width" | "height">, maxEdge: number, maxScale = 2): number {
  const longest = Math.max(bounds.width, bounds.height);
  if (!(longest > 0) || !(maxEdge > 0)) return 1;
  return Math.min(maxScale, maxEdge / longest);
}

/** Break text into lines no wider than `maxWidth`, measuring with `measure`. */
export function wrapLines(text: string, maxWidth: number, measure: (text: string) => number, maxLines = Number.POSITIVE_INFINITY): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    if (paragraph.trim() === "") {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = current ? `${current} ${word}` : word;
      if (current && measure(candidate) > maxWidth) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    lines.push(current);
  }
  // No trailing blank lines.
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (lines.length > maxLines) {
    const kept = lines.slice(0, Math.max(1, maxLines));
    kept[kept.length - 1] = `${kept[kept.length - 1]}…`;
    return kept;
  }
  return lines;
}

/** Back to front: frames first, then everything else by z-index. Hidden and unfinished nodes are left out. */
export function paintOrder(nodes: CanvasNode[]): CanvasNode[] {
  return nodes
    .filter((node) => !node.hidden && !node.loadingStatus)
    .sort((a, b) => {
      const frameA = a.type === "frame" ? 0 : 1;
      const frameB = b.type === "frame" ? 0 : 1;
      return frameA - frameB || a.zIndex - b.zIndex;
    });
}

export type BoardRenderInput = {
  nodes: CanvasNode[];
  bounds: Bounds;
  scale: number;
  /** Decoded pictures by node id: the image itself, or a frame of a video. */
  pictures: ReadonlyMap<string, { source: CanvasImageSource; width: number; height: number }>;
  /** Sticky note background colours by colour name. */
  stickyColors: Record<string, { bg: string } | undefined>;
  background?: string;
};

const NOTE_PADDING = 16;
const NOTE_FONT = 14;
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", sans-serif';

function tracePath(context: CanvasRenderingContext2D, node: CanvasNode): void {
  const { width: w, height: h } = node;
  context.beginPath();
  switch (node.shapeKind ?? "rect") {
    case "circle":
      context.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      break;
    case "diamond":
      context.moveTo(w / 2, 0);
      context.lineTo(w, h / 2);
      context.lineTo(w / 2, h);
      context.lineTo(0, h / 2);
      context.closePath();
      break;
    case "triangle":
      context.moveTo(w / 2, 0);
      context.lineTo(w, h);
      context.lineTo(0, h);
      context.closePath();
      break;
    default:
      context.rect(0, 0, w, h);
  }
}

function drawPlaceholder(context: CanvasRenderingContext2D, node: CanvasNode, label: string): void {
  context.fillStyle = "#27272a";
  context.fillRect(0, 0, node.width, node.height);
  context.fillStyle = "#e4e4e7";
  context.font = `500 13px ${FONT_FAMILY}`;
  context.textBaseline = "middle";
  context.textAlign = "center";
  const text = wrapLines(label, node.width - 24, (value) => context.measureText(value).width, 2);
  text.forEach((line, index) => {
    context.fillText(line, node.width / 2, node.height / 2 + (index - (text.length - 1) / 2) * 18);
  });
  context.textAlign = "left";
}

/**
 * Paint a board onto a 2D canvas from its node data. Unlike a screenshot of
 * the on-screen canvas this does not depend on where the user has panned or
 * zoomed, and includes nodes that are currently off screen.
 */
export function renderBoard(context: CanvasRenderingContext2D, input: BoardRenderInput): void {
  const { bounds, scale } = input;
  context.save();
  context.fillStyle = input.background ?? "#ffffff";
  context.fillRect(0, 0, bounds.width * scale, bounds.height * scale);
  context.scale(scale, scale);
  context.translate(-bounds.x, -bounds.y);

  for (const node of paintOrder(input.nodes)) {
    context.save();
    context.translate(node.x, node.y);
    const type = node.type ?? "image";

    if (type === "frame") {
      context.fillStyle = "rgba(244, 244, 245, 0.6)";
      context.fillRect(0, 0, node.width, node.height);
      context.strokeStyle = "#d4d4d8";
      context.lineWidth = 1.5;
      context.strokeRect(0, 0, node.width, node.height);
      if (node.title) {
        context.fillStyle = "#52525b";
        context.font = `600 13px ${FONT_FAMILY}`;
        context.textBaseline = "top";
        context.fillText(node.title, 10, 10, Math.max(0, node.width - 20));
      }
    } else if (type === "text") {
      context.fillStyle = input.stickyColors[node.stickyColor ?? "yellow"]?.bg ?? "#fef08a";
      context.fillRect(0, 0, node.width, node.height);
      context.fillStyle = "#18181b";
      context.font = `${NOTE_FONT}px ${FONT_FAMILY}`;
      context.textBaseline = "top";
      const lineHeight = NOTE_FONT * 1.35;
      const maxLines = Math.max(1, Math.floor((node.height - NOTE_PADDING * 2) / lineHeight));
      const lines = wrapLines(node.text ?? "", node.width - NOTE_PADDING * 2, (value) => context.measureText(value).width, maxLines);
      lines.forEach((line, index) => context.fillText(line, NOTE_PADDING, NOTE_PADDING + index * lineHeight));
    } else if (type === "shape") {
      tracePath(context, node);
      context.fillStyle = node.fillColor ?? "#e4e4e7";
      context.fill();
      context.strokeStyle = node.strokeColor ?? "#71717a";
      context.lineWidth = 2;
      context.stroke();
    } else if (type === "drawing") {
      if (node.pathData && typeof Path2D !== "undefined") {
        context.strokeStyle = node.strokeColor ?? "#1e293b";
        context.lineWidth = node.strokeWidth ?? 3;
        context.lineCap = "round";
        context.lineJoin = "round";
        context.stroke(new Path2D(node.pathData));
      }
    } else {
      const picture = input.pictures.get(node.id);
      if (picture) {
        const crop = type === "image" && node.crop ? node.crop : { x: 0, y: 0, width: picture.width, height: picture.height };
        context.drawImage(picture.source, crop.x, crop.y, crop.width, crop.height, 0, 0, node.width, node.height);
      } else {
        drawPlaceholder(context, node, type === "audio" ? node.title || node.prompt || "Audio" : type === "video" ? "Video" : type === "mesh" ? node.title || "3D model" : "Image");
      }
      if (node.caption) {
        context.fillStyle = "#52525b";
        context.font = `12px ${FONT_FAMILY}`;
        context.textBaseline = "top";
        context.fillText(node.caption, 0, node.height + 6, node.width);
      }
    }
    context.restore();
  }
  context.restore();
}
