// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { CanvasProvider, useCanvas } from "../CanvasProvider";

const boards = new Map<string, unknown>();
vi.mock("../../tauri-api", () => ({
  isTauri: () => true,
  getCanvasState: async (id: string) => boards.get(id),
  saveCanvasState: async (data: { gameId: string }) => {
    await Promise.resolve();
    boards.set(data.gameId, structuredClone(data));
  },
}));

vi.mock("../ImageNode", () => ({ prefetchCanvasImages: async () => {} }));

const slot = {
  id: "cell", x: 80, y: 15, width: 320, height: 320, naturalWidth: 320, naturalHeight: 320,
  zIndex: 1, loadingStatus: "queued" as const, sourceNodeId: "input", parentFrameId: "grid",
};
const bind = {
  type: "UPDATE_NODE" as const, id: slot.id, transient: true,
  updates: { generationId: "job", loadingStatus: "running" as const },
};

async function openBoard(canvasId: string) {
  const hook = renderHook(() => useCanvas(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      createElement(CanvasProvider, { canvasId, apiBaseUrl: "", currentUser: null, children })
    ),
  });
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

describe("canvas generation placement", () => {
  it("flushes a quick switch, preserving failed cells and excluding transient imports", async () => {
    const board = await openBoard("quick");
    const { dispatch } = board.result.current;
    act(() => {
      dispatch({ type: "ADD_NODE", node: { ...slot, generationId: "job" } });
      dispatch({ type: "ADD_NODE", node: { ...slot, id: "bad", generationId: "failed", loadingStatus: "failed", loadingLabel: "Interrupted" } });
      dispatch({ type: "ADD_NODE", node: { ...slot, id: "drop", loadingStatus: "running" } });
    });
    board.unmount();
    const restored = await openBoard("quick");
    expect(restored.result.current.state.nodes).toMatchObject([
      { ...slot, generationId: "job" }, { id: "bad", loadingStatus: "failed", loadingLabel: "Interrupted" },
    ]);
    restored.unmount();
  });

  it("updates a retry in place after leaving the board, ignoring a removed slot", async () => {
    const board = await openBoard("retry");
    const { dispatch } = board.result.current;
    act(() => {
      dispatch({ type: "ADD_NODE", node: { ...slot, generationId: "previous", loadingStatus: "failed" } });
      dispatch({ type: "ADD_NODE", node: { ...slot, id: "removed" } });
      dispatch({ type: "REMOVE_NODE", id: "removed" });
    });
    board.unmount();
    dispatch(bind);
    dispatch({ ...bind, id: "removed" });
    const restored = await openBoard("retry");
    expect(restored.result.current.state.nodes).toMatchObject([{ ...slot, ...bind.updates }]);
    restored.unmount();
  });

  it.each([false, true])("routes late acknowledgements to their original board (already reopened %s)", async (reopen) => {
    const id = "late-" + reopen;
    const board = await openBoard(id);
    const { dispatch } = board.result.current;
    act(() => dispatch({ type: "ADD_NODE", node: slot }));
    board.unmount();
    let restored = reopen ? await openBoard(id) : null;
    act(() => dispatch(bind));
    restored ??= await openBoard(id);
    await waitFor(() => expect(restored!.result.current.state.nodes).toMatchObject([{ id: slot.id, x: slot.x, y: slot.y, parentFrameId: slot.parentFrameId, ...bind.updates }]));
    restored.unmount();
    await waitFor(() => expect(boards.get(id)).toMatchObject({ nodes: [{ generationId: "job" }] }));
  });
});
