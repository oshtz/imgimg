import { describe, expect, it } from "vitest";
import type { ProviderStatus, WorkflowSummary } from "../../../api";
import {
  activeTarget,
  aspectRatioOptions,
  availableKinds,
  comparisonTargets,
  DEFAULT_COMPOSER_SETTINGS,
  effectiveAspectRatio,
  effectiveKind,
  enabledProviders,
  MAX_COMPARE_TARGETS,
  runnableWorkflows,
  runTargets,
  sanitizeComposerSettings,
  sharedRatios,
  shortWorkflowLabel,
  summarizeRun,
  withComparisonTarget,
  withoutComparisonTarget,
  workflowsForKind,
  type ComposerSettings,
} from "../composerState";
import { targetKey } from "../targets";

function workflow(id: string, overrides: Partial<WorkflowSummary> = {}): WorkflowSummary {
  return {
    id,
    label: id,
    outputMode: "single_image",
    ui: { aspectRatio: true, batchSize: false },
    engine: "replicate",
    dynamicModel: true,
    ...overrides,
  };
}

const workflows = [
  workflow("replicate-image"),
  workflow("fal-image", { engine: "fal" }),
  workflow("replicate-video"),
  workflow("fal-audio", { engine: "fal", outputMode: "single_audio", ui: { aspectRatio: false, batchSize: false } }),
  workflow("canvas-agent", { ui: { aspectRatio: true, batchSize: false, canvasMode: true } }),
];

function settings(overrides: Partial<ComposerSettings> = {}): ComposerSettings {
  return { ...DEFAULT_COMPOSER_SETTINGS, ...overrides };
}

describe("sanitizeComposerSettings", () => {
  it("returns defaults for junk", () => {
    expect(sanitizeComposerSettings(null)).toEqual(DEFAULT_COMPOSER_SETTINGS);
    expect(sanitizeComposerSettings("x")).toEqual(DEFAULT_COMPOSER_SETTINGS);
    expect(sanitizeComposerSettings({ kind: "hologram", count: "many", aspectRatio: 5 })).toEqual(DEFAULT_COMPOSER_SETTINGS);
  });

  it("keeps valid fields and clamps the rest", () => {
    const result = sanitizeComposerSettings({
      kind: "video",
      count: 99,
      aspectRatio: "16:9",
      workflowByKind: { image: "replicate-image", video: 7 },
      modelByWorkflow: { "replicate-image": "owner/model", bad: "" },
      extraTargets: [
        { workflowId: "fal-image", providerModelId: "fal-ai/x" },
        { workflowId: "replicate-image" },
        { nope: true },
        null,
      ],
    });
    expect(result).toEqual({
      kind: "video",
      count: 4,
      aspectRatio: "16:9",
      workflowByKind: { image: "replicate-image" },
      modelByWorkflow: { "replicate-image": "owner/model" },
      extraTargets: [
        { workflowId: "fal-image", providerModelId: "fal-ai/x" },
        { workflowId: "replicate-image", providerModelId: null },
      ],
    });
    expect(sanitizeComposerSettings({ count: 0 }).count).toBe(1);
    const many = Array.from({ length: 20 }, (_, i) => ({ workflowId: `w${i}` }));
    expect(sanitizeComposerSettings({ extraTargets: many }).extraTargets).toHaveLength(MAX_COMPARE_TARGETS - 1);
  });
});

describe("runnable workflows and kinds", () => {
  it("reads provider availability", () => {
    const status = { replicate: { available: true }, fal: { available: false }, note: "x" } as unknown as ProviderStatus;
    expect(enabledProviders(status)).toEqual({ replicate: true, fal: false });
    expect(enabledProviders(null)).toBeUndefined();
    expect(runnableWorkflows(workflows, status).map((w) => w.id)).toEqual(["replicate-image", "replicate-video"]);
    expect(runnableWorkflows(workflows, null).map((w) => w.id)).toEqual([
      "replicate-image",
      "fal-image",
      "replicate-video",
      "fal-audio",
    ]);
  });

  it("lists kinds in display order and filters by kind", () => {
    const runnable = runnableWorkflows(workflows, null);
    expect(availableKinds(runnable)).toEqual(["image", "video", "audio"]);
    expect(availableKinds([workflows[3]!, workflows[0]!])).toEqual(["image", "audio"]);
    expect(workflowsForKind(runnable, "image").map((w) => w.id)).toEqual(["replicate-image", "fal-image"]);
  });

  it("offers 3D last, once a 3D workflow can run", () => {
    const threeD = workflow("fal-3d", { engine: "fal", outputMode: "single_mesh", ui: { aspectRatio: false, batchSize: false } });
    expect(availableKinds([threeD, ...runnableWorkflows(workflows, null)])).toEqual(["image", "video", "audio", "mesh"]);
    expect(sanitizeComposerSettings({ kind: "mesh" }).kind).toBe("mesh");
    expect(shortWorkflowLabel("FAL 3D", "mesh")).toBe("FAL");
  });

  it("falls back to an available kind", () => {
    expect(effectiveKind(settings({ kind: "audio" }), [workflows[0]!])).toBe("image");
    expect(effectiveKind(settings({ kind: "video" }), runnableWorkflows(workflows, null))).toBe("video");
    expect(effectiveKind(settings({ kind: "video" }), [])).toBe("image");
  });
});

describe("targets", () => {
  const runnable = runnableWorkflows(workflows, null);

  it("resolves the active target from saved choices", () => {
    expect(activeTarget(settings(), [])).toBeNull();
    expect(targetKey(activeTarget(settings(), runnable)!)).toBe("replicate-image::");
    const chosen = settings({
      workflowByKind: { image: "fal-image" },
      modelByWorkflow: { "fal-image": "fal-ai/flux" },
    });
    expect(targetKey(activeTarget(chosen, runnable)!)).toBe("fal-image::fal-ai/flux");
    // A saved workflow that no longer exists falls back to the first of its kind.
    expect(activeTarget(settings({ workflowByKind: { image: "gone" } }), runnable)!.workflow.id).toBe("replicate-image");
  });

  it("keeps comparison targets of the same kind, without duplicates of the active one", () => {
    const chosen = settings({
      modelByWorkflow: { "replicate-image": "owner/a" },
      extraTargets: [
        { workflowId: "replicate-image", providerModelId: "owner/a" },
        { workflowId: "replicate-image", providerModelId: "owner/b" },
        { workflowId: "replicate-image", providerModelId: "owner/b" },
        { workflowId: "replicate-video", providerModelId: "owner/v" },
        { workflowId: "gone", providerModelId: "x" },
      ],
    });
    expect(comparisonTargets(chosen, runnable).map(targetKey)).toEqual(["replicate-image::owner/b"]);
    expect(runTargets(chosen, runnable).map(targetKey)).toEqual(["replicate-image::owner/a", "replicate-image::owner/b"]);
    expect(runTargets(settings(), [])).toEqual([]);
    expect(comparisonTargets(settings(), [])).toEqual([]);
  });

  it("adds and removes comparison targets", () => {
    const target = { workflow: workflows[0]!, providerModelId: "owner/a" };
    const added = withComparisonTarget(settings(), target);
    expect(added.extraTargets).toEqual([{ workflowId: "replicate-image", providerModelId: "owner/a" }]);
    expect(withComparisonTarget(added, target)).toBe(added);
    expect(withoutComparisonTarget(added, target).extraTargets).toEqual([]);

    const full = settings({
      extraTargets: Array.from({ length: MAX_COMPARE_TARGETS - 1 }, (_, i) => ({ workflowId: `w${i}`, providerModelId: null })),
    });
    expect(withComparisonTarget(full, target)).toBe(full);
  });
});

describe("aspect ratios", () => {
  it("offers the workflow's own ratios, a common set, or none", () => {
    expect(aspectRatioOptions(null)).toEqual([]);
    expect(aspectRatioOptions(workflows[3])).toEqual([]);
    expect(aspectRatioOptions(workflow("x", { supportedAspectRatios: ["1:1", "16:9"] }))).toEqual(["1:1", "16:9"]);
    expect(aspectRatioOptions(workflows[0])).toContain("16:9");
  });

  it("falls back to the first offered ratio", () => {
    const limited = workflow("x", { supportedAspectRatios: ["3:2", "16:9"] });
    expect(effectiveAspectRatio(settings({ aspectRatio: "16:9" }), limited)).toBe("16:9");
    expect(effectiveAspectRatio(settings({ aspectRatio: "1:1" }), limited)).toBe("3:2");
    expect(effectiveAspectRatio(settings(), workflows[3])).toBeUndefined();
  });
});

describe("summarizeRun", () => {
  it("counts a plain prompt", () => {
    expect(summarizeRun("a cat", {}, 1, 1)).toMatchObject({ variables: [], missing: [], total: 1, requested: 1, truncated: false });
    expect(summarizeRun("a cat", {}, 3, 2)).toMatchObject({ total: 6 });
    expect(summarizeRun("a cat", {}, 0, 0)).toMatchObject({ total: 1 });
  });

  it("multiplies variable values, models and count", () => {
    const summary = summarizeRun("a [COLOR] car at [TIME]", { COLOR: "red, blue", TIME: "dusk | noon | night" }, 2, 1);
    expect(summary.values).toEqual({ COLOR: ["red", "blue"], TIME: ["dusk", "noon", "night"] });
    expect(summary.total).toBe(12);
    expect(summary.missing).toEqual([]);
  });

  it("reports missing variables and the cap", () => {
    expect(summarizeRun("a [COLOR] car at [TIME]", { COLOR: "red" }, 1, 1)).toMatchObject({ missing: ["TIME"], total: 0 });
    const big = summarizeRun("[A]", { A: "1,2,3,4,5,6,7,8,9,10" }, 2, 2);
    expect(big).toMatchObject({ requested: 40, total: 24, truncated: true });
  });
});

describe("shortWorkflowLabel", () => {
  it("drops the output type the switch beside it already shows", () => {
    expect(shortWorkflowLabel("OpenRouter Image", "image")).toBe("OpenRouter");
    expect(shortWorkflowLabel("Replicate Video", "video")).toBe("Replicate");
    expect(shortWorkflowLabel("Fal music", "audio")).toBe("Fal");
  });

  it("keeps names that are only the type, or do not mention it", () => {
    expect(shortWorkflowLabel("Image", "image")).toBe("Image");
    expect(shortWorkflowLabel("Flux Dev", "image")).toBe("Flux Dev");
    expect(shortWorkflowLabel("Replicate Video", "image")).toBe("Replicate Video");
    expect(shortWorkflowLabel("  OpenRouter   Image ", "image")).toBe("OpenRouter");
  });
});

it("flags incompatible comparison aspect ratios", () => {
  const targets = ["1:1", "4:3"].map((ratio) => ({
    workflow: workflow(ratio, { supportedAspectRatios: [ratio] }), providerModelId: null,
  }));
  expect(sharedRatios(targets)).toEqual({ options: [], conflict: true });
});
