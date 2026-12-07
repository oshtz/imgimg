import type { CanvasNode } from "../types";

export type Bounds = { x: number; y: number; width: number; height: number };

/**
 * The nodes an export covers: the selection plus everything inside any
 * selected frame, or the whole board when nothing is selected. Hidden nodes
 * and unfinished placeholders are left out.
 */
export function resolveExportNodes(nodes: CanvasNode[], selectedIds: ReadonlySet<string> | string[]): CanvasNode[] {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds as string[]);
  const usable = nodes.filter((node) => !node.hidden && !node.loadingStatus);
  if (selected.size === 0) return usable;
  const frames = new Set(usable.filter((node) => node.type === "frame" && selected.has(node.id)).map((node) => node.id));
  return usable.filter((node) => selected.has(node.id) || (node.parentFrameId !== undefined && frames.has(node.parentFrameId)));
}

export function boundsOf(nodes: Pick<CanvasNode, "x" | "y" | "width" | "height">[], padding = 0): Bounds {
  if (nodes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const minX = Math.min(...nodes.map((node) => node.x));
  const minY = Math.min(...nodes.map((node) => node.y));
  const maxX = Math.max(...nodes.map((node) => node.x + node.width));
  const maxY = Math.max(...nodes.map((node) => node.y + node.height));
  return { x: minX - padding, y: minY - padding, width: maxX - minX + padding * 2, height: maxY - minY + padding * 2 };
}

/** A title for the export: the frame's when exactly one frame is exported, else the fallback. */
export function exportTitle(nodes: CanvasNode[], fallback: string): string {
  const frames = nodes.filter((node) => node.type === "frame");
  const title = frames.length === 1 ? frames[0]!.title?.trim() : "";
  return title || fallback.trim() || "Board";
}

/** A file-system-safe base name. */
export function exportFileName(title: string, extension: string): string {
  const base = title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .slice(0, 60);
  return `${base || "board"}.${extension}`;
}

/** Media nodes in reading order: top to bottom, then left to right. */
export function readingOrder<T extends Pick<CanvasNode, "x" | "y" | "height">>(nodes: T[]): T[] {
  return [...nodes].sort((a, b) => {
    // Nodes whose vertical spans mostly overlap count as one row.
    const rowTolerance = Math.min(a.height, b.height) / 2;
    if (Math.abs(a.y - b.y) > rowTolerance) return a.y - b.y;
    return a.x - b.x;
  });
}
