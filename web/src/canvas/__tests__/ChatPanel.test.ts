// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowSummary } from "../../api";
import { ChatPanel } from "../ChatPanel";
import type { RunRequest } from "../gen/runPlan";
import type { RunOutcome } from "../gen/useCanvasGenerate";
import type { CanvasTools } from "../tools/useCanvasTools";
import type { CanvasNode, ChatMessage } from "../types";
import { boardNode, renderOnBoard, type Board } from "./board";

type Turn = { canvasWorkflowId: string; messages: any[]; canvasContext: any[]; providerModelId?: string };
type AgentEvent = Record<string, unknown>;

const api = vi.hoisted(() => ({
  stream: vi.fn(),
  generate: vi.fn(),
  listThreads: vi.fn(),
  getThread: vi.fn(),
  saveThread: vi.fn(),
  deleteThread: vi.fn(),
  readImage: vi.fn(),
}));
vi.mock("../../client", () => ({
  streamCanvasChat: api.stream,
  createGeneration: api.generate,
  searchProviderModels: async () => ({ models: [], nextCursor: null }),
}));
vi.mock("../../tauri-api", () => ({
  isTauri: () => true,
  getCanvasState: async () => undefined,
  saveCanvasState: async () => undefined,
  openExternalUrl: async () => undefined,
  listChatThreads: api.listThreads,
  getChatThread: api.getThread,
  saveChatThread: api.saveThread,
  deleteChatThread: api.deleteThread,
}));
vi.mock("../ImageNode", () => ({ prefetchCanvasImages: async () => {} }));
vi.mock("../gen/referenceImages", () => ({
  nodeImageDataUrl: api.readImage,
  downscaledDataUrl: async (url: string) => `${url}-small`,
}));

/** A reply whose events the test sends one by one, in the form the app's own bridge uses. */
function openReply() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const cancelled = vi.fn();
  const response = new Response(new ReadableStream<Uint8Array>({ start(c) { controller = c; }, cancel: cancelled }));
  return {
    response,
    cancelled,
    send: (event: AgentEvent) => act(async () => { controller.enqueue(encoder.encode(`data:${JSON.stringify(event)}\n\n`)); }),
    finish: () => act(async () => {
      controller.enqueue(encoder.encode(`data:${JSON.stringify({ finish_reason: "stop" })}\n\n`));
      controller.close();
    }),
  };
}

function reply(...events: AgentEvent[]) {
  return new Response([...events, { finish_reason: "stop" }].map((event) => `data:${JSON.stringify(event)}\n\n`).join(""));
}
/** What the bridge sends when the provider refuses the request. */
const refusal = (message: string) => new Response(`data:${JSON.stringify({ message })}\n\n`);
const says = (content: string) => reply({ content });
let calls = 0;
const call = (name: string, args: Record<string, unknown>) => ({
  tool_call: { id: `call-${++calls}`, type: "function", function: { name, arguments: JSON.stringify(args) } },
});

const workflows = [{ id: "flux", label: "Flux", engine: "comfyui", outputMode: "single_image" }] as WorkflowSummary[];
const draw = (prompt: string) => call("generate_image", { workflow_id: "flux", prompt });
const image = (id: string, overrides: Partial<CanvasNode> = {}) => boardNode(id, { type: "image", src: `${id}.png`, ...overrides });
const started: RunOutcome = { ok: true, started: 1, failed: 0, generationIds: ["g1"], nodeIds: ["n1"], plan: {} as never };

async function openPanel({ nodes = [], messages = [], ...props }: { nodes?: CanvasNode[]; messages?: ChatMessage[] } & Partial<React.ComponentProps<typeof ChatPanel>> = {}) {
  const runGeneration = vi.fn(async (_request: RunRequest): Promise<RunOutcome> => started);
  const runTool = vi.fn(async (): Promise<RunOutcome> => started);
  const tools = { models: { edit: null, video: null, upscale: null }, runTool } as unknown as CanvasTools;
  const onRegisterGeneration = vi.fn();
  const onEngineChange = vi.fn();
  let open = false;
  const board = await renderOnBoard((current: Board) => open && createElement(ChatPanel, {
    apiBaseUrl: "", canvasWorkflowId: "canvas", selectedModelId: "model", models: [], workflows, assetUrl: () => "", tools,
    onRegisterGeneration, onEngineChange, runGeneration, onClose: () => undefined, activeEngine: "comfyui", engines: ["comfyui"],
    pinnedReplicateModels: [], onPinReplicateModel: () => undefined, onUnpinReplicateModel: () => undefined,
    onLoadingNode: (action, data) => current.dispatch(action === "add"
      ? { type: "ADD_NODE", node: data }
      : { type: "UPDATE_NODE", id: data.id, updates: data.updates, transient: true }),
    ...props,
  }), nodes);
  open = true;
  board.dispatch({ type: "LOAD_THREAD", threadId: null, messages });
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message the agent" });
  const send = async (text: string) => {
    fireEvent.change(input, { target: { value: text } });
    await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
  };
  const toolCalls = () => board.state.chatMessages.flatMap((message) => message.toolCalls ?? []);
  return { board, input, send, toolCalls, runGeneration, runTool, tools, onRegisterGeneration, onEngineChange };
}

const turns = () => api.stream.mock.calls.map(([, body]) => body as Turn);
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const option = async (name: string | RegExp) => {
  await click("Agent options");
  fireEvent.click(within(screen.getByRole("menu")).getByText(name));
  await click("Agent options");
};
const idle = () => waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeTruthy());
const chat = (role: ChatMessage["role"], content: string, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id: `${role}-${content}`, role, content, createdAt: 0, ...extra });

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = () => undefined;
  api.stream.mockReset().mockImplementation(async () => says("Done."));
  let jobs = 0;
  api.generate.mockReset().mockImplementation(async () => ({ generationId: `gen-${++jobs}`, jobId: `job-${jobs}`, queuePosition: null }));
  api.listThreads.mockReset().mockResolvedValue([]);
  api.getThread.mockReset().mockResolvedValue(null);
  api.saveThread.mockReset().mockResolvedValue(undefined);
  api.deleteThread.mockReset().mockResolvedValue(undefined);
  api.readImage.mockReset().mockImplementation(async (_base: string, node: CanvasNode) => `data:${node.id}`);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("talking to the agent", () => {
  it("sends on Enter with the board described, and shows the reply as it arrives", async () => {
    const stream = openReply();
    api.stream.mockResolvedValueOnce(stream.response);
    const { board, input, send } = await openPanel({ nodes: [boardNode("a", { text: "Hi" })] });
    board.dispatch({ type: "SELECT_NODE", id: "a" });
    await send("  Tidy up  ");
    expect(input.value).toBe("");
    expect(input.disabled).toBe(true);
    expect(screen.getByText("Thinking...")).toBeTruthy();
    expect(turns()[0]).toMatchObject({ canvasWorkflowId: "canvas", messages: [{ role: "user", content: "Tidy up" }] });
    expect(turns()[0]!.canvasContext).toMatchObject([{ id: "__viewport__" }, { id: "a", text: "Hi", selected: true }]);

    await stream.send({ content: "On " });
    await stream.send({ content: "it." });
    expect(screen.getByText("On it.")).toBeTruthy();
    expect(screen.queryByText("Thinking...")).toBeNull();
    await stream.finish();
    await idle();

    await send("Thanks");
    expect(turns()[1]!.messages).toEqual([
      { role: "user", content: "Tidy up" }, { role: "assistant", content: "On it." }, { role: "user", content: "Thanks" },
    ]);
  });

  it("does not send an empty message, on Shift+Enter, or while an input method is using Enter", async () => {
    const { input } = await openPanel();
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "日本" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(api.stream).not.toHaveBeenCalled();
    expect(input.value).toBe("日本");
  });

  it("stops a reply and keeps what had arrived", async () => {
    const stream = openReply();
    api.stream.mockResolvedValueOnce(stream.response);
    const { board, send } = await openPanel();
    await send("Tell me a story");
    await stream.send({ content: "Once upon" });
    await click("Stop the agent");
    await idle();
    expect(stream.cancelled).toHaveBeenCalled();
    expect(board.state.chatMessages.at(-1)!.content).toBe("Once upon\n\nStopped.");
  });

  it("can be stopped while it is still reading the selected images", async () => {
    let read!: (url: string) => void;
    api.readImage.mockReturnValueOnce(new Promise((resolve) => { read = resolve; }));
    const { board, send } = await openPanel({ nodes: [image("a")] });
    board.dispatch({ type: "SELECT_NODE", id: "a" });
    await send("What is this?");
    await click("Stop the agent");
    await act(async () => read("data:a"));
    await idle();
    expect(api.stream).not.toHaveBeenCalled();
    expect(board.state.chatMessages.at(-1)!.content).toBe("Stopped.");
  });

  it("marks a reply that was cut off", async () => {
    api.stream.mockResolvedValueOnce(new Response(`data:${JSON.stringify({ content: "Half a" })}\n\n`));
    const { board, send } = await openPanel();
    await send("Hi");
    await idle();
    expect(board.state.chatMessages.at(-1)!.content).toContain("Response may be incomplete");
  });

  it("offers a retry when the provider refuses, and answers in place of the error", async () => {
    api.stream.mockResolvedValueOnce(refusal("No API key"));
    const { board, send } = await openPanel();
    await send("Hi");
    expect(await screen.findByText("No API key")).toBeTruthy();
    await click("Retry");
    await idle();
    expect(turns()[1]!.messages).toEqual([{ role: "user", content: "Hi" }]);
    expect(board.state.chatMessages.map((message) => message.content)).toEqual(["Hi", "Done."]);
  });

  it("can dismiss an error", async () => {
    api.stream.mockRejectedValueOnce(new Error("offline"));
    const { board, send } = await openPanel();
    await send("Hi");
    expect(await screen.findByText("offline")).toBeTruthy();
    await click("Dismiss");
    expect(board.state.chatMessages).toHaveLength(1);
  });
});

describe("showing images to the agent", () => {
  const seen = (turn: Turn) => {
    const content = turn.messages.at(-1).content;
    return Array.isArray(content) ? content.filter((part) => part.type === "image_url").map((part) => part.image_url.url) : [];
  };

  it("attaches small copies of the selected images, unless switched off", async () => {
    const { board, send } = await openPanel({ nodes: [image("a"), image("b"), boardNode("shape")] });
    board.dispatch({ type: "SELECT_NODES", ids: ["a", "shape"] });
    expect(screen.getByText(/can see the selected image/)).toBeTruthy();
    await send("Look");
    await idle();
    expect(seen(turns()[0]!)).toEqual(["data:a-small"]);
    await option("Let the agent see selected images");
    await send("Again");
    await idle();
    expect(seen(turns()[1]!)).toEqual([]);
  });

  it("goes on without the images when the model cannot read them, and keeps working", async () => {
    api.stream
      .mockResolvedValueOnce(refusal("This model does not support images"))
      .mockResolvedValueOnce(reply(call("add_text_note", { text: "Seen" })));
    const { board, send } = await openPanel({ nodes: [image("a")] });
    board.dispatch({ type: "SELECT_NODE", id: "a" });
    await send("Label this");
    await waitFor(() => expect(turns()).toHaveLength(3));
    await idle();
    expect(turns().map(seen)).toEqual([["data:a-small"], [], []]);
    expect(board.state.chatMessages.map((message) => message.role)).toEqual(["user", "system", "assistant", "assistant"]);
    expect(screen.getByText(/could not read the attached images/)).toBeTruthy();
  });

  it("does not blame the images when the request fails without them too", async () => {
    api.stream.mockImplementation(async () => refusal("No API key"));
    const { board, send } = await openPanel({ nodes: [image("a")] });
    board.dispatch({ type: "SELECT_NODE", id: "a" });
    await send("Look");
    expect(await screen.findByText("No API key")).toBeTruthy();
    expect(screen.queryByText(/could not read the attached images/)).toBeNull();

    // A retry still shows the agent what was selected.
    api.stream.mockImplementation(async () => says("A cat."));
    await click("Retry");
    await idle();
    expect(seen(turns().at(-1)!)).toEqual(["data:a-small"]);
  });
});

describe("board changes the agent makes", () => {
  it("are made at once, and reported back for the next step", async () => {
    api.stream.mockResolvedValueOnce(reply(
      { content: "Tidying." },
      call("move_nodes", { moves: [{ node_id: "a", x: 300, y: 40 }] }),
      call("delete_nodes", { node_ids: ["b", "unknown"] }),
      call("resize_nodes", { node_ids: ["a"], target: "small" }),
      call("arrange_nodes", { node_ids: ["c", "d"], arrangement: "align_left" }),
    ));
    const { board, send, toolCalls } = await openPanel({ nodes: [
      boardNode("a"), boardNode("b"), boardNode("c", { x: 500, y: 500 }), boardNode("d", { x: 700, y: 700 }),
    ] });
    await send("Tidy up");
    await waitFor(() => expect(turns()).toHaveLength(2));
    await idle();
    expect(board.state.nodes.map((node) => node.id)).toEqual(["a", "c", "d"]);
    expect(board.node("a")).toMatchObject({ x: 300, y: 40 });
    expect(board.node("d")!.x).toBe(500);
    expect(toolCalls().map((item) => item.status)).toEqual(["completed", "completed", "completed", "completed"]);
    const [, assistant, ...results] = turns()[1]!.messages;
    expect(assistant.tool_calls).toHaveLength(4);
    expect(results.map((result: any) => JSON.parse(result.content))).toMatchObject([{ movedCount: 1 }, { deletedCount: 1 }, { resizedCount: 1 }, { arrangedCount: 2 }]);
  });

  it("does not stack notes and frames added in one step", async () => {
    api.stream.mockResolvedValueOnce(reply(
      call("add_text_note", { text: "One" }), call("add_text_note", { text: "Two", color: "pink" }),
      call("create_frame", { title: "Ideas", width: 200, height: 150 }),
    ));
    const { board, send } = await openPanel({ nodes: [boardNode("a")] });
    await send("Two notes");
    await waitFor(() => expect(board.state.nodes).toHaveLength(4));
    await idle();
    expect(new Set(board.state.nodes.map((node) => `${node.x},${node.y}`)).size).toBe(4);
    expect(board.state.nodes.map((node) => node.stickyColor)).toEqual([undefined, "yellow", "pink", undefined]);
  });

  it("frames existing items", async () => {
    api.stream.mockResolvedValueOnce(reply(call("create_frame", { title: "Set", node_ids: ["a", "b"] })));
    const { board, send } = await openPanel({ nodes: [boardNode("a"), boardNode("b", { x: 200 })] });
    await send("Group these");
    await idle();
    const frame = board.state.nodes.find((node) => node.type === "frame")!;
    expect(frame).toMatchObject({ title: "Set", x: -40, y: -70, width: 380, height: 210 });
    expect(board.node("a")!.parentFrameId).toBe(frame.id);
    expect(board.node("b")!.parentFrameId).toBe(frame.id);
  });

  it("frames items where the same reply moved them", async () => {
    api.stream.mockResolvedValueOnce(reply(
      call("move_nodes", { moves: [{ node_id: "a", x: 1000, y: 1000 }] }), call("create_frame", { title: "Set", node_ids: ["a"] }),
    ));
    const { board, send } = await openPanel({ nodes: [boardNode("a")] });
    await send("Move and frame it");
    await idle();
    expect(board.state.nodes.find((node) => node.type === "frame")).toMatchObject({ x: 960, y: 930, width: 180, height: 210 });
  });

  it("tells the agent what went wrong", async () => {
    api.stream.mockResolvedValueOnce(reply(call("delete_nodes", { node_ids: ["gone"] }), call("dance", {})));
    const { send, toolCalls } = await openPanel();
    await send("Delete it");
    await waitFor(() => expect(turns()).toHaveLength(2));
    await idle();
    expect(toolCalls().map((item) => item.result?.error)).toEqual(["delete_nodes did not include any existing nodes", "Unknown tool: dance"]);
    expect(turns()[1]!.messages.at(-1).content).toContain("Unknown tool");
  });

  it("stay in the conversation when they are undone", async () => {
    api.stream.mockResolvedValueOnce(reply(call("add_text_note", { text: "One" })));
    const { board, send, toolCalls } = await openPanel();
    await send("A note");
    await waitFor(() => expect(turns()).toHaveLength(2));
    await idle();
    board.dispatch({ type: "UNDO" });
    expect(board.state.nodes).toHaveLength(0);
    expect(screen.getByText("Done.")).toBeTruthy();
    expect(toolCalls().map((item) => item.status)).toEqual(["completed"]);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("pause after eight steps in a row", async () => {
    api.stream.mockImplementation(async () => reply(call("add_text_note", { text: "More" })));
    const { board, send } = await openPanel();
    await send("Keep going");
    expect(await screen.findByText(/Paused after 8 automatic steps/)).toBeTruthy();
    expect(turns()).toHaveLength(9);
    expect(board.state.nodes).toHaveLength(9);
  });
});

describe("approving generations", () => {
  it("waits for approval, then starts the job and reports it", async () => {
    api.stream.mockResolvedValueOnce(reply(draw("a red fox")));
    const { board, send, toolCalls, onRegisterGeneration } = await openPanel();
    await send("Draw a fox");
    await idle();
    expect(screen.getByText("a red fox")).toBeTruthy();
    expect(api.generate).not.toHaveBeenCalled();
    await click("Approve");
    await waitFor(() => expect(turns()).toHaveLength(2));
    await idle();
    expect(api.generate).toHaveBeenCalledTimes(1);
    expect(api.generate.mock.calls[0]![1]).toMatchObject({ workflowId: "flux", prompt: "a red fox", modelId: "model" });
    expect(onRegisterGeneration).toHaveBeenCalledWith(expect.objectContaining({ generationId: "gen-1", jobId: "job-1" }));
    expect(board.state.nodes).toMatchObject([{ loadingStatus: "running", generationId: "gen-1", loadingLabel: "a red fox" }]);
    expect(toolCalls()[0]!.result).toEqual({ generationId: "gen-1", nodeId: board.state.nodes[0]!.id });
  });

  it("starts nothing when rejected, and tells the agent next time", async () => {
    api.stream.mockResolvedValueOnce(reply(draw("a fox")));
    const { send } = await openPanel();
    await send("Draw a fox");
    await idle();
    await click("Reject");
    expect(api.generate).not.toHaveBeenCalled();
    expect(turns()).toHaveLength(1);
    await send("A cat instead");
    expect(JSON.parse(turns()[1]!.messages[2].content)).toMatchObject({ rejected: true });
  });

  it("removes the placeholder when the job cannot start", async () => {
    api.stream.mockResolvedValueOnce(reply(draw("a fox")));
    api.generate.mockRejectedValueOnce({ error: "Out of credit", kind: "provider" }); // as the backend sends it
    const { board, send, toolCalls } = await openPanel();
    await send("Draw a fox");
    await idle();
    await click("Approve");
    await idle();
    expect(board.state.nodes).toHaveLength(0);
    expect(toolCalls()[0]).toMatchObject({ status: "failed", result: { error: "Out of credit" } });
  });

  it("runs straight away when asked not to ask, apart and inside the agent's new frame", async () => {
    api.stream.mockResolvedValueOnce(reply(call("create_frame", { title: "Foxes" }), draw("a fox"), draw("a cub")));
    const { board, send } = await openPanel();
    await option("Generate without asking first");
    await send("Draw foxes");
    await waitFor(() => expect(turns()).toHaveLength(2));
    await idle();
    const frame = board.state.nodes.find((node) => node.type === "frame")!;
    const images = board.state.nodes.filter((node) => node.generationId);
    expect(images.map((node) => node.parentFrameId)).toEqual([frame.id, frame.id]);
    expect(images[0]!.x !== images[1]!.x || images[0]!.y !== images[1]!.y).toBe(true);
  });

  it("edits, animates and runs tools on existing images", async () => {
    api.stream.mockResolvedValueOnce(reply(
      call("edit_image", { node_ids: ["a"], instruction: "make it blue" }),
      call("generate_video", { prompt: "it runs", reference_node_id: "a" }),
      call("apply_tool", { tool_id: "relight", node_id: "a" }),
    ));
    const target = { workflow: { id: "edit", label: "Edit", engine: "comfyui" } };
    const { send, toolCalls, runGeneration, runTool, tools } = await openPanel({ nodes: [image("a")] });
    await send("Work on this");
    await idle();
    const approve = async () => { await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Approve" })[0]!); }); };
    // Nothing to edit with yet.
    await approve();
    expect(toolCalls()[0]).toMatchObject({ status: "failed", result: { error: expect.stringContaining("No image-editing model is set") } });
    Object.assign(tools.models, { video: target });
    await approve();
    expect(runGeneration.mock.calls[0]![0]).toMatchObject({ prompt: "it runs", targets: [target], referenceNodes: [{ id: "a" }] });
    await approve();
    expect(runTool).toHaveBeenCalledWith(expect.objectContaining({ id: "relight" }), expect.objectContaining({ id: "a" }), undefined);
    expect(toolCalls().map((item) => item.status)).toEqual(["failed", "completed", "completed"]);
  });

  it("leaves unanswered and unfinished steps out of what it sends", async () => {
    // Providers refuse a request with a tool call that has no result, or an empty reply.
    const step = (id: string, status: "pending" | "executing") => ({ id, name: "generate_image", arguments: {}, status });
    const { send } = await openPanel({ messages: [
      chat("user", "Draw"), chat("assistant", "", { toolCalls: [step("1", "pending")] }),
      chat("user", "Go on"), chat("assistant", "Working", { toolCalls: [step("2", "executing")] }),
    ] });
    await send("Hello?");
    expect(turns()[0]!.messages).toEqual([
      { role: "user", content: "Draw" }, { role: "user", content: "Go on" }, { role: "assistant", content: "Working" }, { role: "user", content: "Hello?" },
    ]);
  });
});

describe("conversations", () => {
  const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const finished = { id: "t", name: "add_text_note", arguments: { text: "x" }, status: "completed" as const, result: { success: true } };

  it("are saved once, under the same id each time the board is opened", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const messages = [chat("user", "Draw a fox"), chat("assistant", "Sure")];
    await openPanel({ messages });
    await settle(1600);
    cleanup();
    await openPanel({ messages });
    await settle(1600);
    const saved = api.saveThread.mock.calls.map(([thread]) => thread);
    expect(saved).toMatchObject([{ title: "Draw a fox" }, { title: "Draw a fox" }]);
    expect(saved[1].id).toBe(saved[0].id);
  });

  it("are saved before a new one is started", async () => {
    const { board, send } = await openPanel();
    await send("Remember this");
    await idle();
    await click("New conversation");
    await click("New Thread");
    expect(board.state.chatMessages).toHaveLength(0);
    expect(api.saveThread).toHaveBeenCalledTimes(1);
    expect(api.saveThread.mock.calls[0]![0].messages.map((message: ChatMessage) => message.content)).toEqual(["Remember this", "Done."]);
  });

  it("can be reopened without the agent starting work by itself", async () => {
    api.listThreads.mockResolvedValue([{ id: "old", title: "Old one", updatedAt: "2026-01-01" }]);
    api.getThread.mockResolvedValue({ id: "old", messages: [chat("user", "Note it"), chat("assistant", "", { toolCalls: [finished] })] });
    const { board, send } = await openPanel({ messages: [chat("user", "Hi"), chat("assistant", "Hello")] });
    await click("Earlier conversations");
    await act(async () => { fireEvent.click(await screen.findByText("Old one")); });
    expect(board.state.activeThreadId).toBe("old");
    expect(api.saveThread).toHaveBeenCalledTimes(1);
    expect(api.stream).not.toHaveBeenCalled();
    await send("Go on");
    expect(turns()[0]!.messages).toHaveLength(4);
  });

  it("cannot be switched while the agent is working", async () => {
    const stream = openReply();
    api.stream.mockResolvedValueOnce(stream.response);
    api.listThreads.mockResolvedValue([{ id: "old", title: "Old one", updatedAt: "2026-01-01" }]);
    const { send } = await openPanel();
    await send("Work");
    await click("Earlier conversations");
    await act(async () => { fireEvent.click(await screen.findByText("Old one")); });
    expect(api.getThread).not.toHaveBeenCalled();
    await stream.finish();
  });

  it("can be deleted", async () => {
    api.listThreads.mockResolvedValueOnce([{ id: "old", title: "Old one", updatedAt: "2026-01-01" }]);
    const { board } = await openPanel();
    board.dispatch({ type: "LOAD_THREAD", threadId: "old", messages: [chat("user", "Hi")] });
    await click("Earlier conversations");
    await act(async () => { fireEvent.click(await screen.findByTitle("Delete thread")); });
    expect(api.deleteThread).toHaveBeenCalledWith("old");
    expect(board.state.chatMessages).toHaveLength(0);
    expect(await screen.findByText("No earlier conversations yet")).toBeTruthy();
  });
});

describe("options", () => {
  it("are remembered", async () => {
    await openPanel();
    await option("Generate without asking first");
    await option("Show what each step did");
    await option("Text size");
    cleanup();
    await openPanel();
    await click("Agent options");
    const item = (name: RegExp) => screen.getByRole("menuitemcheckbox", { name });
    expect(item(/without asking/).getAttribute("aria-checked")).toBe("true");
    expect(item(/each step/).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/^14px/)).toBeTruthy();
  });

  it("switch provider, and forget the model that belonged to the old one", async () => {
    const { board, onEngineChange } = await openPanel({ engines: ["comfyui", "fal"] });
    board.dispatch({ type: "SET_PROVIDER_MODEL", modelId: "some/model" });
    await option("Fal");
    expect(onEngineChange).toHaveBeenCalledWith("fal");
    expect(board.state.selectedProviderModelId).toBeNull();
  });

  it("change the width by dragging, within limits", async () => {
    const { board } = await openPanel();
    const panel = board.container.querySelector<HTMLElement>(".select-text")!;
    fireEvent.mouseDown(panel.firstElementChild!, { clientX: 500 });
    fireEvent.mouseMove(document, { clientX: 400 });
    expect(panel.style.width).toBe("480px");
    fireEvent.mouseMove(document, { clientX: -900 });
    fireEvent.mouseUp(document);
    expect(panel.style.width).toBe("700px");
    expect(localStorage.getItem("imgimg.canvas.chatPanelWidth")).toBe("700");
  });
});
