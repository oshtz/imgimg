import type { WorkflowSummary } from "../../api";
import type { RunSettings } from "./inspector";
import type { MediaKind } from "../../utils/media";

/**
 * A generation target is "what the canvas will run": a workflow plus, for
 * workflows that take any provider model, the model chosen for it.
 */
export type GenerationTarget = {
  workflow: WorkflowSummary;
  /** Provider model id for dynamic-model workflows; null otherwise. */
  providerModelId: string | null;
  settings?: RunSettings;
};

export type DynamicProvider = "replicate" | "fal" | "openrouter";

/** What the prompt bar can make: a kind of media, or a 3D model. */
export type OutputKind = MediaKind | "mesh";

/** What kind of output a workflow produces. */
export function workflowOutputKind(workflow: Pick<WorkflowSummary, "id" | "outputMode">): OutputKind {
  if (workflow.outputMode === "single_mesh") return "mesh";
  if (workflow.outputMode === "single_audio") return "audio";
  const id = workflow.id.toLowerCase();
  if (id.includes("audio") || id.includes("music") || id.includes("tts") || id.includes("speech")) return "audio";
  if (id.includes("video")) return "video";
  return "image";
}

/** Whether a workflow can be run from the canvas prompt bar. */
export function isCanvasRunnable(
  workflow: WorkflowSummary,
  enabledProviders?: Record<string, boolean>,
): boolean {
  if (workflow.ui?.canvasMode) return false;
  if (workflow.providerAvailable === false) return false;
  if (workflow.engine && enabledProviders && enabledProviders[workflow.engine] === false) return false;
  // Multi-slot sets are laid out by the Generate view; the canvas places single outputs.
  return workflow.outputMode === "single_image" || workflow.outputMode === "single_audio" || workflow.outputMode === "single_mesh";
}

export function canvasRunnableWorkflows(
  workflows: WorkflowSummary[],
  enabledProviders?: Record<string, boolean>,
): WorkflowSummary[] {
  return workflows.filter((workflow) => isCanvasRunnable(workflow, enabledProviders));
}

/** The provider whose model catalogue a dynamic workflow draws from. */
export function dynamicProviderFor(workflow: Pick<WorkflowSummary, "engine" | "dynamicModel">): DynamicProvider | null {
  if (!workflow.dynamicModel) return null;
  if (workflow.engine === "fal") return "fal";
  if (workflow.engine === "openrouter") return "openrouter";
  if (workflow.engine === "replicate") return "replicate";
  return null;
}

/** Key the pinned-model lists are stored under (shared with the Generate view). */
export function pinnedModelsKey(workflow: Pick<WorkflowSummary, "id" | "outputMode" | "engine" | "dynamicModel">): string {
  return `${dynamicProviderFor(workflow) ?? workflow.engine ?? "comfyui"}:${workflowOutputKind(workflow)}`;
}

/** The provider-model fields `createGeneration` expects for a target. */
export function providerModelFields(target: GenerationTarget): {
  replicateModel?: string;
  falModel?: string;
  openrouterModel?: string;
} {
  const provider = dynamicProviderFor(target.workflow);
  const model = target.providerModelId?.trim();
  if (!provider || !model) return {};
  if (provider === "replicate") return { replicateModel: model };
  if (provider === "fal") return { falModel: model };
  return { openrouterModel: model };
}

/** Stable identity for a target, used for de-duplication and React keys. */
export function targetKey(target: GenerationTarget): string {
  return `${target.workflow.id}::${target.providerModelId ?? ""}`;
}

/** Short human label for a target: the model name when there is one. */
export function targetLabel(target: GenerationTarget): string {
  const model = target.providerModelId?.trim();
  if (!model) return target.workflow.label;
  const parts = model.split("/").filter(Boolean);
  const last = parts[parts.length - 1] ?? model;
  // "owner/model:version" → "model"
  return last.split(":")[0] || model;
}

/**
 * Why a target cannot run right now, or null when it can. `referenceCount` is
 * how many images will be sent as inputs.
 */
export function targetProblem(target: GenerationTarget | null, referenceCount: number): string | null {
  if (!target) return "Choose what to generate with.";
  const { workflow } = target;
  if (workflow.providerAvailable === false) return `${workflow.label} is not available. Check the provider in Settings.`;
  if (workflow.dynamicModel && !target.providerModelId?.trim()) return "Choose a model first.";
  if (workflow.engine === "comfyui" && workflow.templateTokens) {
    const slots = workflow.templateTokens.filter((token) => token === "__IMAGE__" || token === "__IMAGE_2__").length;
    if (slots > referenceCount) return `${workflow.label} needs ${slots === 1 ? "one reference image" : "two reference images"}.`;
  }
  if (workflow.requiresImageInput && referenceCount === 0) {
    if (workflow.outputMode === "single_mesh") return "Select an image on the canvas to turn into a 3D model.";
    return `${workflow.label} needs an image. Select one on the canvas first.`;
  }
  if (referenceCount > 0 && !workflow.supportsImageInput) {
    return `${workflow.label} cannot take reference images. Deselect them or pick another workflow.`;
  }
  return null;
}

/** How many of the selected references a target will actually receive. */
export function referenceLimit(workflow: Pick<WorkflowSummary, "supportsImageInput" | "maxImageInputs">): number {
  if (!workflow.supportsImageInput) return 0;
  const max = workflow.maxImageInputs;
  return typeof max === "number" && max > 0 ? max : 1;
}

/** De-duplicate targets, keeping first occurrence order. */
export function uniqueTargets(targets: GenerationTarget[]): GenerationTarget[] {
  const seen = new Set<string>();
  const out: GenerationTarget[] = [];
  for (const target of targets) {
    const key = targetKey(target);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(target);
  }
  return out;
}
