// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlignDistributeBar } from "../AlignDistributeBar";
import { CanvasMinimap } from "../CanvasMinimap";
import { CanvasToolbar } from "../CanvasToolbar";
import { LayersPanel } from "../LayersPanel";
import { PresentationMode } from "../PresentationMode";
import { ConnectorActionBar } from "../workspace/ConnectorActionBar";
import { InlineTextEditor } from "../workspace/InlineTextEditor";
import { ZoomControls } from "../ZoomControls";
import { boardNode, renderOnBoard } from "./board";
import { stubCanvasContext } from "./konvaCanvas";

vi.mock("../../tauri-api", () => ({
  isTauri: () => true,
  getCanvasState: async () => undefined,
  saveCanvasState: async () => undefined,
}));
vi.mock("../ImageNode", () => ({ prefetchCanvasImages: async () => {} }));

beforeEach(stubCanvasContext);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const size = { containerWidth: 800, containerHeight: 600 };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const clickTitle = (title: string) => fireEvent.click(screen.getByTitle(title));

describe("drawing toolbar", () => {
  it("adds items at the centre of what is on screen", async () => {
    const board = await renderOnBoard(createElement(CanvasToolbar, size));
    board.dispatch({ type: "SET_VIEWPORT", viewport: { x: 100, y: 0, scale: 0.5 } });
    click("Sticky note");
    click("Frame");
    click("Shape");
    clickTitle("Diamond");
    // The middle of the screen is board point (600, 600).
    expect(board.state.nodes).toMatchObject([
      { type: "text", x: 500, y: 500 },
      { type: "frame", x: 300, y: 400 },
      { type: "shape", shapeKind: "diamond", x: 540, y: 540 },
    ]);
    expect(screen.queryByTitle("Diamond")).toBeNull();
  });

  it("switches tools, and undoes and redoes", async () => {
    const board = await renderOnBoard(createElement(CanvasToolbar, size));
    const undo = screen.getByRole<HTMLButtonElement>("button", { name: "Undo" });
    const redo = screen.getByRole<HTMLButtonElement>("button", { name: "Redo" });
    expect([undo.disabled, redo.disabled]).toEqual([true, true]);
    click("Arrow between items");
    expect(board.state.editMode).toBe("connect");
    click("Arrow between items");
    expect(board.state.editMode).toBe("select");
    click("Sticky note");
    fireEvent.click(undo);
    expect(board.state.nodes).toHaveLength(0);
    fireEvent.click(redo);
    expect(board.state.nodes).toHaveLength(1);
  });

  it("opens the brush settings on a second click, and closes them on a click outside", async () => {
    const onDrawColorChange = vi.fn();
    const onDrawWidthChange = vi.fn();
    const board = await renderOnBoard(createElement(CanvasToolbar, { ...size, onDrawColorChange, onDrawWidthChange }));
    click("Draw");
    expect(board.state.editMode).toBe("draw");
    expect(screen.queryByTitle("Red")).toBeNull();
    click("Draw");
    clickTitle("Red");
    clickTitle("Thick");
    expect(onDrawColorChange).toHaveBeenCalledWith("#dc2626");
    expect(onDrawWidthChange).toHaveBeenCalledWith(8);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTitle("Red")).toBeNull();
  });
});

describe("zoom controls", () => {
  it("zooms in steps, within limits, and resets", async () => {
    const board = await renderOnBoard(createElement(ZoomControls, size));
    click("Zoom in");
    expect(screen.getByTitle("Reset zoom to 100%").textContent).toBe("125%");
    for (let i = 0; i < 30; i++) click("Zoom in");
    expect(board.state.viewport.scale).toBe(5);
    for (let i = 0; i < 30; i++) click("Zoom out");
    expect(board.state.viewport.scale).toBe(0.1);
    clickTitle("Reset zoom to 100%");
    expect(board.state.viewport.scale).toBe(1);
  });

  it("fits the board on screen once there is something on it", async () => {
    const board = await renderOnBoard(createElement(ZoomControls, size));
    const fit = screen.getByRole<HTMLButtonElement>("button", { name: "Zoom to fit everything" });
    expect(fit.disabled).toBe(true);
    board.dispatch({ type: "ADD_NODE", node: boardNode("wide", { width: 1440, height: 100 }) });
    fireEvent.click(fit);
    expect(board.state.viewport.scale).toBe(0.5);
  });
});

describe("layers panel", () => {
  const row = (label: string) => screen.getByText(label).closest("div")!;
  const labels = () => [...document.querySelectorAll(".truncate")].map((element) => element.textContent);

  it("lists the top item first and a frame's items under it", async () => {
    await renderOnBoard(createElement(LayersPanel, { ...size, onClose: vi.fn() }), [
      boardNode("frame", { type: "frame", title: "Scene" }),
      boardNode("back", { type: "text", text: "Back" }),
      boardNode("child", { type: "text", text: "Child", parentFrameId: "frame" }),
      boardNode("front", { type: "image", prompt: "Front" }),
      boardNode("sketch", { type: "drawing" }),
    ]);
    expect(labels()).toEqual(["Drawing", "Front", "Back", "Scene", "Child"]);
  });

  it("selects and centres an item, and hides or locks it without selecting it", async () => {
    const board = await renderOnBoard(createElement(LayersPanel, { ...size, onClose: vi.fn() }), [
      boardNode("a", { type: "text", text: "First" }), boardNode("b", { type: "text", text: "Second", x: 2000 }),
    ]);
    fireEvent.click(row("Second"));
    expect(board.selected()).toEqual(["b"]);
    expect(board.state.viewport).toEqual({ x: -1650, y: 250, scale: 1 });
    fireEvent.click(within(row("First")).getByTitle("Hide"));
    fireEvent.click(within(row("First")).getByTitle("Lock"));
    expect(board.node("a")).toMatchObject({ hidden: true, locked: true });
    expect(board.selected()).toEqual(["b"]);
    fireEvent.click(within(row("First")).getByTitle("Show"));
    expect(board.node("a")!.hidden).toBeUndefined();
  });
});

describe("align and arrange", () => {
  it("needs two items, and three to distribute", async () => {
    const nodes = ["a", "b", "c"].map((id, index) => boardNode(id, { x: index * index * 100, y: index * 10 }));
    const board = await renderOnBoard(({ state }) => createElement(AlignDistributeBar, { nodeIds: [...state.selectedNodeIds] }), nodes);
    board.dispatch({ type: "SELECT_NODES", ids: ["a"] });
    expect(screen.queryByTitle("Align and arrange")).toBeNull();
    board.dispatch({ type: "SELECT_NODES", ids: ["a", "b"] });
    clickTitle("Align and arrange");
    expect(screen.getByTitle<HTMLButtonElement>("Distribute Horizontally").disabled).toBe(true);
    clickTitle("Align Top");
    expect(board.node("b")!.y).toBe(0);
    expect(board.node("c")!.y).toBe(20);
    expect(screen.queryByTitle("Align Top")).toBeNull();
    board.dispatch({ type: "SELECT_NODES", ids: ["a", "b", "c"] });
    clickTitle("Align and arrange");
    clickTitle("Distribute Horizontally");
    expect(["a", "b", "c"].map((id) => board.node(id)!.x)).toEqual([0, 200, 400]);
  });
});

describe("presentation", () => {
  const frames = [
    boardNode("last", { type: "frame", title: "Last", y: 1000 }),
    boardNode("second", { type: "frame", title: "Second", x: 500, y: 20 }),
    boardNode("first", { type: "frame", title: "First" }),
  ];
  const key = (name: string) => fireEvent.keyDown(window, { key: name });
  const show = (onExit = vi.fn()) => renderOnBoard(({ state }) => state.nodes.length > 0
    ? createElement(PresentationMode, { ...size, onExit }) : null, frames);

  it("goes through the frames in reading order and stops at both ends", async () => {
    const onExit = vi.fn();
    await show(onExit);
    screen.getByText("First");
    key("ArrowLeft");
    screen.getByText("1 / 3");
    key("ArrowRight");
    screen.getByText("Second");
    key(" ");
    key("ArrowRight");
    screen.getByText("Last");
    screen.getByText("3 / 3");
    key("Escape");
    expect(onExit).toHaveBeenCalledOnce();
  });

  it("stays on its slide when something else on the board changes", async () => {
    const board = await show();
    key("ArrowRight");
    const { viewport } = board.state;
    board.dispatch({ type: "ADD_NODE", node: boardNode("result", { type: "image" }) });
    screen.getByText("2 / 3");
    expect(board.state.viewport).toEqual(viewport);
  });

  it("says so when there are no frames", async () => {
    await renderOnBoard(createElement(PresentationMode, { ...size, onExit: vi.fn() }));
    screen.getByText("No frames found");
  });
});

describe("minimap", () => {
  it("centres the board on the point clicked, and follows a drag", async () => {
    const board = await renderOnBoard(createElement(CanvasMinimap, size), [boardNode("a")]);
    const map = board.container.querySelector("canvas")!;
    // The map shows the 800 x 600 screen centred, so its middle is the screen's.
    fireEvent.click(map, { clientX: map.width / 2, clientY: 70 });
    expect(board.state.viewport.x).toBeCloseTo(0);
    expect(board.state.viewport.y).toBeCloseTo(0);
    fireEvent.mouseDown(map, { clientX: 50, clientY: 50 });
    fireEvent.mouseMove(window, { clientX: 60, clientY: 50 });
    expect(board.state.viewport.x).toBeLessThan(0);
    const dragged = board.state.viewport;
    fireEvent.mouseUp(window);
    fireEvent.click(map, { clientX: 60, clientY: 50 });
    expect(board.state.viewport).toEqual(dragged);
  });
});

describe("editing text on the board", () => {
  const edit = (type: "text" | "frame") => renderOnBoard(({ state, dispatch }) => state.nodes[0]
    ? createElement(InlineTextEditor, { editingNodeId: "a", node: state.nodes[0], viewport: { x: 10, y: 20, scale: 2 }, dispatch, onClose }) : null,
    [boardNode("a", { type, x: 5, y: 5, text: "Old", title: "Old" })]);
  const onClose = vi.fn();
  beforeEach(() => onClose.mockClear());

  it("covers the note, keeps new lines, and saves when it loses focus", async () => {
    const board = await edit("text");
    const box = screen.getByRole<HTMLTextAreaElement>("textbox");
    expect(box.style).toMatchObject({ left: "20px", top: "30px", width: "200px", height: "200px" });
    act(() => box.focus());
    fireEvent.change(box, { target: { value: "New\nline" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onClose).not.toHaveBeenCalled();
    act(() => box.blur());
    expect(board.node("a")).toMatchObject({ text: "New\nline", title: "Old" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("saves a frame title on Enter", async () => {
    const board = await edit("frame");
    const box = screen.getByRole("textbox");
    act(() => box.focus());
    fireEvent.change(box, { target: { value: "Scene" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(board.node("a")).toMatchObject({ title: "Scene", text: "Old" });
  });
});

describe("connector bar", () => {
  it("recolours, toggles the arrowhead and deletes", async () => {
    const onDeselect = vi.fn();
    const board = await renderOnBoard(({ state, dispatch }) => state.connectors[0]
      ? createElement(ConnectorActionBar, { connector: state.connectors[0], fromNode: state.nodes[0]!, toNode: state.nodes[1]!, viewport: state.viewport, dispatch, onDeselect })
      : null, [boardNode("a"), boardNode("b", { x: 300 })]);
    board.dispatch({ type: "ADD_CONNECTOR", connector: { id: "c", fromNodeId: "a", toNodeId: "b", arrowEnd: true } });
    clickTitle("Black");
    clickTitle("Toggle arrowhead");
    expect(board.state.connectors).toMatchObject([{ color: "#18181b", arrowEnd: false }]);
    screen.getByText("Line");
    click("Delete connector");
    expect(board.state.connectors).toEqual([]);
    expect(onDeselect).toHaveBeenCalledOnce();
  });
});
