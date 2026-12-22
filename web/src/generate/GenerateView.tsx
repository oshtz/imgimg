import { useCallback, useMemo, type CSSProperties } from "react";
import { TbWand } from "react-icons/tb";
import type { ApiBaseUrl } from "../client";
import type { CanvasMeta } from "../canvas/canvasStorage";
import { GenerationHistoryList } from "../components/GenerationHistoryList";
import { PromptCenterpiece } from "../components/PromptCenterpiece";
import { PromptSidebarResizeHandle } from "../components/PromptSidebarResizeHandle";
import { WorkflowCardGrid, isWorkflowVisibleInGrid } from "../components/WorkflowCardGrid";
import type { SettingsTab } from "../components/admin/AdminPanel";
import type { PromptPosition } from "../components/preferences";
import type { Appearance } from "../hooks/useAppearance";
import type { useWorkflowManager } from "../hooks/useWorkflowManager";
import {
  clampPromptSidebarWidth,
  getHistoryPaneClassName,
  getPromptFlowClassName,
  getPromptPaneClassName,
  isPromptSidebarPosition,
} from "../lib/promptPosition";
import type { Asset, CurrentUser, SavedPrompt } from "../types";
import { assetUrl, resolveStorageUrl } from "../utils/assets";
import { cn } from "../utils/cn";
import type { GenerateForm } from "./useGenerateForm";
import type { GenerationHistory } from "./useGenerationHistory";

type Props = {
  apiBaseUrl: ApiBaseUrl;
  form: GenerateForm;
  generations: GenerationHistory;
  workflowManager: ReturnType<typeof useWorkflowManager>;
  appearance: Appearance;
  currentUser: CurrentUser | null;
  enabledProviders: Record<string, boolean>;
  savedPrompts: SavedPrompt[];
  /** Asset URLs resolve differently once the storage folder is known. */
  storageReady: boolean;
  canvases: CanvasMeta[];
  canvasPreviews: Record<string, string>;
  onCanvasSelect: (id: string) => void;
  onCanvasCreate: () => void;
  onWorkflowOpened: () => void;
  onSetUpProviders: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onRequestDelete: (generationId: string) => void;
  onFillSlot: (generationId: string, slotIndex: number, assetType: "image") => void;
};

/**
 * Workflow dashboard, and the form and history of one workflow. Full sets and
 * layered images can only be made here; the canvas places single outputs.
 */
export function GenerateView({
  apiBaseUrl, form, generations, workflowManager, appearance, currentUser, enabledProviders, savedPrompts,
  storageReady, canvases, canvasPreviews, onCanvasSelect: handleCanvasSelect, onCanvasCreate: handleCanvasCreate,
  onWorkflowOpened, onSetUpProviders, onOpenSettings, onRequestDelete, onFillSlot,
}: Props) {
  const {
    workflow, selectedWorkflow, models, selectedModelId, setSelectedModelId, loraEnabled, setLoraEnabled,
    isFluxLoraWorkflow, presets, selectedPresetId, setSelectedPresetId, replicateModelId, replicateModelParams,
    replicateModelMaxImageInputs, replicateModelReadme, replicateModelLoading, dynamicModelError, retryDynamicModel,
    handleDynamicModelSelect, handleReplicateModelClear, pinnedReplicateModels, handlePinReplicateModel,
    handleUnpinReplicateModel, prompt, setPrompt, promptUi, setPromptUi, originalPromptBeforeEnhance,
    setOriginalPromptBeforeEnhance, enhancingPrompt, onGenerate,
  } = form;
  const {
    history, galleryItems, activeGeneration, activeGenerationId, setActiveGenerationId, setDetail, openAsset,
    error, loading, fillingSlots, queuedSlots, refresh,
  } = generations;
  const { workflowsRemote, workflowOrg, workflowPreviewsFromApi, assetTypeRegistry, workflowError, refreshWorkflows } = workflowManager;
  const { promptPosition, promptSidebarWidth, setPromptSidebarWidth, cardSize, cardThumbnailMode } = appearance;

  const visibleHomeWorkflows = useMemo(
    () => workflowsRemote.filter((w) => isWorkflowVisibleInGrid(w, enabledProviders)),
    [workflowsRemote, enabledProviders],
  );

  // Filter history by selected workflow and current user (per-user history only)
  const userAliases = useMemo(() => {
    if (!currentUser) return new Set<string>();
    return new Set(currentUser.aliases ?? [currentUser.id]);
  }, [currentUser]);

  const filteredHistory = useMemo(() => {
    if (!workflow) return [];
    return history.filter((g) => {
      if (g.workflowUsed !== workflow) return false;
      if (g.userId && currentUser?.id && !userAliases.has(g.userId)) return false;
      return true;
    });
  }, [history, workflow, currentUser?.id, userAliases]);

  // Compute workflow preview images - merge API previews with local data
  const workflowPreviews = useMemo(() => {
    const previews: Record<string, string> = {};

    for (const [workflowId, url] of Object.entries(workflowPreviewsFromApi)) {
      if (url.startsWith("http://") || url.startsWith("https://")) {
        previews[workflowId] = url;
      } else {
        previews[workflowId] = resolveStorageUrl(apiBaseUrl, url);
      }
    }

    const allGenerations = [...history, ...galleryItems];
    const visibleTypes = assetTypeRegistry.visibleIds();

    for (const generation of allGenerations) {
      if (previews[generation.workflowUsed]) continue;
      if (generation.status !== "succeeded") continue;
      let bestAsset: Asset | null = null;
      let bestOrder = Infinity;
      for (const asset of generation.assets) {
        if (!asset.url) continue;
        if (!visibleTypes.has(asset.type)) continue;
        if (asset.type !== "image" && asset.type !== "video") continue;
        const order = assetTypeRegistry.sortOrder(asset.type);
        if (order < bestOrder) {
          bestAsset = asset;
          bestOrder = order;
        }
      }
      if (bestAsset) {
        previews[generation.workflowUsed] = assetUrl(apiBaseUrl, bestAsset);
      }
    }
    return previews;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflowPreviewsFromApi, history, galleryItems, apiBaseUrl, storageReady]);

  const promptIsSidebar = selectedWorkflow !== null && isPromptSidebarPosition(promptPosition);
  const promptPaneStyle = promptIsSidebar
    ? ({ "--prompt-sidebar-width": `${promptSidebarWidth}px` } as CSSProperties)
    : undefined;
  const handlePromptSidebarWidthChange = useCallback((nextWidth: number) => {
    setPromptSidebarWidth(clampPromptSidebarWidth(nextWidth));
  }, [setPromptSidebarWidth]);
  const hasDashboardItems = !selectedWorkflow && (visibleHomeWorkflows.length > 0 || canvases.length > 0);
  return (
    <div className={cn(
      "flex min-h-0 flex-1 flex-col",
      getPromptFlowClassName(promptPosition, selectedWorkflow !== null)
    )}>
      <div className={getPromptPaneClassName({
        position: promptPosition,
        hasWorkflow: selectedWorkflow !== null,
        hasDashboardItems,
      })} style={promptPaneStyle}>
        {hasDashboardItems ? (
          /* Workflow card grid when no workflow selected but workflows available */
          <WorkflowCardGrid
            workflows={visibleHomeWorkflows}
            workflowPreviews={workflowPreviews}
            organization={workflowOrg}
            cardSize={cardSize}
            cardThumbnailMode={cardThumbnailMode}
            onSelectWorkflow={(id) => {
              form.selectWorkflow(id);
              onWorkflowOpened();
            }}
            canvases={canvases}
            canvasPreviews={canvasPreviews}
            onCanvasSelect={handleCanvasSelect}
            onCanvasCreate={handleCanvasCreate}
            enabledProviders={enabledProviders}
          />
        ) : !selectedWorkflow ? (
          /* Empty state when no workflows available */
          <div className="flex min-h-[300px] flex-col items-center justify-center">
            <div className="text-center">
              <div className="mb-4 flex justify-center">
                <div className="rounded-xl bg-zinc-100 p-4 dark:bg-zinc-800">
                  <TbWand className="h-12 w-12 text-zinc-600 dark:text-zinc-400" />
                </div>
              </div>
               <h2 className="mb-2 text-xl font-semibold text-zinc-900 dark:text-zinc-100">
                 {workflowError ? "Could not load workflows" : "No workflows available"}
               </h2>
               <p className="mb-4 max-w-md text-sm text-zinc-600 dark:text-zinc-400">
                 {workflowError ?? "Add a ComfyUI workflow or connect a cloud provider."}
               </p>
               <div className="flex justify-center gap-3">
                 <button
                   type="button"
                   onClick={() => workflowError ? void refreshWorkflows() : onSetUpProviders()}
                  className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                >
                   {workflowError ? "Retry" : "Set Up Providers"}
                </button>
                <button
                  type="button"
                  onClick={() => onOpenSettings("api-keys")}
                  className="rounded-lg border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
                >
                  Open Settings
                </button>
              </div>
            </div>
          </div>
        ) : (
          <PromptCenterpiece
            apiBaseUrl={apiBaseUrl}
            models={models}
            selectedModelId={selectedModelId}
            onSelectedModelIdChange={setSelectedModelId}
            prompt={prompt}
            onPromptChange={(next) => {
              setPrompt(next);
              if (!enhancingPrompt) {
                setOriginalPromptBeforeEnhance(null);
              }
            }}
            onGenerate={() => void onGenerate()}
            disabled={loading || replicateModelLoading || Boolean(dynamicModelError)}
            enhancing={enhancingPrompt}
            workflowSelected={selectedWorkflow !== null}
            status={activeGeneration?.status ?? "idle"}
            queuePosition={activeGeneration?.queuePosition ?? null}
            state={promptUi}
            onStateChange={setPromptUi}
            workflowLabel={selectedWorkflow?.label ?? "Select workflow"}
            showAspectRatio={Boolean(selectedWorkflow?.ui?.aspectRatio)}
            showBatchSize={Boolean(selectedWorkflow?.ui?.batchSize)}
            supportsImageInput={Boolean(selectedWorkflow?.supportsImageInput)}
            requiresImageInput={Boolean(selectedWorkflow?.requiresImageInput)}
            supportsVideoInput={Boolean(selectedWorkflow?.supportsVideoInput)}
            supportsAudioInput={Boolean(selectedWorkflow?.supportsAudioInput)}
            maxAudioInputs={selectedWorkflow?.maxAudioInputs}
            maxImageInputs={selectedWorkflow?.dynamicModel ? replicateModelMaxImageInputs ?? selectedWorkflow?.maxImageInputs : selectedWorkflow?.maxImageInputs}
            lastFrameImage={Boolean(selectedWorkflow?.ui?.lastFrameImage)}
            supportsLora={selectedWorkflow?.supportsLora === true}
            loraEnabled={loraEnabled}
            onLoraEnabledChange={setLoraEnabled}
            enableLoraTagging={isFluxLoraWorkflow && loraEnabled}
            savedPrompts={savedPrompts}
            workflowParameters={selectedWorkflow?.dynamicModel ? replicateModelParams ?? undefined : selectedWorkflow?.parameters}
            supportedAspectRatios={selectedWorkflow?.supportedAspectRatios}
            appendAspectRatioToPrompt={selectedWorkflow?.appendAspectRatioToPrompt}
            promptRequired={selectedWorkflow?.promptRequired}
            outputMode={selectedWorkflow?.outputMode}
            showRemoveItemBackgrounds={Boolean(selectedWorkflow?.supportsRemoveItemBackgrounds)}
            supportsPresets={Boolean(selectedWorkflow?.supportsPresets)}
            presets={presets}
            selectedPresetId={selectedPresetId}
            onPresetChange={setSelectedPresetId}
            originalPrompt={originalPromptBeforeEnhance}
            onRevertPrompt={() => {
              if (originalPromptBeforeEnhance) {
                setPrompt(originalPromptBeforeEnhance);
                setOriginalPromptBeforeEnhance(null);
              }
            }}
            dynamicModel={selectedWorkflow?.dynamicModel}
            dynamicModelProvider={
              selectedWorkflow?.engine === "fal" ? "fal"
              : selectedWorkflow?.engine === "openrouter" ? "openrouter"
              : "replicate"
            }
            dynamicModelAssetType={
              selectedWorkflow?.id?.includes("audio") ? "audio"
              : selectedWorkflow?.id?.includes("video") ? "video"
              : "image"
            }
            selectedDynamicModelId={replicateModelId}
            onDynamicModelSelect={handleDynamicModelSelect}
            onDynamicModelClear={handleReplicateModelClear}
            dynamicModelReadme={replicateModelReadme}
            dynamicModelLoading={replicateModelLoading}
            dynamicModelError={dynamicModelError}
            onRetryDynamicModel={() => retryDynamicModel()}
            pinnedDynamicModels={pinnedReplicateModels}
            onPinDynamicModel={handlePinReplicateModel}
            onUnpinDynamicModel={handleUnpinReplicateModel}
            providerAvailable={selectedWorkflow?.providerAvailable}
            engine={selectedWorkflow?.engine}
            onOpenPromptSettings={() => onOpenSettings("prompt-enhancer")}
            onOpenApiKeys={() => onOpenSettings("api-keys")}
            promptPosition={promptPosition}
          />
        )}

        {error && selectedWorkflow ? (
          <div role="alert" className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
            {error}
          </div>
        ) : null}

        {selectedWorkflow && promptIsSidebar ? (
          <PromptSidebarResizeHandle
            position={promptPosition as Extract<PromptPosition, "left" | "right">}
            width={promptSidebarWidth}
            onWidthChange={handlePromptSidebarWidthChange}
          />
        ) : null}
      </div>

      {/* Show history only inside workflow view, not on card dashboard */}
      {selectedWorkflow ? (
        <div className={getHistoryPaneClassName(promptPosition)}>
          <GenerationHistoryList
            apiBaseUrl={apiBaseUrl}
            title="History"
            generations={filteredHistory}
            selectedGenerationId={activeGenerationId}
            workflows={workflowsRemote}
            assetTypeRegistry={assetTypeRegistry}
            loading={loading}
            fillingSlots={fillingSlots}
            queuedSlots={queuedSlots}
            onRefresh={() => void refresh()}
            onOpenGeneration={(g) => {
              setActiveGenerationId(g.id);
              setDetail({ generationId: g.id, assetKey: null });
            }}
            onDelete={onRequestDelete}
            assetUrl={assetUrl}
            onOpenAsset={openAsset}
            onFillSlot={(generationId, slotIndex) => onFillSlot(generationId, slotIndex, "image")}
          />
        </div>
      ) : null}
    </div>
  );
}
