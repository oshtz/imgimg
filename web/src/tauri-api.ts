/**
 * Tauri API adapter -- all backend operations go through Tauri invoke().
 *
 * Instead of HTTP fetch() calls to the Express backend, this module uses
 * Tauri's invoke() to call Rust #[tauri::command] functions directly.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  Asset,
  CurrentUser,
  Generation,
  LibraryCollection,
  LibraryTagCount,
  ModelPrice,
  Pipeline,
  SpendSummary,
} from "./types";
import type {
  AdminAssetType,
  CanvasStateResponse,
  DiscoveredModel,
  ProviderStatus,
  UserPreset,
  WorkflowFolder,
  WorkflowOrganization,
  WorkflowSummary,
} from "./api";

// ──────────── Detection ────────────

/** Returns true when running inside Tauri. */
export function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

// ──────────── Health ────────────

export async function getHealth() {
  await invoke("health_check");
  return { ok: true };
}

export async function getProviderStatus() {
  return invoke<ProviderStatus>("get_provider_status");
}

// ──────────── User ────────────

export function getCurrentUser(): CurrentUser {
  return { id: "local-user", email: "user@imgimg.local", role: "admin" };
}

// ──────────── Workflows ────────────

export async function listWorkflows() {
  return invoke<WorkflowSummary[]>("list_workflows");
}

export async function getWorkflow(workflowId: string) {
  return invoke<WorkflowSummary | null>("get_workflow", { workflowId });
}

export type WorkflowTemplateUi = {
  aspectRatio?: unknown;
  batchSize?: unknown;
  canvasMode?: unknown;
};

export type WorkflowTemplateMeta = Record<string, unknown> & {
  label?: string;
  outputMode?: "single_image" | "full_set" | "layered_image" | "single_audio";
  ui?: WorkflowTemplateUi;
};

export type WorkflowTemplateRecord = {
  id?: string;
  label?: string;
  outputMode?: "single_image" | "full_set" | "layered_image" | "single_audio";
  meta?: WorkflowTemplateMeta;
  template?: Record<string, unknown>;
  prompt?: Record<string, unknown>;
};

export type JsonObject = Record<string, unknown>;

export type PresetRecord = Partial<UserPreset> & JsonObject;
export type AssetTypeRecord = Partial<AdminAssetType> & JsonObject;

export async function getWorkflowTemplate(workflowId: string) {
  return invoke<WorkflowTemplateRecord | null>("get_workflow_template", {
    workflowId,
  });
}

export async function upsertWorkflow(workflow: {
  id: string;
  label: string;
  engine?: string;
  outputMode?: string;
  meta: Record<string, unknown>;
  template: Record<string, unknown>;
}) {
  return invoke("upsert_workflow", { workflow });
}

export async function deleteWorkflow(workflowId: string) {
  return invoke<boolean>("delete_workflow", { workflowId });
}

// ──────────── Workflow Organization ────────────

export async function getPinnedWorkflows() {
  return invoke<string[]>("get_pinned_workflows");
}

export async function pinWorkflow(workflowId: string) {
  return invoke("pin_workflow", { workflowId });
}

export async function unpinWorkflow(workflowId: string) {
  return invoke("unpin_workflow", { workflowId });
}

export async function getWorkflowOrganization() {
  return invoke<WorkflowOrganization>("get_workflow_organization");
}

export async function reorderWorkflowItems(
  items: import("./api").WorkflowOrderItem[],
) {
  return invoke("reorder_workflow_items", { items });
}

export async function createWorkflowFolder(name: string) {
  return invoke<WorkflowFolder>("create_workflow_folder", { name });
}

export async function renameWorkflowFolder(folderId: string, name: string) {
  return invoke("rename_workflow_folder", { folderId, name });
}

export async function deleteWorkflowFolder(folderId: string) {
  return invoke("delete_workflow_folder", { folderId });
}

export async function reorderWorkflowFolders(folders: [string, number][]) {
  return invoke("reorder_workflow_folders", { folders });
}

// ──────────── Generations ────────────

export async function createGeneration(input: {
  prompt: string;
  modelId?: string;
  workflowId: string;
  seed?: number;
  batchSize?: number;
  width?: number;
  height?: number;
  aspectRatio?: string;
  image?: string;
  images?: string[];
  workflowParams?: Record<string, unknown>;
  replicateModel?: string;
  falModel?: string;
  openrouterModel?: string;
  fileInputKeys?: string[];
  promptField?: string;
  presetId?: string;
  parentGenerationId?: string;
  toolId?: string;
}) {
  return invoke<Generation>("create_generation", { input });
}

export async function getGeneration(id: string) {
  return invoke<Generation | null>("get_generation", { id });
}

export async function listGenerations() {
  return invoke<Generation[]>("list_generations");
}

export async function deleteGeneration(id: string) {
  return invoke("delete_generation", { id });
}

export async function cancelGeneration(id: string) {
  return invoke<Generation>("cancel_generation", { id });
}

export async function replayGeneration(id: string, prompt: string, seed: number) {
  return invoke<Generation>("replay_generation", { id, prompt, seed });
}

export function listPipelines() {
  return invoke<Pipeline[]>("list_pipelines");
}

export function savePipeline(name: string, steps: { generationId: string; prompt: string }[]) {
  return invoke<Pipeline>("save_pipeline", { name, steps });
}

export function deletePipeline(id: string) {
  return invoke<void>("delete_pipeline", { id });
}

export function runPipelineStep(id: string, index: number, prompt: string, image?: string, parentGenerationId?: string) {
  return invoke<Generation>("run_pipeline_step", { id, index, prompt, image, parentGenerationId });
}

export async function retryGeneration(id: string) {
  return invoke<Generation>("retry_generation", { id });
}

export type QueuedGenerationOperation = {
  generationId: string;
  jobId: string;
  queuePosition: number;
};

export async function getAssetVersions(
  generationId: string,
  assetType: string,
  itemIndex: number | null
) {
  return invoke<Asset[]>("get_asset_versions", {
    generationId,
    assetType,
    itemIndex,
  });
}

export async function setActiveAssetVersion(
  generationId: string,
  assetId: string
) {
  return invoke("set_active_asset_version", { generationId, assetId });
}

export async function regenerateItem(
  generationId: string,
  itemIndex?: number,
  assetType?: string,
  seed?: number
) {
  return invoke<QueuedGenerationOperation>("regenerate_item", {
    generationId,
    itemIndex: itemIndex ?? null,
    assetType: assetType ?? null,
    seed: seed ?? null,
  });
}

export async function createInpaint(
  generationId: string,
  assetType: string,
  itemIndex: number | null | undefined,
  prompt: string,
  seed: number | undefined,
  imageDataUrl: string,
  maskDataUrl: string
) {
  return invoke<QueuedGenerationOperation>("create_inpaint", {
    generationId,
    assetType,
    itemIndex: itemIndex ?? null,
    prompt,
    seed: seed ?? null,
    imageDataUrl,
    maskDataUrl,
  });
}

export async function exportGenerationAssetsZip(generationId: string, destination: string) {
  return invoke("export_generation_assets_zip", { generationId, destination });
}

export async function removeBackground(
  generationId: string,
  itemIndex: number,
  workflow: Record<string, unknown>
) {
  return invoke<QueuedGenerationOperation>("remove_background", {
    generationId,
    itemIndex,
    workflow,
  });
}

// ──────────── Gallery ────────────

export async function listGallery(params: {
  workflowId?: string;
  modelId?: string;
  query?: string;
  limit?: number;
  cursor?: string;
  favoritesOnly?: boolean;
  tag?: string;
  collectionId?: string;
}) {
  return invoke<{
    items: Generation[];
    nextCursor: string | null;
  }>("list_gallery", { params });
}

// ──────────── Library ────────────

export async function setGenerationFavorite(id: string, favorite: boolean) {
  return invoke<void>("set_generation_favorite", { id, favorite });
}

/** Replace a generation's tags. Resolves to the normalised set that was stored. */
export async function setGenerationTags(id: string, tags: string[]) {
  return invoke<string[]>("set_generation_tags", { id, tags });
}

export async function listLibraryTags() {
  return invoke<LibraryTagCount[]>("list_library_tags");
}

export async function listCollections() {
  return invoke<LibraryCollection[]>("list_collections");
}

export async function createCollection(name: string) {
  return invoke<LibraryCollection>("create_collection", { name });
}

export async function renameCollection(id: string, name: string) {
  return invoke<void>("rename_collection", { id, name });
}

export async function deleteCollection(id: string) {
  return invoke<void>("delete_collection", { id });
}

export async function setCollectionMembership(collectionId: string, generationIds: string[], member: boolean) {
  return invoke<void>("set_collection_membership", { collectionId, generationIds, member });
}

export async function listModelPrices() {
  return invoke<ModelPrice[]>("list_model_prices");
}

/** Set the price paid per run of a model, or clear it with `null`. */
export async function setModelPrice(modelKey: string, usdPerRun: number | null) {
  return invoke<void>("set_model_price", { modelKey, usdPerRun });
}

export async function getSpendSummary() {
  return invoke<SpendSummary>("get_spend_summary");
}

export async function listGenerationChildren(id: string) {
  return invoke<Generation[]>("list_generation_children", { id });
}

/** Store a dropped/pasted media file in the library. */
export async function importMedia(dataUrl: string, fileName?: string) {
  return invoke<Generation>("import_media", { dataUrl, fileName });
}

export async function listGalleryUsers() {
  return invoke<string[]>("list_gallery_users");
}

// ──────────── Canvas ────────────

export type TauriCanvasMeta = {
  id: string;
  name: string;
  createdAt: string;
};

export async function listCanvases() {
  return invoke<TauriCanvasMeta[]>("list_canvases");
}

export async function createCanvas(id: string, name: string) {
  return invoke<TauriCanvasMeta>("create_canvas", { id, name });
}

export async function renameCanvas(id: string, name: string) {
  return invoke("rename_canvas", { id, name });
}

export async function deleteCanvas(id: string) {
  return invoke("delete_canvas", { id });
}

export async function getCanvasState(gameId?: string) {
  return invoke<CanvasStateResponse | null>("get_canvas_state", { gameId });
}

export async function saveCanvasState(params: {
  gameId?: string;
  nodes: unknown[];
  chatMessages: unknown[];
  chatWorkflowId?: string;
  nextZIndex: number;
  pinnedModelIds?: string[];
  pinnedWorkflowIds?: string[];
  selectedProviderModelId?: string | null;
  activeEngine?: string | null;
  connectors?: unknown[];
}) {
  return invoke("save_canvas_state", params);
}

export async function canvasChat(params: {
  requestId: string;
  messages: unknown[];
  canvasContext?: unknown[];
  canvasWorkflowId?: string;
  pinnedModelIds?: string[];
  pinnedWorkflowIds?: string[];
  providerModelId?: string;
  model?: string;
  systemPrompt?: string;
  temperature?: number;
}) {
  return invoke<string>("canvas_chat", params);
}

export async function cancelCanvasChat(requestId: string) {
  return invoke("cancel_canvas_chat", { requestId });
}

// ──────────── Chat Threads ────────────

export async function listChatThreads(canvasId: string) {
  return invoke<{ id: string; canvasId: string; title: string; createdAt: string; updatedAt: string }[]>("list_chat_threads", { canvasId });
}

export async function getChatThread(id: string) {
  return invoke<{ id: string; canvasId: string; title: string; messages: unknown[]; createdAt: string; updatedAt: string } | null>("get_chat_thread", { id });
}

export async function saveChatThread(params: { id: string; canvasId: string; title: string; messages: unknown[] }) {
  return invoke("save_chat_thread", params);
}

export async function deleteChatThread(id: string) {
  return invoke("delete_chat_thread", { id });
}

// ──────────── Admin Settings ────────────

/** Raw admin settings record returned by the Tauri backend — includes actual
 * API key values (the HTTP-API equivalent `AdminSettingsSummary` strips them). */
export type TauriAdminSettings = {
  openrouterApiKeyPresent?: boolean;
  openrouterApiKeyHint?: string | null;
  replicateApiKeyPresent?: boolean;
  replicateApiKeyHint?: string | null;
  falApiKeyPresent?: boolean;
  falApiKeyHint?: string | null;
  kieApiKeyPresent?: boolean;
  kieApiKeyHint?: string | null;
  adminEmails?: string[] | null;
  allowedEmailDomains?: string[] | null;
  comfyBaseUrls?: string[] | null;
  canvasAgentModel?: string | null;
  canvasAgentSystemPrompt?: string | null;
  canvasAgentTemperature?: number | null;
  promptEnhancerModel?: string | null;
  promptEnhancerSystemPrompt?: string | null;
  inpaintWorkflowId?: string | null;
  outpaintWorkflowId?: string | null;
  rembgWorkflowId?: string | null;
};

export async function getAdminSettings() {
  return invoke<TauriAdminSettings>("get_admin_settings");
}

export async function getFeatureWorkflowConfig() {
  return invoke<{
    inpaintWorkflowId: string | null;
    outpaintWorkflowId: string | null;
    rembgWorkflowId: string | null;
  }>("get_feature_workflow_config");
}

export async function getDefaultSystemPrompts() {
  return invoke<Record<string, string>>("get_default_system_prompts");
}

export type TauriAdminSettingsPatch = Omit<
  TauriAdminSettings,
  | "openrouterApiKeyPresent"
  | "openrouterApiKeyHint"
  | "replicateApiKeyPresent"
  | "replicateApiKeyHint"
  | "falApiKeyPresent"
  | "falApiKeyHint"
  | "kieApiKeyPresent"
  | "kieApiKeyHint"
> & {
  openrouterApiKey?: string | null;
  replicateApiKey?: string | null;
  falApiKey?: string | null;
  kieApiKey?: string | null;
};

export async function updateAdminSettings(settings: TauriAdminSettingsPatch) {
  return invoke<TauriAdminSettings>("update_admin_settings", { settings });
}

export async function verifyProviderCredential(provider: string, candidate: string) {
  return invoke<{
    state: "verified" | "configured_unverified" | "invalid" | "unreachable";
    message: string | null;
  }>("verify_provider_credential", { provider, candidate });
}

// ──────────── Models / LoRA ────────────

export async function listAvailableLoras(): Promise<string[]> {
  return invoke<string[]>("list_available_loras", {});
}

export async function getLoraSettings(gameId?: string) {
  return invoke<{
    enabled: string[];
    displayNames: Record<string, string>;
    previewUrls: Record<string, string>;
    promptPrefixes: Record<string, string>;
    workflowOverrides: Record<string, string>;
    keywordReplacements: Record<string, Record<string, string>>;
  }>("get_lora_settings", { gameId });
}

export async function updateLoraSettings(params: {
  gameId?: string;
  enabled?: string[];
  displayNames?: Record<string, string>;
  previewUrls?: Record<string, string>;
  promptPrefixes?: Record<string, string>;
  workflowOverrides?: Record<string, string>;
  keywordReplacements?: Record<string, Record<string, string>>;
}) {
  return invoke("update_lora_settings", params);
}

export async function searchProviderModels(
  provider: string,
  query?: string,
  limit?: number,
  cursor?: string,
  assetType?: string
) {
  return invoke<{
    models: DiscoveredModel[];
    nextCursor: string | null;
  }>("search_provider_models", { provider, query, limit, cursor, assetType });
}

export async function getProviderModelDetail(provider: string, modelId: string) {
  return invoke<JsonObject>("get_provider_model_detail", { provider, modelId });
}

export async function getReplicateModelParameters(owner: string, name: string) {
  return invoke<JsonObject>("get_replicate_model_parameters", { owner, name });
}

export async function getFalModelParameters(endpointId: string) {
  return invoke<JsonObject>("get_fal_model_parameters", { endpointId });
}

// ──────────── Presets ────────────

export async function getPresets() {
  return invoke<UserPreset[]>("get_presets");
}

export async function getAllPresets() {
  return invoke<Record<string, UserPreset[]>>("get_all_presets");
}

export async function setPresets(presets: PresetRecord[], gameId?: string) {
  return invoke("set_presets", { gameId, presets });
}

export async function upsertPreset(preset: PresetRecord, gameId?: string) {
  return invoke("upsert_preset", { gameId, preset });
}

export async function deletePreset(presetId: string, gameId?: string) {
  return invoke<boolean>("delete_preset", { gameId, presetId });
}

// ──────────── Asset Types ────────────

export async function listAssetTypes() {
  return invoke<AdminAssetType[]>("list_asset_types");
}

export async function getAssetType(id: string) {
  return invoke<AdminAssetType | null>("get_asset_type", { id });
}

export async function createAssetType(record: AssetTypeRecord) {
  return invoke<AdminAssetType>("create_asset_type", { record });
}

export async function updateAssetType(id: string, record: AssetTypeRecord) {
  return invoke<AdminAssetType>("update_asset_type", { id, record });
}

export async function deleteAssetType(id: string) {
  return invoke<boolean>("delete_asset_type", { id });
}

// ──────────── Enhancer Presets ────────────

export type EnhancerPreset = {
  id: string;
  name: string;
  systemPrompt: string;
  isDefault: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export async function listEnhancerPresets() {
  return invoke<EnhancerPreset[]>("list_enhancer_presets");
}

export async function getEnhancerPreset(id: string) {
  return invoke<EnhancerPreset | null>("get_enhancer_preset", { id });
}

export async function upsertEnhancerPreset(preset: {
  id?: string;
  name: string;
  systemPrompt: string;
  sortOrder?: number;
}) {
  return invoke<EnhancerPreset>("upsert_enhancer_preset", { preset });
}

export async function deleteEnhancerPreset(id: string) {
  return invoke<void>("delete_enhancer_preset", { id });
}

export async function setActiveEnhancerPreset(id: string) {
  return invoke<void>("set_active_enhancer_preset", { id });
}

// ──────────── Saved Prompts ────────────

export type SavedPromptRecord = {
  id: string;
  name: string;
  text: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export async function listSavedPrompts() {
  return invoke<SavedPromptRecord[]>("list_saved_prompts");
}

export async function upsertSavedPrompt(prompt: {
  id?: string;
  name: string;
  text: string;
  sortOrder?: number;
}) {
  return invoke<SavedPromptRecord>("upsert_saved_prompt", { prompt });
}

export async function deleteSavedPrompt(id: string) {
  return invoke<void>("delete_saved_prompt", { id });
}

// ──────────── Prompts ────────────

export async function enhancePrompt(prompt: string, model?: string) {
  return invoke<string>("enhance_prompt", { prompt, model });
}

/**
 * Stream-enhanced prompt via Tauri events.
 * Registers a listener for prompt-enhance-chunk events, calls enhance_prompt
 * with a requestId, and returns the final result.
 */
export async function streamEnhancedPrompt(
  prompt: string,
  onChunk: (fullText: string) => void
): Promise<string> {
  const requestId = crypto.randomUUID();
  let fullText = "";

  // Set up listener before invoking
  const unlisten = await listen<{
    requestId: string;
    chunk?: string;
    done?: boolean;
    result?: string;
  }>("prompt-enhance-chunk", (event) => {
    if (event.payload.requestId !== requestId) return;
    if (event.payload.chunk) {
      fullText += event.payload.chunk;
      onChunk(fullText);
    }
    if (event.payload.done && event.payload.result) {
      fullText = event.payload.result;
    }
  });

  try {
    const result = await invoke<string>("enhance_prompt", {
      prompt,
      requestId,
    });
    return result;
  } finally {
    unlisten();
  }
}

export async function exploreVariants(prompt: string, count?: number, creativity?: number) {
  return invoke<string[]>("explore_variants", { prompt, count, creativity });
}

// ──────────── Storage ────────────

export async function getStorageBasePath() {
  return invoke<string>("get_storage_base_path");
}

export type RestoreOutcome = { restored: boolean; detail: string };

export async function createLibraryBackup(destination: string) {
  return invoke<{ files: number; bytes: number }>("create_library_backup", { destination });
}

/** Checks the backup, then restarts the app to swap it in. */
export async function restoreLibraryBackup(source: string) {
  return invoke<void>("restore_library_backup", { source });
}

/** How a restore went, once, on the first start after it. */
export async function takeRestoreNotice() {
  return invoke<RestoreOutcome | null>("take_restore_notice");
}

export async function openStorageFolder() {
  return invoke<void>("open_storage_folder");
}

export async function openExternalUrl(url: string) {
  return invoke<void>("open_external_url", { url });
}

export async function getWorkspaceState<T>(key: "iterate_threads" | "audio_metadata") {
  return invoke<T | null>("get_workspace_state", { key });
}

export async function saveWorkspaceState<T>(key: "iterate_threads" | "audio_metadata", value: T) {
  return invoke<void>("save_workspace_state", { key, value });
}

// ──────────── Application metadata ────────────

export type AppInfo = {
  name: string;
  version: string;
  platform: string;
};

export async function getAppInfo() {
  return invoke<AppInfo>("get_app_info");
}

// ──────────── Compare ────────────

export async function getCompareGroups() {
  return invoke<{ groups: import("./api").CompareGroup[] }>("get_compare_groups");
}

// ──────────── Local MCP server ────────────

export type McpStatus = {
  enabled: boolean;
  running: boolean;
  port: number;
  url: string;
  token: string;
  settingsPath: string;
  error: string | null;
};

export async function getMcpStatus() {
  return invoke<McpStatus>("get_mcp_status");
}

export async function setMcpEnabled(enabled: boolean, port?: number) {
  return invoke<McpStatus>("set_mcp_enabled", { enabled, port: port ?? null });
}

export async function regenerateMcpToken() {
  return invoke<McpStatus>("regenerate_mcp_token");
}
