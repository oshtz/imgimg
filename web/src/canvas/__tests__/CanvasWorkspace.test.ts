// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Konva from "konva";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowSummary } from "../../api";
import { CANVAS_COMMAND_EVENT, PALETTE_OPEN_EVENT } from "../../lib/commandPalette";
import type { LibraryDrawer } from "../../library/LibraryDrawer";
import type { Asset, Generation } from "../../types";
import { CanvasWorkspace } from "../CanvasWorkspace";
import { encodeLibraryDrag, LIBRARY_DRAG_MIME, setDraggedLibraryItem } from "../importMedia";
import type { CanvasNode, ChatMessage } from "../types";
import type { CanvasWorkspaceProps } from "../workspace/types";
import { boardNode } from "./board";
import { stubCanvasContext } from "./konvaCanvas";

const mocks = vi.hoisted(() => ({
  board: undefined as unknown,
  saveBoard: vi.fn(),
  getGeneration: vi.fn(),
  stream: vi.fn(),
  importMedia: vi.fn(),
  exportHtml: vi.fn(),
  exportPdf: vi.fn(),
  exportPng: vi.fn(),
  library: undefined as unknown,
}));
vi.mock("../../tauri-api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../tauri-api")>(),
  isTauri: () => true,
  getCanvasState: async () => mocks.board,
  saveCanvasState: mocks.saveBoard,
  getGeneration: mocks.getGeneration,
  listModelPrices: async () => [],
  listChatThreads: async () => [],
  saveChatThread: async () => undefined,
}));
vi.mock("../../client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../client")>(),
  streamCanvasChat: mocks.stream,
  importMedia: mocks.importMedia,
}));
vi.mock("../export/exportBoard", () => ({ exportBoardAsHtml: mocks.exportHtml, exportBoardAsPdf: mocks.exportPdf }));
vi.mock("../exportCanvas", () => ({ exportCanvasAsImage: mocks.exportPng }));
// The drawer has its own tests. Here it only hands over what the workspace gave it.
vi.mock("../../library/LibraryDrawer", () => ({
  LibraryDrawer: (props: unknown) => {
    mocks.library = props;
    return createElement("div", { "data-testid": "library" });
  },
}));

const workflows = [
  { id: "agent", label: "Agent", engine: "comfyui", outputMode: "single_image", ui: { canvasMode: true } },
  { id: "flux", label: "Flux", engine: "comfyui", outputMode: "single_image", supportsImageInput: true, ui: { aspectRatio: true } },
] as WorkflowSummary[];
const asset = (id: string, type = "image") => ({ id, type, url: `/${id}.png` }) as unknown as Asset;
const generation = (id: string, overrides: Partial<Generation> = {}) =>
  ({ id, prompt: `prompt ${id}`, status: "succeeded", workflowUsed: "flux", width: 200, height: 100, assets: [asset(`asset-${id}`)], ...overrides }) as Generation;
const image = (id: string, overrides: Partial<CanvasNode> = {}) =>
  boardNode(id, { type: "image", src: `/${id}.png`, width: 200, height: 200, naturalWidth: 400, naturalHeight: 200, x: 100, y: 250, ...overrides });

let boards = 0;
type Saved = { nodes?: CanvasNode[]; chatMessages?: ChatMessage[] };

async function openBoard({ nodes = [], chatMessages = [] }: Saved = {}, props: Partial<CanvasWorkspaceProps> = {}) {
  const canvasId = `workspace-${++boards}`;
  // As saved, with the view where it was left, so nothing is moved on opening.
  mocks.board = { nodes, chatMessages, chatWorkflowId: null, nextZIndex: nodes.length + 1, connectors: [] };
  localStorage.setItem(`imgimg.canvas.viewport.${canvasId}`, JSON.stringify({ x: 0, y: 0, scale: 1 }));
  const all: CanvasWorkspaceProps = {
    apiBaseUrl: "", canvasId, canvasWorkflowId: "agent", boardName: "My board", selectedModelId: "model", models: [], history: [], workflows,
    assetUrl: (item) => `asset:${item.id}`, onRegisterGeneration: vi.fn(), currentUser: null, providerStatus: null,
    pinnedReplicateModels: [], onPinReplicateModel: () => undefined, onUnpinReplicateModel: () => undefined, ...props,
  };
  const view = render(createElement(CanvasWorkspace, all));
  await screen.findByRole("textbox", { name: "Prompt" });
  /** The board as it is written to disk. */
  const saved = async () => {
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    return (mocks.saveBoard.mock.calls.at(-1)?.[0] ?? mocks.board) as Required<Saved>;
  };
  return { ...view, saved, area: view.container.querySelector<HTMLElement>("[data-canvas-bounds]")! };
}

const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const command = (id: string, at?: { x: number; y: number }) =>
  act(async () => { window.dispatchEvent(new CustomEvent(CANVAS_COMMAND_EVENT, { detail: { id, at } })); });
/** Select through the list for screen readers, which names every item. */
const objects = () => within(screen.getByRole("region", { name: "Canvas objects" })).queryAllByRole("button");
const select = (index: number) => act(async () => { fireEvent.click(objects()[index]!); });
const isSelected = () => objects().map((button) => button.getAttribute("aria-pressed") === "true");
const prompt = () => screen.queryByRole<HTMLTextAreaElement>("textbox", { name: "Prompt" });
const status = () => screen.queryAllByRole("status").map((element) => element.textContent).join("").replace("Saving…", "");
const more = async (name: string) => {
  await click("More actions");
  await act(async () => { fireEvent.click(within(screen.getByRole("menu", { name: "More actions" })).getByText(name)); });
};
const key = (name: string, init: KeyboardEventInit = {}) => act(async () => { fireEvent.keyDown(document.body, { key: name, ...init }); });
const drop = (target: HTMLElement, dataTransfer: object, clientX: number, clientY: number) => act(async () => {
  const event = createEvent.drop(target, { dataTransfer });
  Object.defineProperties(event, { clientX: { value: clientX }, clientY: { value: clientY } });
  fireEvent(target, event);
});
const library = () => mocks.library as React.ComponentProps<typeof LibraryDrawer>;

beforeEach(() => {
  localStorage.clear();
  stubCanvasContext();
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly report: (entries: { contentRect: { width: number; height: number } }[]) => void) {}
    observe() { this.report([{ contentRect: { width: 1000, height: 800 } }]); }
    unobserve() {}
    disconnect() {}
  });
  // Panels nudge themselves into view with a margin and measure again, so a margin has to move them.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const { marginLeft = "", marginTop = "" } = (this as HTMLElement).style ?? {};
    const board = this.matches("[data-canvas-bounds]");
    const [x, y, width, height] = [parseFloat(marginLeft) || 0, parseFloat(marginTop) || 0, board ? 1000 : 0, board ? 800 : 0];
    return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height, toJSON: () => ({}) };
  });
  mocks.saveBoard.mockReset().mockResolvedValue(undefined);
  mocks.getGeneration.mockReset().mockResolvedValue(null);
  mocks.importMedia.mockReset();
  mocks.stream.mockReset().mockImplementation(async () => new Response(`data:{"content":"Done."}\n\ndata:{"finish_reason":"stop"}\n\n`));
  mocks.exportHtml.mockReset().mockResolvedValue({ status: "saved", path: "/tmp/board.html", skipped: 0 });
  mocks.exportPdf.mockReset().mockResolvedValue({ status: "cancelled" });
  mocks.exportPng.mockReset();
  mocks.library = undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("board commands", () => {
  it("add items in the middle of the view, or where the pointer was", async () => {
    const { saved } = await openBoard();
    expect(screen.getByText(/Describe what you want in the bar below/)).toBeTruthy();
    await command("add-note");
    await command("add-frame", { x: 700, y: 500 });
    expect((await saved()).nodes).toMatchObject([{ type: "text", x: 400, y: 300 }, { type: "frame", x: 400, y: 300, width: 600 }]);
    expect(isSelected()).toEqual([false, true]);
    expect(screen.queryByText(/Describe what you want in the bar below/)).toBeNull();
  });

  it("open and close the panels", async () => {
    await openBoard({ nodes: [boardNode("a")] });
    await command("toggle-library");
    expect(screen.getByTestId("library")).toBeTruthy();
    await command("toggle-library");
    expect(screen.queryByTestId("library")).toBeNull();
    await command("toggle-layers");
    expect(screen.getByText("Layers")).toBeTruthy();
    await command("toggle-layers");
    await command("toggle-minimap");
    expect(localStorage.getItem("imgimg.canvas.minimap.v1")).toBe("true");
    await command("template");
    expect(screen.getByText(/template/i)).toBeTruthy();
    await command("focus-prompt");
    expect(document.activeElement).toBe(prompt());
  });

  it("clear the board only after asking, and undo brings it back with the conversation", async () => {
    const message: ChatMessage = { id: "m", role: "user", content: "Hello agent", createdAt: 0 };
    const { saved } = await openBoard({ nodes: [boardNode("a"), boardNode("b")], chatMessages: [message] });
    await command("clear");
    await click("Close");
    expect(objects()).toHaveLength(2);
    await command("clear");
    await click("Clear");
    expect(objects()).toHaveLength(0);
    expect((await saved()).chatMessages).toHaveLength(0);
    await key("z", { metaKey: true });
    expect(objects()).toHaveLength(2);
    expect((await saved()).chatMessages).toMatchObject([{ content: "Hello agent" }]);
  });

  it("present the board, and leave again", async () => {
    await openBoard({ nodes: [boardNode("frame", { type: "frame", title: "Intro" })] });
    await command("present");
    await waitFor(() => expect(screen.getByText(/1\s*\/\s*1/)).toBeTruthy());
    await key("Escape");
    expect(screen.queryByText(/1\s*\/\s*1/)).toBeNull();
  });
});

describe("exporting", () => {
  it("reports where the file went and what was left out", async () => {
    mocks.exportHtml.mockResolvedValueOnce({ status: "saved", path: "/tmp/board.html", skipped: 2 });
    await openBoard({ nodes: [image("a"), image("b")] });
    await select(1);
    await click("Export");
    await act(async () => { fireEvent.click(screen.getByText("Shareable page (HTML)")); });
    expect(mocks.exportHtml.mock.calls[0]![0]).toMatchObject({ boardName: "My board", nodes: [{ id: "a" }, { id: "b" }], selectedIds: new Set(["b"]) });
    expect(status()).toBe("Saved to /tmp/board.html (2 items left out)");
    await click("Dismiss");
    expect(status()).toBe("");
  });

  it("says why it failed, and stays quiet when cancelled", async () => {
    await openBoard({ nodes: [image("a")] });
    await command("export-pdf");
    expect(status()).toBe("");
    mocks.exportPdf.mockRejectedValueOnce({ error: "Disk full", kind: "io" });
    await command("export-pdf");
    expect(status()).toBe("Export failed: Disk full");
    mocks.exportHtml.mockResolvedValueOnce({ status: "empty" });
    await command("export-html");
    expect(status()).toBe("There is nothing to export yet.");
  });

  it("makes a picture of the selection, or of everything", async () => {
    await openBoard({ nodes: [image("a"), image("b")] });
    await command("export-png");
    await select(0);
    await command("export-png");
    expect(mocks.exportPng.mock.calls.map(([, nodes]) => nodes.map((node: CanvasNode) => node.id))).toEqual([["a", "b"], ["a"]]);
  });
});

describe("the selection", () => {
  it("can be duplicated, locked, reordered and deleted", async () => {
    const { saved } = await openBoard({ nodes: [boardNode("a", { zIndex: 1 }), boardNode("b", { zIndex: 2, x: 300 })] });
    await select(0);
    await more("Bring to front");
    await more("Lock");
    let { nodes } = await saved();
    expect(nodes[0]!.zIndex).toBeGreaterThan(nodes[1]!.zIndex);
    expect(nodes[0]!.locked).toBe(true);
    await select(1);
    await click("Duplicate");
    ({ nodes } = await saved());
    expect(nodes).toHaveLength(3);
    await select(1);
    await click("Delete");
    ({ nodes } = await saved());
    expect(nodes.map((node) => node.x)).toEqual([0, 320]);
  });

  it("offers the same actions on a right-click", async () => {
    const { saved } = await openBoard({ nodes: [boardNode("a", { x: 100, y: 100 }), boardNode("b", { x: 400, y: 100 })] });
    const group = Konva.stages.at(-1)!.find<Konva.Group>("Group").find((item) => item.x() === 400 && item.width() === 100)!;
    act(() => { group.fire("contextmenu", { evt: new MouseEvent("contextmenu", { clientX: 410, clientY: 110 }) }, true); });
    expect(isSelected()).toEqual([false, true]);
    const menu = screen.getByRole("menu", { name: "Selection" });
    await act(async () => { fireEvent.click(within(menu).getByText("Delete")); });
    expect(screen.queryByRole("menu", { name: "Selection" })).toBeNull();
    expect((await saved()).nodes.map((node) => node.id)).toEqual(["a"]);
  });

  it("opens the command palette on a right-click on the empty board", async () => {
    const opened = vi.fn();
    window.addEventListener(PALETTE_OPEN_EVENT, opened);
    await openBoard();
    act(() => { Konva.stages.at(-1)!.fire("contextmenu", { evt: new MouseEvent("contextmenu", { clientX: 5, clientY: 6 }), target: Konva.stages.at(-1) }); });
    window.removeEventListener(PALETTE_OPEN_EVENT, opened);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("copies the prompt, and says so when it cannot", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    await openBoard({ nodes: [image("a", { prompt: "a fox" })] });
    await select(0);
    await more("Copy prompt");
    expect(writeText).toHaveBeenCalledWith("a fox");
    expect(status()).toBe("Prompt copied.");
    await more("Copy prompt");
    expect(status()).toBe("Could not copy the prompt.");
  });

  it("loads the prompt and model of an image, unless its workflow is gone", async () => {
    await openBoard({ nodes: [image("a", { prompt: "a fox", generationId: "g" })] });
    await select(0);
    mocks.getGeneration.mockResolvedValueOnce(generation("g", { workflowUsed: "removed" }));
    await more("Load prompt and model");
    expect(status()).toContain("The saved workflow is unavailable");
    mocks.getGeneration.mockResolvedValueOnce(generation("g", { prompt: "a fox" }));
    await more("Load prompt and model");
    await waitFor(() => expect(prompt()!.value).toBe("a fox"));
  });

  it("opens an image's history in the library, once", async () => {
    await openBoard({ nodes: [image("a", { generationId: "g", asset: asset("x") })] });
    await select(0);
    await click("History");
    expect(library().openHistory).toEqual({ id: "g", assetId: "x" });
    await act(async () => library().onClose());
    await command("toggle-library");
    expect(library().openHistory).toBeUndefined();
  });
});

describe("cropping", () => {
  it("puts the prompt bar away until it is done", async () => {
    await openBoard({ nodes: [image("a")] });
    await select(0);
    await click("Crop");
    expect(prompt()).toBeNull();
    await click(/cancel/i);
    expect(prompt()).toBeTruthy();
  });

  it.each([
    ["the image is deleted", () => key("Delete")],
    ["everything is selected", () => key("a", { metaKey: true })],
  ])("ends when %s, instead of leaving the board locked", async (_name, act) => {
    await openBoard({ nodes: [image("a"), image("b", { x: 500 })] });
    await select(0);
    await click("Crop");
    await act();
    expect(prompt()).toBeTruthy();
  });
});

describe("bringing things in", () => {
  const files = (...items: File[]) => ({ files: items, getData: () => "" });

  it("places an item dragged from the library where it was dropped", async () => {
    const { area, saved } = await openBoard();
    const item = { generation: generation("g"), asset: asset("asset-g") };
    setDraggedLibraryItem(item);
    const payload = encodeLibraryDrag({ generationId: "g", assetId: "asset-g" });
    await act(async () => { fireEvent.dragOver(area, { dataTransfer: {} }); });
    await drop(area, { files: [], getData: (type: string) => (type === LIBRARY_DRAG_MIME ? payload : "") }, 600, 300);
    await waitFor(() => expect(objects()).toHaveLength(1));
    const [node] = (await saved()).nodes;
    expect(node).toMatchObject({ generationId: "g", src: "asset:asset-g" });
    expect([node!.x + node!.width / 2, node!.y + node!.height / 2]).toEqual([600, 300]);
  });

  it("stores dropped files, and leaves out what it cannot use", async () => {
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined });
    mocks.importMedia.mockResolvedValue(generation("song", { workflowUsed: "import", assets: [asset("song", "audio")] }));
    const { area } = await openBoard();
    await drop(area, files(new File(["x"], "song.mp3", { type: "audio/mpeg" }), new File(["x"], "notes.txt", { type: "text/plain" })), 500, 400);
    await waitFor(() => expect(mocks.importMedia).toHaveBeenCalledTimes(1));
    expect(mocks.importMedia.mock.calls[0]![2]).toBe("song.mp3");
    expect(objects()).toHaveLength(1);
  });

  it("selects an image already on the board instead of placing it twice", async () => {
    await openBoard({ nodes: [image("a", { asset: asset("asset-g") }), image("b", { x: 500 })] });
    await command("toggle-library");
    await act(async () => library().onEdit!({ generation: generation("g"), asset: asset("asset-g") }));
    expect(isSelected()).toEqual([true, false]);
    expect(screen.queryByTestId("library")).toBeNull();
    await command("toggle-library");
    await act(async () => library().onPlace({ generation: generation("new"), asset: asset("asset-new") }));
    await waitFor(() => expect(isSelected()).toEqual([false, false, true]));
  });

  it("writes a starter prompt once", async () => {
    const onStarterPromptUsed = vi.fn();
    await openBoard({}, { starterPrompt: "a lighthouse", onStarterPromptUsed });
    await waitFor(() => expect(prompt()!.value).toBe("a lighthouse"));
    expect(onStarterPromptUsed).toHaveBeenCalledTimes(1);
  });
});

describe("the agent panel", () => {
  const open = () => click("Open the canvas agent");
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message the agent" });
  const send = async (text: string) => {
    fireEvent.change(box(), { target: { value: text } });
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
  };

  it("keeps working while it is closed, and can be stopped when reopened", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    mocks.stream.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ start(c) { controller = c; }, cancel })));
    await openBoard();
    await open();
    await send("Plan a campaign");
    await click("Close the agent");
    expect(localStorage.getItem("imgimg.canvas.agentOpen.v2")).toBe("false");
    await act(async () => controller.enqueue(new TextEncoder().encode(`data:{"content":"First, "}\n\n`)));
    expect(cancel).not.toHaveBeenCalled();
    await open();
    expect(screen.getByText("First,")).toBeTruthy();
    await click("Stop the agent");
    expect(cancel).toHaveBeenCalled();
  });

  it("keeps an unsent message when it is closed", async () => {
    await openBoard();
    await open();
    fireEvent.change(box(), { target: { value: "half a thought" } });
    await click("Close the agent");
    expect(screen.queryByRole("textbox", { name: "Message the agent" })).toBeNull();
    await open();
    expect(box().value).toBe("half a thought");
  });

  it("stops when the board is left", async () => {
    const cancel = vi.fn();
    mocks.stream.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ cancel })));
    const { unmount } = await openBoard();
    await open();
    await send("Plan a campaign");
    unmount();
    await waitFor(() => expect(cancel).toHaveBeenCalled());
  });

  it("ends a crop when it deletes the image being cropped", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    mocks.stream.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ start(c) { controller = c; } })));
    await openBoard({ nodes: [image("a")] });
    await open();
    await send("Remove it");
    await select(0);
    await click("Crop");
    const call = { id: "1", type: "function", function: { name: "delete_nodes", arguments: JSON.stringify({ node_ids: ["a"] }) } };
    await act(async () => {
      controller.enqueue(new TextEncoder().encode(`data:${JSON.stringify({ tool_call: call })}\n\ndata:{"finish_reason":"stop"}\n\n`));
      controller.close();
    });
    await waitFor(() => expect(objects()).toHaveLength(0));
    expect(prompt()).toBeTruthy();
  });
});
