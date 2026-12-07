import type { Asset, Generation } from "../types";
import { mediaKindForAsset, type MediaKind } from "../utils/media";
import { placementSize } from "./mediaLayout";
import { isMeshAsset, meshTitle } from "./mesh/meshFormats";
import { DEFAULT_MESH_FRAME } from "./mesh/meshView";
import type { CanvasNode } from "./types";
import { NON_PLACEABLE_TYPES } from "./workspace/types";

/** Drag payload type for items dragged from the library drawer onto the canvas. */
export const LIBRARY_DRAG_MIME = "application/x-imgimg-library-item";

export type LibraryDragPayload = { generationId: string; assetId: string };

export function encodeLibraryDrag(payload: LibraryDragPayload): string {
  return JSON.stringify(payload);
}

export function parseLibraryDrag(raw: string | null | undefined): LibraryDragPayload | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<LibraryDragPayload> | null;
    if (value && typeof value.generationId === "string" && typeof value.assetId === "string" && value.generationId && value.assetId) {
      return { generationId: value.generationId, assetId: value.assetId };
    }
  } catch {
    // Not ours.
  }
  return null;
}

/** The asset of a generation that should represent it on the canvas. */
export function primaryAsset(generation: Pick<Generation, "assets">): Asset | null {
  return generation.assets.find((asset) => asset.isActive !== false && !NON_PLACEABLE_TYPES.has(asset.type)) ?? null;
}

export type NodeForAssetInput = {
  id: string;
  generation: Pick<Generation, "id" | "prompt" | "width" | "height" | "workflowUsed">;
  asset: Asset;
  /** Fetchable URL for the asset. */
  url: string;
  /** Canvas point the node should be centred on. */
  center: { x: number; y: number };
  /** Measured pixel size, when known; falls back to the generation's. */
  natural?: { width: number; height: number } | null;
  placedBy?: CanvasNode["placedBy"];
};

/** Build the canvas node for a stored asset: right type, right shape, centred on a point. */
export function nodeForAsset(input: NodeForAssetInput): CanvasNode {
  if (isMeshAsset(input.asset)) {
    // A 3D model: a square frame, seen through the board's isometric camera.
    const { width, height } = DEFAULT_MESH_FRAME;
    return {
      id: input.id,
      type: "mesh",
      src: input.url,
      x: Math.round(input.center.x - width / 2),
      y: Math.round(input.center.y - height / 2),
      width,
      height,
      naturalWidth: width,
      naturalHeight: height,
      zIndex: 0,
      generationId: input.generation.id,
      asset: input.asset,
      title: meshTitle(input.generation.prompt),
      placedBy: input.placedBy,
    };
  }
  const kind: MediaKind = mediaKindForAsset(input.asset);
  const naturalWidth = input.natural?.width ?? input.generation.width ?? 0;
  const naturalHeight = input.natural?.height ?? input.generation.height ?? 0;
  const size = placementSize(kind, naturalWidth, naturalHeight);
  // Imported files carry their file name as the "prompt"; that is not a prompt.
  const isImport = input.generation.workflowUsed === "import";
  return {
    id: input.id,
    type: kind === "image" ? undefined : kind,
    src: input.url,
    x: Math.round(input.center.x - size.width / 2),
    y: Math.round(input.center.y - size.height / 2),
    width: size.width,
    height: size.height,
    naturalWidth: naturalWidth > 0 ? naturalWidth : size.width,
    naturalHeight: naturalHeight > 0 ? naturalHeight : size.height,
    zIndex: 0,
    generationId: input.generation.id,
    asset: input.asset,
    prompt: isImport ? undefined : input.generation.prompt || undefined,
    title: kind === "audio" && isImport ? input.generation.prompt || undefined : undefined,
    placedBy: input.placedBy,
  };
}

/** Convert a screen point inside the canvas container to canvas coordinates. */
export function screenToCanvas(
  point: { x: number; y: number },
  viewport: { x: number; y: number; scale: number },
): { x: number; y: number } {
  return { x: (point.x - viewport.x) / viewport.scale, y: (point.y - viewport.y) / viewport.scale };
}

/** Offset successive drops so several files do not stack exactly. */
export function staggered(center: { x: number; y: number }, index: number, step = 30): { x: number; y: number } {
  return { x: center.x + index * step, y: center.y + index * step };
}

// ─── Drag registry ───────────────────────────────────────────────────────────
// A drag can only carry strings, so the drawer parks the full item here on
// dragstart and the canvas picks it up on drop.

export type LibraryItem = { generation: Generation; asset: Asset };

let draggedItem: LibraryItem | null = null;

export function setDraggedLibraryItem(item: LibraryItem | null): void {
  draggedItem = item;
}

/** The parked item, if it is the one the payload names. Clears the registry. */
export function takeDraggedLibraryItem(payload: LibraryDragPayload): LibraryItem | null {
  const item = draggedItem;
  draggedItem = null;
  if (!item || item.generation.id !== payload.generationId || item.asset.id !== payload.assetId) return null;
  return item;
}
