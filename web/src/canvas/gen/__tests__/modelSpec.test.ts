import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowSummary } from "../../../api";

const getReplicateModelParameters = vi.fn();
const getFalModelParameters = vi.fn();
vi.mock("../../../client", () => ({
  getReplicateModelParameters: (...args: unknown[]) => getReplicateModelParameters(...args),
  getFalModelParameters: (...args: unknown[]) => getFalModelParameters(...args),
}));

import { clearModelInputSpecCache, loadModelInputSpec, specFromSchemaResult } from "../modelSpec";

function target(engine: WorkflowSummary["engine"], model: string | null, dynamicModel = true) {
  return {
    workflow: {
      id: `${engine}-image`,
      label: "x",
      outputMode: "single_image" as const,
      ui: { aspectRatio: true, batchSize: false },
      engine,
      dynamicModel,
    },
    providerModelId: model,
  };
}

describe("specFromSchemaResult", () => {
  it("keeps string file keys, a non-default prompt field and the input cap", () => {
    expect(specFromSchemaResult({ fileInputKeys: ["image", 3, "images[]"], promptField: "text", maxFileInputs: 4 })).toEqual({
      fileInputKeys: ["image", "images[]"],
      promptField: "text",
      maxFileInputs: 4,
    });
  });

  it("drops the default prompt field and tolerates junk", () => {
    expect(specFromSchemaResult({ fileInputKeys: [], promptField: "prompt" })).toEqual({ fileInputKeys: [] });
    expect(specFromSchemaResult(null)).toEqual({});
    expect(specFromSchemaResult("nope")).toEqual({});
    expect(specFromSchemaResult({ fileInputKeys: "image" })).toEqual({});
  });
});

describe("loadModelInputSpec", () => {
  beforeEach(() => {
    clearModelInputSpecCache();
    getReplicateModelParameters.mockReset();
    getFalModelParameters.mockReset();
  });

  it("skips the lookup for non-dynamic, model-less and OpenRouter targets", async () => {
    expect(await loadModelInputSpec("", target("comfyui", null, false))).toEqual({});
    expect(await loadModelInputSpec("", target("replicate", null))).toEqual({});
    expect(await loadModelInputSpec("", target("openrouter", "google/x"))).toEqual({});
    expect(getReplicateModelParameters).not.toHaveBeenCalled();
    expect(getFalModelParameters).not.toHaveBeenCalled();
  });

  it("looks each model up once and routes by provider", async () => {
    getReplicateModelParameters.mockResolvedValue({ fileInputKeys: ["image"], promptField: "prompt" });
    getFalModelParameters.mockResolvedValue({ fileInputKeys: ["image_url"], promptField: "text" });

    const replicate = target("replicate", "owner/model");
    expect(await loadModelInputSpec("", replicate)).toEqual({ fileInputKeys: ["image"] });
    expect(await loadModelInputSpec("", replicate)).toEqual({ fileInputKeys: ["image"] });
    expect(getReplicateModelParameters).toHaveBeenCalledTimes(1);
    expect(getReplicateModelParameters).toHaveBeenCalledWith("", "owner/model");

    expect(await loadModelInputSpec("", target("fal", "fal-ai/x"))).toEqual({ fileInputKeys: ["image_url"], promptField: "text" });
    expect(getFalModelParameters).toHaveBeenCalledWith("", "fal-ai/x");
  });

  it("falls back to an empty spec on failure and retries next time", async () => {
    getReplicateModelParameters.mockRejectedValueOnce(new Error("offline"));
    getReplicateModelParameters.mockResolvedValueOnce({ fileInputKeys: ["img"] });
    const replicate = target("replicate", "owner/model");
    expect(await loadModelInputSpec("", replicate)).toEqual({});
    expect(await loadModelInputSpec("", replicate)).toEqual({ fileInputKeys: ["img"] });
    expect(getReplicateModelParameters).toHaveBeenCalledTimes(2);
  });
});
