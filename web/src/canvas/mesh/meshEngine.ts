import { meshFormatOf } from "./meshFormats";
import { MeshLoadError, disposeModel, parseMesh, prepareModel, type MeshModel } from "./meshModel";
import { MeshStage } from "./meshStage";
import type { MeshLook } from "./meshView";

/**
 * Loads 3D files and draws them. This module pulls in the 3D library, so the
 * rest of the app reaches it only through a dynamic import (see meshStills).
 */

/** Models kept in memory at once; the least recently used is freed first. */
const MAX_MODELS = 6;
const models = new Map<string, Promise<MeshModel>>();
let stage: MeshStage | null = null;

function currentStage(): MeshStage {
  if (stage?.lost) {
    stage.dispose();
    stage = null;
  }
  if (!stage) {
    try {
      stage = new MeshStage();
    } catch {
      throw new MeshLoadError("3D is not available: this computer's graphics could not be started.");
    }
  }
  return stage;
}

async function fetchModel(url: string): Promise<MeshModel> {
  const format = meshFormatOf(url);
  if (!format) throw new MeshLoadError("This is not a 3D file the board can show.");
  let data: ArrayBuffer;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(String(response.status));
    data = await response.arrayBuffer();
  } catch {
    throw new MeshLoadError("The 3D file could not be opened. It may have been moved or deleted.");
  }
  return prepareModel(await parseMesh(data, format));
}

export function loadModel(url: string): Promise<MeshModel> {
  const cached = models.get(url);
  if (cached) {
    // Mark as most recently used.
    models.delete(url);
    models.set(url, cached);
    return cached;
  }
  const pending = fetchModel(url);
  models.set(url, pending);
  pending.catch(() => {
    if (models.get(url) === pending) models.delete(url);
  });
  while (models.size > MAX_MODELS) {
    const oldest = models.keys().next().value as string;
    const evicted = models.get(oldest);
    models.delete(oldest);
    void evicted?.then(disposeModel).catch(() => {});
  }
  return pending;
}

/**
 * Draw a model into `target`, resizing it to `size`. `backdrop` is a CSS
 * colour painted behind the model; without one the background is transparent.
 */
export async function drawMesh(
  target: HTMLCanvasElement,
  url: string,
  look: MeshLook,
  size: { width: number; height: number },
  backdrop: string | null = null,
): Promise<void> {
  const model = await loadModel(url);
  const drawn = currentStage().draw(model, look, size.width, size.height);
  if (target.width !== drawn.width) target.width = drawn.width;
  if (target.height !== drawn.height) target.height = drawn.height;
  const context = target.getContext("2d");
  if (!context) throw new MeshLoadError("The 3D model could not be drawn.");
  context.clearRect(0, 0, target.width, target.height);
  if (backdrop) {
    context.fillStyle = backdrop;
    context.fillRect(0, 0, target.width, target.height);
  }
  context.drawImage(drawn, 0, 0);
}

/** Triangle count, for the item's details. */
export async function meshTriangles(url: string): Promise<number> {
  return (await loadModel(url)).triangles;
}
