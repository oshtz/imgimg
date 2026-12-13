import { useEffect, useRef, useState } from "react";
import type { ApiBaseUrl, CompareModel, DiscoveredModel, ProviderStatus, WorkflowSummary } from "../../api";
import { CompareModelPicker } from "../../components/CompareModelPicker";
import { usePersistedState } from "../../hooks/usePersistedState";
import type { GenerationTarget } from "./targets";

function modelFor({ workflow, providerModelId }: GenerationTarget): CompareModel {
  const provider = workflow.engine ?? "comfyui";
  return {
    id: providerModelId ? `${provider}:${providerModelId}` : workflow.id,
    provider, displayName: providerModelId || workflow.label, workflowId: workflow.id,
    thumbnailUrl: null, description: null, supportsAspectRatio: workflow.ui.aspectRatio,
    supportedAspectRatios: workflow.supportedAspectRatios, supportsImageInput: !!workflow.supportsImageInput,
    replicateModel: provider === "replicate" ? providerModelId ?? undefined : undefined,
    openrouterModel: provider === "openrouter" ? providerModelId ?? undefined : undefined,
    falModel: provider === "fal" ? providerModelId ?? undefined : undefined,
  };
}

type Props = {
  apiBaseUrl: ApiBaseUrl;
  providerStatus: ProviderStatus | null;
  workflows: WorkflowSummary[];
  targets: GenerationTarget[];
  onClose: () => void;
  onApply: (targets: GenerationTarget[]) => void;
};

export function CanvasComparison({ apiBaseUrl, providerStatus, workflows, targets, onClose, onApply }: Props) {
  const [pinned, setPinned] = usePersistedState<DiscoveredModel[]>("imgimg.pinnedCompareModels.v1", []);
  const [selection, setSelection] = useState(() => targets.filter((t) => !t.workflow.dynamicModel || t.providerModelId).map(modelFor));
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const available = workflows.filter((w) => !w.dynamicModel).map((workflow) => modelFor({ workflow, providerModelId: null }));
  const chosen: GenerationTarget[] = [];
  for (const model of selection) {
    const workflow = workflows.find((w) => w.id === model.workflowId);
    if (workflow) chosen.push({ workflow, providerModelId: model.replicateModel ?? model.openrouterModel ?? model.falModel ?? null });
  }
  const missing = chosen.length !== selection.length;
  return (
    <dialog ref={dialog} aria-label="Compare image models" onCancel={onClose} onKeyDown={(e) => e.stopPropagation()}
      className="m-auto w-[680px] max-w-[94vw] rounded-2xl bg-white p-0 text-zinc-800 shadow-2xl backdrop:bg-black/40 dark:bg-zinc-900 dark:text-zinc-100">
      <div className="max-h-[68vh] overflow-y-auto p-4">
        <CompareModelPicker apiBaseUrl={apiBaseUrl} providerStatus={providerStatus} models={available} modelsLoading={false}
          selectedModels={selection} onSelectionChange={setSelection} pinnedCatalogModels={pinned}
          onPinModel={(model) => setPinned((items) => [...items, model])}
          onUnpinModel={(id, provider) => setPinned((items) => items.filter((m) => m.modelId !== id || m.provider !== provider))} />
      </div>
      <footer className="flex items-center gap-3 border-t border-zinc-200 p-3 text-xs dark:border-zinc-700">
        <span className="mr-auto">{missing ? "Remove unavailable models to continue." : "Review your prompt before generating."}</span>
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="button" disabled={missing || chosen.length < 2} onClick={() => onApply(chosen)}
          className="shrink-0 rounded-md bg-zinc-900 px-3 py-2 text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
          Apply comparison
        </button>
      </footer>
    </dialog>
  );
}
