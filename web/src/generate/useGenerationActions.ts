import { useMemo } from "react";
import type { WorkflowSummary } from "../api";
import {
  createGeneration,
  createInpaintAssetVersion,
  createOutpaintGeneration,
  downloadGenerationAssetsZip,
  regenerateItem,
  removeBackground,
  type ApiBaseUrl,
  type AssetTypeForInpaint,
  type AssetTypeForRegen,
} from "../client";
import type { OutpaintParams } from "../components/GenerationDetailPanel";
import type { Generation } from "../types";
import { mergeAssets, resolveStorageUrl } from "../utils/assets";
import { extractError } from "../utils/extractError";
import { aspectRatioToSize, type WorkflowId } from "../workflows";
import { slotKey, slotKeysFor, withKey, withoutKeys } from "./slots";
import type { GenerateForm } from "./useGenerateForm";
import type { GenerationHistory } from "./useGenerationHistory";

export type FeatureWorkflows = {
  inpaintWorkflowId: string | null;
  outpaintWorkflowId: string | null;
  rembgWorkflowId: string | null;
};

/** Things to do with an existing generation, from its detail panel or card. */
export function useGenerationActions(
  apiBaseUrl: ApiBaseUrl,
  workflowsRemote: WorkflowSummary[],
  featureWorkflows: FeatureWorkflows,
  { promptUi, selectedModelId, setWorkflow }: Pick<GenerateForm, "promptUi" | "selectedModelId" | "setWorkflow">,
  {
    clearSlots, detail, rembgProcessing, setActiveGenerationId, setDetail, setError, setFillingSlots,
    setHistory, setLoading, setQueuedSlots, setRembgProcessing,
  }: GenerationHistory,
) {
  /** Move a generation to the top as queued again, and select it. */
  function markRequeued(generationId: string, jobId: string, queuePosition: number | null) {
    setHistory((prev) => {
      const current = prev.find((g) => g.id === generationId);
      if (!current) return prev;
      const updated: Generation = { ...current, jobId, status: "queued", queuePosition, error: null };
      return [updated, ...prev.filter((g) => g.id !== generationId)];
    });
    setActiveGenerationId(generationId);
  }

  async function onRegen(
    generationId: string,
    itemIndex: number | null,
    assetType: AssetTypeForRegen = "item",
    options?: { closeDetail?: boolean; promptPrefix?: string }
  ) {
    if (options?.closeDetail) {
      setDetail(null);
    }
    setLoading(true);
    setError(null);
    const assetKey = assetType === "item" && itemIndex !== null
      ? `item:${itemIndex}`
      : `${assetType}:null`;
    const slot = slotKey(generationId, itemIndex ?? assetType);
    setFillingSlots((prev) => withKey(prev, slot));
    try {
      const promptPrefix = options?.promptPrefix?.trim() || undefined;
      const { jobId, queuePosition, assets } = await regenerateItem(apiBaseUrl, generationId, {
        itemIndex: itemIndex ?? undefined,
        assetType,
        promptPrefix
      });

      if (queuePosition === 0) {
        // Already running: the slot stays "filling" until its asset arrives.
        setQueuedSlots((prev) => withoutKeys(prev, [slot]));
        if (assets && assets.length > 0) {
          setHistory((prev) => prev.map((g) => (
            g.id === generationId ? { ...g, assets: mergeAssets(g.assets, assets), error: null } : g
          )));
          clearSlots(slotKeysFor(generationId, assets));
        }
      } else {
        setFillingSlots((prev) => withoutKeys(prev, [slot]));
        setQueuedSlots((prev) => withKey(prev, slot));
        markRequeued(generationId, jobId, queuePosition);
        if (!options?.closeDetail) {
          setDetail({ generationId, assetKey });
        }
      }
    } catch (e) {
      clearSlots([slot]);
      setError(extractError(e, "Regenerate failed"));
    } finally {
      setLoading(false);
    }
  }

  async function onGenerateAgain(g: Generation) {
    setLoading(true);
    setError(null);
    try {
      const wf = workflowsRemote.find((w) => w.id === g.workflowUsed) ?? null;
      const size = wf?.ui?.aspectRatio ? aspectRatioToSize(promptUi.aspectRatio) : null;

      let imageDataUrl: string | undefined;
      if (g.imageInputUrl && wf?.supportsImageInput) {
        try {
          if (g.imageInputUrl.startsWith("data:")) {
            imageDataUrl = g.imageInputUrl;
          } else {
            const fullUrl = resolveStorageUrl(apiBaseUrl, g.imageInputUrl);
            const res = await fetch(fullUrl);
            const blob = await res.blob();
            imageDataUrl = await new Promise<string>((resolve) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result as string);
              reader.readAsDataURL(blob);
            });
          }
        } catch {
          console.warn("Failed to load image input for regeneration");
        }
      }

      const aspectRatio = wf?.ui?.aspectRatio ? promptUi.aspectRatio : undefined;
      const origParams = g.workflowParams ?? {};
      const forwardedParams: Record<string, number | boolean | string> = {};
      for (const [k, v] of Object.entries(origParams)) {
        if (k === "image_inputs") continue;
        if (typeof v === "number" || typeof v === "boolean" || typeof v === "string") {
          forwardedParams[k] = v;
        }
      }
      const workflowParams = Object.keys(forwardedParams).length > 0 ? forwardedParams : undefined;
      const { generationId, jobId, queuePosition } = await createGeneration(apiBaseUrl, {
        modelId: g.modelId,
        prompt: g.prompt,
        workflowId: g.workflowUsed as WorkflowId,
        width: size?.width,
        height: size?.height,
        imageDataUrl,
        aspectRatio,
        workflowParams
      });
      const next: Generation = {
        id: generationId,
        jobId,
        modelId: g.modelId,
        prompt: g.prompt,
        seed: 0,
        workflowUsed: g.workflowUsed,
        status: "queued",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        error: null,
        assets: [],
        imageInputUrl: imageDataUrl ?? null,
        queuePosition
      };
      setHistory((prev) => [next, ...prev]);
      setActiveGenerationId(generationId);
      setDetail({ generationId, assetKey: null });
    } catch (e) {
      setError(extractError(e, "Generate failed"));
    } finally {
      setLoading(false);
    }
  }

  async function onOutpaint(imageUrl: string, params: OutpaintParams, sourcePrompt: string) {
    setLoading(true);
    setError(null);
    try {
      // Convert image URL to data URL — fetch works for both http and asset:// (Tauri) URLs
      const res = await fetch(imageUrl);
      const blob = await res.blob();
      const imageDataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.readAsDataURL(blob);
      });

      const outpaintWorkflowId = featureWorkflows.outpaintWorkflowId;
      if (!outpaintWorkflowId) {
        setError("Outpaint workflow not configured. Set it in Settings > Feature Workflows.");
        return;
      }
      const outpaintPrompt = sourcePrompt || "Seamlessly extend the image, maintaining the style and content";
      const count = promptUi.batchSize || 1;

      // Outpaint workflow produces 1 image per run, so fire N separate generations
      let firstGenerationId: string | null = null;
      for (let i = 0; i < count; i++) {
        const { generationId, jobId, queuePosition } = await createOutpaintGeneration(apiBaseUrl, {
          modelId: selectedModelId,
          prompt: outpaintPrompt,
          imageDataUrl,
          outpaintWorkflowId,
          outpaintParams: params,
        });

        if (i === 0) firstGenerationId = generationId;

        const next: Generation = {
          id: generationId,
          jobId,
          modelId: selectedModelId,
          prompt: outpaintPrompt,
          seed: 0,
          workflowUsed: outpaintWorkflowId,
          status: "queued",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          error: null,
          assets: [],
          imageInputUrl: imageDataUrl,
          queuePosition
        };
        setHistory((prev) => [next, ...prev.filter((g) => g.id !== next.id)]);
      }

      setWorkflow(outpaintWorkflowId);
      if (firstGenerationId) setActiveGenerationId(firstGenerationId);
      setDetail(null);
    } catch (e) {
      setError(extractError(e, "Outpaint failed"));
    } finally {
      setLoading(false);
    }
  }

  async function onInpaint(params: {
    generationId: string;
    assetType: AssetTypeForInpaint;
    itemIndex: number | null;
    imageDataUrl: string;
    maskDataUrl: string;
    prompt: string;
    seed?: number;
  }) {
    setLoading(true);
    setError(null);
    const slot = slotKey(params.generationId, params.itemIndex ?? params.assetType);
    setFillingSlots((prev) => withKey(prev, slot));
    try {
      const { jobId, queuePosition } = await createInpaintAssetVersion(apiBaseUrl, params.generationId, {
        assetType: params.assetType,
        itemIndex: params.itemIndex,
        prompt: params.prompt,
        seed: params.seed,
        imageDataUrl: params.imageDataUrl,
        maskDataUrl: params.maskDataUrl
      });

      if (queuePosition === 0) {
        setQueuedSlots((prev) => withoutKeys(prev, [slot]));
      } else {
        setQueuedSlots((prev) => withKey(prev, slot));
        markRequeued(params.generationId, jobId, queuePosition);
        setDetail({
          generationId: params.generationId,
          assetKey: `${params.assetType}:${params.itemIndex ?? "null"}`,
        });
      }
    } catch (e) {
      clearSlots([slot]);
      setError(extractError(e, "Inpaint failed"));
    } finally {
      setLoading(false);
    }
  }

  async function onDownloadAll(generationId: string) {
    setLoading(true);
    setError(null);
    try {
      await downloadGenerationAssetsZip(apiBaseUrl, generationId);
    } catch (e) {
      setError(extractError(e, "Download failed"));
    } finally {
      setLoading(false);
    }
  }

  async function onRemoveBackground(generationId: string, itemIndex: number) {
    const rembgKey = `${generationId}:${itemIndex}`;
    if (rembgProcessing.has(rembgKey)) return;

    setRembgProcessing((prev) => {
      const next = new Set(prev);
      next.add(rembgKey);
      return next;
    });

    try {
      await removeBackground(apiBaseUrl, generationId, { itemIndex });
    } catch (e) {
      setError(extractError(e, "Remove background failed"));
      setRembgProcessing((prev) => {
        const next = new Set(prev);
        next.delete(rembgKey);
        return next;
      });
    }
  }

  const detailRembgProcessing = useMemo(() => {
    if (!detail) return new Set<number>();
    const prefix = `${detail.generationId}:`;
    const result = new Set<number>();
    for (const key of rembgProcessing) {
      if (key.startsWith(prefix)) {
        const itemIndex = parseInt(key.slice(prefix.length), 10);
        if (!isNaN(itemIndex)) result.add(itemIndex);
      }
    }
    return result;
  }, [detail, rembgProcessing]);

  return { onRegen, onGenerateAgain, onOutpaint, onInpaint, onDownloadAll, onRemoveBackground, detailRembgProcessing };
}

export type GenerationActions = ReturnType<typeof useGenerationActions>;
