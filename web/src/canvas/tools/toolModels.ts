import type { WorkflowSummary } from "../../api";
import { workflowOutputKind, type GenerationTarget } from "../gen/targets";
import type { CanvasTool } from "./catalog";

/** A saved model choice: a workflow and, for dynamic workflows, its model. */
export type SavedTarget = { workflowId: string; providerModelId: string | null };

/** Which models the node tools run on. */
export type ToolModelSettings = {
  edit: SavedTarget | null;
  video: SavedTarget | null;
};

export const DEFAULT_TOOL_MODELS: ToolModelSettings = { edit: null, video: null };

function sanitizeSaved(raw: unknown): SavedTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const { workflowId, providerModelId } = raw as { workflowId?: unknown; providerModelId?: unknown };
  if (typeof workflowId !== "string" || !workflowId) return null;
  return { workflowId, providerModelId: typeof providerModelId === "string" && providerModelId ? providerModelId : null };
}

export function sanitizeToolModels(raw: unknown): ToolModelSettings {
  const value = (raw && typeof raw === "object" ? raw : {}) as { edit?: unknown; video?: unknown };
  return { edit: sanitizeSaved(value.edit), video: sanitizeSaved(value.video) };
}

/** Workflows that can edit an image: image out, image in. */
export function editWorkflows(runnable: WorkflowSummary[]): WorkflowSummary[] {
  return runnable.filter((workflow) => workflowOutputKind(workflow) === "image" && workflow.supportsImageInput);
}

/** Workflows that can turn an image into video. */
export function videoWorkflows(runnable: WorkflowSummary[]): WorkflowSummary[] {
  return runnable.filter((workflow) => workflowOutputKind(workflow) === "video" && workflow.supportsImageInput);
}

/** The first workflow that looks like an upscaler, if one is installed. */
export function upscaleWorkflow(workflows: WorkflowSummary[]): WorkflowSummary | null {
  return (
    workflows.find(
      (workflow) =>
        workflow.providerAvailable !== false &&
        (workflow.id.toLowerCase().includes("upscale") || workflow.label.toLowerCase().includes("upscale")),
    ) ?? null
  );
}

function resolveSaved(saved: SavedTarget | null, options: WorkflowSummary[]): GenerationTarget | null {
  if (options.length === 0) return null;
  const workflow = options.find((option) => option.id === saved?.workflowId);
  if (workflow) return { workflow, providerModelId: saved?.providerModelId ?? null };
  // Nothing saved (or it went away): offer the first option so the picker has a starting point.
  return { workflow: options[0]!, providerModelId: null };
}

export type ResolvedToolModels = {
  edit: GenerationTarget | null;
  video: GenerationTarget | null;
  upscale: GenerationTarget | null;
};

export function resolveToolModels(
  settings: ToolModelSettings,
  runnable: WorkflowSummary[],
  allWorkflows: WorkflowSummary[],
): ResolvedToolModels {
  const upscale = upscaleWorkflow(allWorkflows);
  return {
    edit: resolveSaved(settings.edit, editWorkflows(runnable)),
    video: resolveSaved(settings.video, videoWorkflows(runnable)),
    upscale: upscale ? { workflow: upscale, providerModelId: null } : null,
  };
}

/** Whether a resolved target is complete enough to run. */
export function isTargetReady(target: GenerationTarget | null): target is GenerationTarget {
  if (!target) return false;
  return !target.workflow.dynamicModel || Boolean(target.providerModelId?.trim());
}

/** The target a tool will run on, or a reason it cannot run yet. */
export function targetForTool(
  tool: CanvasTool,
  models: ResolvedToolModels,
): { ok: true; target: GenerationTarget } | { ok: false; reason: string; needs: CanvasTool["model"] } {
  const target = models[tool.model];
  if (isTargetReady(target)) return { ok: true, target };
  const reason =
    tool.model === "upscale"
      ? "No upscale workflow is installed. Add one in Settings → Workflows."
      : tool.model === "video"
        ? target
          ? "Choose a video model for tools first."
          : "No video workflow that takes an image is available. Connect a provider in Settings."
        : target
          ? "Choose an image-editing model for tools first."
          : "No image-editing workflow is available. Connect a provider in Settings.";
  return { ok: false, reason, needs: tool.model };
}
