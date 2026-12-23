// @vitest-environment jsdom
import { act, cleanup, fireEvent } from "@testing-library/react";
import type Konva from "konva";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InfiniteCanvas } from "../InfiniteCanvas";
import type { Props } from "../infinite/types";
import type { CanvasNode } from "../types";
import { boardNode, renderOnBoard } from "./board";
import { stubCanvasContext } from "./konvaCanvas";

vi.mock("../../tauri-api", () => ({
  isTauri: () => true,
  getCanvasState: async () => undefined,
  saveCanvasState: async () => undefined,
}));

beforeEach(() => {
  stubCanvasContext();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openCanvas(nodes: CanvasNode[], props: Partial<Props> = {}) {
  let stage!: Konva.Stage;
  const board = await renderOnBoard(createElement(InfiniteCanvas, {
    width: 800, height: 600, apiBaseUrl: "", ...props,
    onStageRef: (next: Konva.Stage | null) => { if (next) stage = next; },
  }), nodes);
  const surface = () => board.container.querySelector(".konvajs-content")!;
  /** The drawn group of a node, or undefined when the node is not on screen. */
  const drawn = (id: string) => {
    const node = board.node(id)!;
    return stage.find<Konva.Group>("Group").find((group) => group.x() === node.x && group.y() === node.y && group.width() === node.width);
  };
  const fire = (id: string, type: string, init: MouseEventInit = {}) => {
    act(() => { drawn(id)!.fire(type, { evt: new MouseEvent(type, { button: 0, ...init }) }, true); });
  };
  /** Press, move and release on the empty board. */
  const sweep = (from: [number, number], to: [number, number], init: MouseEventInit = {}) => {
    const at = ([clientX, clientY]: [number, number]) => ({ clientX, clientY, button: 0, ...init });
    fireEvent.mouseDown(surface(), at(from));
    fireEvent.mouseMove(surface(), at([(from[0] + to[0]) / 2, from[1]]));
    fireEvent.mouseMove(surface(), at(to));
    fireEvent.mouseUp(surface(), at(to));
  };
  const resizing = () => stage.findOne<Konva.Transformer>("Transformer")?.nodes();
  return { board, stage, surface, drawn, fire, sweep, resizing };
}

describe("InfiniteCanvas", () => {
  it("draws each kind of node, and leaves out hidden, collapsed and far-away ones", async () => {
    const { drawn } = await openCanvas([
      boardNode("shape", { x: 10 }),
      boardNode("note", { type: "text", text: "Hello", x: 120 }),
      boardNode("image", { type: "image", src: "a.png", x: 230 }),
      boardNode("hidden", { x: 340, hidden: true }),
      boardNode("frame", { type: "frame", title: "Frame", x: 10, y: 200, collapsed: true }),
      boardNode("inside", { x: 20, y: 210, parentFrameId: "frame" }),
      boardNode("far", { x: 5000 }),
    ]);
    for (const id of ["shape", "note", "image", "frame"]) expect(drawn(id), id).toBeDefined();
    for (const id of ["hidden", "inside", "far"]) expect(drawn(id), id).toBeUndefined();
  });

  it("selects on click, adds with Shift, and clears on the empty board", async () => {
    const { board, fire, sweep } = await openCanvas([boardNode("a"), boardNode("b", { x: 200 })]);
    fire("a", "click");
    expect(board.selected()).toEqual(["a"]);
    fire("b", "click", { shiftKey: true });
    expect(board.selected()).toEqual(["a", "b"]);
    fire("b", "click");
    expect(board.selected()).toEqual(["b"]);
    sweep([500, 500], [500, 500]);
    expect(board.selected()).toEqual([]);
  });

  it("gives resize handles to selected nodes, except locked ones", async () => {
    const canvas = await openCanvas([boardNode("a"), boardNode("locked", { x: 200, locked: true })]);
    canvas.board.dispatch({ type: "SELECT_NODES", ids: ["a", "locked"] });
    expect(canvas.resizing()).toEqual([canvas.drawn("a")]);
    expect(canvas.drawn("locked")!.draggable()).toBe(false);
  });

  it("brings the resize handles back after another tool, and after scrolling away", async () => {
    const { board, drawn, resizing } = await openCanvas([boardNode("a")]);
    board.dispatch({ type: "SELECT_NODE", id: "a" });
    board.dispatch({ type: "SET_EDIT_MODE", mode: "draw" });
    expect(resizing()).toBeUndefined();
    board.dispatch({ type: "SET_EDIT_MODE", mode: "select" });
    expect(resizing()).toEqual([drawn("a")]);
    board.dispatch({ type: "SET_VIEWPORT", viewport: { x: -5000, y: 0, scale: 1 } });
    expect(resizing()).toEqual([]);
    board.dispatch({ type: "SET_VIEWPORT", viewport: { x: 0, y: 0, scale: 1 } });
    expect(resizing()).toEqual([drawn("a")]);
  });

  it.each(["before", "after"])("resizes a note by its corner, with its last size drawn %s the release", async (drawn) => {
    const { board, stage, fire } = await openCanvas([boardNode("a", { type: "text", width: 200, height: 200 }), boardNode("b", { x: 400 })]);
    fire("b", "click");
    fire("a", "click");
    const transformer = stage.findOne<Konva.Transformer>("Transformer")!;
    const corner = transformer.findOne<Konva.Rect>(".bottom-right")!;
    const mouse = (type: string, at: number) => window.dispatchEvent(new MouseEvent(type, { clientX: at, clientY: at }));
    const press = new MouseEvent("mousedown", { clientX: 200, clientY: 200 });
    stage.setPointersPositions(press);
    act(() => { corner.fire("mousedown", { evt: press }, true); });
    act(() => { mouse("mousemove", 230); });
    act(() => { mouse("mousemove", 260); });
    if (drawn === "before") {
      act(() => { mouse("mousemove", 300); });
      act(() => { mouse("mouseup", 300); });
    } else {
      act(() => { mouse("mousemove", 300); mouse("mouseup", 300); });
    }
    const { width, height } = board.node("a")!;
    expect(width).toBeGreaterThan(280);
    expect(height).toBeCloseTo(width);
    expect(Math.abs(transformer.width() - width)).toBeLessThan(3); // The selection border.
  });

  it("selects what a dragged box touches", async () => {
    const { board, sweep } = await openCanvas([boardNode("a", { x: 50, y: 50 }), boardNode("b", { x: 300, y: 50 })]);
    sweep([10, 10], [200, 200]);
    expect(board.selected()).toEqual(["a"]);
    sweep([280, 10], [420, 200], { shiftKey: true });
    expect(board.selected()).toEqual(["a", "b"]);
  });

  it("never selects a hidden node with a box or a lasso", async () => {
    const { board, sweep } = await openCanvas([boardNode("a", { x: 50, y: 50 }), boardNode("hidden", { x: 60, y: 60, hidden: true })]);
    sweep([10, 10], [300, 300]);
    expect(board.selected()).toEqual(["a"]);
    board.dispatch({ type: "SELECT_NODE", id: null });
    // Alt-drag draws a lasso; this triangle holds the centre of both nodes.
    sweep([10, 10], [400, 400], { altKey: true });
    expect(board.selected()).not.toContain("hidden");
  });

  it("moves a node by the distance dragged on screen, whatever the zoom", async () => {
    const { board, fire } = await openCanvas([boardNode("a", { x: 300, y: 300 })]);
    board.dispatch({ type: "SET_VIEWPORT", viewport: { x: 0, y: 0, scale: 0.5 } });
    fire("a", "dragstart", { clientX: 100, clientY: 100 });
    fire("a", "dragend", { clientX: 200, clientY: 150 });
    expect(board.node("a")).toMatchObject({ x: 500, y: 400 });
  });

  it("zooms with the wheel, unless the canvas is locked", async () => {
    const free = await openCanvas([]);
    fireEvent.wheel(free.surface(), { deltaY: -100, clientX: 400, clientY: 300 });
    expect(free.board.state.viewport.scale).toBeGreaterThan(1);
    cleanup();
    const locked = await openCanvas([], { locked: true });
    fireEvent.wheel(locked.surface(), { deltaY: -100, clientX: 400, clientY: 300 });
    expect(locked.board.state.viewport.scale).toBe(1);
  });

  it("pans with the middle button", async () => {
    const { board, sweep } = await openCanvas([]);
    sweep([100, 100], [160, 130], { button: 1 });
    expect(board.state.viewport).toEqual({ x: 60, y: 30, scale: 1 });
  });

  it("joins two nodes in connect mode", async () => {
    const { board, fire } = await openCanvas([boardNode("a"), boardNode("b", { x: 200 })]);
    board.dispatch({ type: "SET_EDIT_MODE", mode: "connect" });
    fire("a", "click");
    fire("b", "click");
    expect(board.state.connectors).toMatchObject([{ fromNodeId: "a", toNodeId: "b", arrowEnd: true }]);
  });

  it("turns a freehand stroke into a drawing with the chosen brush", async () => {
    const { board, sweep } = await openCanvas([], { drawColor: "#dc2626", drawWidth: 8 });
    board.dispatch({ type: "SET_EDIT_MODE", mode: "draw" });
    sweep([100, 100], [200, 180]);
    expect(board.state.nodes).toMatchObject([{ type: "drawing", strokeColor: "#dc2626", strokeWidth: 8, x: 96, y: 96 }]);
  });

  it("reports right-clicks and double-clicks on nodes and on the empty board", async () => {
    const props = { onContextMenu: vi.fn(), onEmptyContextMenu: vi.fn(), onNodeDblClick: vi.fn() };
    const { board, fire, surface } = await openCanvas([boardNode("a", { type: "text" })], props);
    fire("a", "contextmenu", { clientX: 5, clientY: 6 });
    expect(props.onContextMenu).toHaveBeenCalledWith({ nodeId: "a", x: 5, y: 6 });
    expect(board.selected()).toEqual(["a"]);
    fire("a", "dblclick");
    expect(props.onNodeDblClick).toHaveBeenCalledWith("a");
    expect(props.onEmptyContextMenu).not.toHaveBeenCalled();
    fireEvent.contextMenu(surface(), { clientX: 400, clientY: 300 });
    expect(props.onEmptyContextMenu).toHaveBeenCalledWith({ x: 400, y: 300 });
  });
});
