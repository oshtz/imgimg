import { useEffect, useRef, useState } from "react";
import { TbChevronDown, TbChevronRight, TbLink, TbPlayerPlay, TbSettings, TbTrash, TbX } from "react-icons/tb";
import type { ApiBaseUrl, DiscoveredModel, WorkflowSummary } from "../../api";
import { ProviderModelPicker } from "../../components/ReplicateModelPicker";
import { usePersistedState } from "../../hooks/usePersistedState";
import { cn } from "../../utils/cn";
import { dynamicProviderFor, pinnedModelsKey, workflowOutputKind, type GenerationTarget } from "../gen/targets";
import type { CanvasNode } from "../types";
import {
  canAppendStep,
  CANVAS_TOOLS,
  chainProblem,
  describeChain,
  findTool,
  toolInputForNodeType,
  toolsForInput,
  type CanvasTool,
  type ChainStep,
} from "./catalog";
import { editWorkflows, videoWorkflows, type SavedTarget } from "./toolModels";
import type { CanvasTools } from "./useCanvasTools";

type Props = {
  apiBaseUrl: ApiBaseUrl;
  tools: CanvasTools;
  node: CanvasNode;
  anchorX: number;
  anchorY: number;
  above: boolean;
  onClose: () => void;
};

const sectionTitle = "px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-zinc-400 dark:text-zinc-500";
const chip =
  "rounded-md border border-zinc-200 px-2 py-0.5 text-[11px] text-zinc-600 transition-colors hover:border-zinc-400 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:text-zinc-300 disabled:hover:border-zinc-200 disabled:hover:bg-transparent dark:disabled:text-zinc-600 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-zinc-500 dark:hover:bg-zinc-800";
const selectClass =
  "h-8 w-full rounded-md border border-zinc-200 bg-white px-2 text-xs text-zinc-700 outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200";

function ModelSlot({
  apiBaseUrl,
  label,
  target,
  options,
  onChange,
}: {
  apiBaseUrl: ApiBaseUrl;
  label: string;
  target: GenerationTarget | null;
  options: WorkflowSummary[];
  onChange: (next: SavedTarget | null) => void;
}) {
  const [pinnedByKey, setPinnedByKey] = usePersistedState<Record<string, DiscoveredModel[]>>(
    "imgimg.canvas.composer.pinned.v1",
    {},
  );
  if (!target || options.length === 0) {
    return (
      <div className="px-3 pb-2 text-[11px] text-zinc-500 dark:text-zinc-400">
        <span className="font-medium text-zinc-600 dark:text-zinc-300">{label}:</span> nothing available yet — connect a provider in Settings.
      </div>
    );
  }
  const { workflow } = target;
  const provider = dynamicProviderFor(workflow);
  const pinnedKey = pinnedModelsKey(workflow);
  return (
    <div className="space-y-1 px-3 pb-2">
      <div className="text-[11px] font-medium text-zinc-600 dark:text-zinc-300">{label}</div>
      {options.length > 1 && (
        <select
          aria-label={`${label} workflow`}
          value={workflow.id}
          onChange={(event) => onChange({ workflowId: event.target.value, providerModelId: null })}
          className={selectClass}
        >
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      )}
      {provider ? (
        <ProviderModelPicker
          apiBaseUrl={apiBaseUrl}
          provider={provider}
          selectedModelId={target.providerModelId}
          compact
          assetType={workflowOutputKind(workflow)}
          onSelect={(modelId) => onChange({ workflowId: workflow.id, providerModelId: modelId })}
          onClear={() => onChange({ workflowId: workflow.id, providerModelId: null })}
          pinnedModels={pinnedByKey[pinnedKey] ?? []}
          onPin={(model) =>
            setPinnedByKey((prev) => ({
              ...prev,
              [pinnedKey]: [...(prev[pinnedKey] ?? []).filter((item) => item.modelId !== model.modelId), model],
            }))
          }
          onUnpin={(modelId) =>
            setPinnedByKey((prev) => ({ ...prev, [pinnedKey]: (prev[pinnedKey] ?? []).filter((item) => item.modelId !== modelId) }))
          }
        />
      ) : (
        options.length === 1 && <div className="text-[11px] text-zinc-500 dark:text-zinc-400">{workflow.label}</div>
      )}
    </div>
  );
}

/** Menu of named tools and saved chains for the selected image or video. */
export function ToolMenu({ apiBaseUrl, tools, node, anchorX, anchorY, above, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const input = toolInputForNodeType(node.type);
  const available = input ? toolsForInput(input) : [];
  const [expanded, setExpanded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showModels, setShowModels] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; steps: ChainStep[] } | null>(null);

  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      const targetNode = event.target as Node;
      if (ref.current?.contains(targetNode)) return;
      // The model picker renders its list in a portal outside this menu.
      if ((event.target as HTMLElement).closest?.("[role='dialog'], .z-90")) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const timer = setTimeout(() => document.addEventListener("mousedown", onMouseDown), 0);
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const handleResult = (result: Awaited<ReturnType<CanvasTools["runTool"]>>) => {
    if (result.ok) {
      onClose();
      return;
    }
    setError(result.error);
    if ("needs" in result && result.needs && result.needs !== "upscale") setShowModels(true);
  };

  const runTool = async (tool: CanvasTool, variantIds?: string[]) => {
    if (draft) return;
    setError(null);
    setRunning(tool.id);
    try {
      handleResult(await tools.runTool(tool, node, variantIds));
    } finally {
      setRunning(null);
    }
  };

  const appendStep = (tool: CanvasTool, variantId: string) =>
    setDraft((current) => (current ? { ...current, steps: [...current.steps, { toolId: tool.id, variantId }] } : current));

  const draftTools = draft && input ? CANVAS_TOOLS.filter((tool) => canAppendStep(draft.steps, tool, input)) : [];
  const listed = draft ? draftTools : available;

  return (
    <div
      ref={ref}
      className="pointer-events-auto absolute z-40 max-h-[70vh] w-72 overflow-y-auto rounded-lg border border-zinc-200 bg-white pb-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-800"
      style={{ left: anchorX, top: anchorY, transform: `translateX(-50%)${above ? " translateY(-100%)" : ""}` }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="flex items-center justify-between px-3 pt-2">
        <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">{draft ? "New chain" : "Tools"}</span>
        <button
          type="button"
          onClick={() => setShowModels((open) => !open)}
          aria-expanded={showModels}
          title="Models used by tools"
          className="rounded p-1 text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-700"
        >
          <TbSettings size={14} />
        </button>
      </div>

      {showModels && (
        <div className="mt-1 border-y border-zinc-200 bg-zinc-50/70 pt-2 dark:border-zinc-700 dark:bg-zinc-900/40">
          <ModelSlot
            apiBaseUrl={apiBaseUrl}
            label="Image editing model"
            target={tools.models.edit}
            options={editWorkflows(tools.runnable)}
            onChange={(next) => tools.setToolModel("edit", next)}
          />
          <ModelSlot
            apiBaseUrl={apiBaseUrl}
            label="Video model"
            target={tools.models.video}
            options={videoWorkflows(tools.runnable)}
            onChange={(next) => tools.setToolModel("video", next)}
          />
        </div>
      )}

      {draft && (
        <div className="space-y-1.5 px-3 pt-2">
          <input
            autoFocus
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            placeholder="Chain name"
            aria-label="Chain name"
            className={selectClass}
          />
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {draft.steps.length === 0 ? "Pick the first step below." : describeChain(draft)}
          </p>
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={draft.steps.length === 0}
              onClick={() => {
                tools.saveChain({ id: crypto.randomUUID(), name: draft.name.trim() || describeChain(draft), steps: draft.steps });
                setDraft(null);
              }}
              className="rounded-md bg-zinc-900 hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500 px-2 py-1 text-[11px] font-medium text-white"
            >
              Save chain
            </button>
            <button
              type="button"
              disabled={draft.steps.length === 0}
              onClick={() => setDraft({ ...draft, steps: draft.steps.slice(0, -1) })}
              className={chip}
            >
              Undo step
            </button>
            <button type="button" onClick={() => setDraft(null)} className={chip}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {!draft && <div className={sectionTitle}>{input === "video" ? "For this video" : "For this image"}</div>}
      {draft && <div className={sectionTitle}>Add a step</div>}
      {listed.length === 0 && (
        <p className="px-3 pb-2 text-[11px] text-zinc-500 dark:text-zinc-400">
          {draft ? "No tool can follow the last step." : "No tools for this kind of item."}
        </p>
      )}
      {listed.map((tool) => {
        const multi = tool.variants.length > 1;
        const open = Boolean(draft) || expanded === tool.id;
        return (
          <div key={tool.id}>
            <div className="flex items-stretch">
              <button
                type="button"
                disabled={running !== null}
                onClick={() => (draft ? (multi ? undefined : appendStep(tool, tool.variants[0]!.id)) : void runTool(tool))}
                className="min-w-0 flex-1 px-3 py-1.5 text-left transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-700/60"
              >
                <div className="text-xs font-medium text-zinc-800 dark:text-zinc-100">
                  {tool.label}
                  {running === tool.id && <span className="ml-1.5 font-normal text-zinc-400">starting…</span>}
                </div>
                <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">{tool.description}</div>
              </button>
              {multi && !draft && (
                <button
                  type="button"
                  aria-label={`${open ? "Hide" : "Show"} ${tool.label} options`}
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? null : tool.id)}
                  className="px-2 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-700/60"
                >
                  {open ? <TbChevronDown size={14} /> : <TbChevronRight size={14} />}
                </button>
              )}
            </div>
            {multi && open && (
              <div className="flex flex-wrap gap-1 px-3 pb-1.5">
                {tool.variants.map((variant) => (
                  <button
                    key={variant.id}
                    type="button"
                    disabled={running !== null}
                    onClick={() => (draft ? appendStep(tool, variant.id) : void runTool(tool, [variant.id]))}
                    className={chip}
                  >
                    {variant.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {!draft && (
        <>
          <div className={cn(sectionTitle, "flex items-center justify-between")}>
            <span>Chains</span>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setDraft({ name: "", steps: [] });
              }}
              title="Save a sequence of tools (say Relight, then Upscale) and run it in one click"
              className="rounded px-1 text-[10px] normal-case tracking-normal text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-700"
            >
              + New chain
            </button>
          </div>
          {tools.chains.map((chain) => {
            const problem = chainProblem(chain, input);
            const missing = chain.steps.some((step) => !findTool(step.toolId));
            return (
              <div key={chain.id} className="flex items-center gap-1 px-3 py-1">
                <TbLink size={13} className="shrink-0 text-zinc-400" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-zinc-800 dark:text-zinc-100">{chain.name}</div>
                  <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400" title={describeChain(chain)}>
                    {problem && !missing ? problem : describeChain(chain)}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={Boolean(problem) || running !== null}
                  title={problem ?? `Run ${chain.name}`}
                  aria-label={`Run ${chain.name}`}
                  onClick={async () => {
                    setError(null);
                    setRunning(chain.id);
                    try {
                      handleResult(await tools.runChain(chain, node));
                    } finally {
                      setRunning(null);
                    }
                  }}
                  className="rounded p-1 text-zinc-600 hover:bg-zinc-100 disabled:opacity-30 dark:text-zinc-300 dark:hover:bg-zinc-700"
                >
                  <TbPlayerPlay size={14} />
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${chain.name}`}
                  title="Delete chain"
                  onClick={() => tools.deleteChain(chain.id)}
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-700"
                >
                  <TbTrash size={13} />
                </button>
              </div>
            );
          })}
        </>
      )}

      {error && (
        <p role="alert" className="mx-3 mb-1 mt-1 flex items-start gap-1 rounded-md bg-red-50 px-2 py-1.5 text-[11px] text-red-700 dark:bg-red-950/40 dark:text-red-300">
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setError(null)} className="shrink-0">
            <TbX size={12} />
          </button>
        </p>
      )}
    </div>
  );
}
