import { act, render, waitFor } from "@testing-library/react";
import { createElement, Fragment, type ReactNode } from "react";
import { expect } from "vitest";
import { CanvasProvider, useCanvas } from "../CanvasProvider";
import type { CanvasNode } from "../types";

/** Tests using this must mock "../../tauri-api" with getCanvasState and saveCanvasState. */
export type Board = ReturnType<typeof useCanvas>;

export function boardNode(id: string, overrides: Partial<CanvasNode> = {}): CanvasNode {
  return { id, type: "shape", shapeKind: "rect", src: "", x: 0, y: 0, width: 100, height: 100, naturalWidth: 100, naturalHeight: 100, zIndex: 0, ...overrides };
}

let boards = 0;

/** Render canvas components on a real board, with its real reducer. */
export async function renderOnBoard(children: ReactNode | ((board: Board) => ReactNode), nodes: CanvasNode[] = []) {
  let current: Board | null = null;
  function Probe() {
    current = useCanvas();
    if (current.loading) return null;
    return createElement(Fragment, null, typeof children === "function" ? children(current) : children);
  }
  const view = render(createElement(CanvasProvider, { canvasId: `board-${++boards}`, apiBaseUrl: "", currentUser: null, children: createElement(Probe) }));
  await waitFor(() => expect(current?.loading).toBe(false));
  const board = {
    ...view,
    get state() { return current!.state; },
    dispatch: (...actions: Parameters<Board["dispatch"]>[0][]) => act(() => { for (const action of actions) current!.dispatch(action); }),
    node: (id: string) => current!.state.nodes.find((node) => node.id === id),
    selected: () => [...current!.state.selectedNodeIds].sort(),
  };
  if (nodes.length > 0) board.dispatch(...nodes.map((node) => ({ type: "ADD_NODE" as const, node })));
  return board;
}
