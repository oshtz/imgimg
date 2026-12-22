import { useCallback, useEffect, useMemo, useState } from "react";
import type { DiscoveredModel, WorkflowParameter, WorkflowSummary } from "../api";
import {
  createGeneration,
  getFalModelParameters,
  getModels,
  getPresets,
  getReplicateModelParameters,
  streamEnhancedPrompt,
  type ApiBaseUrl,
  type UserPreset,
} from "../client";
import type { PromptCenterpieceState } from "../components/PromptCenterpiece";
import { usePersistedBoolean, usePersistedState, usePersistedString } from "../hooks/usePersistedState";
import {
  DYNAMIC_MODEL_IDS_BY_WORKFLOW_STORAGE_KEY,
  PROMPT_DRAFT_STORAGE_KEY,
  PROMPT_UI_STORAGE_KEY,
  SELECTED_MODEL_IDS_BY_WORKFLOW_STORAGE_KEY,
  getWorkflowSelection,
  parseWorkflowSelectionMap,
  setWorkflowSelection,
  type WorkflowSelectionMap,
} from "../lib/workflowModelSelections";
import type { Model } from "../types";
import { resolveStorageUrl } from "../utils/assets";
import { clampBatchSize } from "../utils/clamp";
import { extractError } from "../utils/extractError";
import { buildLoraTagCandidates, findLoraTagMatches } from "../utils/loraTags";
import { aspectRatioToSize, isAspectRatio, nearestAspectRatio, type WorkflowId } from "../workflows";
import type { GenerationHistory } from "./useGenerationHistory";

function getImageDimensions(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = reject;
    img.src = dataUrl;
  });
}

type DynamicModelParameterResult = {
  parameters?: WorkflowParameter[];
  fileInputKeys?: string[];
  maxFileInputs?: number;
  promptField?: string;
  readme?: string | null;
};

/** What the Generate view will run: workflow, model, prompt and inputs. */
export function useGenerateForm(
  apiBaseUrl: ApiBaseUrl,
  workflowsRemote: WorkflowSummary[],
  { clearSelection, registerGeneration, setError, setLoading }: GenerationHistory,
) {
  const [workflow, setWorkflow] = usePersistedState<WorkflowId>("imgimg.workflow.v1", "", {
    serialize: (v) => v,
    deserialize: (v) => v?.trim() || "",
  });

  const [models, setModels] = useState<Model[]>([]);
  const [selectedModelIdsByWorkflow, setSelectedModelIdsByWorkflow] = usePersistedState<WorkflowSelectionMap>(
    SELECTED_MODEL_IDS_BY_WORKFLOW_STORAGE_KEY,
    {},
    {
      serialize: (v) => JSON.stringify(v),
      deserialize: parseWorkflowSelectionMap,
    },
  );
  const [loraEnabled, setLoraEnabled] = usePersistedBoolean("imgimg.loraEnabled.v1", true);

  // Preset Studio state
  const [presets, setPresets] = useState<UserPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);

  // Dynamic provider model picker state
  const [dynamicModelIdsByWorkflow, setDynamicModelIdsByWorkflow] = usePersistedState<WorkflowSelectionMap>(
    DYNAMIC_MODEL_IDS_BY_WORKFLOW_STORAGE_KEY,
    {},
    {
      serialize: (v) => JSON.stringify(v),
      deserialize: parseWorkflowSelectionMap,
    },
  );
  const [replicateModelParams, setReplicateModelParams] = useState<WorkflowParameter[] | null>(null);
  const [replicateModelFileInputKeys, setReplicateModelFileInputKeys] = useState<string[]>([]);
  const [replicateModelMaxImageInputs, setReplicateModelMaxImageInputs] = useState<number | undefined>(undefined);
  const [replicateModelPromptField, setReplicateModelPromptField] = useState<string>("prompt");
  const [replicateModelReadme, setReplicateModelReadme] = useState<string | null>(null);
  const [replicateModelLoading, setReplicateModelLoading] = useState(false);
  const [dynamicModelError, setDynamicModelError] = useState<string | null>(null);
  const [dynamicModelRetry, setDynamicModelRetry] = useState(0);
  const [pinnedReplicateModelsByType, setPinnedReplicateModelsByType] = usePersistedState<
    Record<string, DiscoveredModel[]>
  >("imgimg.pinnedReplicateModels.v2", {});

  // One-time migration: move v1 pinned models (flat list) into v2 under "replicate:image"
  // Also migrate v2 bare asset-type keys (e.g. "image") to engine-prefixed keys (e.g. "replicate:image")
  useEffect(() => {
    try {
      const v1 = localStorage.getItem("imgimg.pinnedReplicateModels.v1");
      if (v1) {
        const parsed = JSON.parse(v1) as DiscoveredModel[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setPinnedReplicateModelsByType((prev) => ({
            ...prev,
            "replicate:image": [...(prev["replicate:image"] ?? []), ...parsed.filter(
              (m) => !(prev["replicate:image"] ?? []).some((e) => e.modelId === m.modelId)
            )],
          }));
        }
        localStorage.removeItem("imgimg.pinnedReplicateModels.v1");
      }
    } catch { /* ignore */ }
    // Migrate bare asset-type keys to replicate-prefixed keys
    try {
      setPinnedReplicateModelsByType((prev) => {
        const bareKeys = ["image", "video", "audio"].filter((k) => k in prev && (prev[k]?.length ?? 0) > 0);
        if (bareKeys.length === 0) return prev;
        const next = { ...prev };
        for (const key of bareKeys) {
          const replicateKey = `replicate:${key}`;
          const existing = next[replicateKey] ?? [];
          const toMigrate = (next[key] ?? []).filter(
            (m) => !existing.some((e) => e.modelId === m.modelId)
          );
          next[replicateKey] = [...existing, ...toMigrate];
          delete next[key];
        }
        return next;
      });
    } catch { /* ignore */ }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Derive asset type from current workflow ID string
  const currentAssetType: string =
    workflow?.includes("audio") ? "audio"
    : workflow?.includes("video") ? "video"
    : "image";

  // Derive engine from workflow ID (e.g. "fal-image" → "fal", "replicate-video" → "replicate")
  const currentEngine: string =
    workflow?.startsWith("fal-") ? "fal"
    : workflow?.startsWith("openrouter-") ? "openrouter"
    : "replicate";

  // Key pinned models by engine+assetType so each provider has its own set
  const currentPinnedKey: string = `${currentEngine}:${currentAssetType}`;
  const pinnedReplicateModels = pinnedReplicateModelsByType[currentPinnedKey] ?? [];

  const [prompt, setPrompt] = usePersistedString(PROMPT_DRAFT_STORAGE_KEY, "A beautiful landscape with vibrant colors");
  // Track the original prompt before enhancement to allow revert
  const [originalPromptBeforeEnhance, setOriginalPromptBeforeEnhance] = useState<string | null>(null);
  const [promptUi, setPromptUi] = usePersistedState<PromptCenterpieceState>(
    PROMPT_UI_STORAGE_KEY,
    { aspectRatio: "1:1", batchSize: 4, enhancePrompt: false, removeItemBackgrounds: false, imageInputs: [], workflowParams: {} },
    {
      serialize: (v) => JSON.stringify({ ...v, imageInputs: [] }),
      deserialize: (raw) => {
        const parsed = JSON.parse(raw) as Partial<PromptCenterpieceState>;
        return {
          aspectRatio: isAspectRatio(parsed.aspectRatio) ? parsed.aspectRatio : "1:1",
          batchSize: clampBatchSize(parsed.batchSize),
          enhancePrompt: typeof parsed.enhancePrompt === "boolean" ? parsed.enhancePrompt : false,
          removeItemBackgrounds: typeof parsed.removeItemBackgrounds === "boolean" ? parsed.removeItemBackgrounds : false,
          imageInputs: [], // Don't persist image input across sessions
          workflowParams: {} // Reset workflow params on page load
        };
      },
    }
  );
  const [enhancingPrompt, setEnhancingPrompt] = useState(false);
  const selectedWorkflow = useMemo(() => {
    if (!workflow) return null;
    return workflowsRemote.find((w) => w.id === workflow) ?? null;
  }, [workflowsRemote, workflow]);

  const selectedModelId = useMemo(() => {
    const savedModelId = getWorkflowSelection(selectedModelIdsByWorkflow, workflow);
    if (savedModelId && models.some((model) => model.id === savedModelId)) return savedModelId;
    return models[0]?.id ?? "";
  }, [models, selectedModelIdsByWorkflow, workflow]);

  const setSelectedModelId = useCallback((next: string | ((previous: string) => string)) => {
    setSelectedModelIdsByWorkflow((previous) => {
      const previousSelection = getWorkflowSelection(previous, workflow);
      const resolved = typeof next === "function" ? next(previousSelection) : next;
      return setWorkflowSelection(previous, workflow, resolved);
    });
  }, [setSelectedModelIdsByWorkflow, workflow]);

  useEffect(() => {
    if (!workflow || models.length === 0) return;
    setSelectedModelId((previous) => (
      previous && models.some((model) => model.id === previous)
        ? previous
        : models[0]?.id ?? ""
    ));
  }, [models, setSelectedModelId, workflow]);

  const replicateModelId = selectedWorkflow?.dynamicModel
    ? getWorkflowSelection(dynamicModelIdsByWorkflow, workflow) || null
    : null;

  const setReplicateModelIdForWorkflow = useCallback((modelId: string | null) => {
    setDynamicModelIdsByWorkflow((previous) => setWorkflowSelection(previous, workflow, modelId));
  }, [setDynamicModelIdsByWorkflow, workflow]);

  useEffect(() => {
    if (!selectedWorkflow?.dynamicModel || !replicateModelId) {
      setReplicateModelParams(null);
      setReplicateModelFileInputKeys([]);
      setReplicateModelMaxImageInputs(undefined);
      setReplicateModelPromptField("prompt");
      setReplicateModelReadme(null);
      setReplicateModelLoading(false);
      setDynamicModelError(null);
      return;
    }

    let cancelled = false;
    const engine = selectedWorkflow.engine;
    setReplicateModelParams(null);
    setReplicateModelFileInputKeys([]);
    setReplicateModelMaxImageInputs(undefined);
    setReplicateModelPromptField("prompt");
    setReplicateModelReadme(null);
    setReplicateModelLoading(true);
    setDynamicModelError(null);

    (async () => {
      try {
        const result = (engine === "fal"
          ? await getFalModelParameters(apiBaseUrl, replicateModelId)
          : await getReplicateModelParameters(apiBaseUrl, replicateModelId)) as DynamicModelParameterResult;
        if (cancelled) return;
        setReplicateModelParams(result.parameters ?? []);
        setReplicateModelFileInputKeys(result.fileInputKeys ?? []);
        setReplicateModelMaxImageInputs(result.maxFileInputs ?? undefined);
        setReplicateModelPromptField(result.promptField ?? "prompt");
        setReplicateModelReadme(result.readme ?? null);
        setDynamicModelError(null);
        setPromptUi((prev) => ({ ...prev, workflowParams: {} }));
      } catch (e) {
        if (cancelled) return;
        console.warn(`[${engine}] Failed to fetch model parameters:`, e);
        setReplicateModelParams([]);
        setReplicateModelFileInputKeys([]);
        setReplicateModelMaxImageInputs(undefined);
        setReplicateModelPromptField("prompt");
        setReplicateModelReadme(null);
        setDynamicModelError(extractError(e, "Could not load model settings"));
      } finally {
        if (!cancelled) setReplicateModelLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl, replicateModelId, selectedWorkflow?.dynamicModel, selectedWorkflow?.engine, setPromptUi, dynamicModelRetry]);

  const isFluxLoraWorkflow = selectedWorkflow?.supportsLora === true;
  const loraTagCandidates = useMemo(() => buildLoraTagCandidates(models), [models]);
  const loraTagMatches = useMemo(() => {
    if (!isFluxLoraWorkflow) return null;
    return findLoraTagMatches(prompt, loraTagCandidates);
  }, [isFluxLoraWorkflow, prompt, loraTagCandidates]);
  const loraTagModelId = useMemo(() => {
    if (!isFluxLoraWorkflow || !loraTagMatches) return null;
    return loraTagMatches.length > 0 ? loraTagMatches[loraTagMatches.length - 1]?.id ?? null : null;
  }, [isFluxLoraWorkflow, loraTagMatches]);

  const modelNameById = useMemo(() => {
    const next: Record<string, string> = {};
    for (const model of models) next[model.id] = model.name;
    return next;
  }, [models]);

  useEffect(() => {
    if (!isFluxLoraWorkflow) return;
    if (loraTagModelId && loraTagModelId !== selectedModelId) {
      setSelectedModelId(loraTagModelId);
    }
  }, [isFluxLoraWorkflow, loraTagModelId, selectedModelId]);

  useEffect(() => {
    if (workflowsRemote.length === 0) {
      if (workflow) {
        setWorkflow("");
        clearSelection();
      }
      return;
    }
    if (workflow && !workflowsRemote.some((w) => w.id === workflow)) {
      setWorkflow("");
      clearSelection();
    }
  }, [workflowsRemote, workflow]);

  // Reset selected preset when workflow changes
  useEffect(() => {
    setSelectedPresetId(null);
  }, [workflow]);

  // Load presets — always available (used via # tags or dropdown)
  useEffect(() => {
    let cancelled = false;
    getPresets(apiBaseUrl)
      .then((list) => {
        if (!cancelled) setPresets(list);
      })
      .catch(() => {
        if (!cancelled) setPresets([]);
      });
    return () => { cancelled = true; };
  }, [apiBaseUrl]);

  // Refresh models on startup
  useEffect(() => {
    void refreshModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl]);

  async function refreshModels() {
    const result = await getModels(apiBaseUrl);
    setModels(result.models);
    setSelectedModelId((prev) => (result.models.some((m) => m.id === prev) ? prev : result.models[0]?.id ?? ""));
    if (!result.meta.comfyAvailable && result.meta.message) {
      console.warn("[Provider Status]", result.meta.message);
    }
  }

  function handleDynamicModelSelect(modelId: string, _model: DiscoveredModel) {
    setReplicateModelIdForWorkflow(modelId);
    setPromptUi((prev) => ({ ...prev, workflowParams: {} }));
  }

  function handleReplicateModelClear() {
    setReplicateModelIdForWorkflow(null);
    setReplicateModelParams(null);
    setReplicateModelFileInputKeys([]);
    setReplicateModelMaxImageInputs(undefined);
    setReplicateModelPromptField("prompt");
    setReplicateModelReadme(null);
    setPromptUi((prev) => ({ ...prev, workflowParams: {} }));
  }

  function handlePinReplicateModel(model: DiscoveredModel) {
    setPinnedReplicateModelsByType((prev) => {
      const list = prev[currentPinnedKey] ?? [];
      if (list.some((m) => m.modelId === model.modelId)) return prev;
      return { ...prev, [currentPinnedKey]: [...list, model] };
    });
  }

  function handleUnpinReplicateModel(modelId: string) {
    setPinnedReplicateModelsByType((prev) => {
      const list = prev[currentPinnedKey] ?? [];
      return { ...prev, [currentPinnedKey]: list.filter((m) => m.modelId !== modelId) };
    });
  }

  async function onGenerate() {
    if (!selectedWorkflow) {
      setError("Select a workflow.");
      return;
    }
    if (selectedWorkflow.dynamicModel && !replicateModelId) {
      const providerLabel = selectedWorkflow.engine === "fal" ? "FAL"
        : selectedWorkflow.engine === "openrouter" ? "OpenRouter"
        : "Replicate";
      setError(`Select a ${providerLabel} model first.`);
      return;
    }
    if (selectedWorkflow.providerAvailable === false) {
      const engineLabel = selectedWorkflow.engine === "replicate" ? "Replicate"
        : selectedWorkflow.engine === "openrouter" ? "OpenRouter"
        : "ComfyUI";
      setError(`Cannot generate: ${engineLabel} provider is currently unavailable.`);
      return;
    }
    const loraActive = isFluxLoraWorkflow && loraEnabled;
    if (loraActive && loraTagMatches && loraTagMatches.length > 1) {
      setError("Only one LoRA tag is allowed. Remove extra @ tags.");
      return;
    }
    const taggedModelId = loraActive && loraTagMatches && loraTagMatches.length > 0
      ? loraTagMatches[loraTagMatches.length - 1]!.id
      : null;
    const effectiveModelId = loraActive ? (taggedModelId ?? selectedModelId) : "";
    if (loraActive && !effectiveModelId) return;
    if (taggedModelId && taggedModelId !== selectedModelId) {
      setSelectedModelId(taggedModelId);
    }
    setLoading(true);
    setError(null);
    let promptForGeneration = prompt;
    try {
      if (promptUi.enhancePrompt) {
        setEnhancingPrompt(true);
        const originalPrompt = prompt;
        setOriginalPromptBeforeEnhance(originalPrompt);
        setPrompt("");
        try {
          const enhancedPrompt = await streamEnhancedPrompt(apiBaseUrl, { prompt: originalPrompt }, (next) => {
            setPrompt(next);
          });
          if (!enhancedPrompt) throw new Error("Prompt enhancement returned empty output");
          promptForGeneration = enhancedPrompt;
          setPrompt(enhancedPrompt);
          setPromptUi((prev) => ({ ...prev, enhancePrompt: false }));
        } catch (e) {
          setPrompt(originalPrompt);
          setOriginalPromptBeforeEnhance(null);
          throw e;
        } finally {
          setEnhancingPrompt(false);
        }
      }
      const size = selectedWorkflow.ui?.aspectRatio ? aspectRatioToSize(promptUi.aspectRatio) : null;
      const batchSize = selectedWorkflow.ui?.batchSize ? promptUi.batchSize : undefined;
      const imageOnlyInputs = promptUi.imageInputs.filter((input) => input.mediaType !== "video" && input.mediaType !== "audio");
      const videoInput = promptUi.imageInputs.find((input) => input.mediaType === "video");
      const imageDataUrls = selectedWorkflow.supportsImageInput
        ? imageOnlyInputs.map((input) => input.dataUrl)
        : [];
      const imageDataUrl = imageDataUrls[0];
      const videoDataUrl = videoInput?.dataUrl;
      const audioInput = promptUi.imageInputs.find((input) => input.mediaType === "audio");
      const audioDataUrl = audioInput?.dataUrl;
      const workflowParamsToSend: Record<string, number | boolean | string> = { ...promptUi.workflowParams };
      if (selectedWorkflow.supportsRemoveItemBackgrounds && promptUi.removeItemBackgrounds) {
        workflowParamsToSend.remove_item_backgrounds = true;
      }
      const workflowParamsPayload = Object.keys(workflowParamsToSend).length > 0 ? workflowParamsToSend : undefined;
      let aspectRatio = selectedWorkflow.ui?.aspectRatio ? promptUi.aspectRatio : undefined;
      if (!aspectRatio && imageDataUrl) {
        try {
          const dims = await getImageDimensions(imageDataUrl);
          aspectRatio = nearestAspectRatio(dims.width, dims.height);
        } catch { /* fall through */ }
      }
      const { generationId, jobId, queuePosition } = await createGeneration(apiBaseUrl, {
        modelId: effectiveModelId,
        prompt: promptForGeneration,
        workflowId: selectedWorkflow.id,
        width: size?.width,
        height: size?.height,
        batchSize,
        imageDataUrl,
        imageDataUrls: imageDataUrls.length > 0 ? imageDataUrls : undefined,
        videoDataUrl,
        audioDataUrl,
        aspectRatio,
        workflowParams: workflowParamsPayload,
        presetId: selectedPresetId ?? undefined,
        replicateModel: selectedWorkflow.dynamicModel && selectedWorkflow.engine === "replicate" ? replicateModelId ?? undefined : undefined,
        falModel: selectedWorkflow.dynamicModel && selectedWorkflow.engine === "fal" ? replicateModelId ?? undefined : undefined,
        openrouterModel: selectedWorkflow.dynamicModel && selectedWorkflow.engine === "openrouter" ? replicateModelId ?? undefined : undefined,
        fileInputKeys: selectedWorkflow.dynamicModel ? replicateModelFileInputKeys : undefined,
        promptField: selectedWorkflow.dynamicModel && replicateModelPromptField !== "prompt" ? replicateModelPromptField : undefined,
      });
      registerGeneration({
        generationId,
        jobId,
        workflowId: selectedWorkflow.id,
        modelId: effectiveModelId,
        prompt: promptForGeneration,
        queuePosition,
        imageInputUrl: imageDataUrl ?? null
      });
    } catch (e) {
      setError(extractError(e, "Generate failed"));
    } finally {
      setEnhancingPrompt(false);
      setLoading(false);
    }
  }

  /** Show a workflow's form with fresh settings. Pass "" for the dashboard. */
  function selectWorkflow(next: WorkflowId) {
    setWorkflow(next);
    clearSelection();
    setPromptUi((prev) => ({ ...prev, workflowParams: {}, removeItemBackgrounds: false }));
  }

  function reusePrompt(nextPrompt: string, imageInputUrl?: string | null, imageInputUrls?: string[] | null) {
    setPrompt(nextPrompt);
    const sources =
      imageInputUrls && imageInputUrls.length > 0
        ? imageInputUrls
        : imageInputUrl
          ? [imageInputUrl]
          : [];
    if (sources.length === 0) {
      setPromptUi((prev) => ({ ...prev, imageInputs: [] }));
      return;
    }
    void (async () => {
      const results = await Promise.allSettled(
        sources.map(async (source, index) => {
          const name = `reused-image-${index + 1}.png`;
          if (source.startsWith("data:")) {
            return { dataUrl: source, file: null, name };
          }
          const fullUrl = resolveStorageUrl(apiBaseUrl, source);
          const res = await fetch(fullUrl);
          if (!res.ok) {
            throw new Error("Failed to load image input for reuse");
          }
          const blob = await res.blob();
          const dataUrl = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.readAsDataURL(blob);
          });
          return { dataUrl, file: null, name };
        })
      );
      const imageInputs = results
        .filter((result): result is PromiseFulfilledResult<{ dataUrl: string; file: null; name: string }> => result.status === "fulfilled")
        .map((result) => result.value);
      if (imageInputs.length === 0) {
        console.warn("Failed to load image input for reuse");
        setPromptUi((prev) => ({ ...prev, imageInputs: [] }));
        return;
      }
      setPromptUi((prev) => ({ ...prev, imageInputs }));
    })();
  }

  function sendToWorkflow(targetWorkflowId: string, imageUrl: string) {
    setWorkflow(targetWorkflowId);
    fetch(imageUrl)
      .then((res) => res.blob())
      .then((blob) => {
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = reader.result as string;
          setPromptUi((prev) => ({
            ...prev,
            imageInputs: [{ dataUrl, file: null, name: "sent-image.png" }]
          }));
        };
        reader.readAsDataURL(blob);
      })
      .catch(() => {
        setError("Failed to load image for transfer");
      });
    clearSelection();
  }

  return {
    workflow, setWorkflow, selectWorkflow, selectedWorkflow,
    models, refreshModels, selectedModelId, setSelectedModelId, modelNameById,
    loraEnabled, setLoraEnabled, isFluxLoraWorkflow,
    presets, selectedPresetId, setSelectedPresetId,
    replicateModelId, replicateModelParams, replicateModelMaxImageInputs, replicateModelReadme, replicateModelLoading,
    dynamicModelError, retryDynamicModel: () => setDynamicModelRetry((value) => value + 1),
    handleDynamicModelSelect, handleReplicateModelClear,
    pinnedReplicateModels, handlePinReplicateModel, handleUnpinReplicateModel,
    prompt, setPrompt, promptUi, setPromptUi,
    originalPromptBeforeEnhance, setOriginalPromptBeforeEnhance, enhancingPrompt,
    onGenerate, reusePrompt, sendToWorkflow,
  };
}

export type GenerateForm = ReturnType<typeof useGenerateForm>;
