import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiBaseUrl, ProviderStatus, WorkflowSummary } from "../../api";
import { usePersistedState } from "../../hooks/usePersistedState";
import { extractError } from "../../utils/extractError";
import { runnableWorkflows } from "../gen/composerState";
import { captureVideoFrame, nodeImageUrl } from "../gen/referenceImages";
import type { RunRequest } from "../gen/runPlan";
import type { RunOutcome } from "../gen/useCanvasGenerate";
import type { CanvasNode } from "../types";
import {
  chainProblem,
  findTool,
  sanitizeChains,
  toolCells,
  toolInputForNodeType,
  type CanvasTool,
  type ToolChain,
} from "./catalog";
import {
  DEFAULT_TOOL_MODELS,
  resolveToolModels,
  sanitizeToolModels,
  targetForTool,
  type SavedTarget,
  type ToolModelSettings,
} from "./toolModels";

type Params = {
  apiBaseUrl: ApiBaseUrl;
  workflows: WorkflowSummary[];
  providerStatus: ProviderStatus | null;
  nodes: CanvasNode[];
  run: (request: RunRequest) => Promise<RunOutcome>;
};

export type ToolRunResult = RunOutcome | { ok: false; error: string; needs?: CanvasTool["model"] };

/** A chain part-way through: waiting for `waitingNodeId` before running `nextStep`. */
type PendingChain = { chain: ToolChain; nextStep: number; waitingNodeId: string };

/**
 * Named tools on canvas nodes: runs a tool (or a saved chain of tools) on a
 * node through the shared generation engine, and remembers which models the
 * tools use.
 */
export function useCanvasTools({ apiBaseUrl, workflows, providerStatus, nodes, run }: Params) {
  const [storedModels, setStoredModels] = usePersistedState<ToolModelSettings>("imgimg.canvas.tools.models.v1", DEFAULT_TOOL_MODELS);
  const [storedChains, setStoredChains] = usePersistedState<ToolChain[]>("imgimg.canvas.tools.chains.v1", []);
  const modelSettings = useMemo(() => sanitizeToolModels(storedModels), [storedModels]);
  const chains = useMemo(() => sanitizeChains(storedChains), [storedChains]);
  const runnable = useMemo(() => runnableWorkflows(workflows, providerStatus), [workflows, providerStatus]);
  const models = useMemo(() => resolveToolModels(modelSettings, runnable, workflows), [modelSettings, runnable, workflows]);
  const [chainStatus, setChainStatus] = useState<string | null>(null);

  const setToolModel = useCallback(
    (slot: "edit" | "video", target: SavedTarget | null) =>
      setStoredModels((prev) => ({ ...sanitizeToolModels(prev), [slot]: target })),
    [setStoredModels],
  );

  const runTool = useCallback(
    async (tool: CanvasTool, node: CanvasNode, variantIds?: string[]): Promise<ToolRunResult> => {
      if (toolInputForNodeType(node.type) !== tool.input || !node.src || node.loadingStatus) {
        return { ok: false, error: `${tool.label} needs ${tool.input === "image" ? "an image" : "a video"}.` };
      }
      const resolved = targetForTool(tool, models);
      if (!resolved.ok) return { ok: false, error: resolved.reason, needs: resolved.needs };

      let referenceDataUrls: string[] | undefined;
      if (tool.input === "video") {
        const url = nodeImageUrl(apiBaseUrl, node);
        if (!url) return { ok: false, error: "This video has no file yet." };
        try {
          referenceDataUrls = [await captureVideoFrame(url, "last")];
        } catch (err) {
          return { ok: false, error: extractError(err, "Could not read the last frame of the video.") };
        }
      }

      return run({
        prompt: tool.label,
        frameTitle: tool.label,
        cells: toolCells(tool, variantIds),
        targets: [resolved.target],
        referenceNodes: [node],
        referenceDataUrls,
        toolId: tool.id,
      });
    },
    [apiBaseUrl, models, run],
  );

  // ─── Chains ────────────────────────────────────────────────────────────────
  const pendingChains = useRef<PendingChain[]>([]);
  const runToolRef = useRef(runTool);
  runToolRef.current = runTool;

  const runChainStep = useCallback(async (chain: ToolChain, stepIndex: number, node: CanvasNode): Promise<ToolRunResult> => {
    const step = chain.steps[stepIndex];
    const tool = step ? findTool(step.toolId) : undefined;
    if (!step || !tool) return { ok: false, error: "This chain has a step that no longer exists." };
    const outcome = await runToolRef.current(tool, node, [step.variantId]);
    if (!outcome.ok) {
      setChainStatus(`${chain.name} stopped at step ${stepIndex + 1}: ${outcome.error}`);
      return outcome;
    }
    const resultNodeId = outcome.nodeIds[0];
    if (stepIndex + 1 < chain.steps.length && resultNodeId) {
      pendingChains.current.push({ chain, nextStep: stepIndex + 1, waitingNodeId: resultNodeId });
      setChainStatus(`${chain.name}: step ${stepIndex + 1} of ${chain.steps.length}…`);
    } else {
      setChainStatus(null);
    }
    return outcome;
  }, []);

  const runChain = useCallback(
    async (chain: ToolChain, node: CanvasNode): Promise<ToolRunResult> => {
      const problem = chainProblem(chain, toolInputForNodeType(node.type));
      if (problem) return { ok: false, error: problem };
      return runChainStep(chain, 0, node);
    },
    [runChainStep],
  );

  // Advance waiting chains when the node they wait on has finished (or vanished).
  useEffect(() => {
    if (pendingChains.current.length === 0) return;
    const stillWaiting: PendingChain[] = [];
    const ready: { pending: PendingChain; node: CanvasNode }[] = [];
    for (const pending of pendingChains.current) {
      const node = nodes.find((candidate) => candidate.id === pending.waitingNodeId);
      if (!node || node.loadingStatus === "failed") {
        setChainStatus(`${pending.chain.name} stopped: step ${pending.nextStep} did not finish.`);
        continue;
      }
      if (node.loadingStatus || !node.src) {
        stillWaiting.push(pending);
        continue;
      }
      ready.push({ pending, node });
    }
    pendingChains.current = stillWaiting;
    for (const { pending, node } of ready) void runChainStep(pending.chain, pending.nextStep, node);
  }, [nodes, runChainStep]);

  const saveChain = useCallback(
    (chain: ToolChain) => setStoredChains((prev) => [...sanitizeChains(prev).filter((item) => item.id !== chain.id), chain]),
    [setStoredChains],
  );
  const deleteChain = useCallback(
    (chainId: string) => setStoredChains((prev) => sanitizeChains(prev).filter((item) => item.id !== chainId)),
    [setStoredChains],
  );

  return {
    models,
    modelSettings,
    setToolModel,
    runnable,
    runTool,
    chains,
    runChain,
    saveChain,
    deleteChain,
    chainStatus,
    clearChainStatus: useCallback(() => setChainStatus(null), []),
  };
}

export type CanvasTools = ReturnType<typeof useCanvasTools>;
