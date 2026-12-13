import type { ThreadStore } from "../../iterate/useIterateThreads";
import type { RegisterGeneration } from "../gen/useCanvasGenerate";
import type { Asset, Generation, Model, SavedPrompt } from "../../types";
import type { ApiBaseUrl, DiscoveredModel, ProviderStatus, UserPreset, WorkflowSummary } from "../../api";

/** Asset types that should NOT be placed on the canvas (previews and system types) */
export const NON_PLACEABLE_TYPES = new Set(["preview", "placeholder", "rembg"]);

export type CanvasWorkspaceProps = {
  apiBaseUrl: ApiBaseUrl;
  canvasWorkflowId: string;
  /** Local canvas ID for multi-canvas mode. */
  canvasId?: string;
  /** Name of the open board, shown on the board menu and used for export file names. */
  boardName?: string;
  starterPrompt?: string;
  onStarterPromptUsed?: () => void;
  selectedModelId: string;
  models: Model[];
  history: Generation[];
  workflows: WorkflowSummary[];
  assetUrl: (asset: Asset) => string;
  onRegisterGeneration: RegisterGeneration;
  currentUser: { id: string; email: string } | null;
  providerStatus: ProviderStatus | null;
  pinnedReplicateModels: DiscoveredModel[];
  onPinReplicateModel: (model: DiscoveredModel) => void;
  onUnpinReplicateModel: (modelId: string) => void;
  /** Saved prompts, managed from the library's Prompts tab. */
  savedPrompts?: SavedPrompt[];
  presets?: UserPreset[];
  threadStore?: ThreadStore;
  onSavedPromptsChange?: (next: SavedPrompt[]) => void;
  featureWorkflows?: {
    inpaintWorkflowId: string | null;
    outpaintWorkflowId: string | null;
    rembgWorkflowId: string | null;
  };
};
