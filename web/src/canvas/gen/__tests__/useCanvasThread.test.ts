// @vitest-environment jsdom
import { useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createIterateThread, type IterateThread } from "../../../iterate/iterateState";
import type { CanvasNode } from "../../types";
import { planRun, type RunRequest } from "../runPlan";
import type { RunOutcome } from "../useCanvasGenerate";
import { useCanvasThread } from "../useCanvasThread";

const source: CanvasNode = {
  id: "source", type: "image", src: "/source.png", x: 0, y: 0, width: 100, height: 100, zIndex: 0,
  naturalWidth: 100, naturalHeight: 100,
  asset: { id: "asset", generationId: "parent", type: "image", url: "/source.png", itemIndex: null, createdAt: "" },
};
const output: CanvasNode = { ...source, id: "slot", asset: undefined, generationId: "g", src: "/out.png" };
const request: RunRequest = {
  prompt: "make it [COLOR]", variableValues: { COLOR: ["red"] }, referenceNodes: [source],
  targets: [{ workflow: { id: "flux", label: "Flux", outputMode: "single_image", supportsImageInput: true,
    ui: { aspectRatio: true, batchSize: false } }, providerModelId: null }],
};

function mount(initial: IterateThread[] = []) {
  const selectImage = vi.fn();
  const run = vi.fn(async (input: RunRequest): Promise<RunOutcome> => ({
    ok: true, started: 1, failed: 0, generationIds: ["g"], nodeIds: ["slot"],
    plan: planRun(input, { nodes: [source], viewport: { x: 0, y: 0, scale: 1 }, newId: () => "slot" }),
  }));
  const hook = renderHook((nodes: CanvasNode[]) => {
    const [threads, setThreads] = useState(initial);
    const thread = useCanvasThread({
      threads, setThreads, status: "ready", activeThreadId: "", setActiveThreadId: vi.fn(),
    }, nodes, selectImage, run);
    return { ...thread, threads };
  }, { initialProps: [source, { ...output, loadingStatus: "running" }] as CanvasNode[] });
  act(() => hook.result.current.enter(initial[0]?.id ?? ""));
  return { ...hook, selectImage, run };
}

describe("canvas threads", () => {
  it("saves the resolved prompt and reference, then follows the matching completed slot once", async () => {
    const { result, selectImage, rerender } = mount();
    expect(result.current.threads).toEqual([]);
    await act(async () => { await result.current.submit(request); });
    expect(result.current.threads[0].turns).toMatchObject([{ generationId: "g", sourceAssetId: "asset", prompt: "make it red" }]);
    expect(result.current.waiting).toBe(true);
    expect(selectImage).not.toHaveBeenCalled();
    rerender([source, output]);
    rerender([output]);
    expect(selectImage).toHaveBeenCalledOnce();
    expect(selectImage).toHaveBeenCalledWith("slot");
    expect(result.current.waiting).toBe(false);
  });

  it("appends to the saved thread and ignores a replacement in the same slot", async () => {
    const saved = createIterateThread("test");
    const { result, selectImage, rerender } = mount([saved]);
    await act(async () => { await result.current.submit(request); });
    expect(result.current.threads).toMatchObject([{ id: saved.id, turns: [{ generationId: "g" }] }]);
    rerender([{ ...output, generationId: "other" }]);
    expect(selectImage).not.toHaveBeenCalled();
    expect(result.current.waiting).toBe(false);
  });

  it("rejects grids and retains no thread on a failed submission", async () => {
    const { result, run } = mount();
    await act(async () => {
      await result.current.submit({ ...request, variableValues: { COLOR: ["red", "blue"] } });
    });
    expect(run).not.toHaveBeenCalled();
    run.mockResolvedValueOnce({ ok: false, error: "offline" });
    await act(async () => { await result.current.submit(request); });
    expect(result.current.threads).toEqual([]);
  });

  it("does not supply an image to the next text-only turn", async () => {
    const { result, selectImage, rerender } = mount();
    const workflow = { ...request.targets[0].workflow, supportsImageInput: false };
    await act(async () => {
      await result.current.submit({ prompt: "lake", targets: [{ workflow, providerModelId: null }] });
    });
    rerender([output]);
    expect(selectImage).not.toHaveBeenCalled();
    expect(result.current.waiting).toBe(false);
  });
});
