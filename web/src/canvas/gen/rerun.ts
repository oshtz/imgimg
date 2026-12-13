import type { WorkflowSummary } from "../../api";
import type { Generation } from "../../types";
import { modelKeyOf } from "../../library/recipe";
import type { ComposerSettings } from "./composerState";
import { workflowOutputKind } from "./targets";

/** Something to load into the prompt bar: a prompt, and optionally what made it. */
export type ComposerSeed = {
  /** Changes whenever the seed should be applied again. */
  key: number;
  edit?: boolean;
  prompt: string;
  workflowId?: string;
  providerModelId?: string | null;
  aspectRatio?: string;
};

/** Load the prompt and model for editing. Exact replay is handled by Rust. */
export function rerunSeed(
  generation: Pick<Generation, "prompt" | "workflowUsed" | "workflowParams">,
  key: number,
): ComposerSeed {
  const params = (generation.workflowParams ?? {}) as Record<string, unknown>;
  const modelKey = modelKeyOf(generation);
  return {
    key,
    prompt: generation.prompt,
    workflowId: generation.workflowUsed,
    providerModelId: modelKey !== generation.workflowUsed ? modelKey : null,
    aspectRatio: typeof params.aspect_ratio === "string" && params.aspect_ratio ? params.aspect_ratio : undefined,
  };
}

/**
 * Prompt bar settings after applying a seed. A workflow that can no longer be
 * run from the bar is ignored, so the seed then only brings its prompt.
 */
export function applySeedSettings(
  settings: ComposerSettings,
  seed: Pick<ComposerSeed, "workflowId" | "providerModelId" | "aspectRatio">,
  runnable: ReadonlyArray<Pick<WorkflowSummary, "id" | "outputMode" | "dynamicModel">>,
): ComposerSettings {
  const workflow = seed.workflowId ? runnable.find((entry) => entry.id === seed.workflowId) : undefined;
  if (!workflow) return settings;
  const kind = workflowOutputKind(workflow);
  const modelByWorkflow = { ...settings.modelByWorkflow };
  if (workflow.dynamicModel && seed.providerModelId) modelByWorkflow[workflow.id] = seed.providerModelId;
  return {
    ...settings,
    kind,
    workflowByKind: { ...settings.workflowByKind, [kind]: workflow.id },
    modelByWorkflow,
    aspectRatio: seed.aspectRatio ?? settings.aspectRatio,
    // A rerun is one model; a comparison left over from before would change what runs.
    extraTargets: [],
  };
}
