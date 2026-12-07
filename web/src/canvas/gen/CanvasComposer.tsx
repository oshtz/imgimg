import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from "react";
import { TbArrowUp, TbColumns, TbCube, TbLoader2, TbMusic, TbPhoto, TbPlus, TbVideo, TbX } from "react-icons/tb";
import type { ApiBaseUrl, DiscoveredModel, ProviderStatus, WorkflowSummary } from "../../api";
import { ProviderModelPicker } from "../../components/ReplicateModelPicker";
import { ChipSelect, chipClass } from "../../components/ui/ChipSelect";
import { usePersistedState } from "../../hooks/usePersistedState";
import { cn } from "../../utils/cn";
import type { CanvasNode } from "../types";
import {
  activeTarget,
  aspectRatioOptions,
  availableKinds,
  comparisonTargets,
  DEFAULT_COMPOSER_SETTINGS,
  effectiveAspectRatio,
  effectiveKind,
  MAX_COMPARE_TARGETS,
  MAX_COUNT,
  runnableWorkflows,
  sanitizeComposerSettings,
  shortWorkflowLabel,
  summarizeRun,
  withComparisonTarget,
  withoutComparisonTarget,
  workflowsForKind,
  type ComposerSettings,
} from "./composerState";
import { isReferenceCandidate } from "./referenceImages";
import type { RunRequest } from "./runPlan";
import { applySeedSettings, type ComposerSeed } from "./rerun";
import {
  dynamicProviderFor,
  pinnedModelsKey,
  referenceLimit,
  targetKey,
  targetLabel,
  targetProblem,
  workflowOutputKind,
  type OutputKind,
} from "./targets";
import type { RunOutcome } from "./useCanvasGenerate";

type Props = {
  apiBaseUrl: ApiBaseUrl;
  workflows: WorkflowSummary[];
  providerStatus: ProviderStatus | null;
  selectedNodes: CanvasNode[];
  run: (request: RunRequest) => Promise<RunOutcome>;
  busy: boolean;
  /** Pixels covered on the right (the agent panel), so the bar stays centred in what is visible. */
  rightInset?: number;
  /** Pixels covered on the left (the library drawer). */
  leftInset?: number;
  /** Space to leave on each side of the bar. */
  sidePadding?: number;
  /** Reports the bar's rendered height, so other floating panels can keep clear of it. */
  onHeightChange?: (height: number) => void;
  /** Text to put in the prompt box, e.g. from "reuse prompt". Applied when `seed.key` changes. */
  seed?: ComposerSeed | null;
};

const KIND_META: Record<OutputKind, { label: string; icon: typeof TbPhoto }> = {
  image: { label: "Image", icon: TbPhoto },
  video: { label: "Video", icon: TbVideo },
  audio: { label: "Audio", icon: TbMusic },
  mesh: { label: "3D", icon: TbCube },
};

const chip = chipClass;
/** Text fields inside the bar (variable values). */
const field =
  "h-7 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200";


/**
 * The canvas prompt bar. Whatever is typed here lands on the canvas: selected
 * images become references, `[VARIABLES]` with several values become a grid,
 * and extra models turn the run into a side-by-side comparison.
 */
/** About five lines of prompt before the box scrolls. */
const PROMPT_MAX_HEIGHT = 112;

export function CanvasComposer({ apiBaseUrl, workflows, providerStatus, selectedNodes, run, busy, rightInset = 0, leftInset = 0, sidePadding = 64, onHeightChange, seed }: Props) {
  const [stored, setStored] = usePersistedState<ComposerSettings>("imgimg.canvas.composer.v1", DEFAULT_COMPOSER_SETTINGS);
  const settings = useMemo(() => sanitizeComposerSettings(stored), [stored]);
  const update = useCallback(
    (change: (current: ComposerSettings) => ComposerSettings) => setStored((prev) => change(sanitizeComposerSettings(prev))),
    [setStored],
  );
  const [pinnedByKey, setPinnedByKey] = usePersistedState<Record<string, DiscoveredModel[]>>(
    "imgimg.canvas.composer.pinned.v1",
    {},
  );

  const [prompt, setPrompt] = useState("");
  const [variableText, setVariableText] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [useReferences, setUseReferences] = useState(true);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || !onHeightChange) return;
    const report = () => onHeightChange(bar.offsetHeight);
    report();
    if (typeof ResizeObserver === "undefined") return () => onHeightChange(0);
    const observer = new ResizeObserver(report);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      onHeightChange(0);
    };
  }, [onHeightChange]);

  // The prompt box grows with what is in it, up to a few lines, then scrolls.
  useLayoutEffect(() => {
    const box = textareaRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, PROMPT_MAX_HEIGHT)}px`;
  }, [prompt, sidePadding, rightInset, leftInset]);

  useEffect(() => {
    if (!seed) return;
    setPrompt(seed.prompt);
    // A rerun also brings back the workflow, model and aspect ratio that made the result.
    if (seed.workflowId) update((current) => applySeedSettings(current, seed, runnableWorkflows(workflows, providerStatus)));
    textareaRef.current?.focus();
    // Only a new key means "apply this prompt"; edits afterwards are the user's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.key]);

  const runnable = useMemo(() => runnableWorkflows(workflows, providerStatus), [workflows, providerStatus]);
  const kinds = useMemo(() => availableKinds(runnable), [runnable]);
  const kind = effectiveKind(settings, runnable);
  const kindWorkflows = useMemo(() => workflowsForKind(runnable, kind), [runnable, kind]);
  const target = useMemo(() => activeTarget(settings, runnable), [settings, runnable]);
  const extras = useMemo(() => comparisonTargets(settings, runnable), [settings, runnable]);
  const workflow = target?.workflow ?? null;
  const provider = workflow ? dynamicProviderFor(workflow) : null;
  const aspectOptions = aspectRatioOptions(workflow);
  const aspectRatio = effectiveAspectRatio(settings, workflow);

  const candidates = useMemo(() => selectedNodes.filter(isReferenceCandidate), [selectedNodes]);
  const limit = workflow ? referenceLimit(workflow) : 0;
  const references = useReferences && limit > 0 ? candidates.slice(0, limit) : [];
  // Re-arm references whenever the selection changes.
  const selectionKey = candidates.map((node) => node.id).join(",");
  useEffect(() => setUseReferences(true), [selectionKey]);

  const summary = useMemo(
    () => summarizeRun(prompt, variableText, 1 + extras.length, settings.count),
    [prompt, variableText, extras.length, settings.count],
  );

  const problem = useMemo(() => {
    if (!target) return "Connect a provider in Settings to start generating.";
    for (const item of [target, ...extras]) {
      const issue = targetProblem(item, references.length);
      if (issue) return issue;
    }
    return null;
  }, [target, extras, references.length]);

  const needsModel = Boolean(target?.workflow.dynamicModel && !target.providerModelId?.trim());
  // Until there is something to generate, the model button says what is missing on its own.
  const shownProblem = needsModel && !prompt.trim() ? null : problem;
  const promptMissing = !prompt.trim() && workflow?.promptRequired !== false;
  const canRun = Boolean(target) && !problem && !promptMissing && summary.missing.length === 0 && !busy;

  const submit = useCallback(async () => {
    if (!target || !canRun) return;
    setError(null);
    setNotice(null);
    const outcome = await run({
      prompt: prompt.trim(),
      targets: [target, ...extras],
      count: settings.count,
      aspectRatio,
      variableValues: summary.variables.length > 0 ? summary.values : undefined,
      referenceNodes: references,
    });
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    if (outcome.started === 0) {
      setError("None of the generations could be started. Check the provider in Settings.");
      return;
    }
    const notes: string[] = [];
    if (outcome.failed > 0) notes.push(`${outcome.failed} could not be started`);
    if (outcome.plan.truncated) notes.push(`limited to ${outcome.plan.jobs.length} of ${outcome.plan.requested}`);
    setNotice(notes.length > 0 ? notes.join(" · ") : null);
    setPrompt("");
  }, [target, canRun, run, prompt, extras, settings.count, aspectRatio, summary, references]);

  const pinnedKey = workflow ? pinnedModelsKey(workflow) : "";
  const pinned = pinnedByKey[pinnedKey] ?? [];
  const inComparison = Boolean(target) && extras.length + 1 < MAX_COMPARE_TARGETS;
  const buttonLabel = summary.total > 1 ? `Generate ${summary.total}` : "Generate";

  return (
    <div
      className="pointer-events-none absolute bottom-4 z-20 flex justify-center"
      style={{ left: leftInset, right: rightInset, paddingLeft: sidePadding, paddingRight: sidePadding }}
    >
      <div
        ref={barRef}
        className="@container pointer-events-auto w-full max-w-[720px] rounded-2xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-700 dark:bg-zinc-900"
        // Keep canvas shortcuts (delete, arrows, tool keys) from firing while typing here.
        onKeyDown={(event) => event.stopPropagation()}
      >
        {(references.length > 0 || (candidates.length > 0 && limit === 0 && workflow)) && (
          <div className="flex items-center gap-2 border-b border-zinc-200/70 py-1.5 pl-4 pr-2 text-[11px] text-zinc-500 dark:border-zinc-700/70 dark:text-zinc-400">
            {references.length > 0 ? (
              <>
                <TbPhoto size={13} />
                <span>
                  Using {references.length === 1 ? "the selected image" : `${references.length} selected images`} as
                  {references.length === 1 ? " a reference" : " references"}
                  {candidates.length > references.length ? ` (this model takes ${limit})` : ""}
                </span>
                <button
                  type="button"
                  onClick={() => setUseReferences(false)}
                  className="ml-auto rounded px-1.5 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  Don’t use
                </button>
              </>
            ) : (
              <span>{workflow?.label} can’t take a reference image, so the selection is ignored.</span>
            )}
          </div>
        )}
        {candidates.length > 0 && limit > 0 && !useReferences && (
          <div className="flex items-center gap-2 border-b border-zinc-200/70 py-1.5 pl-4 pr-2 text-[11px] text-zinc-500 dark:border-zinc-700/70 dark:text-zinc-400">
            <span>Selection not used as a reference.</span>
            <button
              type="button"
              onClick={() => setUseReferences(true)}
              className="ml-auto rounded px-1.5 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              Use it
            </button>
          </div>
        )}

        <textarea
          ref={textareaRef}
          data-canvas-prompt
          value={prompt}
          onChange={(event) => {
            setPrompt(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
          rows={1}
          placeholder={
            kind === "mesh"
              ? references.length > 0
                ? "Notes for the model (optional)…"
                : "Select an image on the canvas to turn into 3D…"
              : references.length > 0
              ? "Describe the change…"
              : kind === "audio"
                ? "Describe a sound, voice line or track…"
                : `Describe ${kind === "video" ? "a video" : "an image"}…`
          }
          aria-label="Prompt"
          className="block w-full resize-none bg-transparent px-4 pb-1 pt-3 text-sm leading-6 text-zinc-900 outline-none placeholder:text-zinc-400 dark:text-zinc-100 dark:placeholder:text-zinc-500"
        />

        {summary.variables.length > 0 && (
          <div className="space-y-1.5 px-4 pb-2">
            {summary.variables.map((name) => (
              <label key={name} className="flex items-center gap-2 text-xs">
                <span className="w-28 shrink-0 truncate font-medium text-zinc-600 dark:text-zinc-300" title={name}>
                  {name}
                </span>
                <input
                  value={variableText[name] ?? ""}
                  onChange={(event) => setVariableText((prev) => ({ ...prev, [name]: event.target.value }))}
                  placeholder="red, blue, green"
                  className={cn(field, "min-w-0 flex-1")}
                />
                <span className="w-6 shrink-0 text-right tabular-nums text-zinc-400">{summary.values[name]?.length ?? 0}</span>
              </label>
            ))}
            <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
              Separate values with commas (or | if a value contains a comma). Every combination is generated into a labelled grid.
            </p>
          </div>
        )}

        {extras.length > 0 && target && (
          <div className="flex flex-wrap items-center gap-1.5 px-4 pb-2">
            <TbColumns size={13} className="text-zinc-400" />
            {[target, ...extras].map((item, index) => (
              <span
                key={targetKey(item)}
                className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 py-0.5 pl-2 pr-1 text-[11px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
              >
                {targetLabel(item)}
                {index === 0 ? (
                  <span className="pr-1 text-zinc-400">current</span>
                ) : (
                  <button
                    type="button"
                    aria-label={`Remove ${targetLabel(item)} from comparison`}
                    onClick={() => update((current) => withoutComparisonTarget(current, item))}
                    className="rounded-full p-0.5 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                  >
                    <TbX size={11} />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}

        {/* Settings on the left, Generate pinned on the right. When the bar is too
            narrow only the settings wrap, so Generate never sits on a line of its own. */}
        <div className="flex items-end gap-1 px-2 pb-2 pt-1">
          {/* The 2px padding makes a line of 28px chips as tall as the 32px button, so it lines up with the last line. */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-0.5 gap-y-1 py-0.5">
            {kinds.length > 1 && (
              <>
                <div className="flex shrink-0 items-center gap-0.5" role="tablist" aria-label="Output type">
                  {kinds.map((option) => {
                    const Icon = KIND_META[option].icon;
                    const selected = option === kind;
                    return (
                      <button
                        key={option}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        title={KIND_META[option].label}
                        onClick={() => update((current) => ({ ...current, kind: option, extraTargets: [] }))}
                        className={cn(
                          chip,
                          "flex items-center gap-1.5",
                          selected && "bg-zinc-100 font-medium text-zinc-900 hover:bg-zinc-100 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-800",
                          !selected && "text-zinc-500 dark:text-zinc-400",
                        )}
                      >
                        <Icon size={14} />
                        {/* Names need room: with four kinds they show only on a wide bar. */}
                        <span className={cn("hidden", kinds.length > 3 ? "@3xl:inline" : "@2xl:inline")}>{KIND_META[option].label}</span>
                      </button>
                    );
                  })}
                </div>
                <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-zinc-200 dark:bg-zinc-700" />
              </>
            )}

            {kindWorkflows.length > 1 && workflow && (
              <ChipSelect
                aria-label="Workflow"
                title={workflow.label}
                display={shortWorkflowLabel(workflow.label, kind)}
                value={workflow.id}
                onChange={(event) =>
                  update((current) => ({ ...current, workflowByKind: { ...current.workflowByKind, [kind]: event.target.value } }))
                }
                className="min-w-[72px] max-w-36 shrink"
              >
                {kindWorkflows.map((option) => (
                  <option key={option.id} value={option.id}>
                    {shortWorkflowLabel(option.label, kind)}
                  </option>
                ))}
              </ChipSelect>
            )}

            {workflow && provider && (
              <ProviderModelPicker
                apiBaseUrl={apiBaseUrl}
                provider={provider}
                selectedModelId={target?.providerModelId ?? null}
                inline
                assetType={workflowOutputKind(workflow)}
                onSelect={(modelId) =>
                  update((current) => ({ ...current, modelByWorkflow: { ...current.modelByWorkflow, [workflow.id]: modelId } }))
                }
                onClear={() =>
                  update((current) => {
                    const next = { ...current.modelByWorkflow };
                    delete next[workflow.id];
                    return { ...current, modelByWorkflow: next };
                  })
                }
                pinnedModels={pinned}
                onPin={(model) =>
                  setPinnedByKey((prev) => ({
                    ...prev,
                    [pinnedKey]: [...(prev[pinnedKey] ?? []).filter((item) => item.modelId !== model.modelId), model],
                  }))
                }
                onUnpin={(modelId) =>
                  setPinnedByKey((prev) => ({
                    ...prev,
                    [pinnedKey]: (prev[pinnedKey] ?? []).filter((item) => item.modelId !== modelId),
                  }))
                }
              />
            )}

            {aspectOptions.length > 0 && (
              <ChipSelect
                aria-label="Aspect ratio"
                title="Aspect ratio"
                display={aspectRatio ?? aspectOptions[0] ?? ""}
                value={aspectRatio}
                onChange={(event) => update((current) => ({ ...current, aspectRatio: event.target.value }))}
              >
                {aspectOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </ChipSelect>
            )}

            <ChipSelect
              aria-label="How many"
              title="How many to generate"
              display={`×${settings.count}`}
              value={settings.count}
              onChange={(event) => update((current) => ({ ...current, count: Number(event.target.value) }))}
            >
              {Array.from({ length: MAX_COUNT }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>
                  ×{value}
                </option>
              ))}
            </ChipSelect>

            {target && provider && target.providerModelId && inComparison && (
              <button
                type="button"
                onClick={() =>
                  update((current) => {
                    // Keep the current model in the comparison and free the picker for the next one.
                    const kept = withComparisonTarget(current, target);
                    const models = { ...kept.modelByWorkflow };
                    delete models[target.workflow.id];
                    return { ...kept, modelByWorkflow: models };
                  })
                }
                title="Keep this model and pick another to compare side by side"
                aria-label="Compare with another model"
                className={cn(chip, "flex shrink-0 items-center gap-1")}
              >
                <TbPlus size={13} />
                <span className="hidden @xl:inline">Compare</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => void submit()}
            disabled={!canRun}
            title={canRun ? "Generate (Enter)" : problem ?? (promptMissing ? "Write a prompt first" : undefined)}
            className={cn(
              "flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors @md:pl-2.5 @md:pr-3",
              "bg-zinc-900 text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white",
              "disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500",
            )}
          >
            {busy ? <TbLoader2 size={14} className="animate-spin" /> : <TbArrowUp size={14} />}
            {/* A narrow bar keeps only the arrow; the name stays for screen readers. */}
            <span className="sr-only @md:not-sr-only">{buttonLabel}</span>
          </button>
        </div>

        {(error || shownProblem || notice || summary.truncated || (summary.missing.length > 0 && prompt.trim())) && (
          <p
            role={error ? "alert" : "status"}
            className={cn(
              "px-4 pb-2.5 text-[11px] leading-4",
              error ? "text-red-600 dark:text-red-400" : "text-zinc-500 dark:text-zinc-400",
            )}
          >
            {error ??
              shownProblem ??
              (summary.missing.length > 0
                ? `Add values for ${summary.missing.join(", ")}.`
                : summary.truncated
                  ? `That is ${summary.requested} generations; the first ${summary.total} will run.`
                  : notice)}
          </p>
        )}
      </div>
    </div>
  );
}
