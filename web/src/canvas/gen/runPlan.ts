import type { CanvasNode, CanvasViewport } from "../types";
import { DEFAULT_MESH_FRAME } from "../mesh/meshView";
import { DEFAULT_MEDIA_SIZE } from "../mediaLayout";
import {
  dimensionsFromAspectRatio,
  findFreePosition,
  findFreePositionsForBatch,
  findMasonryClusterPositions,
} from "../placement";
import { balancedColumns, frameTitleFromPrompt, layoutGrid } from "./gridLayout";
import { targetLabel, workflowOutputKind, type GenerationTarget } from "./targets";
import { expandVariableGrid, MAX_GRID_CELLS, type VariableValues } from "./variables";

/** One prompt to run; several of these make a grid. */
export type RunCell = {
  prompt: string;
  caption?: string;
  aspectRatio?: string;
};

export type RunRequest = {
  prompt: string;
  targets: GenerationTarget[];
  /** Results per cell per target. */
  count?: number;
  aspectRatio?: string;
  /** Values for `[VARIABLE]` placeholders in the prompt. */
  variableValues?: VariableValues;
  /** Explicit cells (used by tools); overrides variable expansion. */
  cells?: RunCell[];
  /** Image nodes sent as inputs; results are linked back to the first one. */
  referenceNodes?: Pick<CanvasNode, "id" | "x" | "y" | "width" | "height" | "generationId">[];
  /**
   * Input images to send instead of reading them from `referenceNodes` — e.g.
   * the last frame of a video. `referenceNodes` still decides placement and lineage.
   */
  referenceDataUrls?: string[];
  /** Named tool that started this run. */
  toolId?: string;
  frameTitle?: string;
};

export type PlannedJob = {
  /** The skeleton node that will receive the result. */
  node: CanvasNode;
  target: GenerationTarget;
  prompt: string;
  aspectRatio?: string;
};

export type RunPlan = {
  /** Frame that groups the results, when there is more than one kind of result. */
  frame: CanvasNode | null;
  jobs: PlannedJob[];
  /** Jobs the request asked for before the cap was applied. */
  requested: number;
  truncated: boolean;
};

export type PlanContext = {
  nodes: CanvasNode[];
  viewport: CanvasViewport;
  newId: () => string;
  maxJobs?: number;
};

const SINGLE_MAX_EDGE = 400;
const GRID_MAX_EDGE = 320;

/** On-canvas size of a result before it exists. */
export function skeletonSize(
  target: GenerationTarget,
  aspectRatio: string | undefined,
  maxEdge: number,
): { width: number; height: number } {
  const kind = workflowOutputKind(target.workflow);
  if (kind === "audio") return { ...DEFAULT_MEDIA_SIZE.audio };
  if (kind === "mesh") return { ...DEFAULT_MESH_FRAME };
  const { width, height } = target.settings ?? {};
  if (width && height) return dimensionsFromAspectRatio(`${width}:${height}`, maxEdge);
  if (kind === "video") return dimensionsFromAspectRatio(aspectRatio ?? "16:9", maxEdge);
  return dimensionsFromAspectRatio(aspectRatio, maxEdge);
}

type Box = { x: number; y: number; width: number; height: number };

function boxesOverlap(a: Box, b: Box, margin: number): boolean {
  return (
    a.x < b.x + b.width + margin &&
    b.x < a.x + a.width + margin &&
    a.y < b.y + b.height + margin &&
    b.y < a.y + a.height + margin
  );
}

/**
 * Slide a block of boxes straight down until it no longer overlaps anything
 * on the canvas, so repeated edits of one image stack instead of piling up.
 * Returns the vertical offset to apply.
 */
export function clearanceOffset(boxes: Box[], obstacles: Box[], margin = 20, maxSteps = 40): number {
  if (boxes.length === 0 || obstacles.length === 0) return 0;
  const top = Math.min(...boxes.map((box) => box.y));
  const block: Box = {
    x: Math.min(...boxes.map((box) => box.x)),
    y: top,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - Math.min(...boxes.map((box) => box.x)),
    height: Math.max(...boxes.map((box) => box.y + box.height)) - top,
  };
  let offset = 0;
  for (let step = 0; step < maxSteps; step++) {
    const moved = { ...block, y: block.y + offset };
    const hit = obstacles.filter((obstacle) => boxesOverlap(moved, obstacle, margin));
    if (hit.length === 0) return offset;
    // Jump just past the lowest thing in the way.
    offset = Math.max(...hit.map((obstacle) => obstacle.y + obstacle.height)) + margin - block.y;
  }
  return offset;
}

function loadingLabel(prompt: string): string {
  const text = prompt.trim().replace(/\s+/g, " ");
  if (!text) return "Generating…";
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

/** Things a new result must not land on. Hidden nodes take no space. */
function obstaclesFor(nodes: CanvasNode[]): Box[] {
  return nodes.filter((node) => !node.hidden).map((node) => ({ x: node.x, y: node.y, width: node.width, height: node.height }));
}

/** The cells a request expands to, and the column count a variable grid asks for. */
export function resolveCells(request: RunRequest): { cells: RunCell[]; gridCols: number | null } {
  if (request.cells && request.cells.length > 0) return { cells: request.cells, gridCols: null };
  const grid = request.variableValues ? expandVariableGrid(request.prompt, request.variableValues) : null;
  if (grid) {
    return {
      cells: grid.cells.map((cell) => ({ prompt: cell.prompt, caption: cell.caption })),
      gridCols: grid.cols,
    };
  }
  return { cells: [{ prompt: request.prompt }], gridCols: null };
}

/**
 * Lay a run out on the canvas.
 *
 * - One model, one prompt: results sit loose — beside the reference image when
 *   there is one (so an edit reads as a chain), otherwise in free space.
 * - Several models and/or several prompts: results go in a titled frame. With
 *   several models each model gets a column; otherwise the variable grid's own
 *   column count (or a balanced one) is used.
 */
export function planRun(request: RunRequest, ctx: PlanContext): RunPlan {
  const targets = request.targets;
  const count = Math.max(1, Math.floor(request.count ?? 1));
  const { cells, gridCols } = resolveCells(request);
  const maxJobs = Math.max(1, ctx.maxJobs ?? MAX_GRID_CELLS);
  const source = request.referenceNodes?.[0];

  // Rows first: each row is one (cell, repetition); each column a target when
  // there are several, so a comparison reads left to right by model.
  type Draft = { target: GenerationTarget; cell: RunCell; caption: string | undefined };
  const drafts: Draft[] = [];
  const multiTarget = targets.length > 1;
  if (multiTarget) {
    for (const cell of cells) {
      for (let rep = 0; rep < count; rep++) {
        for (const target of targets) {
          const parts = [targetLabel(target), cell.caption].filter(Boolean);
          drafts.push({ target, cell, caption: parts.join(" · ") });
        }
      }
    }
  } else if (targets[0]) {
    for (let rep = 0; rep < count; rep++) {
      for (const cell of cells) drafts.push({ target: targets[0], cell, caption: cell.caption });
    }
  }

  const requested = drafts.length;
  const kept = drafts.slice(0, maxJobs);
  const framed = kept.length > 1 && (multiTarget || cells.length > 1);
  const maxEdge = framed ? GRID_MAX_EDGE : SINGLE_MAX_EDGE;
  const sizes = kept.map((draft) =>
    skeletonSize(draft.target, draft.cell.aspectRatio ?? request.aspectRatio, maxEdge),
  );

  const makeNode = (
    draft: Draft,
    index: number,
    position: { x: number; y: number },
    parentFrameId?: string,
  ): CanvasNode => {
    const size = sizes[index]!;
    const kind = workflowOutputKind(draft.target.workflow);
    return {
      id: ctx.newId(),
      type: kind === "image" ? undefined : kind,
      x: Math.round(position.x),
      y: Math.round(position.y),
      width: size.width,
      height: size.height,
      naturalWidth: size.width,
      naturalHeight: size.height,
      zIndex: 0,
      loadingStatus: "queued",
      loadingLabel: loadingLabel(draft.cell.prompt),
      caption: draft.caption,
      sourceNodeId: source?.id,
      parentFrameId,
    };
  };

  const toJob = (draft: Draft, node: CanvasNode): PlannedJob => ({
    node,
    target: draft.target,
    prompt: draft.cell.prompt,
    aspectRatio: draft.cell.aspectRatio ?? request.aspectRatio,
  });

  if (kept.length === 0) return { frame: null, jobs: [], requested, truncated: false };

  if (!framed) {
    let positions = source
      ? findMasonryClusterPositions(source, sizes, ctx.nodes)
      : findFreePositionsForBatch(ctx.nodes, ctx.viewport, kept.length, sizes[0]!.width, sizes[0]!.height);
    if (source) {
      const boxes = positions.map((position, index) => ({ ...position, ...sizes[index]! }));
      const offset = clearanceOffset(boxes, obstaclesFor(ctx.nodes));
      if (offset !== 0) positions = positions.map((position) => ({ x: position.x, y: position.y + offset }));
    }
    const jobs = kept.map((draft, index) => toJob(draft, makeNode(draft, index, positions[index] ?? positions[0]!)));
    return { frame: null, jobs, requested, truncated: requested > kept.length };
  }

  // A handful of results reads best as one row; more wrap into a balanced block.
  const cols = multiTarget ? targets.length : gridCols ?? (kept.length <= 4 ? kept.length : balancedColumns(kept.length));
  const cellWidth = Math.max(...sizes.map((size) => size.width));
  const cellHeight = Math.max(...sizes.map((size) => size.height));
  const measure = layoutGrid({ count: kept.length, cols, cellWidth, cellHeight, origin: { x: 0, y: 0 } });

  // Beside the source image when the run derives from one, else in free space.
  let origin = source
    ? findMasonryClusterPositions(source, [measure.frame], ctx.nodes)[0]!
    : findFreePosition(ctx.nodes, ctx.viewport, measure.frame.width, measure.frame.height);
  if (source) {
    const offset = clearanceOffset([{ ...origin, width: measure.frame.width, height: measure.frame.height }], obstaclesFor(ctx.nodes));
    origin = { x: origin.x, y: origin.y + offset };
  }
  const layout = layoutGrid({
    count: kept.length,
    cols,
    cellWidth,
    cellHeight,
    origin: { x: Math.round(origin.x), y: Math.round(origin.y) },
  });

  const frameId = ctx.newId();
  const frame: CanvasNode = {
    id: frameId,
    type: "frame",
    x: layout.frame.x,
    y: layout.frame.y,
    width: layout.frame.width,
    height: layout.frame.height,
    naturalWidth: layout.frame.width,
    naturalHeight: layout.frame.height,
    zIndex: 0,
    title: request.frameTitle ?? frameTitleFromPrompt(request.prompt),
  };

  const jobs = kept.map((draft, index) => {
    const cell = layout.cells[index]!;
    const size = sizes[index]!;
    // Centre each result in its cell so mixed aspect ratios stay on a grid.
    const position = {
      x: cell.x + (cell.width - size.width) / 2,
      y: cell.y + (cell.height - size.height) / 2,
    };
    return toJob(draft, makeNode(draft, index, position, frameId));
  });
  return { frame, jobs, requested, truncated: requested > kept.length };
}
