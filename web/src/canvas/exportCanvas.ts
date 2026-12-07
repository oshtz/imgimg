import type Konva from "konva";
import type { CanvasNode } from "./types";

/**
 * Export a set of canvas nodes as a PNG image.
 * Temporarily hides non-essential layers (grid, transformer, guides), captures the
 * bounding box of the target nodes, then restores everything.
 */
export async function exportCanvasAsImage(
  stage: Konva.Stage,
  targetNodes: CanvasNode[],
  pixelRatio = 2,
): Promise<void> {
  const dataUrl = captureBoard(stage, targetNodes, pixelRatio);
  if (!dataUrl) return;
  const link = document.createElement("a");
  link.download = `canvas-export-${Date.now()}.png`;
  link.href = dataUrl;
  link.click();
}

/**
 * Render a set of canvas nodes to a PNG data URL (null when there is nothing
 * to capture). Grid, guides and selection handles are left out.
 */
export function captureBoard(
  stage: Konva.Stage,
  targetNodes: CanvasNode[],
  pixelRatio = 2,
): string | null {
  if (targetNodes.length === 0) return null;

  // Compute world bounding box of target nodes
  const minX = Math.min(...targetNodes.map((n) => n.x));
  const minY = Math.min(...targetNodes.map((n) => n.y));
  const maxX = Math.max(...targetNodes.map((n) => n.x + n.width));
  const maxY = Math.max(...targetNodes.map((n) => n.y + n.height));
  const padding = 20;

  // Konva captures in screen space, so convert the board rectangle through
  // the stage's pan and zoom, and raise the pixel ratio to compensate for a
  // zoomed-out view (capped so a huge board cannot exhaust memory).
  const view = stageView(stage);
  const rect = worldToScreenRect(
    { x: minX - padding, y: minY - padding, width: maxX - minX + padding * 2, height: maxY - minY + padding * 2 },
    view,
  );
  const { x, y, width, height } = rect;
  pixelRatio = capturePixelRatio(pixelRatio, view.scale, Math.max(width, height));

  // Hide layers we don't want in the export (grid dots, guides, marquee, transformer)
  const layers = stage.getLayers();
  const hiddenLayers: Konva.Layer[] = [];
  // The nodes layer is typically the one with the Transformer; we'll hide the transformer node
  const transformers: Konva.Node[] = [];

  for (const layer of layers) {
    // Grid dots layer and snap guides layer are non-listening
    if (!layer.listening()) {
      layer.visible(false);
      hiddenLayers.push(layer);
    } else {
      // Hide transformers within listening layers
      const trNodes = layer.find("Transformer");
      for (const tr of trNodes) {
        if (tr.visible()) {
          tr.visible(false);
          transformers.push(tr);
        }
      }
    }
  }

  stage.batchDraw();

  try {
    // Use the nodes layer (listening layer) for export
    const nodesLayer = layers.find((l) => l.listening());
    if (!nodesLayer) return null;

    return nodesLayer.toDataURL({
      x,
      y,
      width,
      height,
      pixelRatio,
    });
  } finally {
    // Restore hidden layers and transformers
    for (const layer of hiddenLayers) {
      layer.visible(true);
    }
    for (const tr of transformers) {
      tr.visible(true);
    }
    stage.batchDraw();
  }
}

export type StageView = { x: number; y: number; scale: number };

/** The stage's pan and zoom; identity when it has none. */
export function stageView(stage: Pick<Konva.Stage, "x" | "y" | "scaleX"> | Record<string, unknown>): StageView {
  const read = (name: "x" | "y" | "scaleX", fallback: number) => {
    const getter = (stage as Record<string, unknown>)[name];
    const value = typeof getter === "function" ? (getter as () => unknown).call(stage) : undefined;
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  };
  const scale = read("scaleX", 1);
  return { x: read("x", 0), y: read("y", 0), scale: scale > 0 ? scale : 1 };
}

/** Where a rectangle in board coordinates sits on screen. */
export function worldToScreenRect(
  rect: { x: number; y: number; width: number; height: number },
  view: StageView,
): { x: number; y: number; width: number; height: number } {
  return {
    x: rect.x * view.scale + view.x,
    y: rect.y * view.scale + view.y,
    width: rect.width * view.scale,
    height: rect.height * view.scale,
  };
}

/** Longest edge, in pixels, of a captured image. */
export const MAX_CAPTURE_EDGE = 8192;

/**
 * Pixel ratio that gives `wanted` pixels per board unit whatever the zoom,
 * without the output exceeding `MAX_CAPTURE_EDGE` on its longest edge.
 */
export function capturePixelRatio(wanted: number, viewScale: number, longestScreenEdge: number): number {
  const ratio = wanted / (viewScale > 0 ? viewScale : 1);
  if (!(longestScreenEdge > 0)) return ratio;
  return Math.min(ratio, MAX_CAPTURE_EDGE / longestScreenEdge);
}
