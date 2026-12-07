import type { CanvasNode } from "../types";

type Point = { x: number; y: number };
type ShapeKind = NonNullable<CanvasNode["shapeKind"]>;

function centred(center: Point, width: number, height: number) {
  return { x: center.x - width / 2, y: center.y - height / 2, width, height, naturalWidth: width, naturalHeight: height };
}

/** A blank sticky note centred on a point in board coordinates. */
export function newStickyNote(center: Point, id: string = crypto.randomUUID()): CanvasNode {
  return { id, type: "text", src: "", ...centred(center, 200, 200), zIndex: 0, text: "", stickyColor: "yellow" };
}

/** An empty frame centred on a point in board coordinates. */
export function newFrame(center: Point, id: string = crypto.randomUUID()): CanvasNode {
  return { id, type: "frame", src: "", ...centred(center, 600, 400), zIndex: 0, title: "Frame" };
}

export function newShape(kind: ShapeKind, center: Point, id: string = crypto.randomUUID()): CanvasNode {
  return { id, type: "shape", src: "", ...centred(center, 120, 120), zIndex: 0, shapeKind: kind };
}

/** The board point under a screen point inside the canvas container. */
export function screenToBoard(point: Point, viewport: { x: number; y: number; scale: number }): Point {
  return { x: (point.x - viewport.x) / viewport.scale, y: (point.y - viewport.y) / viewport.scale };
}
