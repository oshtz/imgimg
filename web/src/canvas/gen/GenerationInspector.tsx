import { TbAdjustmentsHorizontal, TbX } from "react-icons/tb";
import type { Model } from "../../types";
import { inspectorFields, type ParameterValues } from "./inspector";
import type { ModelInputSpec } from "./modelSpec";
import type { GenerationTarget } from "./targets";

type Props = {
  target: GenerationTarget;
  spec?: ModelInputSpec;
  models: Model[];
  values: ParameterValues;
  onChange: (values: ParameterValues) => void;
  onClose: () => void;
  comparing: boolean;
  right: number;
  bottom: number;
};

const input = "mt-1 h-8 w-full min-w-0 rounded-md border border-zinc-200 bg-zinc-50 px-2 text-xs text-zinc-900 outline-none focus:ring-2 focus:ring-zinc-400 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100";

export function GenerationInspector({ target, spec, models, values, onChange, onClose, comparing, right, bottom }: Props) {
  const { workflow, providerModelId } = target;
  const { fields, lora } = inspectorFields(workflow, spec);
  const needsSchema = workflow.dynamicModel && providerModelId && (workflow.engine === "fal" || workflow.engine === "replicate");
  const set = (key: string, value: string | boolean) => {
    const next = { ...values, [key]: value };
    if (value === "") delete next[key];
    onChange(next);
  };

  return (
    <aside aria-label="Generation settings"
      className="pointer-events-auto absolute top-14 z-40 flex w-72 max-w-full flex-col self-start overflow-hidden rounded-xl border border-zinc-200 bg-white text-xs text-zinc-700 shadow-xl dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
      style={{ right, maxWidth: `calc(100% - ${right + 12}px)`, maxHeight: `calc(100% - ${bottom + 56}px)` }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") onClose();
      }}>
      <header className="flex shrink-0 items-center gap-2 border-b border-zinc-200 px-3 py-2 dark:border-zinc-700">
        <TbAdjustmentsHorizontal size={16} />
        <h3 className="font-semibold">Generation settings</h3>
        <button type="button" className="ml-auto disabled:opacity-40" disabled={!Object.keys(values).length} onClick={() => onChange({})}>Reset</button>
        <button type="button" aria-label="Close settings" className="p-1" onClick={onClose}><TbX size={16} /></button>
      </header>
      <div className="min-h-0 space-y-3 overflow-y-auto p-3">
        <div>
          <p className="break-words font-medium">{providerModelId || workflow.label}</p>
          <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">{comparing ? "Changes apply to this model only." : "Settings reset when you switch models or boards."}</p>
        </div>
        {lora && <label className="block">LoRA
          <select className={input} value={String(values.lora ?? "")} onChange={(e) => set("lora", e.target.value)}>
            <option value="">No LoRA</option>
            {models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select>
          {!models.length && <span className="mt-1 block text-[11px]">Enable LoRAs in Settings to use them here.</span>}
        </label>}
        {needsSchema && !spec ? <p role="status">Loading model settings…</p>
          : needsSchema && !spec?.parameters && !spec?.fileInputKeys ? (
            <p role="status">Model settings couldn’t load. Reopen this panel to try again.</p>
          ) : !fields.length && !lora && (
          <p>{workflow.dynamicModel && !providerModelId ? "Choose a model in the prompt bar." : "No additional controls available for this model."}</p>
        )}
        <div className="grid grid-cols-2 gap-3">
          {fields.map((field) => {
            const value = values[field.name];
            const fallback = field.name === "seed" ? "Random" : field.default === "" ? "Auto" : String(field.default);
            return (
              <label key={field.name} title={field.description} className={field.name === "width" || field.name === "height" ? "min-w-0" : "col-span-2 min-w-0"}>
                {field.label}{field.unit && ` (${field.unit})`}
                {field.type === "boolean" ? (
                  <select className={input} value={String(value ?? "")} onChange={(e) => set(field.name, e.target.value === "" ? "" : e.target.value === "true")}>
                    <option value="">Default ({field.default ? "On" : "Off"})</option>
                    <option value="true">On</option><option value="false">Off</option>
                  </select>
                ) : field.type === "select" ? (
                  <select className={input} value={String(value ?? "")} onChange={(e) => set(field.name, e.target.value)}>
                    <option value="">Default ({fallback})</option>
                    {field.options?.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                  </select>
                ) : (
                  <input className={input} type={field.type} min={field.min} max={field.max} step={field.step ?? "any"}
                    placeholder={fallback} value={String(value ?? "")} onChange={(e) => set(field.name, e.target.value)} />
                )}
              </label>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
