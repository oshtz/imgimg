import type { ProviderStatus, WorkflowSummary } from "../../api";
import { extractVariables } from "../../utils/promptVariables";
import {
  canvasRunnableWorkflows,
  targetKey,
  uniqueTargets,
  workflowOutputKind,
  type GenerationTarget,
  type OutputKind,
} from "./targets";
import { combinationCount, MAX_GRID_CELLS, parseVariableValues, type VariableValues } from "./variables";

/** What the canvas prompt bar remembers between sessions. */
export type ComposerSettings = {
  kind: OutputKind;
  /** Chosen workflow per output kind. */
  workflowByKind: Partial<Record<OutputKind, string>>;
  /** Chosen provider model per dynamic workflow. */
  modelByWorkflow: Record<string, string>;
  aspectRatio: string;
  count: number;
  /** Extra models to run the same prompt on (a comparison). */
  extraTargets: { workflowId: string; providerModelId: string | null }[];
};

export const DEFAULT_COMPOSER_SETTINGS: ComposerSettings = {
  kind: "image",
  workflowByKind: {},
  modelByWorkflow: {},
  aspectRatio: "1:1",
  count: 1,
  extraTargets: [],
};

export const MAX_COUNT = 4;
export const MAX_COMPARE_TARGETS = 6;

const COMMON_ASPECT_RATIOS = ["1:1", "4:5", "3:4", "2:3", "9:16", "5:4", "4:3", "3:2", "16:9", "21:9"];
const KIND_ORDER: OutputKind[] = ["image", "video", "audio", "mesh"];

/** Tolerate anything read back from storage. */
export function sanitizeComposerSettings(raw: unknown): ComposerSettings {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<ComposerSettings>;
  const kind = KIND_ORDER.includes(value.kind as OutputKind) ? (value.kind as OutputKind) : "image";
  const count = Number.isFinite(value.count) ? Math.min(MAX_COUNT, Math.max(1, Math.floor(value.count as number))) : 1;
  const stringMap = (input: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (input && typeof input === "object") {
      for (const [key, entry] of Object.entries(input)) if (typeof entry === "string" && entry) out[key] = entry;
    }
    return out;
  };
  const extraTargets = Array.isArray(value.extraTargets)
    ? value.extraTargets
        .filter((entry) => entry && typeof entry === "object" && typeof entry.workflowId === "string")
        .map((entry) => ({
          workflowId: entry.workflowId,
          providerModelId: typeof entry.providerModelId === "string" ? entry.providerModelId : null,
        }))
        .slice(0, MAX_COMPARE_TARGETS - 1)
    : [];
  return {
    kind,
    workflowByKind: stringMap(value.workflowByKind) as ComposerSettings["workflowByKind"],
    modelByWorkflow: stringMap(value.modelByWorkflow),
    aspectRatio: typeof value.aspectRatio === "string" && value.aspectRatio ? value.aspectRatio : "1:1",
    count,
    extraTargets,
  };
}

/** Which providers are usable, as the map `canvasRunnableWorkflows` expects. */
export function enabledProviders(status: ProviderStatus | null | undefined): Record<string, boolean> | undefined {
  if (!status) return undefined;
  const out: Record<string, boolean> = {};
  for (const [name, entry] of Object.entries(status as unknown as Record<string, { available?: boolean } | undefined>)) {
    if (entry && typeof entry.available === "boolean") out[name] = entry.available;
  }
  return out;
}

export function runnableWorkflows(
  workflows: WorkflowSummary[],
  status: ProviderStatus | null | undefined,
): WorkflowSummary[] {
  return canvasRunnableWorkflows(workflows, enabledProviders(status));
}

/** Output kinds that have at least one runnable workflow, in display order. */
export function availableKinds(runnable: WorkflowSummary[]): OutputKind[] {
  const present = new Set(runnable.map(workflowOutputKind));
  return KIND_ORDER.filter((kind) => present.has(kind));
}

export function workflowsForKind(runnable: WorkflowSummary[], kind: OutputKind): WorkflowSummary[] {
  return runnable.filter((workflow) => workflowOutputKind(workflow) === kind);
}

/**
 * The kind actually in effect: the saved one when it still has a workflow,
 * otherwise the first kind that does.
 */
export function effectiveKind(settings: ComposerSettings, runnable: WorkflowSummary[]): OutputKind {
  const kinds = availableKinds(runnable);
  return kinds.includes(settings.kind) ? settings.kind : kinds[0] ?? "image";
}

/** The target the prompt bar will run, or null when nothing is runnable. */
export function activeTarget(settings: ComposerSettings, runnable: WorkflowSummary[]): GenerationTarget | null {
  const kind = effectiveKind(settings, runnable);
  const options = workflowsForKind(runnable, kind);
  const workflow = options.find((option) => option.id === settings.workflowByKind[kind]) ?? options[0];
  if (!workflow) return null;
  return { workflow, providerModelId: settings.modelByWorkflow[workflow.id] ?? null };
}

/** Saved comparison targets that still resolve to a runnable workflow of the same kind. */
export function comparisonTargets(settings: ComposerSettings, runnable: WorkflowSummary[]): GenerationTarget[] {
  const primary = activeTarget(settings, runnable);
  if (!primary) return [];
  const kind = workflowOutputKind(primary.workflow);
  const extras: GenerationTarget[] = [];
  for (const entry of settings.extraTargets) {
    const workflow = runnable.find((option) => option.id === entry.workflowId);
    if (!workflow || workflowOutputKind(workflow) !== kind) continue;
    extras.push({ workflow, providerModelId: entry.providerModelId });
  }
  const primaryKey = targetKey(primary);
  return uniqueTargets(extras).filter((target) => targetKey(target) !== primaryKey);
}

/** Every target a run will use: the active one, then the comparison models. */
export function runTargets(settings: ComposerSettings, runnable: WorkflowSummary[]): GenerationTarget[] {
  const primary = activeTarget(settings, runnable);
  return primary ? [primary, ...comparisonTargets(settings, runnable)] : [];
}

/** Add the active target to the comparison list (no-op when it is already there or the list is full). */
export function withComparisonTarget(settings: ComposerSettings, target: GenerationTarget): ComposerSettings {
  const entry = { workflowId: target.workflow.id, providerModelId: target.providerModelId };
  const exists = settings.extraTargets.some(
    (item) => item.workflowId === entry.workflowId && item.providerModelId === entry.providerModelId,
  );
  if (exists || settings.extraTargets.length >= MAX_COMPARE_TARGETS - 1) return settings;
  return { ...settings, extraTargets: [...settings.extraTargets, entry] };
}

export function withoutComparisonTarget(settings: ComposerSettings, target: GenerationTarget): ComposerSettings {
  return {
    ...settings,
    extraTargets: settings.extraTargets.filter(
      (item) => !(item.workflowId === target.workflow.id && item.providerModelId === target.providerModelId),
    ),
  };
}

/** Aspect ratios to offer for a workflow; empty when it does not take one. */
export function aspectRatioOptions(workflow: WorkflowSummary | null | undefined): string[] {
  if (!workflow?.ui?.aspectRatio) return [];
  const supported = workflow.supportedAspectRatios;
  return supported && supported.length > 0 ? supported : COMMON_ASPECT_RATIOS;
}

/** Ignore models without a ratio control. Empty intersections must block a comparison. */
export function sharedRatios(targets: GenerationTarget[]) {
  const sized = targets.filter((t) => t.workflow.ui.aspectRatio);
  const lists = sized.map((t) => t.workflow.supportedAspectRatios).filter((a): a is string[] => !!a?.length);
  const options = lists.length
    ? lists[0].filter((ratio) => lists.every((list) => list.includes(ratio)))
    : aspectRatioOptions(sized[0]?.workflow);
  return { options, conflict: sized.length > 0 && !options.length };
}

/** The aspect ratio to send: the saved one when offered, else the first option. */
export function effectiveAspectRatio(settings: ComposerSettings, workflow: WorkflowSummary | null | undefined): string | undefined {
  const options = aspectRatioOptions(workflow);
  if (options.length === 0) return undefined;
  return options.includes(settings.aspectRatio) ? settings.aspectRatio : options[0];
}

export type RunSummary = {
  variables: string[];
  values: VariableValues;
  /** Variables still waiting for values. */
  missing: string[];
  /** Generations the run will start (after the cap). */
  total: number;
  /** Generations asked for before the cap. */
  requested: number;
  truncated: boolean;
};

/** Work out how many generations a prompt + settings will start. */
export function summarizeRun(
  prompt: string,
  rawValues: Record<string, string>,
  targetCount: number,
  count: number,
): RunSummary {
  const variables = extractVariables(prompt);
  const values: VariableValues = {};
  for (const name of variables) values[name] = parseVariableValues(rawValues[name] ?? "");
  const missing = variables.filter((name) => values[name]!.length === 0);
  const cells = missing.length > 0 ? 0 : combinationCount(prompt, values);
  const requested = cells * Math.max(1, targetCount) * Math.max(1, count);
  const total = Math.min(requested, MAX_GRID_CELLS);
  return { variables, values, missing, total, requested, truncated: requested > total };
}

const KIND_WORDS: Record<OutputKind, string[]> = {
  image: ["image", "images"],
  video: ["video", "videos"],
  audio: ["audio", "sound", "music"],
  mesh: ["3d", "mesh"],
};

/**
 * A workflow's name without the output type, which the Image / Video / Audio
 * switch beside it already says: "OpenRouter Image" reads as "OpenRouter".
 */
export function shortWorkflowLabel(label: string, kind: OutputKind): string {
  const words = label.trim().split(/\s+/);
  const kept = words.filter((word) => !KIND_WORDS[kind].includes(word.toLowerCase()));
  return kept.length > 0 && kept.length < words.length ? kept.join(" ") : label.trim();
}
