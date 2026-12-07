import { describe, expect, it } from "vitest";
import type { WorkflowSummary } from "../../../api";
import { findTool } from "../catalog";
import {
  DEFAULT_TOOL_MODELS,
  editWorkflows,
  isTargetReady,
  resolveToolModels,
  sanitizeToolModels,
  targetForTool,
  upscaleWorkflow,
  videoWorkflows,
} from "../toolModels";

function workflow(id: string, overrides: Partial<WorkflowSummary> = {}): WorkflowSummary {
  return {
    id,
    label: id,
    outputMode: "single_image",
    ui: { aspectRatio: true, batchSize: false },
    engine: "replicate",
    dynamicModel: true,
    supportsImageInput: true,
    ...overrides,
  };
}

const image = workflow("replicate-image");
const textOnly = workflow("text-only-image", { supportsImageInput: false });
const video = workflow("replicate-video");
const upscale = workflow("upscale-seedvr2", { engine: "comfyui", dynamicModel: false });
const all = [image, textOnly, video, upscale];

describe("sanitizeToolModels", () => {
  it("keeps well-formed choices and drops the rest", () => {
    expect(sanitizeToolModels(null)).toEqual(DEFAULT_TOOL_MODELS);
    expect(
      sanitizeToolModels({ edit: { workflowId: "replicate-image", providerModelId: "o/m" }, video: { workflowId: "" } }),
    ).toEqual({ edit: { workflowId: "replicate-image", providerModelId: "o/m" }, video: null });
    expect(sanitizeToolModels({ edit: { workflowId: "w", providerModelId: 3 } }).edit).toEqual({ workflowId: "w", providerModelId: null });
  });
});

describe("workflow filters", () => {
  it("picks workflows by capability", () => {
    expect(editWorkflows(all).map((w) => w.id)).toEqual(["replicate-image", "upscale-seedvr2"]);
    expect(videoWorkflows(all).map((w) => w.id)).toEqual(["replicate-video"]);
    expect(upscaleWorkflow(all)?.id).toBe("upscale-seedvr2");
    expect(upscaleWorkflow([image])).toBeNull();
    expect(upscaleWorkflow([{ ...upscale, providerAvailable: false }])).toBeNull();
    expect(upscaleWorkflow([workflow("x", { label: "4x Upscale" })])?.id).toBe("x");
  });
});

describe("resolveToolModels", () => {
  it("uses saved choices and falls back to the first option without a model", () => {
    const resolved = resolveToolModels(
      { edit: { workflowId: "replicate-image", providerModelId: "o/edit" }, video: { workflowId: "gone", providerModelId: "o/v" } },
      [image, textOnly, video],
      all,
    );
    expect(resolved.edit).toEqual({ workflow: image, providerModelId: "o/edit" });
    expect(resolved.video).toEqual({ workflow: video, providerModelId: null });
    expect(resolved.upscale).toEqual({ workflow: upscale, providerModelId: null });
  });

  it("is null where nothing can do the job", () => {
    const resolved = resolveToolModels(DEFAULT_TOOL_MODELS, [textOnly], [textOnly]);
    expect(resolved).toEqual({ edit: null, video: null, upscale: null });
  });
});

describe("targetForTool", () => {
  const relight = findTool("relight")!;
  const animate = findTool("animate")!;
  const upscaleTool = findTool("upscale")!;

  it("requires a model for dynamic workflows", () => {
    expect(isTargetReady(null)).toBe(false);
    expect(isTargetReady({ workflow: image, providerModelId: null })).toBe(false);
    expect(isTargetReady({ workflow: image, providerModelId: "o/m" })).toBe(true);
    expect(isTargetReady({ workflow: upscale, providerModelId: null })).toBe(true);
  });

  it("returns the target when ready", () => {
    const models = resolveToolModels({ edit: { workflowId: "replicate-image", providerModelId: "o/m" }, video: null }, all, all);
    expect(targetForTool(relight, models)).toEqual({ ok: true, target: { workflow: image, providerModelId: "o/m" } });
    expect(targetForTool(upscaleTool, models)).toMatchObject({ ok: true });
  });

  it("explains what is missing", () => {
    const unset = resolveToolModels(DEFAULT_TOOL_MODELS, all, all);
    expect(targetForTool(relight, unset)).toMatchObject({ ok: false, needs: "edit", reason: expect.stringMatching(/Choose an image-editing model/) });
    expect(targetForTool(animate, unset)).toMatchObject({ ok: false, needs: "video", reason: expect.stringMatching(/Choose a video model/) });
    const none = resolveToolModels(DEFAULT_TOOL_MODELS, [], []);
    expect(targetForTool(relight, none)).toMatchObject({ ok: false, reason: expect.stringMatching(/No image-editing workflow/) });
    expect(targetForTool(animate, none)).toMatchObject({ ok: false, reason: expect.stringMatching(/No video workflow/) });
    expect(targetForTool(upscaleTool, none)).toMatchObject({ ok: false, needs: "upscale", reason: expect.stringMatching(/No upscale workflow/) });
  });
});
