import type { WorkflowParameter, WorkflowSummary } from "../../api";
import type { ModelInputSpec } from "./modelSpec";

export type ParameterValues = Record<string, number | boolean | string>;
export type RunSettings = {
  modelId?: string;
  presetId?: string;
  presetImageCount?: number;
  seed?: number;
  width?: number;
  height?: number;
  workflowParams?: ParameterValues;
};

export function inspectorFields(workflow: WorkflowSummary, spec?: ModelInputSpec) {
  const local = !workflow.engine || workflow.engine === "comfyui";
  const tokens = workflow.templateTokens ?? [];
  const dynamic = workflow.dynamicModel && (workflow.engine === "fal" || workflow.engine === "replicate");
  const params = dynamic ? spec?.parameters ?? [] : workflow.parameters ?? [];
  const has = (name: string) => tokens.includes(`__${name.toUpperCase()}__`);
  const fields: WorkflowParameter[] = [];
  const seed = dynamic ? spec?.seedParameter : has("seed") && workflow.engine !== "openrouter"
    ? { name: "seed", type: "number" as const, label: "Seed", default: "", min: 0, step: 1 } : undefined;
  if (seed) fields.push(seed);
  if (local && has("width") && has("height")) {
    fields.push(
      { name: "width", label: "Width", type: "number", min: 1, step: 1, default: "" },
      { name: "height", label: "Height", type: "number", min: 1, step: 1, default: "" },
    );
  }
  for (const param of params) {
    if (param.name.startsWith("_") || ["prompt", "seed", "aspect_ratio", "image_inputs"].includes(param.name)) continue;
    if (local && (!has(param.name) || !/^(denoise|edge_blend|expand_left|expand_right|expand_top|expand_bottom)$/.test(param.name))) continue;
    if (!local && workflow.engine !== "fal" && workflow.engine !== "replicate") continue;
    fields.push(param);
  }
  return { fields, lora: local && has("lora_name") && workflow.supportsLora !== false };
}

/** Resolve local template defaults and explicit overrides supported by this target. */
export function resolveSettings(workflow: WorkflowSummary, spec: ModelInputSpec | undefined, values: ParameterValues) {
  const { fields, lora } = inspectorFields(workflow, spec);
  const settings: RunSettings = {};
  const params: ParameterValues = {};
  const cloud = workflow.engine === "fal" || workflow.engine === "replicate";
  if (lora && typeof values.lora === "string" && values.lora) settings.modelId = values.lora;
  for (const field of fields) {
    // ComfyUI needs concrete token values, including untouched workflow defaults.
    const raw = values[field.name] ?? (cloud ? undefined : field.default);
    if (raw === undefined || raw === "") continue;
    const value = field.type === "number" ? Number(raw) : raw;
    if (typeof value === "number") {
      const whole = field.step === 1 || ["seed", "width", "height"].includes(field.name);
      if (!Number.isFinite(value) || (whole && !Number.isSafeInteger(value))) return { error: `Enter a valid ${field.label.toLowerCase()}.` };
      if (field.min !== undefined && value < field.min) return { error: `${field.label} must be at least ${field.min}.` };
      if (field.max !== undefined && value > field.max) return { error: `${field.label} must be at most ${field.max}.` };
      if (field.name === "seed" || field.name === "width" || field.name === "height") {
        if (field.name !== "seed" && value <= 0) return { error: "Dimensions must be positive." };
        settings[field.name] = value;
        if (!cloud) continue;
      }
    }
    params[field.name] = value;
  }
  if ((settings.width === undefined) !== (settings.height === undefined) &&
      fields.some((f) => f.name === "width") && fields.some((f) => f.name === "height")) {
    return { error: "Enter both width and height, or clear both to use the aspect ratio." };
  }
  if ((settings.width || settings.height) && params.image_size) {
    return { error: "Choose a model size or custom dimensions, or clear both to use the aspect ratio." };
  }
  if (Object.keys(params).length) settings.workflowParams = params;
  return { settings };
}
