import type { Asset } from "../../types";
import { modelKeyOf } from "../../library/recipe";
import { nodeForAsset, type LibraryItem } from "../importMedia";
import { frameTitleFromPrompt, layoutGrid } from "../gen/gridLayout";
import { findFreePosition } from "../placement";
import type { CanvasNode, CanvasViewport } from "../types";

/** Restore successful comparison results together without starting new jobs. */
export function comparisonFrame(
  items: LibraryItem[], title: string, nodes: CanvasNode[], viewport: CanvasViewport, assetUrl: (asset: Asset) => string,
) {
  const origin = { x: 0, y: 0 };
  const children = items.map(({ generation, asset }) => nodeForAsset({
    generation, asset, id: crypto.randomUUID(), center: origin, url: assetUrl(asset),
  }));
  const layout = layoutGrid({
    origin, count: children.length, cols: Math.min(children.length, 6),
    cellWidth: Math.max(...children.map((n) => n.width)), cellHeight: Math.max(...children.map((n) => n.height)),
  });
  const { width, height } = layout.frame;
  const point = findFreePosition(nodes, viewport, width, height);
  const frame: CanvasNode = {
    id: crypto.randomUUID(), type: "frame", title: frameTitleFromPrompt(title),
    ...point, width, height, naturalWidth: width, naturalHeight: height, zIndex: 0,
  };
  children.forEach((child, i) => {
    const cell = layout.cells[i]!;
    child.x = point.x + cell.x + (cell.width - child.width) / 2;
    child.y = point.y + cell.y + (cell.height - child.height) / 2;
    child.parentFrameId = frame.id;
    child.caption = modelKeyOf(items[i]!.generation);
  });
  return { frame, children };
}
