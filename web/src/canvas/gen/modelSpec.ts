import type { ApiBaseUrl, WorkflowParameter } from "../../api";
import { getFalModelParameters, getReplicateModelParameters } from "../../client";
import { dynamicProviderFor, referenceLimit, targetKey, type GenerationTarget } from "./targets";

/** What a provider model's input schema says about how to call it. */
export type ModelInputSpec = {
  /** Input keys that take image/file URLs; `[]` means the model takes none. */
  fileInputKeys?: string[];
  /** Name of the prompt input when it is not "prompt". */
  promptField?: string;
  maxFileInputs?: number | null;
  parameters?: WorkflowParameter[];
  seedParameter?: WorkflowParameter;
};

/** Only count image slots. A mask, soundtrack or video is not a second reference. */
export function modelReferenceLimit({ workflow }: GenerationTarget, spec?: ModelInputSpec): number {
  if (!workflow.supportsImageInput) return 0;
  if (!spec?.fileInputKeys) return referenceLimit(workflow);
  const keys = spec.fileInputKeys.filter((key) =>
    !/mask|audio|sound|music|depth|normal_map|model_url|lora/i.test(key) &&
    (!/video/i.test(key) || /image|frame/i.test(key)),
  );
  if (!keys.length) return 0;
  const cap = keys.some((key) => key.endsWith("[]")) ? spec.maxFileInputs ?? workflow.maxImageInputs ?? Infinity : keys.length;
  return Math.min(cap, workflow.maxImageInputs || cap);
}

const cache = new Map<string, Promise<ModelInputSpec>>();

/** Normalise a raw schema lookup into the fields `createGeneration` takes. */
export function specFromSchemaResult(result: unknown): ModelInputSpec {
  if (!result || typeof result !== "object") return {};
  const raw = result as ModelInputSpec;
  const spec: ModelInputSpec = {};
  if (Array.isArray(raw.parameters)) spec.parameters = raw.parameters;
  if (raw.seedParameter?.type === "number") spec.seedParameter = raw.seedParameter;
  if (Array.isArray(raw.fileInputKeys)) {
    spec.fileInputKeys = raw.fileInputKeys.filter((key): key is string => typeof key === "string");
  }
  if (typeof raw.promptField === "string" && raw.promptField && raw.promptField !== "prompt") {
    spec.promptField = raw.promptField;
  }
  if (typeof raw.maxFileInputs === "number") spec.maxFileInputs = raw.maxFileInputs;
  return spec;
}

/**
 * Look up (and cache) the input spec for a target's provider model. Targets
 * without a dynamic model, and lookups that fail, resolve to an empty spec so
 * the backend falls back to its defaults.
 */
export function loadModelInputSpec(apiBaseUrl: ApiBaseUrl, target: GenerationTarget): Promise<ModelInputSpec> {
  const provider = dynamicProviderFor(target.workflow);
  const model = target.providerModelId?.trim();
  if (!provider || !model || provider === "openrouter") return Promise.resolve({});

  const key = targetKey(target);
  const cached = cache.get(key);
  if (cached) return cached;

  const lookup = (provider === "fal"
    ? getFalModelParameters(apiBaseUrl, model)
    : getReplicateModelParameters(apiBaseUrl, model)
  )
    .then(specFromSchemaResult)
    .catch(() => {
      // Do not cache a failure: the next run may succeed.
      cache.delete(key);
      return {} as ModelInputSpec;
    });
  cache.set(key, lookup);
  return lookup;
}

/** Test hook: forget every cached lookup. */
export function clearModelInputSpecCache(): void {
  cache.clear();
}
