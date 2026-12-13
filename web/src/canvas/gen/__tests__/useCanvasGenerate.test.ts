// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowSummary } from "../../../api";
import type { Generation } from "../../../types";
import type { CanvasNode } from "../../types";
import { replayGeneration, retryGeneration } from "../../../tauri-api";
import { createGeneration } from "../../../client";
import { useCanvasGenerate } from "../useCanvasGenerate";

vi.mock("../../../tauri-api", () => ({ replayGeneration: vi.fn(), retryGeneration: vi.fn() }));
vi.mock("../../../client", () => ({ createGeneration: vi.fn() }));

const workflow: WorkflowSummary = { id: "flux", label: "Flux", outputMode: "single_image", ui: { aspectRatio: true, batchSize: false } };
const original: Generation = {
  id: "original", prompt: "a tree", seed: 42, workflowUsed: workflow.id, modelId: "", jobId: null,
  status: "succeeded", assets: [], createdAt: "", updatedAt: "", error: null,
};
const source: CanvasNode = {
  id: "source", generationId: original.id, x: 0, y: 0, width: 100, height: 100, zIndex: 0,
  naturalWidth: 100, naturalHeight: 100, src: "data:image/png;base64,AA",
};
const next: Generation = { ...original, id: "new", jobId: "job", status: "queued", parentGenerationId: original.id };

function mount() {
  const dispatch = vi.fn();
  const register = vi.fn();
  const { result, unmount } = renderHook(() => useCanvasGenerate({
    apiBaseUrl: "", nodes: [source], viewport: { x: 0, y: 0, scale: 1 }, dispatch, onRegisterGeneration: register,
  }));
  return { hook: result.current, dispatch, register, unmount };
}

beforeEach(() => vi.resetAllMocks());

describe("canvas recipe actions", () => {
  it("anchors a branch to its original even with a different selection, without resending the output", async () => {
    vi.mocked(replayGeneration).mockResolvedValue(next);
    const { hook, dispatch, register } = mount();
    await hook.replay(original, workflow, "a forest", 0, { ...source, id: "elsewhere", generationId: "other" });
    expect(replayGeneration).toHaveBeenCalledWith(original.id, "a forest", 0);
    expect(createGeneration).not.toHaveBeenCalled();
    const cell = dispatch.mock.calls[0]![0].node;
    expect(cell.sourceNodeId).toBe(source.id);
    expect(cell.x).toBeGreaterThan(source.x + source.width);
    expect(dispatch.mock.calls[1]![0]).toMatchObject({ id: cell.id, updates: { generationId: next.id } });
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ generation: next }));
  });

  it("removes an unsubmitted placeholder if the original references cannot be restored", async () => {
    vi.mocked(replayGeneration).mockRejectedValue(new Error("missing reference"));
    const { hook, dispatch, register } = mount();
    await expect(hook.replay(original, workflow, original.prompt, 42)).rejects.toThrow("missing reference");
    expect(dispatch).toHaveBeenLastCalledWith({ type: "REMOVE_NODE", id: dispatch.mock.calls[0]![0].node.id });
    expect(register).not.toHaveBeenCalled();
  });

  it("retries once in the failed slot even on a double click", async () => {
    vi.mocked(retryGeneration).mockResolvedValue(next);
    const { hook, dispatch } = mount();
    const failed = { ...source, loadingStatus: "failed" as const };
    await Promise.all([hook.retry(failed), hook.retry(failed)]);
    expect(retryGeneration).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]![0]).toMatchObject({ type: "UPDATE_NODE", id: source.id, updates: { generationId: next.id } });
  });

  it("keeps the retry lock while switching away and back, and releases it on rejection", async () => {
    const failed = { ...source, loadingStatus: "failed" as const };
    let reject!: (reason: Error) => void;
    vi.mocked(retryGeneration)
      .mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }))
      .mockResolvedValue(next);
    const first = mount();
    const pending = first.hook.retry(failed);
    first.unmount();
    const reopened = mount();
    await reopened.hook.retry(failed);
    reject(new Error("missing reference"));
    await expect(pending).rejects.toThrow("missing reference");
    expect(retryGeneration).toHaveBeenCalledTimes(1);
    expect(reopened.dispatch).not.toHaveBeenCalled();

    await reopened.hook.retry(failed);
    expect(retryGeneration).toHaveBeenCalledTimes(2);
    expect(reopened.dispatch).toHaveBeenCalledTimes(1);
  });

  it("submits both references with explicit dimensions instead of an aspect ratio", async () => {
    const { hook, register } = mount();
    const modelId = "model.safetensors";
    vi.mocked(createGeneration).mockResolvedValue({
      generation: { ...next, modelId }, generationId: next.id, jobId: "job", queuePosition: null,
    });
    const settings = { seed: 0, modelId, width: 768, height: 512, workflowParams: { denoise: 0.5 } };
    const edit = { ...workflow, supportsImageInput: true, maxImageInputs: 2 };
    const images = ["data:image/png;base64,AA", "data:image/png;base64,BB"];
    await act(async () => {
      await hook.run({
        targets: [{ workflow: edit, providerModelId: null, settings }],
        prompt: "edit", referenceDataUrls: images, aspectRatio: "1:1",
      });
    });
    expect(createGeneration).toHaveBeenCalledWith("", expect.objectContaining({
      ...settings, aspectRatio: undefined, imageDataUrl: images[0], imageDataUrls: images,
    }));
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ modelId, width: 768, height: 512 }));
  });

  it("rejects excess references before creating any comparison jobs", async () => {
    const { hook, dispatch } = mount();
    await act(async () => {
      const result = await hook.run({
        targets: [2, 1].map((maxImageInputs) => ({
          workflow: { ...workflow, id: String(maxImageInputs), supportsImageInput: true, maxImageInputs },
          providerModelId: null,
        })),
        prompt: "edit", referenceDataUrls: ["one", "two"],
      });
      expect(result.ok).toBe(false);
    });
    expect(createGeneration).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does not submit a partial edit when a reference disappeared", async () => {
    const { hook } = mount();
    await act(async () => {
      const outcome = await hook.run({
        targets: [{ workflow: { ...workflow, supportsImageInput: true }, providerModelId: null }],
        prompt: "edit", referenceNodes: [source, { ...source, id: "gone" }],
      });
      expect(outcome).toMatchObject({ ok: false, error: "A selected reference is missing." });
    });
    expect(createGeneration).not.toHaveBeenCalled();
  });
});

describe("canvas comparisons", () => {
  const result = { generation: next, generationId: next.id, jobId: "job", queuePosition: null };
  const target = { workflow, providerModelId: null, settings: { workflowParams: { denoise: 0.4 } } };

  it("keeps model settings and groups each variable and repetition row separately", async () => {
    vi.mocked(createGeneration).mockResolvedValue(result);
    const { hook } = mount();
    await act(async () => {
      await hook.run({
        prompt: "a [COLOR] chair", count: 2, variableValues: { COLOR: ["red", "blue"] },
        targets: [target, { workflow: { ...workflow, id: "studio" }, providerModelId: null }],
      });
    });
    const bodies = vi.mocked(createGeneration).mock.calls.map(([, body]) => body);
    const ids = bodies.map((body) => body.workflowParams?.compare_group_id);
    expect(new Set(ids).size).toBe(4);
    for (let i = 0; i < 8; i += 2) {
      expect(ids[i]).toEqual(expect.any(String));
      expect(ids[i]).toBe(ids[i + 1]);
      expect(bodies[i].prompt).toBe(bodies[i + 1].prompt);
      expect(bodies[i].workflowParams?.denoise).toBe(0.4);
      expect(bodies[i + 1].workflowParams?.denoise).toBeUndefined();
    }
  });

  it("omits comparison metadata for duplicate targets and the truncated single-model row", async () => {
    vi.mocked(createGeneration).mockResolvedValue(result);
    const { hook } = mount();
    await act(async () => {
      await hook.run({ prompt: "test", targets: [target, target] });
      const targets = Array.from({ length: 23 }, (_, i) => ({
        workflow: { ...workflow, id: String(i) }, providerModelId: null,
      }));
      await hook.run({ prompt: "test", count: 2, targets });
    });
    const ids = vi.mocked(createGeneration).mock.calls.map(([, body]) => body.workflowParams?.compare_group_id);
    expect(ids.slice(0, 2)).toEqual([undefined, undefined]);
    expect(ids[2]).toEqual(expect.any(String));
    expect(ids.at(-1)).toBeUndefined();
  });
});

it("counts preset images for both required inputs and the model limit", async () => {
  const { hook } = mount();
  const target = {
    workflow: { ...workflow, supportsImageInput: true, supportsPresets: true, requiresImageInput: true },
    providerModelId: null, settings: { presetId: "portrait", presetImageCount: 1 },
  };
  vi.mocked(createGeneration).mockResolvedValue({ generation: next, generationId: next.id, jobId: "job", queuePosition: null });
  await act(async () => {
    expect(await hook.run({ prompt: "a", targets: [target] })).toMatchObject({ ok: true, started: 1 });
    expect(await hook.run({ prompt: "b", targets: [target], referenceNodes: [source] })).toMatchObject({ ok: false });
  });
  expect(createGeneration).toHaveBeenCalledOnce();
  expect(vi.mocked(createGeneration).mock.calls[0][1].presetId).toBe("portrait");
});
