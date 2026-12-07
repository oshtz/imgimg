import { useCallback, useRef, useState, type MutableRefObject } from "react";
import type { ApiBaseUrl } from "../../api";
import { createGeneration } from "../../client";
import { extractError } from "../../utils/extractError";
import { aspectRatioToSize, isAspectRatio } from "../../workflows";
import type { CanvasNode, CanvasViewport } from "../types";
import { loadModelInputSpec } from "./modelSpec";
import { nodeImageDataUrl } from "./referenceImages";
import { planRun, type RunPlan, type RunRequest } from "./runPlan";
import { providerModelFields, referenceLimit, targetProblem } from "./targets";

export type RegisterGeneration = (params: {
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
  /** generationId → source node id ("" when there is none); read by auto-placement. */
  exploreGenerationIds: MutableRefObject<Map<string, string>>;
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
  exploreGenerationIds,
}: Params) {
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
        const problem = targetProblem(target, referenceCount);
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
            referenceDataUrls = await Promise.all(fullNodes.map((node) => nodeImageDataUrl(apiBaseUrl, node)));
          } catch (err) {
            return { ok: false, error: extractError(err, "Could not read the selected image.") };
          }
        }

        const plan = planRun(request, {
          nodes: nodesRef.current,
          viewport: viewportRef.current,
          newId: () => crypto.randomUUID(),
        });
        if (plan.jobs.length === 0) return { ok: false, error: "Nothing to generate." };

        if (plan.frame) dispatch({ type: "ADD_NODE", node: plan.frame });
        for (const job of plan.jobs) dispatch({ type: "ADD_NODE", node: job.node });

        const sourceNodeId = references[0]?.id ?? "";
        const parentGenerationId = references[0]?.generationId;
        const generationIds: string[] = [];
        let failed = 0;

        // Start jobs one after another: providers queue them anyway, and
        // serial starts keep rate limits and error messages predictable.
        for (const job of plan.jobs) {
          const { workflow } = job.target;
          try {
            const spec = await loadModelInputSpec(apiBaseUrl, job.target);
            const images = referenceDataUrls.slice(0, referenceLimit(workflow));
            const usesAspect = Boolean(workflow.ui?.aspectRatio) && Boolean(job.aspectRatio);
            const size =
              usesAspect && isAspectRatio(job.aspectRatio) ? aspectRatioToSize(job.aspectRatio) : null;
            const result = await createGeneration(apiBaseUrl, {
              modelId: "",
              prompt: job.prompt,
              workflowId: workflow.id,
              width: size?.width,
              height: size?.height,
              aspectRatio: usesAspect ? job.aspectRatio : undefined,
              batchSize: workflow.ui?.batchSize ? 1 : undefined,
              imageDataUrl: images[0],
              imageDataUrls: images.length > 0 ? images : undefined,
              ...providerModelFields(job.target),
              fileInputKeys: workflow.dynamicModel ? spec.fileInputKeys : undefined,
              promptField: workflow.dynamicModel ? spec.promptField : undefined,
              parentGenerationId,
              toolId: request.toolId,
            });

            exploreGenerationIds.current.set(result.generationId, sourceNodeId);
            onRegisterGeneration({
              generationId: result.generationId,
              jobId: result.jobId,
              workflowId: workflow.id,
              modelId: "",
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
    [apiBaseUrl, dispatch, exploreGenerationIds, onRegisterGeneration],
  );

  return { run, busy: activeRuns > 0 };
}
