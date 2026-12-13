import { useEffect, useState } from "react";
import { addIterateTurn, createIterateThread, titleFromPrompt } from "../../iterate/iterateState";
import type { ThreadStore } from "../../iterate/useIterateThreads";
import { resolveCells } from "./runPlan";
import type { CanvasNode } from "../types";
import { isReferenceCandidate } from "./referenceImages";
import { workflowOutputKind } from "./targets";
import type { useCanvasGenerate } from "./useCanvasGenerate";

type Run = ReturnType<typeof useCanvasGenerate>["run"];

export function useCanvasThread(
  store: ThreadStore | undefined, nodes: CanvasNode[], selectImage: (id: string) => void, run: Run,
) {
  // An empty id is a new thread. Only persist it once a submission succeeds.
  const [id, setId] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const [waiting, setWaiting] = useState<{ nodeId: string; generationId: string; acceptsImage: boolean }>();
  const thread = store?.threads.find((item) => item.id === id);
  const active = id === "" || !!thread;

  function enter(next: string | null) {
    setId(next);
    setWaiting(undefined);
    setFollow(true);
  }

  useEffect(() => {
    if (!waiting) return;
    const node = nodes.find((n) => n.id === waiting.nodeId);
    if (node && node.generationId === waiting.generationId && node.loadingStatus && node.loadingStatus !== "failed") return;
    setWaiting(undefined);
    if (active && follow && waiting.acceptsImage && node?.generationId === waiting.generationId && isReferenceCandidate(node)) {
      selectImage(node.id);
    }
  }, [waiting, nodes, active, follow, selectImage]);

  const submit: Run = async (request) => {
    if (!active || !store) return run(request);
    const target = request.targets[0];
    if (store.status !== "ready") return { ok: false, error: "Thread storage is unavailable." };
    if (waiting) return { ok: false, error: "Wait for the current turn to finish." };
    if (!target || request.targets.length !== 1 || workflowOutputKind(target.workflow) !== "image" ||
        (request.count ?? 1) > 1 || resolveCells(request).cells.length > 1) {
      return { ok: false, error: "Choose one image model and one result per turn." };
    }
    const input = nodes.find((n) => n.id === request.referenceNodes?.[0]?.id);
    const outcome = await run(request);
    if (!outcome.ok || !outcome.started) return outcome;
    const generationId = outcome.generationIds[0]!;
    const prompt = outcome.plan.jobs[0]!.prompt;
    const base = thread ?? createIterateThread(prompt);
    const turn = { prompt, generationId, workflowId: target.workflow.id, providerModelId: target.providerModelId, sourceAssetId: input?.asset?.id };
    store.setThreads((prev) => {
      const latest = prev.find((item) => item.id === base.id) ?? base;
      const next = addIterateTurn(latest, turn);
      if (!latest.turns.length) next.title = titleFromPrompt(prompt);
      return [next, ...prev.filter((item) => item.id !== base.id)];
    });
    store.setActiveThreadId(base.id);
    setId(base.id);
    setWaiting({ nodeId: outcome.nodeIds[0]!, generationId, acceptsImage: !!target.workflow.supportsImageInput });
    return outcome;
  };

  return { active, status: store?.status, title: thread?.title ?? "New thread", enter, submit, waiting: !!waiting, follow, setFollow };
}

export type CanvasThread = ReturnType<typeof useCanvasThread>;
