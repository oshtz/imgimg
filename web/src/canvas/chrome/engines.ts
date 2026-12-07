/** Display names for the providers ("engines") the canvas agent can generate with. */
const ENGINE_LABELS: Record<string, string> = {
  comfyui: "ComfyUI",
  replicate: "Replicate",
  fal: "Fal",
  openrouter: "OpenRouter",
  kie: "Kie",
};

export function engineLabel(engine: string): string {
  return ENGINE_LABELS[engine] ?? engine;
}

const MODEL_PICKER_ENGINES = ["replicate", "fal", "openrouter"] as const;
export type ModelPickerEngine = (typeof MODEL_PICKER_ENGINES)[number];

/** The provider whose model list applies to an engine, or null when it has none to choose from. */
export function modelPickerEngine(engine: string): ModelPickerEngine | null {
  return (MODEL_PICKER_ENGINES as readonly string[]).includes(engine) ? (engine as ModelPickerEngine) : null;
}
