import { describe, expect, it } from "vitest";
import type { WorkflowSummary } from "../../../api";
import {
  canvasRunnableWorkflows,
  dynamicProviderFor,
  isCanvasRunnable,
  pinnedModelsKey,
  providerModelFields,
  referenceLimit,
  targetKey,
  targetLabel,
  targetProblem,
  uniqueTargets,
  workflowOutputKind,
  type GenerationTarget,
} from "../targets";

function workflow(overrides: Partial<WorkflowSummary> = {}): WorkflowSummary {
  return {
    id: "replicate-image",
    label: "Replicate Image",
    outputMode: "single_image",
    ui: { aspectRatio: true, batchSize: false },
    engine: "replicate",
    dynamicModel: true,
    supportsImageInput: true,
    ...overrides,
  };
}

function target(overrides: Partial<WorkflowSummary> = {}, providerModelId: string | null = "owner/model"): GenerationTarget {
  return { workflow: workflow(overrides), providerModelId };
}

describe("workflowOutputKind", () => {
  it("reads audio from output mode and video/audio from the id", () => {
    expect(workflowOutputKind({ id: "x", outputMode: "single_audio" })).toBe("audio");
    expect(workflowOutputKind({ id: "fal-audio", outputMode: "single_image" })).toBe("audio");
    expect(workflowOutputKind({ id: "my-TTS-voice", outputMode: "single_image" })).toBe("audio");
    expect(workflowOutputKind({ id: "replicate-video", outputMode: "single_image" })).toBe("video");
    expect(workflowOutputKind({ id: "replicate-image", outputMode: "single_image" })).toBe("image");
  });

  it("reads a 3D model from its output mode", () => {
    expect(workflowOutputKind({ id: "fal-3d", outputMode: "single_mesh" })).toBe("mesh");
    expect(isCanvasRunnable(workflow({ outputMode: "single_mesh" }))).toBe(true);
  });
});

describe("isCanvasRunnable", () => {
  it("excludes canvas-mode, unavailable, disabled and multi-slot workflows", () => {
    expect(isCanvasRunnable(workflow())).toBe(true);
    expect(isCanvasRunnable(workflow({ ui: { aspectRatio: true, batchSize: false, canvasMode: true } }))).toBe(false);
    expect(isCanvasRunnable(workflow({ providerAvailable: false }))).toBe(false);
    expect(isCanvasRunnable(workflow(), { replicate: false })).toBe(false);
    expect(isCanvasRunnable(workflow(), { fal: false })).toBe(true);
    expect(isCanvasRunnable(workflow({ outputMode: "full_set" }))).toBe(false);
    expect(isCanvasRunnable(workflow({ outputMode: "single_audio" }))).toBe(true);
  });

  it("filters a list", () => {
    const list = [workflow({ id: "a" }), workflow({ id: "b", providerAvailable: false })];
    expect(canvasRunnableWorkflows(list).map((w) => w.id)).toEqual(["a"]);
  });
});

describe("provider helpers", () => {
  it("resolves the dynamic provider only for dynamic workflows", () => {
    expect(dynamicProviderFor(workflow({ engine: "fal" }))).toBe("fal");
    expect(dynamicProviderFor(workflow({ engine: "openrouter" }))).toBe("openrouter");
    expect(dynamicProviderFor(workflow({ engine: "replicate" }))).toBe("replicate");
    expect(dynamicProviderFor(workflow({ engine: "comfyui" }))).toBeNull();
    expect(dynamicProviderFor(workflow({ dynamicModel: false }))).toBeNull();
  });

  it("keys pinned models by provider and output kind", () => {
    expect(pinnedModelsKey(workflow())).toBe("replicate:image");
    expect(pinnedModelsKey(workflow({ id: "fal-video", engine: "fal" }))).toBe("fal:video");
    expect(pinnedModelsKey(workflow({ engine: "comfyui", dynamicModel: false }))).toBe("comfyui:image");
    expect(pinnedModelsKey(workflow({ engine: undefined, dynamicModel: false }))).toBe("comfyui:image");
  });

  it("maps the chosen model onto the right request field", () => {
    expect(providerModelFields(target())).toEqual({ replicateModel: "owner/model" });
    expect(providerModelFields(target({ engine: "fal" }, " fal-ai/x "))).toEqual({ falModel: "fal-ai/x" });
    expect(providerModelFields(target({ engine: "openrouter" }, "google/x"))).toEqual({ openrouterModel: "google/x" });
    expect(providerModelFields(target({}, null))).toEqual({});
    expect(providerModelFields(target({ dynamicModel: false }))).toEqual({});
  });
});

describe("target identity and labels", () => {
  it("builds keys and short labels", () => {
    expect(targetKey(target())).toBe("replicate-image::owner/model");
    expect(targetKey(target({}, null))).toBe("replicate-image::");
    expect(targetLabel(target({}, "black-forest-labs/flux-pro:abc123"))).toBe("flux-pro");
    expect(targetLabel(target({}, "single"))).toBe("single");
    expect(targetLabel(target({}, null))).toBe("Replicate Image");
  });

  it("de-duplicates targets in order", () => {
    const a = target({}, "a/a");
    const b = target({}, "b/b");
    expect(uniqueTargets([a, b, { ...a }]).map(targetKey)).toEqual([targetKey(a), targetKey(b)]);
  });
});

describe("targetProblem", () => {
  it("explains each blocking condition", () => {
    expect(targetProblem(null, 0)).toMatch(/Choose what/);
    expect(targetProblem(target({ providerAvailable: false }), 0)).toMatch(/not available/);
    expect(targetProblem(target({}, null), 0)).toMatch(/Choose a model/);
    expect(targetProblem(target({}, "   "), 0)).toMatch(/Choose a model/);
    expect(targetProblem(target({ requiresImageInput: true }), 0)).toMatch(/needs an image/);
    expect(targetProblem(target({ supportsImageInput: false }), 2)).toMatch(/cannot take reference/);
    expect(targetProblem(target({ requiresImageInput: true, outputMode: "single_mesh" }), 0)).toBe(
      "Select an image on the canvas to turn into a 3D model.",
    );
  });

  it("returns null when the target can run", () => {
    expect(targetProblem(target(), 0)).toBeNull();
    expect(targetProblem(target({ requiresImageInput: true }), 1)).toBeNull();
    expect(targetProblem(target({ dynamicModel: false }, null), 0)).toBeNull();
  });
});

describe("referenceLimit", () => {
  it("is zero without image input, one by default, else the workflow maximum", () => {
    expect(referenceLimit({ supportsImageInput: false, maxImageInputs: 5 })).toBe(0);
    expect(referenceLimit({ supportsImageInput: true })).toBe(1);
    expect(referenceLimit({ supportsImageInput: true, maxImageInputs: 14 })).toBe(14);
    expect(referenceLimit({ supportsImageInput: true, maxImageInputs: 0 })).toBe(1);
  });
});
