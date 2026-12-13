import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from "react";
import { TbAdjustmentsHorizontal, TbArrowUp, TbColumns, TbCube, TbLoader2, TbMessageCircle, TbMusic, TbPhoto, TbPlus, TbVideo, TbX } from "react-icons/tb";
import type { ApiBaseUrl, DiscoveredModel, ProviderStatus, UserPreset, WorkflowSummary } from "../../api";
import { ProviderModelPicker } from "../../components/ReplicateModelPicker";
import { ChipSelect, chipClass } from "../../components/ui/ChipSelect";
import { usePersistedState } from "../../hooks/usePersistedState";
import { cn } from "../../utils/cn";
import type { CanvasNode } from "../types";
import {
  activeTarget,
  sharedRatios,
  availableKinds,
  comparisonTargets,
  DEFAULT_COMPOSER_SETTINGS,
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
import { PresetPicker } from "../../components/prompt/PresetPicker";
import type { CanvasThread } from "./useCanvasThread";
import { CanvasComparison } from "./CanvasComparison";
import { CanvasPromptField, usePromptDraft } from "./CanvasPromptField";
import type { Model, SavedPrompt } from "../../types";
import { GenerationInspector } from "./GenerationInspector";
import { resolveSettings, type ParameterValues } from "./inspector";
import { ReferenceStrip } from "./ReferenceStrip";
import { useRunEstimate } from "./useRunEstimate";
import { loadModelInputSpec, modelReferenceLimit, type ModelInputSpec } from "./modelSpec";
import { isReferenceCandidate } from "./referenceImages";
import type { RunRequest } from "./runPlan";
import { applySeedSettings, type ComposerSeed } from "./rerun";
import {
  dynamicProviderFor,
  pinnedModelsKey,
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
  models?: Model[];
  savedPrompts?: SavedPrompt[];
  presets?: UserPreset[];
  thread?: CanvasThread;
  onAttachImages?: (files: File[]) => void;
  barHeight?: number;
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

export function CanvasComposer({ apiBaseUrl, workflows, providerStatus, selectedNodes, run, busy, savedPrompts, presets, thread, onAttachImages, models = [], barHeight = 116, rightInset = 0, leftInset = 0, sidePadding = 64, onHeightChange, seed }: Props) {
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

  const [variableText, setVariableText] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const draft = usePromptDraft(apiBaseUrl, setError);
  const { prompt, setPrompt, enhancing } = draft;
  const [presetId, setPresetId] = useState<string | null>(null);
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
    setError(null);
    setNotice(null);
    if (seed.edit) {
      setUseReferences(true);
      update((current) => ({ ...current, kind: "image", count: 1, extraTargets: [] }));
    }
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
  const [showComparison, setShowComparison] = useState(false);

  const selected = useMemo(() => selectedNodes.filter(isReferenceCandidate), [selectedNodes]);
  const [order, setOrder] = useState<string[]>([]);
  const selectionKey = selected.map((node) => node.id).join(",");
  useEffect(() => {
    setUseReferences(true);
    setOrder([]);
  }, [selectionKey]);
  const candidates = order.length === selected.length
    ? order.map((id) => selected.find((node) => node.id === id)).filter((node): node is CanvasNode => !!node)
    : selected;
  const targets = useMemo(() => target ? [target, ...extras] : [], [target, extras]);
  const [specs, setSpecs] = useState<Record<string, ModelInputSpec>>({});
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [values, setValues] = useState<ParameterValues>({});
  const currentKey = target ? targetKey(target) : "";
  useEffect(() => { setValues({}); setPresetId(null); }, [currentKey, seed?.key]);
  const preset = workflow?.supportsPresets ? presets?.find((item) => item.id === presetId) : undefined;
  const presetImages = preset?.image_count ?? 0;
  const resolved = workflow ? resolveSettings(workflow, specs[currentKey], values) : null;
  const overrides = preset
    ? { ...resolved?.settings, presetId: preset.id, presetImageCount: presetImages }
    : resolved?.settings;
  const settingsError = resolved?.error;
  const customSize = overrides?.width || overrides?.height || overrides?.workflowParams?.image_size;
  const { options: aspectOptions, conflict } = sharedRatios(customSize ? extras : targets);
  const aspectRatio = aspectOptions.includes(settings.aspectRatio) ? settings.aspectRatio : aspectOptions[0];
  const hasOverrides = Object.keys(values).length > 0;
  const checking = useReferences && selected.length > 0;
  useEffect(() => {
    if (!checking && !inspectorOpen && !presetImages) return;
    let active = true;
    const lookups = checking ? targets : targets.slice(0, 1);
    void Promise.all(lookups.map(async (item) =>
      [targetKey(item), await loadModelInputSpec(apiBaseUrl, item)] as const,
    )).then((entries) => { if (active) setSpecs(Object.fromEntries(entries)); });
    return () => { active = false; };
  }, [apiBaseUrl, checking, inspectorOpen, targets, presetImages]);

  // Comparisons must use the same ordered inputs on every target.
  const limits = targets.map((item) => modelReferenceLimit(item, specs[targetKey(item)]));
  const primaryLimit = limits[0] ?? 0;
  const limit = targets.length ? Math.min(...limits) : 0;
  const references = useReferences ? candidates.slice(0, limit) : [];
  const incompatible = checking ? targets[limits.indexOf(0)] : undefined;
  const checkingModel = targets.some((item) => (checking || (item === target && presetImages > 0)) &&
    item.providerModelId && ["fal", "replicate"].includes(item.workflow.engine ?? "") && !specs[targetKey(item)],
  );

  const summary = useMemo(
    () => summarizeRun(prompt, variableText, 1 + extras.length, settings.count),
    [prompt, variableText, extras.length, settings.count],
  );

  const estimate = useRunEstimate(targets, summary.total);
  const problem = useMemo(() => {
    if (!target) return "Connect a provider in Settings to start generating.";
    if (settingsError) return settingsError;
    if (thread?.active && thread.status !== "ready") return "Thread storage is unavailable.";
    if (thread?.active && (kind !== "image" || extras.length || summary.total > 1)) {
      return "Use one image per turn or leave the thread to run a grid.";
    }
    if (conflict) return "These models have no aspect ratio in common. Change the comparison.";
    if (checkingModel) return "Checking model inputs…";
    if (incompatible) return `${targetLabel(incompatible)} cannot use these images. Choose an edit model or turn off references.`;
    if (presetImages && references.length + presetImages > primaryLimit) {
      return "The preset and selection exceed this model’s image limit. Clear the preset or reduce the selection.";
    }
    for (const item of targets) {
      const issue = targetProblem(item, references.length + (item === target ? presetImages : 0));
      if (issue) return issue;
    }
    return null;
  }, [target, targets, references.length, incompatible, checkingModel, settingsError, presetImages, primaryLimit, conflict, thread?.active, thread?.status, kind, extras.length, summary.total]);

  const needsModel = Boolean(target?.workflow.dynamicModel && !target.providerModelId?.trim());
  // Until there is something to generate, the model button says what is missing on its own.
  const shownProblem = needsModel && !prompt.trim() ? null : problem;
  const promptMissing = !prompt.trim() && workflow?.promptRequired !== false;
  const canRun = Boolean(target) && !problem && !promptMissing && summary.missing.length === 0 && !busy && !enhancing;

  const submit = useCallback(async () => {
    if (!target || !canRun) return;
    setError(null);
    setNotice(null);
    const outcome = await run({
      prompt: prompt.trim(),
      targets: overrides && Object.keys(overrides).length ? [{ ...target, settings: overrides }, ...extras] : targets,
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
  }, [target, canRun, run, prompt, targets, overrides, extras, settings.count, aspectRatio, summary, references, setPrompt]);

  const pinnedKey = workflow ? pinnedModelsKey(workflow) : "";
  const pinned = pinnedByKey[pinnedKey] ?? [];
  const inComparison = Boolean(target) && extras.length + 1 < MAX_COMPARE_TARGETS;
  const buttonLabel = summary.total > 1 ? `Generate ${summary.total}` : "Generate";

  return (
    <>
    {showComparison && (
      <CanvasComparison apiBaseUrl={apiBaseUrl} providerStatus={providerStatus} workflows={kindWorkflows} targets={targets}
        onClose={() => setShowComparison(false)}
        onApply={([first, ...others]) => {
          update((current) => ({
            ...current,
            workflowByKind: { ...current.workflowByKind, image: first.workflow.id },
            modelByWorkflow: first.providerModelId
              ? { ...current.modelByWorkflow, [first.workflow.id]: first.providerModelId } : current.modelByWorkflow,
            extraTargets: others.map((item) => ({ workflowId: item.workflow.id, providerModelId: item.providerModelId })),
          }));
          setShowComparison(false);
          textareaRef.current?.focus();
        }} />
    )}
    {inspectorOpen && target && (
      <GenerationInspector
        target={target}
        spec={specs[currentKey]}
        models={models}
        values={values}
        onChange={(next) => { setError(null); setValues(next); }}
        onClose={() => setInspectorOpen(false)}
        comparing={extras.length > 0}
        right={rightInset + 12}
        bottom={barHeight + 28}
      />
    )}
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
        {thread?.active && (
          <div className="flex items-center gap-2 border-b border-zinc-200 px-3 py-1.5 text-xs text-zinc-600 dark:border-zinc-700 dark:text-zinc-300">
            <TbMessageCircle size={14} />
            <span className="min-w-0 flex-1 truncate font-medium">{thread.title}</span>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={thread.follow} onChange={(e) => thread.setFollow(e.target.checked)} />
              Select latest result
            </label>
            <button type="button" disabled={busy && !thread.waiting} onClick={() => thread.enter(null)}
              className="rounded px-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800">Leave thread</button>
          </div>
        )}
        {selected.length > 0 && (
          <div className="flex items-center gap-2 border-b border-zinc-200/70 px-3 py-1 text-[11px] text-zinc-500 dark:border-zinc-700/70 dark:text-zinc-400">
            {useReferences && <ReferenceStrip apiBaseUrl={apiBaseUrl} nodes={candidates} limit={limit} onOrder={setOrder} />}
            <span className="shrink-0">
              {!useReferences ? "Selection ignored" : candidates.length > limit
                ? `Using ${references.length} of ${candidates.length}`
                : references.length === 1 ? "Reference" : `${references.length} references`}
            </span>
            <button type="button" onClick={() => setUseReferences(!useReferences)}
              className="ml-auto shrink-0 rounded px-1.5 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-800">
              {useReferences ? "Don’t use" : "Use selection"}
            </button>
          </div>
        )}

        <CanvasPromptField
          draft={draft}
          textareaRef={textareaRef}
          savedPrompts={savedPrompts}
          onAttachImages={onAttachImages}
          onSubmit={() => void submit()}
          busy={busy}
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
            {workflow?.supportsPresets && !!presets?.length && (
              <div className="min-w-0 max-w-full [&_button[aria-haspopup]]:max-w-full" title={extras.length ? "Preset for current model only" : undefined}>
                <PresetPicker apiBaseUrl={apiBaseUrl} presets={presets} value={preset?.id ?? null} onChange={setPresetId} dropUp />
              </div>
            )}
            {kinds.length > 1 && !thread?.active && (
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

            {target && (
              <button
                type="button"
                aria-label="Generation settings"
                aria-expanded={inspectorOpen}
                title="Generation settings"
                onClick={() => setInspectorOpen((open) => !open)}
                className={cn(chip, "flex items-center gap-1", inspectorOpen && "bg-zinc-100 dark:bg-zinc-800")}
              >
                <TbAdjustmentsHorizontal size={15} />
                {overrides?.width && overrides.height
                  ? <span>{overrides.width} × {overrides.height}</span>
                  : hasOverrides && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
              </button>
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

            {!thread?.active && <ChipSelect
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
            </ChipSelect>}

            {kind === "image" && target && !thread?.active && (
              <button type="button" aria-label="Compare image models" title="Compare image models"
                className={cn(chip, "flex items-center gap-1")} onClick={() => setShowComparison(true)}>
                <TbColumns size={14} /><span className="hidden @xl:inline">Compare</span>
              </button>
            )}
            {kind === "image" && thread && !thread.active && (
              <button type="button" aria-label="Start a thread" disabled={thread.status !== "ready" || busy}
                title={thread.status === "ready" ? "Start a thread and select each new result" : "Thread storage is unavailable"}
                className={cn(chip, "flex items-center gap-1")}
                onClick={() => {
                  thread.enter("");
                  update((current) => ({ ...current, count: 1, extraTargets: [] }));
                  textareaRef.current?.focus();
                }}>
                <TbMessageCircle size={14} /><span className="hidden @xl:inline">Iterate</span>
              </button>
            )}
            {kind !== "image" && target && provider && target.providerModelId && inComparison && (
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

          {estimate && !problem && (
            <span title="Estimate based on your saved prices" className="mb-2 shrink-0 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">{estimate}</span>
          )}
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
    </>
  );
}
