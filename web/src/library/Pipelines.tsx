import { useEffect, useState } from "react";
import { TbChevronDown, TbGitBranch, TbPlayerPlayFilled, TbTrash } from "react-icons/tb";
import type { WorkflowSummary } from "../api";
import { isMeshAsset } from "../canvas/mesh/meshFormats";
import { unavailableStep } from "../canvas/gen/usePipelineRun";
import { NON_PLACEABLE_TYPES } from "../canvas/workspace/types";
import { deletePipeline, getGeneration, listPipelines, savePipeline } from "../tauri-api";
import type { Generation, Pipeline } from "../types";
import { extractError } from "../utils/extractError";
import { mediaKindForAsset } from "../utils/media";
import { extractVariables } from "../utils/promptVariables";
import { isImported, modelKeyOf } from "./recipe";

const field = "block mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-xs text-zinc-900 outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100";
const primary = "inline-flex items-center justify-center gap-1 rounded-md bg-zinc-900 px-3 py-1.5 font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900";
const hint = "text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400";

type Draft = { generationId: string; prompt: string; model: string; needsPrompt: boolean };

export function canSaveStep(item: Generation) {
  if (item.status !== "succeeded" || isImported(item) || (item.batchSize ?? 1) > 1) return false;
  const assets = item.assets.filter((a) => a.isActive !== false && !NON_PLACEABLE_TYPES.has(a.type));
  return assets.length === 1 && mediaKindForAsset(assets[0]) === "image" && !isMeshAsset(assets[0]);
}

/** Follow input edges only. A replay shares its parent's input and supersedes that step. */
export async function branchSteps(result: Generation) {
  const seen = new Set<string>();
  const steps: Draft[] = [];
  let current: Generation | null = result;
  let previousInput: string | null | undefined;
  while (current && canSaveStep(current)) {
    if (seen.has(current.id)) throw new Error("This branch contains a circular link.");
    seen.add(current.id);
    if (!previousInput || current.imageInputUrl !== previousInput) {
      steps.push({
        generationId: current.id, model: modelKeyOf(current),
        prompt: current.prompt, needsPrompt: !!current.prompt.trim(),
      });
    }
    previousInput = current.imageInputUrl;
    if (!current.parentGenerationId || (!previousInput && !current.workflowParams?._reference_count)) break;
    current = await getGeneration(current.parentGenerationId);
  }
  return steps.reverse();
}

export function SaveBranch({ result, onSaved }: { result: Generation; onSaved: (id: string) => void }) {
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<Draft[]>();
  const [start, setStart] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const included = steps?.slice(start);

  async function prepare() {
    setError("");
    setBusy(true);
    try {
      setSteps(await branchSteps(result));
    } catch (err) {
      setError(extractError(err, "Could not read this branch."));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!included?.length || busy) return;
    setBusy(true);
    setError("");
    try {
      const saved = await savePipeline(name.trim(), included.map(({ generationId, prompt }) => ({ generationId, prompt })));
      onSaved(saved.id);
    } catch (err) {
      setError(extractError(err, "Could not save this workflow."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2">
      {!steps ? (
        <button type="button" className="flex items-center gap-1.5 font-medium hover:underline" disabled={busy} onClick={prepare}>
          <TbGitBranch size={14} />{busy ? "Reading branch…" : "Save as workflow"}
        </button>
      ) : (
        <div className="space-y-2 rounded-lg border border-zinc-200 p-2.5 dark:border-zinc-700">
          <label className="block font-medium">Workflow name
            <input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="Studio portrait" />
          </label>
          {steps.length > 1 && <label className="block">Start at
            <select className={field} value={start} onChange={(e) => setStart(Number(e.target.value))}>
              {steps.map((step, i) => <option key={step.generationId} value={i}>{i + 1}. {step.prompt.slice(0, 48) || step.model}</option>)}
            </select>
          </label>}
          <p className={hint}>Replace text with [SUBJECT] or any [NAME] to fill it in at run time. Each edit uses the previous result and keeps its other references.</p>
          {included?.map((step, i) => (
            <label key={step.generationId} className="block">
              <span className="block truncate">{i + 1}. {step.model}</span>
              <textarea className={field} aria-label={`Step ${i + 1} prompt`} rows={2} value={step.prompt}
                onChange={(event) => setSteps(steps.map((s) => s === step ? { ...s, prompt: event.target.value } : s))} />
            </label>
          ))}
          <div className="flex items-center justify-end gap-3">
            <button type="button" disabled={busy} onClick={() => { setSteps(undefined); setStart(0); setError(""); }}>Cancel</button>
            <button type="button" className={primary} disabled={busy || !name.trim() || included?.some((s) => s.needsPrompt && !s.prompt.trim())} onClick={save}>
              {busy ? "Saving…" : "Save workflow"}
            </button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-red-500">{error}</p>}
    </section>
  );
}

export type PipelineControls = {
  runnable: WorkflowSummary[];
  selectedImageId?: string;
  running: boolean;
  onRun: (pipeline: Pipeline, useSelection: boolean) => void;
};

export function PipelinesTab({ initialId, ...controls }: PipelineControls & { initialId?: string }) {
  const [items, setItems] = useState<Pipeline[]>();
  const [open, setOpen] = useState(initialId);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    listPipelines().then((list) => { if (active) setItems(list); }).catch((err) => {
      if (active) setError(extractError(err, "Could not load workflows."));
    });
    return () => { active = false; };
  }, []);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3 text-xs text-zinc-700 dark:text-zinc-200">
      {error && <p role="alert" className="text-red-500">{error}</p>}
      {!items && !error && <p>Loading workflows…</p>}
      {items?.length === 0 && <p className={hint}>Open History on a generated image and choose Save as workflow to reuse its steps here.</p>}
      {items?.map((item) => (
        <section key={item.id} className="border-b border-zinc-200 dark:border-zinc-700">
          <button type="button" className="flex w-full items-center gap-2 py-2 text-left" aria-expanded={open === item.id}
            onClick={() => setOpen(open === item.id ? undefined : item.id)}>
            <TbGitBranch size={15} />
            <span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
            <span className={hint}>{item.steps.length} {item.steps.length === 1 ? "step" : "steps"}</span>
            <TbChevronDown className={open === item.id ? "rotate-180" : ""} />
          </button>
          {open === item.id && <PipelineForm {...controls} pipeline={item}
            onDeleted={() => setItems((prev) => prev?.filter((entry) => entry.id !== item.id))} />}
        </section>
      ))}
    </div>
  );
}

function PipelineForm({ pipeline, selectedImageId, running, runnable, onRun, onDeleted }: PipelineControls & {
  pipeline: Pipeline; onDeleted: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [sourceId, setSourceId] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const names = [...new Set(pipeline.steps.flatMap((step) => extractVariables(step.prompt)))];
  const missing = unavailableStep(pipeline, runnable);
  const useSelection = !!sourceId && sourceId === selectedImageId;
  const valueFor = (key: string) => Object.hasOwn(values, key) ? values[key] : "";
  const ready = names.every((key) => valueFor(key).trim());
  const steps = pipeline.steps.map((step) => ({
    ...step, prompt: step.prompt.replace(/\[([^\[\]]+)\]/g, (token, key) => valueFor(key).trim() || token),
  }));

  async function remove() {
    try {
      await deletePipeline(pipeline.id);
      onDeleted();
    } catch (err) {
      setError(extractError(err, "Could not delete this workflow."));
    }
  }

  return (
    <div className="space-y-3 pb-3">
      {names.map((key) => (
        <label key={key} className="block">{key}
          <input className={field} value={valueFor(key)}
            onChange={(e) => setValues({ ...values, [key]: e.target.value })} />
        </label>
      ))}
      {pipeline.steps[0]?.referenceCount > 0 && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={useSelection} disabled={!selectedImageId}
            onChange={(e) => setSourceId(e.target.checked ? selectedImageId : undefined)} />
          {selectedImageId ? "Use selected image as the first reference" : "Select one canvas image to replace the first reference"}
        </label>
      )}
      <ol className="space-y-2">
        {steps.map((step, i) => (
          <li key={i} className="border-l-2 border-zinc-200 pl-2 dark:border-zinc-700">
            <div className="break-words font-medium">{i + 1}. {step.modelKey}</div>
            <p className="whitespace-pre-wrap break-words">{step.prompt}</p>
            <span className={hint}>Seed {step.seed}{step.referenceCount > 0 && ` · ${step.referenceCount} ref${step.referenceCount > 1 ? "s" : ""}`}</span>
          </li>
        ))}
      </ol>
      <p className={hint}>{missing ? `${missing.workflowId} is unavailable. Check your providers and workflows.`
        : "Each step starts a generation. Cloud models may incur charges. Keep this board open for the next step."}</p>
      {error && <p role="alert" className="text-red-500">{error}</p>}
      <div className="flex items-center justify-between gap-2">
        {confirm ? <>
          <button type="button" onClick={() => setConfirm(false)}>Cancel</button>
          <button type="button" className="text-red-500" disabled={running} onClick={remove}>Delete workflow</button>
        </> : <>
          <button type="button" aria-label="Remove workflow" className="p-1" disabled={running} onClick={() => setConfirm(true)}><TbTrash size={15} /></button>
          <button type="button" className={primary} disabled={!ready || !!missing || running}
            onClick={() => onRun({ ...pipeline, steps }, useSelection)}>
            <TbPlayerPlayFilled />Run {steps.length} {steps.length === 1 ? "step" : "steps"}
          </button>
        </>}
      </div>
    </div>
  );
}
