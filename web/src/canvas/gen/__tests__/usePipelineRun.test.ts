// @vitest-environment jsdom
import { useReducer, useRef } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runPipelineStep } from "../../../tauri-api";
import type { Generation, Pipeline } from "../../../types";
import { canvasReducer, initialCanvasState } from "../../canvasReducer";
import { useAutoPlacement } from "../../workspace/useAutoPlacement";
import { useCanvasGenerate } from "../useCanvasGenerate";
import { usePipelineRun } from "../usePipelineRun";

vi.mock("../../../tauri-api", () => ({ isTauri: () => false, runPipelineStep: vi.fn(), getGeneration: vi.fn() }));

const workflow = { id: "edit", label: "Edit", outputMode: "single_image", ui: { aspectRatio: false, batchSize: false } } as const;
const pipeline: Pipeline = {
  id: "flow", name: "Portrait", steps: ["light", "finish"].map((prompt, i) => ({
    prompt, workflowId: "edit", modelKey: "edit", seed: 0, referenceCount: i, width: 640, height: 480,
  })),
};

function job(id: string, status: Generation["status"]): Generation {
  return {
    id, status, jobId: id, workflowUsed: "edit", modelId: "", prompt: id, seed: 0,
    error: null, createdAt: "", updatedAt: "",
    assets: status === "succeeded" ? [{
      id: "asset" + id, generationId: id, type: "image", url: "data:image/png;base64," + id, itemIndex: null, createdAt: "",
    }] : [],
  };
}

function mount() {
  return renderHook((history: Generation[]) => {
    const [{ nodes, viewport }, dispatch] = useReducer(canvasReducer, initialCanvasState);
    const { pipelineStep } = useCanvasGenerate({ nodes, viewport, dispatch, apiBaseUrl: "", onRegisterGeneration: vi.fn() });
    useAutoPlacement({
      nodes, viewport, dispatch, history, loading: false, chatMessages: [], currentUser: null,
      pendingInpaintOps: useRef(new Map()), assetUrl: (asset) => asset.url,
    });
    return { ...usePipelineRun(nodes, [workflow], pipelineStep), nodes };
  }, { initialProps: [job("a", "queued"), job("b", "queued")] });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(runPipelineStep).mockImplementation(async (_id, index) => job(index ? "b" : "a", "queued"));
});

describe("pipeline execution on the board", () => {
  it("waits for the new slot, submits once, and links the previous image to the next edit", async () => {
    const { result, rerender } = mount();
    await act(async () => { result.current.start(pipeline); result.current.start(pipeline); });
    expect(runPipelineStep).toHaveBeenCalledTimes(1);
    expect(runPipelineStep).toHaveBeenCalledWith("flow", 0, "light", undefined, undefined);
    rerender([job("a", "running"), job("b", "queued")]);
    expect(runPipelineStep).toHaveBeenCalledTimes(1);
    rerender([job("a", "succeeded"), job("b", "queued")]);
    await waitFor(() => expect(result.current.nodes[1]?.generationId).toBe("b"));
    expect(runPipelineStep).toHaveBeenLastCalledWith("flow", 1, "finish", undefined, "a");
    const [first, second] = result.current.nodes;
    expect(second.sourceNodeId).toBe(first.id);
    expect(second.x).toBeGreaterThan(first.x);
    rerender([job("a", "succeeded"), job("b", "succeeded")]);
    expect(result.current.message).toMatch(/finished/);
    expect(result.current.running).toBe(false);
    expect(runPipelineStep).toHaveBeenCalledTimes(2);
  });

  it("does not advance after failure, a stop, or leaving the board", async () => {
    for (const reason of ["failure", "stop", "switch"]) {
      vi.mocked(runPipelineStep).mockClear();
      const { result, rerender, unmount } = mount();
      await act(async () => result.current.start(pipeline));
      if (reason === "switch") unmount();
      else {
        if (reason === "stop") act(() => result.current.stop());
        rerender([job("a", reason === "failure" ? "failed" : "succeeded")]);
        expect(result.current.running).toBe(false);
        unmount();
      }
      expect(runPipelineStep).toHaveBeenCalledTimes(1);
    }
  });

  it("uses a selected image for the first edit and respects Stop during image loading", async () => {
    const source = {
      id: "pic", generationId: "import", src: "data:image/png;base64,QQ==",
      x: 0, y: 0, zIndex: 0, width: 100, height: 100, naturalWidth: 100, naturalHeight: 100,
    };
    const single = { ...pipeline, steps: [pipeline.steps[1]] };
    const { result } = mount();
    await act(async () => {
      result.current.start(single, source);
      result.current.stop();
    });
    expect(runPipelineStep).not.toHaveBeenCalled();
    await act(async () => result.current.start(single, source));
    expect(runPipelineStep).toHaveBeenCalledWith("flow", 0, "finish", source.src, source.generationId);
  });

  it("checks every workflow before starting and cleans up rejected submissions", async () => {
    const { result } = mount();
    act(() => result.current.start({ ...pipeline, steps: [pipeline.steps[0], { ...pipeline.steps[1], workflowId: "missing" }] }));
    expect(runPipelineStep).not.toHaveBeenCalled();
    vi.mocked(runPipelineStep).mockRejectedValueOnce(new Error("source missing"));
    await act(async () => result.current.start(pipeline));
    expect(result.current.message).toMatch(/source missing/);
    expect(result.current.nodes).toHaveLength(0);
  });
});
