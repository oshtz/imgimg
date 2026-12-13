export type ModelTag = "Album" | "Items" | "Characters" | "Logo" | "General" | (string & {});

export type Model = {
  id: string;
  name: string;
  tags: ModelTag[];
  triggerWords: string[];
  workflowTemplate: "master" | "single_item";
  previewImageUrl: string;
};

export type GenerationStatus = "queued" | "running" | "cancel_requested" | "cancelled" | "interrupted" | "succeeded" | "failed";

export type AssetType = "square" | "portrait" | "poster" | "landscape" | "horizontal" | "panoramic" | "video" | "audio" | "placeholder" | "preview" | "rembg" | (string & {});

export type Asset = {
  id: string;
  generationId: string;
  type: AssetType;
  url: string;
  itemIndex: number | null;
  createdAt: string;
  /** Per-asset prompt used for generation (e.g. LLM-generated prompt for full-set fanout items) */
  prompt?: string | null;
  isActive?: boolean; // True for current version, false for historical versions
};

/** Workflow-specific parameters stored with generation for regeneration support */
export type WorkflowParams = Record<string, number | boolean | string | string[]>;

export type Generation = {
  id: string;
  jobId: string | null;
  userId?: string; // Present in admin responses
  modelId: string;
  prompt: string;
  seed: number;
  workflowUsed: string;
  status: GenerationStatus;
  createdAt: string;
  updatedAt: string;
  error: string | null;
  assets: Asset[];
  queuePosition?: number | null;
  batchSize?: number | null;
  width?: number | null;
  height?: number | null;
  /** URL of input image used for this generation (relative to API base URL) */
  imageInputUrl?: string | null;
  /** Workflow-specific parameters (e.g., aspect_ratio, outpaint values) */
  workflowParams?: WorkflowParams | null;

  // ─── Library metadata ────────────────────────────────────────────
  favorite?: boolean;
  tags?: string[];
  collectionIds?: string[];
  /** Spend for this generation in USD, when known. */
  costUsd?: number | null;
  /** "provider" = reported by the provider, "estimate" = from the price book. */
  costSource?: "provider" | "estimate" | (string & {}) | null;
  /** Wall-clock time the job took, in milliseconds. */
  durationMs?: number | null;
  /** Generation this one was derived from (edit, variation, tool run). */
  parentGenerationId?: string | null;
  /** Named tool that produced this generation (e.g. "relight"). */
  toolId?: string | null;
};

/** Public summary only. Reference images and provider mappings stay in SQLite. */
export type Pipeline = {
  id: string;
  name: string;
  steps: {
    prompt: string;
    workflowId: string;
    modelKey: string;
    seed: number;
    referenceCount: number;
    aspectRatio?: string | null;
    width?: number | null;
    height?: number | null;
  }[];
};

export type LibraryTagCount = { tag: string; count: number };

export type LibraryCollection = {
  id: string;
  name: string;
  createdAt: string;
  itemCount: number;
};

export type ModelPrice = { modelKey: string; usdPerRun: number; updatedAt: string };

export type SpendSummary = {
  todayUsd: number;
  last7DaysUsd: number;
  last30DaysUsd: number;
  allTimeUsd: number;
  estimatedUsd: number;
  unpricedRuns: number;
  byModel: { modelKey: string; usd: number; runs: number }[];
};

export type SavedPrompt = {
  id: string;
  name: string;
  text: string;
  createdAt: string;
  updatedAt: string;
};

export type CurrentUser = {
  id: string;
  email: string;
  role: "user" | "admin";
  /** All user IDs that identify this user (current DB id + legacy hash alias) */
  aliases?: string[];
};
