import { describe, expect, it } from "vitest";
import { DEFAULT_COMPOSER_SETTINGS } from "../composerState";
import { applySeedSettings, rerunSeed } from "../rerun";

const workflows = [
  { id: "openrouter-image", outputMode: "single_image", dynamicModel: true },
  { id: "replicate-video", outputMode: "single_image", dynamicModel: true },
  { id: "flux-local", outputMode: "single_image", dynamicModel: false },
] as const;

describe("rerunSeed", () => {
  it("carries the prompt, workflow, provider model and aspect ratio", () => {
    const seed = rerunSeed(
      { prompt: "a fox", workflowUsed: "openrouter-image", workflowParams: { _openrouter_model: "acme/painter", aspect_ratio: "16:9" } },
      7,
    );
    expect(seed).toEqual({ key: 7, prompt: "a fox", workflowId: "openrouter-image", providerModelId: "acme/painter", aspectRatio: "16:9" });
  });

  it("has no provider model for a fixed workflow", () => {
    const seed = rerunSeed({ prompt: "x", workflowUsed: "flux-local", workflowParams: null }, 1);
    expect(seed.providerModelId).toBeNull();
    expect(seed.aspectRatio).toBeUndefined();
  });
});

describe("applySeedSettings", () => {
  it("selects the workflow, its model and the aspect ratio, and drops a comparison", () => {
    const before = { ...DEFAULT_COMPOSER_SETTINGS, extraTargets: [{ workflowId: "flux-local", providerModelId: null }] };
    const after = applySeedSettings(before, { workflowId: "replicate-video", providerModelId: "acme/mover", aspectRatio: "9:16" }, workflows);
    expect(after.kind).toBe("video");
    expect(after.workflowByKind.video).toBe("replicate-video");
    expect(after.modelByWorkflow["replicate-video"]).toBe("acme/mover");
    expect(after.aspectRatio).toBe("9:16");
    expect(after.extraTargets).toEqual([]);
  });

  it("keeps the current model when the seed has none", () => {
    const before = { ...DEFAULT_COMPOSER_SETTINGS, modelByWorkflow: { "openrouter-image": "acme/current" } };
    const after = applySeedSettings(before, { workflowId: "openrouter-image", providerModelId: null }, workflows);
    expect(after.modelByWorkflow["openrouter-image"]).toBe("acme/current");
    expect(after.aspectRatio).toBe(before.aspectRatio);
  });

  it("changes nothing when the workflow cannot be run from the bar any more", () => {
    const before = { ...DEFAULT_COMPOSER_SETTINGS };
    expect(applySeedSettings(before, { workflowId: "gone", providerModelId: "a/b" }, workflows)).toBe(before);
    expect(applySeedSettings(before, {}, workflows)).toBe(before);
  });
});
