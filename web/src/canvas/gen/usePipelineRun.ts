import { useEffect, useRef, useState } from "react";
import type { WorkflowSummary } from "../../api";
import type { Pipeline } from "../../types";
import { extractError } from "../../utils/extractError";
import type { CanvasNode } from "../types";
import { isReferenceCandidate } from "./referenceImages";
import type { useCanvasGenerate } from "./useCanvasGenerate";

type Run = {
  pipeline: Pipeline;
  index: number;
  waiting?: { nodeId: string; generationId: string };
};

export function unavailableStep(pipeline: Pipeline, runnable: WorkflowSummary[]) {
  return pipeline.steps.find((step) => !runnable.some((workflow) => workflow.id === step.workflowId));
}

/** Only the current board may submit the next step. Submitted jobs live in the native queue. */
export function usePipelineRun(
  nodes: CanvasNode[], runnable: WorkflowSummary[], submit: ReturnType<typeof useCanvasGenerate>["pipelineStep"],
) {
  const active = useRef<Run | null>(null);
  const [waiting, setWaiting] = useState<Run["waiting"]>();
  const [message, setMessage] = useState("");
  useEffect(() => () => { active.current = null; }, []);

  function finish(text: string) {
    active.current = null;
    setWaiting(undefined);
    setMessage(text);
  }

  async function advance(run: Run, source?: CanvasNode) {
    const { pipeline, index } = run;
    const step = pipeline.steps[index]!;
    const workflow = runnable.find((item) => item.id === step.workflowId);
    if (!workflow) return finish(`${pipeline.name} stopped. ${step.workflowId} is unavailable.`);
    setMessage(`${pipeline.name} · Step ${index + 1} of ${pipeline.steps.length}`);
    try {
      const slot = await submit(pipeline, index, workflow, source, () => active.current === run);
      if (active.current === run) {
        run.waiting = slot;
        setWaiting(slot);
      }
    } catch (error) {
      if (active.current === run) finish(`${pipeline.name} stopped at step ${index + 1}. ${extractError(error, "Could not start generation.")}`);
    }
  }

  useEffect(() => {
    const run = active.current;
    if (!run || !waiting || run.waiting !== waiting) return;
    const node = nodes.find((item) => item.id === waiting.nodeId);
    if (!node || node.loadingStatus === "failed" || node.generationId !== waiting.generationId) {
      finish(`${run.pipeline.name} stopped at step ${run.index + 1}. The result failed or was removed.`);
      return;
    }
    if (node.loadingStatus) return;
    if (run.index + 1 === run.pipeline.steps.length) return finish(`${run.pipeline.name} finished.`);
    if (!isReferenceCandidate(node)) return finish(`${run.pipeline.name} stopped. The next step needs an image.`);
    run.waiting = undefined;
    run.index++;
    void advance(run, node);
  });

  function start(pipeline: Pipeline, source?: CanvasNode) {
    if (active.current) return;
    const missing = unavailableStep(pipeline, runnable);
    if (missing) return finish(`${missing.workflowId} is unavailable.`);
    const run = { pipeline, index: 0 };
    active.current = run;
    void advance(run, source);
  }

  return {
    message, start,
    running: !!active.current,
    stop: () => finish("Remaining steps stopped. Submitted jobs stay in the queue."),
    dismiss: () => setMessage(""),
  };
}
