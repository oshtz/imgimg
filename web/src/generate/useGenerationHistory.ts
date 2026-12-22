import { useCallback, useEffect, useMemo, useState } from "react";
import {
  cancelGeneration,
  deleteGeneration,
  getAdminGenerations,
  getAssetVersions,
  retryGeneration,
  setActiveAssetVersion,
  type ApiBaseUrl,
} from "../client";
import type { GenerationDetailSelection } from "../components/GenerationDetailPanel";
import { isFirstGenCompleted, setFirstGenCompleted } from "../lib/onboarding";
import type { Asset, Generation } from "../types";
import { useGenerationEvents } from "../useGenerationEvents";
import { mergeAssets } from "../utils/assets";
import { extractError } from "../utils/extractError";
import { slotKeysFor, withoutKeys } from "./slots";

/** Every generation the app knows about, kept current from backend events. */
export function useGenerationHistory(apiBaseUrl: ApiBaseUrl, onLoaded: () => void) {
  const [history, setHistory] = useState<Generation[]>([]);
  const [galleryItems, setGalleryItems] = useState<Generation[]>([]);
  const [activeGenerationId, setActiveGenerationId] = useState<string | null>(null);
  const [detail, setDetail] = useState<GenerationDetailSelection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Track which individual slots are being filled (for non-blocking external workflows)
  const [fillingSlots, setFillingSlots] = useState<Set<string>>(new Set());
  // Track which individual slots are queued for regeneration (queue-based workflows)
  const [queuedSlots, setQueuedSlots] = useState<Set<string>>(new Set());
  // Track which assets are being processed for background removal
  const [rembgProcessing, setRembgProcessing] = useState<Set<string>>(new Set());
  // Asset version history for the currently selected asset
  const [assetVersions, setAssetVersions] = useState<Asset[]>([]);
  const [versionSwitching, setVersionSwitching] = useState(false);

  const clearSlots = useCallback((keys: string[]) => {
    setFillingSlots((prev) => withoutKeys(prev, keys));
    setQueuedSlots((prev) => withoutKeys(prev, keys));
  }, []);

  useGenerationEvents({
    generationId: null,
    enabled: true,
    onEvent: (event) => {
      if (event.type === "job") {
        if (event.data.state !== "queued" && event.data.state !== "running") return;
        const nextStatus = event.data.state;

        setHistory((prev) => {
          const id = event.data.generationId;
          const idx = id ? prev.findIndex((g) => g.id === id) : prev.findIndex((g) => g.jobId === event.data.jobId);
          if (idx < 0) return prev;
          const g = prev[idx]!;
          const nextQueuePosition = event.data.position ?? null;
          if (g.status === nextStatus && (g.queuePosition ?? null) === nextQueuePosition) return prev;
          const next = [...prev];
          next[idx] = { ...g, status: nextStatus, queuePosition: nextQueuePosition };
          return next;
        });
        return;
      }

      if (event.type === "generation") {
        setHistory((prev) => {
          const idx = prev.findIndex((g) => g.id === event.data.generationId);
          if (idx < 0) return prev;
          const g = prev[idx]!;
          const nextError = event.data.error ?? null;
          const nextAssets = event.data.assets ? mergeAssets(g.assets, event.data.assets) : g.assets;
          if (g.status === event.data.status && g.error === nextError && g.assets === nextAssets) return prev;
          const next = [...prev];
          next[idx] = { ...g, status: event.data.status, error: nextError, assets: nextAssets };
          return next;
        });
        // First-generation success toast
        if (event.data.status === "succeeded" && event.data.assets && event.data.assets.length > 0 && !isFirstGenCompleted()) {
          setFirstGenCompleted();
          import("sonner").then(({ toast }) => {
            toast("Your first generation!", {
              description: "Try next: change the aspect ratio, increase batch size, pin a different model, or drag the image onto a canvas.",
              duration: 8000,
            });
          });
        }
        if (event.data.assets && event.data.assets.length > 0) {
          clearSlots(slotKeysFor(event.data.generationId, event.data.assets));
          const cutOut = event.data.assets.filter((asset) => asset.type === "rembg");
          if (cutOut.length > 0) {
            const { generationId } = event.data;
            setRembgProcessing((prev) => withoutKeys(prev, slotKeysFor(generationId, cutOut)));
          }
        }
        return;
      }

    }
  });

  const activeGeneration = useMemo(() => {
    if (!activeGenerationId) return null;
    return history.find((g) => g.id === activeGenerationId) ?? null;
  }, [history, activeGenerationId]);

  const detailGeneration = useMemo(() => {
    if (!detail) return null;
    const fromHistory = history.find((g) => g.id === detail.generationId) ?? null;
    if (fromHistory) return fromHistory;
    const fromGallery = galleryItems.find((g) => g.id === detail.generationId) ?? null;
    if (!fromGallery) return null;
    return { ...fromGallery, assets: fromGallery.assets.filter((a) => a.isActive !== false) };
  }, [history, galleryItems, detail]);

  // Fetch asset versions when viewing an asset in the detail panel
  useEffect(() => {
    if (!detail?.generationId || !detail?.assetKey) {
      setAssetVersions([]);
      return;
    }

    const [assetType, itemIndexStr] = detail.assetKey.split(":");
    if (!assetType) {
      setAssetVersions([]);
      return;
    }
    const itemIndex = itemIndexStr === "null" ? null : Number(itemIndexStr);

    let cancelled = false;
    (async () => {
      try {
        const versions = await getAssetVersions(apiBaseUrl, detail.generationId, {
          assetType,
          itemIndex
        });
        if (!cancelled) {
          setAssetVersions(versions);
        }
      } catch (e) {
        console.error("Failed to fetch asset versions:", e);
        if (!cancelled) {
          setAssetVersions([]);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl, detail?.generationId, detail?.assetKey, detailGeneration?.assets]);

  // Version switching callback
  async function onSetActiveVersion(generationId: string, assetId: string) {
    setVersionSwitching(true);
    setError(null);
    try {
      const updatedAssets = await setActiveAssetVersion(apiBaseUrl, generationId, { assetId });

      setHistory((prev) => {
        const idx = prev.findIndex((g) => g.id === generationId);
        if (idx < 0) return prev;
        const g = prev[idx]!;
        const next = [...prev];
        next[idx] = { ...g, assets: updatedAssets };
        return next;
      });
      setGalleryItems((prev) => {
        const idx = prev.findIndex((g) => g.id === generationId);
        if (idx < 0) return prev;
        const g = prev[idx]!;
        const nextAssets = g.assets.map((asset) => ({ ...asset }));
        for (const active of updatedAssets) {
          for (const asset of nextAssets) {
            if (asset.type === active.type && asset.itemIndex === active.itemIndex) {
              asset.isActive = asset.id === active.id;
            }
          }
        }
        const next = [...prev];
        next[idx] = { ...g, assets: nextAssets };
        return next;
      });
    } catch (e) {
      setError(extractError(e, "Failed to switch version"));
    } finally {
      setVersionSwitching(false);
    }
  }

  async function refresh() {
    setError(null);
    const generations = (await getAdminGenerations(apiBaseUrl)).generations;
    setHistory((prev) => {
      const prevById = new Map(prev.map((g) => [g.id, g]));
      return generations.map((g) => {
        const prevLocal = prevById.get(g.id);
        if (!prevLocal) return g;
        return prevLocal.queuePosition !== undefined ? { ...g, queuePosition: prevLocal.queuePosition } : g;
      });
    });
    setActiveGenerationId((prev) => (prev && generations.some((g) => g.id === prev) ? prev : null));
    setDetail((prev) => {
      if (!prev) return prev;
      const inHistory = generations.some((g) => g.id === prev.generationId);
      const inGallery = galleryItems.some((g) => g.id === prev.generationId);
      return inHistory || inGallery ? prev : null;
    });
  }

  useEffect(() => {
    (async () => {
      try {
        setError(null);
        await refresh();
        onLoaded();
      } catch (e) {
        setError(extractError(e, "Failed to load"));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl]);

  function registerGeneration(params: {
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
  }) {
    const next: Generation = params.generation ?? {
      id: params.generationId,
      jobId: params.jobId,
      modelId: params.modelId,
      prompt: params.prompt,
      seed: 0,
      workflowUsed: params.workflowId,
      status: "queued",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      error: null,
      assets: [],
      imageInputUrl: params.imageInputUrl ?? null,
      queuePosition: params.queuePosition ?? null,
      width: params.width ?? null,
      height: params.height ?? null,
    };
    setHistory((prev) => [next, ...prev.filter((g) => g.id !== next.id)]);
    setActiveGenerationId(params.generationId);
  }

  async function onDelete(genId: string) {
    setLoading(true);
    setError(null);
    try {
      await deleteGeneration(apiBaseUrl, genId);
      setHistory((prev) => prev.filter((g) => g.id !== genId));
      setGalleryItems((prev) => prev.filter((g) => g.id !== genId));
      setActiveGenerationId((prev) => (prev === genId ? null : prev));
      setDetail((prev) => (prev && prev.generationId === genId ? null : prev));
    } catch (e) {
      setError(extractError(e, "Delete failed"));
    } finally {
      setLoading(false);
    }
  }

  async function onCancelGeneration(genId: string) {
    setLoading(true);
    setError(null);
    try {
      const updated = await cancelGeneration(apiBaseUrl, genId);
      setHistory((prev) => prev.map((generation) => generation.id === genId ? { ...updated, queuePosition: null } : generation));
    } catch (e) {
      setError(extractError(e, "Cancel failed"));
    } finally {
      setLoading(false);
    }
  }

  async function onRetryGeneration(genId: string) {
    setLoading(true);
    setError(null);
    try {
      const result = await retryGeneration(apiBaseUrl, genId);
      const next = { ...result.generation, queuePosition: result.queuePosition };
      setHistory((prev) => [next, ...prev.filter((generation) => generation.id !== next.id)]);
      setActiveGenerationId(next.id);
      setDetail({ generationId: next.id, assetKey: null });
    } catch (e) {
      setError(extractError(e, "Retry failed"));
    } finally {
      setLoading(false);
    }
  }

  /** Leave the selected generation, e.g. when switching views. */
  const clearSelection = useCallback(() => {
    setActiveGenerationId(null);
    setDetail(null);
  }, []);

  const openAsset = useCallback((generation: Generation, asset: Asset) => {
    setActiveGenerationId(generation.id);
    setDetail({ generationId: generation.id, assetKey: `${asset.type}:${asset.itemIndex ?? "null"}` });
  }, []);

  return {
    history, setHistory, galleryItems, setGalleryItems,
    activeGeneration, activeGenerationId, setActiveGenerationId,
    detail, setDetail, detailGeneration, clearSelection, openAsset,
    error, setError, loading, setLoading,
    fillingSlots, setFillingSlots, queuedSlots, setQueuedSlots, clearSlots,
    rembgProcessing, setRembgProcessing,
    assetVersions, versionSwitching, onSetActiveVersion,
    refresh, registerGeneration, onDelete, onCancelGeneration, onRetryGeneration,
  };
}

export type GenerationHistory = ReturnType<typeof useGenerationHistory>;
