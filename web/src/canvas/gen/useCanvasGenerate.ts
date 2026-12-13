import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiBaseUrl, WorkflowSummary } from "../../api";
import { replayGeneration, retryGeneration, runPipelineStep } from "../../tauri-api";
import type { Generation, Pipeline } from "../../types";
import { createGeneration } from "../../client";
import { extractError } from "../../utils/extractError";
import { aspectRatioToSize, isAspectRatio } from "../../workflows";
import type { CanvasNode, CanvasViewport } from "../types";
import { loadModelInputSpec, modelReferenceLimit } from "./modelSpec";
import { nodeImageDataUrl } from "./referenceImages";
import { planRun, type RunPlan, type RunRequest } from "./runPlan";
import { providerModelFields, targetKey, targetLabel, targetProblem } from "./targets";

// A retry can still be submitting when its board is closed and reopened.
const retrying = new Set<string>();

export type RegisterGeneration = (params: {
  generation?: Generation;
  generationId: string;
  jobId: string;
  workflowId: string;
  modelId: string;
  prompt: string;
  queuePosition?: number | null;
  imageInputUrl?: string | null;
  width?: number;
  height?: number;
}) => void;

type Params = {
  apiBaseUrl: ApiBaseUrl;
  nodes: CanvasNode[];
  viewport: CanvasViewport;
  dispatch: (action: any) => void;
  onRegisterGeneration: RegisterGeneration;
};

export type RunOutcome =
  | { ok: true; plan: RunPlan; started: number; failed: number; generationIds: string[]; nodeIds: string[] }
  | { ok: false; error: string };

/** How long a failed skeleton stays on the canvas before it is cleared. */
const FAILED_NODE_LINGER_MS = 6000;

/**
 * Runs generations from the canvas: plans where results go, puts skeleton
 * nodes there, starts one generation per skeleton, and hands the ids to
 * auto-placement so finished results replace their skeletons.
 *
 * The prompt bar, node tools, variable grids, model comparisons and the agent
 * all go through `run`.
 */
export function useCanvasGenerate({
  apiBaseUrl,
  nodes,
  viewport,
  dispatch,
  onRegisterGeneration,
}: Params) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const [activeRuns, setActiveRuns] = useState(0);

  const run = useCallback(
    async (request: RunRequest): Promise<RunOutcome> => {
      const references = request.referenceNodes ?? [];
      if (request.targets.length === 0) return { ok: false, error: "Choose what to generate with." };
      const referenceCount = request.referenceDataUrls?.length ?? references.length;
      for (const target of request.targets) {
        const problem = targetProblem(target, referenceCount + (target.settings?.presetImageCount ?? 0));
        if (problem) return { ok: false, error: problem };
      }

      setActiveRuns((n) => n + 1);
      try {
        // Read reference images once; every job shares them.
        let referenceDataUrls: string[] = request.referenceDataUrls ?? [];
        if (!request.referenceDataUrls && references.length > 0) {
          try {
            const fullNodes = references
              .map((ref) => nodesRef.current.find((node) => node.id === ref.id))
              .filter((node): node is CanvasNode => Boolean(node));
            if (fullNodes.length !== references.length) throw new Error("A selected reference is missing.");
            referenceDataUrls = await Promise.all(fullNodes.map((node) => nodeImageDataUrl(apiBaseUrl, node)));
          } catch (err) {
            return { ok: false, error: extractError(err, "Could not read the selected image.") };
          }
        }

        const specs = new Map(await Promise.all(request.targets.map(async (target) =>
          [targetKey(target), await loadModelInputSpec(apiBaseUrl, target)] as const,
        )));
        for (const target of request.targets) {
          const limit = modelReferenceLimit(target, specs.get(targetKey(target)));
          if (referenceDataUrls.length + (target.settings?.presetImageCount ?? 0) > limit) {
            return { ok: false, error: `${targetLabel(target)} accepts at most ${limit} reference images.` };
          }
        }
        if (!mounted.current) return { ok: false, error: "The board was closed." };
        const plan = planRun(request, {
          nodes: nodesRef.current,
          viewport: viewportRef.current,
          newId: () => crypto.randomUUID(),
        });
        if (plan.jobs.length === 0) return { ok: false, error: "Nothing to generate." };

        if (plan.frame) dispatch({ type: "ADD_NODE", node: plan.frame });
        for (const job of plan.jobs) dispatch({ type: "ADD_NODE", node: job.node });

        const parentGenerationId = references[0]?.generationId;
        const generationIds: string[] = [];
        let failed = 0;

        // Start jobs one after another: providers queue them anyway, and
        // serial starts keep rate limits and error messages predictable.
        const columns = request.targets.length;
        let compareGroupId: string | undefined;
        for (const [index, job] of plan.jobs.entries()) {
          // Each prompt and repetition is a separate row. The grid cap can
          // leave a final row with just one model, which isn't a comparison.
          if (columns > 1 && index % columns === 0) {
            const row = plan.jobs.slice(index, index + columns);
            compareGroupId = new Set(row.map(({ target }) => targetKey(target))).size > 1
              ? crypto.randomUUID() : undefined;
          }
          const { workflow } = job.target;
          try {
            const spec = specs.get(targetKey(job.target))!;
            const images = referenceDataUrls;
            const overrides = job.target.settings;
            const customSize = overrides?.width || overrides?.height || overrides?.workflowParams?.image_size;
            const aspectRatio = customSize
              ? workflow.engine === "comfyui" && workflow.templateTokens?.includes("__ASPECT_RATIO__") && overrides?.width && overrides.height
                ? `${overrides.width}:${overrides.height}` : undefined
              : workflow.ui?.aspectRatio ? job.aspectRatio : undefined;
            const size = !customSize && isAspectRatio(aspectRatio) ? aspectRatioToSize(aspectRatio) : overrides;
            const result = await createGeneration(apiBaseUrl, {
              modelId: overrides?.modelId ?? "",
              seed: overrides?.seed,
              presetId: overrides?.presetId,
              workflowParams: compareGroupId
                ? { ...overrides?.workflowParams, compare_group_id: compareGroupId }
                : overrides?.workflowParams,
              prompt: job.prompt,
              workflowId: workflow.id,
              width: size?.width,
              height: size?.height,
              aspectRatio,
              batchSize: workflow.ui?.batchSize ? 1 : undefined,
              imageDataUrl: images[0],
              imageDataUrls: images.length > 0 ? images : undefined,
              ...providerModelFields(job.target),
              fileInputKeys: workflow.dynamicModel ? spec.fileInputKeys : undefined,
              promptField: workflow.dynamicModel ? spec.promptField : undefined,
              parentGenerationId,
              toolId: request.toolId,
            });

            onRegisterGeneration({
              generation: result.generation,
              generationId: result.generationId,
              jobId: result.jobId,
              workflowId: workflow.id,
              modelId: result.generation.modelId,
              prompt: job.prompt,
              queuePosition: result.queuePosition,
              imageInputUrl: images[0] ?? null,
              width: size?.width,
              height: size?.height,
            });
            generationIds.push(result.generationId);
            dispatch({
              type: "UPDATE_NODE",
              id: job.node.id,
              // Status churn folds into the skeleton's own undo entry.
              transient: true,
              updates: { loadingStatus: "running", generationId: result.generationId },
            });
          } catch (err) {
            failed++;
            const nodeId = job.node.id;
            dispatch({
              type: "UPDATE_NODE",
              id: nodeId,
              transient: true,
              updates: { loadingStatus: "failed", loadingLabel: `Failed: ${extractError(err, "could not start")}` },
            });
            setTimeout(() => dispatch({ type: "REMOVE_NODE", id: nodeId }), FAILED_NODE_LINGER_MS);
          }
        }

        return {
          ok: true,
          plan,
          started: generationIds.length,
          failed,
          generationIds,
          nodeIds: plan.jobs.map((job) => job.node.id),
        };
      } finally {
        setActiveRuns((n) => Math.max(0, n - 1));
      }
    },
    [apiBaseUrl, dispatch, onRegisterGeneration],
  );

  const registerSavedRun = (nodeId: string, generation: Generation) => {
    onRegisterGeneration({
      generation,
      generationId: generation.id,
      jobId: generation.jobId ?? "",
      workflowId: generation.workflowUsed,
      modelId: generation.modelId,
      prompt: generation.prompt,
    });
    dispatch({
      type: "UPDATE_NODE", id: nodeId, transient: true,
      updates: { generationId: generation.id, loadingStatus: "queued", loadingLabel: generation.prompt.slice(0, 60) },
    });
  };

  const placeSavedRun = async (
    workflow: WorkflowSummary, prompt: string, aspectRatio: string | undefined,
    source: CanvasNode | undefined, submit: () => Promise<Generation>,
  ) => {
    const plan = planRun({
      prompt, aspectRatio,
      targets: [{ workflow, providerModelId: null }],
      referenceNodes: source ? [source] : [],
    }, { nodes: nodesRef.current, viewport: viewportRef.current, newId: () => crypto.randomUUID() });
    const { node } = plan.jobs[0]!;
    dispatch({ type: "ADD_NODE", node });
    try {
      const generation = await submit();
      registerSavedRun(node.id, generation);
      return { nodeId: node.id, generationId: generation.id };
    } catch (error) {
      dispatch({ type: "REMOVE_NODE", id: node.id });
      throw error;
    }
  };

  // The selected result anchors placement only. Rust restores the actual inputs.
  const replay = async (original: Generation, workflow: WorkflowSummary, prompt: string, seed: number, anchor?: CanvasNode) => {
    const source = anchor?.generationId === original.id ? anchor : nodes.find((node) => node.generationId === original.id && !node.hidden);
    const aspect = original.workflowParams?.aspect_ratio;
    await placeSavedRun(workflow, prompt, typeof aspect === "string" ? aspect : undefined, source,
      () => replayGeneration(original.id, prompt, seed));
  };

  const pipelineStep = async (
    pipeline: Pipeline, index: number, workflow: WorkflowSummary, source: CanvasNode | undefined, isCurrent: () => boolean,
  ) => {
    const step = pipeline.steps[index]!;
    const image = index === 0 && source ? await nodeImageDataUrl(apiBaseUrl, source) : undefined;
    if (!mounted.current || !isCurrent()) throw new Error("Workflow stopped.");
    const ratio = step.width && step.height ? `${step.width}:${step.height}` : step.aspectRatio ?? undefined;
    return placeSavedRun(workflow, step.prompt, ratio, source,
      () => runPipelineStep(pipeline.id, index, step.prompt, image, source?.generationId));
  };

  const retry = async (node: CanvasNode) => {
    if (!node.generationId || retrying.has(node.generationId)) return;
    retrying.add(node.generationId);
    try {
      registerSavedRun(node.id, await retryGeneration(node.generationId));
    } finally {
      retrying.delete(node.generationId);
    }
  };

  return { run, replay, retry, pipelineStep, busy: activeRuns > 0 };
}
