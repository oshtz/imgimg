import { lookOf, stillKey, stillSize, type MeshLook } from "./meshView";

/**
 * Pictures of 3D models for the board. The board draws each model as a still
 * image in its own frame, so a model selects, drags, stacks, groups, locks and
 * exports like any other item; the still is redrawn when its look changes.
 *
 * The 3D engine is loaded on first use, so boards without 3D never pay for it.
 */

type Engine = typeof import("./meshEngine");
let engine: Promise<Engine> | null = null;

export function loadMeshEngine(): Promise<Engine> {
  engine ??= import("./meshEngine");
  // A failed download must not stick: the next attempt should try again.
  engine.catch(() => {
    engine = null;
  });
  return engine;
}

type Frame = { width: number; height: number };
type Still = { key: string; canvas: HTMLCanvasElement };

const MAX_STILLS = 80;
const stills = new Map<string, Still>();

/** The still already drawn for an item, if it is still current. */
export function cachedStill(nodeId: string, url: string, look: MeshLook, frame: Frame): HTMLCanvasElement | null {
  const still = stills.get(nodeId);
  return still && still.key === stillKey(url, look, stillSize(frame.width, frame.height)) ? still.canvas : null;
}

/** The picture of a model item as the board shows it: transparent, in the item's shape. */
export async function meshStill(nodeId: string, url: string, look: MeshLook, frame: Frame): Promise<HTMLCanvasElement> {
  const size = stillSize(frame.width, frame.height);
  const key = stillKey(url, look, size);
  const cached = stills.get(nodeId);
  if (cached?.key === key) return cached.canvas;
  const canvas = document.createElement("canvas");
  await (await loadMeshEngine()).drawMesh(canvas, url, look, size);
  stills.delete(nodeId);
  stills.set(nodeId, { key, canvas });
  while (stills.size > MAX_STILLS) stills.delete(stills.keys().next().value as string);
  return canvas;
}

/** The backdrop of a rendered view: a neutral studio grey. */
export const RENDER_BACKDROP = "#e7e7ea";

/**
 * A finished picture of the model from its current view, with a backdrop, as
 * a PNG. This is the image handed to an image or video model as a reference.
 */
export async function renderMeshView(url: string, look: MeshLook, frame: Frame, maxEdge = 1536): Promise<{ dataUrl: string; width: number; height: number }> {
  const size = stillSize(frame.width, frame.height, maxEdge);
  const canvas = document.createElement("canvas");
  await (await loadMeshEngine()).drawMesh(canvas, url, look, size, RENDER_BACKDROP);
  return { dataUrl: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height };
}

/** The still for a board item, for export. */
export function meshStillForNode(node: { id: string; src?: string; width: number; height: number; meshView?: unknown; meshLight?: unknown; meshOrientation?: unknown }, url: string): Promise<HTMLCanvasElement> {
  return meshStill(node.id, url, lookOf(node), { width: node.width, height: node.height });
}

export function forgetStill(nodeId: string): void {
  stills.delete(nodeId);
}
