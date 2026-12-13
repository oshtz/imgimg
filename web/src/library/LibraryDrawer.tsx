import { useCallback, useEffect, useRef, useState } from "react";
import { canSaveStep, PipelinesTab, SaveBranch, type PipelineControls } from "./Pipelines";
import { ThreadHistory, type ThreadControls } from "./ThreadHistory";
import { ComparisonHistory } from "./ComparisonHistory";
import { ReplayRecipe } from "./ReplayRecipe";
import { ChipSelect } from "../components/ui/ChipSelect";
import {
  TbArrowLeft,
  TbCopy,
  TbCube,
  TbInfoCircle,
  TbLoader2,
  TbMusic,
  TbPlayerPlayFilled,
  TbPlus,
  TbSearch,
  TbStar,
  TbStarFilled,
  TbX,
} from "react-icons/tb";
import type { ApiBaseUrl, WorkflowSummary } from "../api";
import { encodeLibraryDrag, LIBRARY_DRAG_MIME, setDraggedLibraryItem, type LibraryItem } from "../canvas/importMedia";
import { findTool } from "../canvas/tools/catalog";
import { NON_PLACEABLE_TYPES } from "../canvas/workspace/types";
import { getGallery } from "../client";
import * as api from "../tauri-api";
import type { Asset, Generation, LibraryCollection, LibraryTagCount, SpendSummary } from "../types";
import { cn } from "../utils/cn";
import { extractError } from "../utils/extractError";
import { mediaKindForAsset, thumbnailUrl } from "../utils/media";
import {
  addTags,
  buildRecipe,
  EMPTY_FILTER,
  filterParams,
  formatMoney,
  isFilterActive,
  isImported,
  modelKeyOf,
  parsePriceInput,
  type LibraryFilter,
} from "./recipe";
import { isMeshAsset } from "../canvas/mesh/meshFormats";
import { MeshPreview } from "./MeshPreview";
import { SavedPromptsTab } from "./SavedPromptsTab";
import type { SavedPrompt } from "../types";

type RecipeActions = {
  onEdit?: (item: LibraryItem) => void;
  onReplay?: (original: Generation, workflow: WorkflowSummary, prompt: string, seed: number) => Promise<void>;
};

type Props = RecipeActions & {
  pipelines?: PipelineControls;
  threadControls?: ThreadControls;
  onPlaceComparison?: (items: LibraryItem[], title: string) => Promise<void>;
  openHistory?: { id: string; assetId?: string };
  showLineage?: boolean;
  onToggleLineage?: () => void;
  runnable?: WorkflowSummary[];
  apiBaseUrl: ApiBaseUrl;
  assetUrl: (asset: Asset) => string;
  workflows: WorkflowSummary[];
  /** Put an item on the canvas (at the centre of the view). */
  onPlace: (item: LibraryItem) => void;
  /** Load a prompt into the prompt bar. */
  onReusePrompt: (prompt: string) => void;
  onClose: () => void;
  /** Bumped whenever something new may have been generated, to refresh the list. */
  refreshKey?: number;
  /** Saved prompts, shown on their own tab when given. */
  savedPrompts?: SavedPrompt[];
  onSavedPromptsChange?: (next: SavedPrompt[]) => void;
};

type Tab = "media" | "prompts" | "workflows" | "threads" | "comparisons";

const PAGE = 40;
const chip =
  "h-6 rounded-md border px-2 text-[11px] transition-colors border-zinc-200 text-zinc-600 hover:border-zinc-300 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-zinc-600";
const chipActive = "border-zinc-300 bg-zinc-100 text-zinc-900 hover:border-zinc-300 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100";
const inputClass =
  "h-7 w-full rounded-md border border-zinc-200 bg-white px-2 text-xs text-zinc-800 outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100";

function placeableAssets(generation: Generation): Asset[] {
  return generation.assets.filter((asset) => asset.isActive !== false && !NON_PLACEABLE_TYPES.has(asset.type));
}

/** Thumbnail for one asset: stored thumbnail first, original on failure. */
function AssetThumb({ asset, url, label }: { asset: Asset; url: string; label: string }) {
  const kind = mediaKindForAsset(asset);
  const mesh = isMeshAsset(asset);
  const thumb = kind === "image" && !mesh ? thumbnailUrl(url) : null;
  const [useFull, setUseFull] = useState(false);
  if (mesh) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-zinc-100 p-2 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
        <TbCube size={20} />
        <span className="line-clamp-2 text-center text-[10px] leading-tight">{label}</span>
      </div>
    );
  }
  if (kind === "audio") {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-zinc-100 p-2 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
        <TbMusic size={20} />
        <span className="line-clamp-2 text-center text-[10px] leading-tight">{label}</span>
      </div>
    );
  }
  if (kind === "video") {
    return (
      <div className="relative h-full w-full bg-black">
        <video src={`${url}#t=0.1`} preload="metadata" muted playsInline className="h-full w-full object-cover" />
        <span className="absolute bottom-1 left-1 rounded bg-black/60 p-0.5 text-white">
          <TbPlayerPlayFilled size={10} />
        </span>
      </div>
    );
  }
  return (
    <img
      src={thumb && !useFull ? thumb : url}
      onError={() => {
        if (thumb && !useFull) setUseFull(true);
      }}
      alt={label}
      loading="lazy"
      draggable={false}
      className="h-full w-full object-cover"
    />
  );
}

/**
 * The library: everything generated or imported, searchable and filterable,
 * draggable onto the canvas, with the full recipe behind each item.
 */
export function LibraryDrawer({ threadControls, onPlaceComparison, pipelines, showLineage, onToggleLineage, openHistory, runnable, onReplay, onEdit, apiBaseUrl, assetUrl, workflows, onPlace, onReusePrompt, onClose, refreshKey = 0, savedPrompts, onSavedPromptsChange }: Props) {
  const [tab, setTab] = useState<Tab>("media");
  const [savedId, setSavedId] = useState<string>();
  const hasPrompts = Boolean(savedPrompts && onSavedPromptsChange);
  const tabs: Tab[] = ["media"];
  if (hasPrompts) tabs.push("prompts");
  if (pipelines) tabs.push("workflows");
  if (threadControls) tabs.push("threads");
  if (onPlaceComparison) tabs.push("comparisons");
  const tabNames = {
    media: "Media", workflows: "Workflows", threads: "Threads", comparisons: "Comparisons",
    prompts: savedPrompts?.length ? `Prompts (${savedPrompts.length})` : "Prompts",
  };
  const [filter, setFilter] = useState<LibraryFilter>(EMPTY_FILTER);
  const [queryText, setQueryText] = useState("");
  const [items, setItems] = useState<Generation[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tags, setTags] = useState<LibraryTagCount[]>([]);
  const [collections, setCollections] = useState<LibraryCollection[]>([]);
  const [spend, setSpend] = useState<SpendSummary | null>(null);
  const [detail, setDetail] = useState<Generation | null>(null);
  const requestRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);

  // Debounce typing into the search box.
  useEffect(() => {
    const timer = setTimeout(() => setFilter((prev) => (prev.query === queryText ? prev : { ...prev, query: queryText })), 250);
    return () => clearTimeout(timer);
  }, [queryText]);

  const loadPage = useCallback(
    async (cursor: string | null) => {
      const request = ++requestRef.current;
      setLoading(true);
      setError(null);
      try {
        const data = await getGallery(apiBaseUrl, { limit: PAGE, cursor, ...filterParams(filter) });
        if (request !== requestRef.current) return; // a newer request superseded this one
        const page = data.items.filter((generation) => generation.status === "succeeded" && placeableAssets(generation).length > 0);
        setItems((prev) => (cursor ? [...prev, ...page] : page));
        setNextCursor(data.nextCursor);
      } catch (err) {
        if (request === requestRef.current) setError(extractError(err, "Could not load the library."));
      } finally {
        if (request === requestRef.current) setLoading(false);
      }
    },
    [apiBaseUrl, filter],
  );

  const refreshMeta = useCallback(() => {
    void api.listLibraryTags().then(setTags).catch(() => {});
    void api.listCollections().then(setCollections).catch(() => {});
    void api.getSpendSummary().then(setSpend).catch(() => {});
  }, []);

  useEffect(() => {
    void loadPage(null);
  }, [loadPage, refreshKey]);
  useEffect(() => {
    refreshMeta();
  }, [refreshMeta, refreshKey]);

  const patchItem = useCallback((id: string, patch: Partial<Generation>) => {
    setDetail((current) => current?.id === id ? { ...current, ...patch } : current);
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const toggleFavorite = useCallback(
    async (generation: Generation) => {
      const next = !generation.favorite;
      patchItem(generation.id, { favorite: next });
      try {
        await api.setGenerationFavorite(generation.id, next);
      } catch (err) {
        patchItem(generation.id, { favorite: !next });
        setError(extractError(err, "Could not update the favourite."));
      }
    },
    [patchItem],
  );

  // The board may point to a generation outside the current library page.
  useEffect(() => {
    if (!openHistory) return;
    let active = true;
    setTab("media");
    setDetail(null);
    void api.getGeneration(openHistory.id).then((entry) => {
      if (!active) return;
      if (!entry) {
        setError("This generation is no longer in the library.");
        return;
      }
      const selected = entry.assets.find((asset) => asset.id === openHistory.assetId);
      setDetail(selected ? { ...entry, assets: [selected, ...entry.assets.filter((asset) => asset !== selected)] } : entry);
    }).catch((err) => {
      if (active) setError(extractError(err, "Could not open generation history."));
    });
    return () => { active = false; };
  }, [openHistory]);
  const workflowLabel = useCallback((id: string) => workflows.find((workflow) => workflow.id === id)?.label, [workflows]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el || loading || !nextCursor) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 200) void loadPage(nextCursor);
  };

  return (
    <aside
      aria-label="Library"
      className="pointer-events-auto flex select-text h-full w-[340px] shrink-0 flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-zinc-200 px-3 dark:border-zinc-700">
        {detail ? (
          <button
            type="button"
            onClick={() => setDetail(null)}
            className="flex items-center gap-1 rounded px-1 py-0.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <TbArrowLeft size={14} /> Library
          </button>
        ) : (
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Library</h3>
        )}
        {detail && onToggleLineage && (
          <button type="button" aria-pressed={showLineage} onClick={onToggleLineage}
            className={cn(chip, "ml-auto", showLineage && chipActive)}>
            {showLineage ? "Hide connections" : "Show connections"}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close library"
          className={cn(!(detail && onToggleLineage) && "ml-auto", "rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-300")}
        >
          <TbX size={16} />
        </button>
      </header>

      {tabs.length > 1 && !detail && (
        <div role="tablist" aria-label="Library sections" className="flex flex-wrap gap-1 border-b border-zinc-200/70 px-3 py-1.5 dark:border-zinc-700/70">
          {tabs.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                tab === id
                  ? "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
                  : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100",
              )}
            >
              {tabNames[id]}
            </button>
          ))}
        </div>
      )}

      {threadControls && !detail && tab === "threads" ? (
        <ThreadHistory {...threadControls} assetUrl={assetUrl} onOpen={setDetail} />
      ) : onPlaceComparison && !detail && tab === "comparisons" ? (
        <ComparisonHistory apiBaseUrl={apiBaseUrl} assetUrl={assetUrl} refreshKey={refreshKey}
          onOpen={setDetail} onReusePrompt={onReusePrompt} onPlace={onPlaceComparison} />
      ) : pipelines && !detail && tab === "workflows" ? (
        <PipelinesTab {...pipelines} initialId={savedId} />
      ) : hasPrompts && !detail && tab === "prompts" ? (
        <SavedPromptsTab prompts={savedPrompts!} onChange={onSavedPromptsChange!} onUse={onReusePrompt} />
      ) : detail ? (
        <LibraryDetail
          key={detail.id}
          generation={detail}
          refreshKey={refreshKey}
          replayWorkflow={runnable?.find((workflow) => workflow.id === detail.workflowUsed)}
          onSaved={pipelines ? (id) => { setSavedId(id); setDetail(null); setTab("workflows"); } : undefined}
          onReplay={onReplay}
          onEdit={onEdit}
          assetUrl={assetUrl}
          collections={collections}
          workflowLabel={workflowLabel(detail.workflowUsed)}
          onPlace={onPlace}
          onReusePrompt={onReusePrompt}
          onToggleFavorite={() => void toggleFavorite(detail)}
          onPatch={(patch) => patchItem(detail.id, patch)}
          onMetaChanged={refreshMeta}
          onOpen={setDetail}
        />
      ) : (
        <>
          <div className="space-y-2 border-b border-zinc-200/70 px-3 py-2 dark:border-zinc-700/70">
            <label className="relative block">
              <TbSearch size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-zinc-400" />
              <input
                value={queryText}
                onChange={(event) => setQueryText(event.target.value)}
                placeholder="Search prompts"
                aria-label="Search the library"
                className={cn(inputClass, "pl-7")}
              />
            </label>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                aria-pressed={filter.favoritesOnly}
                onClick={() => setFilter((prev) => ({ ...prev, favoritesOnly: !prev.favoritesOnly }))}
                className={cn(chip, "flex items-center gap-1", filter.favoritesOnly && chipActive)}
              >
                <TbStar size={11} /> Favourites
              </button>
              {collections.length > 0 && (
                <ChipSelect
                  bordered
                  small
                  aria-label="Collection"
                  value={filter.collectionId ?? ""}
                  display={collections.find((collection) => collection.id === filter.collectionId)?.name ?? "All collections"}
                  onChange={(event) => setFilter((prev) => ({ ...prev, collectionId: event.target.value || null }))}
                  className="max-w-40"
                >
                  <option value="">All collections</option>
                  {collections.map((collection) => (
                    <option key={collection.id} value={collection.id}>
                      {collection.name} ({collection.itemCount})
                    </option>
                  ))}
                </ChipSelect>
              )}
              {tags.slice(0, 12).map((entry) => (
                <button
                  key={entry.tag}
                  type="button"
                  aria-pressed={filter.tag === entry.tag}
                  onClick={() => setFilter((prev) => ({ ...prev, tag: prev.tag === entry.tag ? null : entry.tag }))}
                  className={cn(chip, filter.tag === entry.tag && chipActive)}
                >
                  #{entry.tag}
                </button>
              ))}
              {isFilterActive(filter) && (
                <button
                  type="button"
                  onClick={() => {
                    setQueryText("");
                    setFilter(EMPTY_FILTER);
                  }}
                  className="ml-auto text-[11px] text-zinc-500 underline-offset-2 hover:underline dark:text-zinc-400"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div ref={listRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto p-3">
            {error && (
              <p role="alert" className="mb-2 rounded-md bg-red-50 px-2 py-1.5 text-[11px] text-red-700 dark:bg-red-950/40 dark:text-red-300">
                {error}{" "}
                <button type="button" className="underline" onClick={() => void loadPage(null)}>
                  Retry
                </button>
              </p>
            )}
            {!loading && !error && items.length === 0 && (
              <p className="px-2 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                {isFilterActive(filter)
                  ? "Nothing matches these filters."
                  : "Nothing here yet. Everything you generate or drop onto the canvas is kept here."}
              </p>
            )}
            <div className="grid grid-cols-3 gap-1.5">
              {items.flatMap((generation) =>
                placeableAssets(generation).map((asset) => {
                  const item: LibraryItem = { generation, asset };
                  const label = generation.prompt || "Untitled";
                  return (
                    <div
                      key={asset.id}
                      draggable
                      onDragStart={(event) => {
                        setDraggedLibraryItem(item);
                        event.dataTransfer.setData(
                          LIBRARY_DRAG_MIME,
                          encodeLibraryDrag({ generationId: generation.id, assetId: asset.id }),
                        );
                        event.dataTransfer.effectAllowed = "copy";
                      }}
                      onDragEnd={() => setDraggedLibraryItem(null)}
                      className="group relative aspect-square cursor-grab overflow-hidden rounded-md border border-zinc-200 bg-zinc-100 active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-800"
                    >
                      <button
                        type="button"
                        onClick={() => onPlace(item)}
                        title={`Add to canvas — ${label}`}
                        aria-label={`Add to canvas: ${label}`}
                        className="block h-full w-full"
                      >
                        <AssetThumb asset={asset} url={assetUrl(asset)} label={label} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggleFavorite(generation)}
                        aria-label={generation.favorite ? "Remove from favourites" : "Add to favourites"}
                        aria-pressed={Boolean(generation.favorite)}
                        className={cn(
                          "absolute right-1 top-1 rounded bg-black/55 p-0.5 text-white transition-opacity",
                          generation.favorite ? "opacity-100" : "opacity-0 focus-visible:opacity-100 group-hover:opacity-100",
                        )}
                      >
                        {generation.favorite ? <TbStarFilled size={12} className="text-amber-300" /> : <TbStar size={12} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDetail(generation)}
                        aria-label={`Details: ${label}`}
                        title="What made this"
                        className="absolute bottom-1 right-1 rounded bg-black/55 p-0.5 text-white opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <TbInfoCircle size={12} />
                      </button>
                    </div>
                  );
                }),
              )}
            </div>
            {loading && (
              <div className="flex justify-center py-4 text-zinc-400">
                <TbLoader2 size={16} className="animate-spin" />
              </div>
            )}
          </div>

          {spend && (spend.allTimeUsd > 0 || spend.unpricedRuns > 0) && (
            <footer className="border-t border-zinc-200/70 px-3 py-1.5 text-[11px] text-zinc-500 dark:border-zinc-700/70 dark:text-zinc-400">
              Spend: {formatMoney(spend.last30DaysUsd)} in 30 days · {formatMoney(spend.allTimeUsd)} all time
              {spend.estimatedUsd > 0 && <> · {formatMoney(spend.estimatedUsd)} of it estimated</>}
              {spend.unpricedRuns > 0 && (
                <span title="Only OpenRouter reports what a run cost. For other providers, set a price per run in an item's details.">
                  {" "}
                  · {spend.unpricedRuns} runs without a price
                </span>
              )}
            </footer>
          )}
        </>
      )}
    </aside>
  );
}

type DetailProps = RecipeActions & {
  onSaved?: (id: string) => void;
  refreshKey: number;
  replayWorkflow?: WorkflowSummary;
  generation: Generation;
  assetUrl: (asset: Asset) => string;
  collections: LibraryCollection[];
  workflowLabel?: string;
  onPlace: (item: LibraryItem) => void;
  onReusePrompt: (prompt: string) => void;
  onToggleFavorite: () => void;
  onPatch: (patch: Partial<Generation>) => void;
  onMetaChanged: () => void;
  onOpen: (generation: Generation) => void;
};

function LibraryDetail({
  onSaved,
  onReplay,
  onEdit,
  replayWorkflow,
  refreshKey,
  generation,
  assetUrl,
  collections,
  workflowLabel,
  onPlace,
  onReusePrompt,
  onToggleFavorite,
  onPatch,
  onMetaChanged,
  onOpen,
}: DetailProps) {
  const assets = placeableAssets(generation);
  const asset = assets[0] ?? null;
  const [tagText, setTagText] = useState("");
  const [collectionName, setCollectionName] = useState("");
  const [priceText, setPriceText] = useState("");
  const [priceNote, setPriceNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [parent, setParent] = useState<Generation | null>(null);
  const [children, setChildren] = useState<Generation[]>([]);
  const [copied, setCopied] = useState(false);
  const imported = isImported(generation);
  const modelKey = modelKeyOf(generation);
  const tags = generation.tags ?? [];
  const memberOf = generation.collectionIds ?? [];

  useEffect(() => {
    let active = true;
    if (generation.parentGenerationId) {
      void api.getGeneration(generation.parentGenerationId).then((source) => {
        if (active) setParent(source);
      }).catch(() => { if (active) setError("Could not open the source item."); });
    }
    void api
      .listGenerationChildren(generation.id)
      .then((list) => {
        if (active) setChildren(list.filter((child) => child.status === "succeeded"));
      })
      .catch(() => { if (active) setError("Could not load branches."); });
    return () => {
      active = false;
    };
  }, [generation.id, generation.parentGenerationId, refreshKey]);

  const fail = (err: unknown, fallback: string) => setError(extractError(err, fallback));

  const saveTags = async (next: string[]) => {
    try {
      const saved = await api.setGenerationTags(generation.id, next);
      onPatch({ tags: saved });
      onMetaChanged();
    } catch (err) {
      fail(err, "Could not save tags.");
    }
  };

  const setMembership = async (collectionId: string, member: boolean) => {
    try {
      await api.setCollectionMembership(collectionId, [generation.id], member);
      onPatch({ collectionIds: member ? [...memberOf, collectionId] : memberOf.filter((id) => id !== collectionId) });
      onMetaChanged();
    } catch (err) {
      fail(err, "Could not update the collection.");
    }
  };

  const recipe = buildRecipe(generation, {
    workflowLabel,
    toolLabel: generation.toolId ? findTool(generation.toolId)?.label : undefined,
  });
  const kind = asset ? mediaKindForAsset(asset) : "image";
  const url = asset ? assetUrl(asset) : "";

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-xs text-zinc-700 dark:text-zinc-200">
      {parent && (
        <button type="button" onClick={() => onOpen(parent)}
          className="flex w-full items-center gap-2 rounded-md text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <TbArrowLeft size={14} />
          {parent.assets[0] && <span className="size-9 shrink-0 overflow-hidden rounded">
            <AssetThumb asset={parent.assets[0]} url={assetUrl(parent.assets[0])} label="Source" />
          </span>}
          <span className="min-w-0"><span className="text-[10px] uppercase tracking-wide text-zinc-500">Source</span>
            <span className="block truncate">{parent.prompt || modelKeyOf(parent)}</span>
          </span>
        </button>
      )}
      {asset && (
        <div className="overflow-hidden rounded-lg border border-zinc-200 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800">
          {isMeshAsset(asset) ? (
            <MeshPreview url={url} label={generation.prompt || "3D model"} />
          ) : kind === "video" ? (
            <video src={url} controls playsInline className="max-h-64 w-full bg-black" />
          ) : kind === "audio" ? (
            <audio src={url} controls className="w-full" />
          ) : (
            <img src={url} alt={generation.prompt || "Library item"} className="max-h-64 w-full object-contain" />
          )}
        </div>
      )}

      {children.length > 0 && (
        <section aria-label="Branches" className="border-l border-zinc-300 pl-2 dark:border-zinc-700">
          <h4 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-500">Branches ({children.length})</h4>
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {children.map((child) => {
              const childAsset = placeableAssets(child)[0];
              if (!childAsset) return null;
              const label = child.prompt || modelKeyOf(child);
              return (
                <button type="button" key={child.id} onClick={() => onOpen(child)}
                  aria-label={`Open branch: ${label}`} title={label}
                  className="size-14 shrink-0 overflow-hidden rounded-md border border-zinc-200 hover:border-zinc-500 dark:border-zinc-700">
                  <AssetThumb asset={childAsset} url={assetUrl(childAsset)} label={label} />
                </button>
              );
            })}
          </div>
        </section>
      )}

      <div className="flex flex-wrap gap-1.5">
        {asset && (
          <button
            type="button"
            onClick={() => onPlace({ generation, asset })}
            className="flex h-6 items-center gap-1 rounded-md bg-zinc-900 px-2.5 text-[11px] font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
          >
            <TbPlus size={12} /> Add to canvas
          </button>
        )}
        {asset && kind === "image" && !isMeshAsset(asset) && onEdit && (
          <button type="button" onClick={() => onEdit({ generation, asset })} className={chip}>
            Edit this result
          </button>
        )}
        {!imported && generation.prompt && (
          <button type="button" onClick={() => onReusePrompt(generation.prompt)} className={chip}>
            Reuse prompt
          </button>
        )}
        <button type="button" onClick={onToggleFavorite} aria-pressed={Boolean(generation.favorite)} className={cn(chip, "flex items-center gap-1")}>
          {generation.favorite ? <TbStarFilled size={11} className="text-amber-500" /> : <TbStar size={11} />}
          {generation.favorite ? "Favourite" : "Favourite"}
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-md bg-red-50 px-2 py-1.5 text-[11px] text-red-700 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </p>
      )}

      {onSaved && canSaveStep(generation) && <SaveBranch result={generation} onSaved={onSaved} />}

      {!imported && onReplay ? (
        <ReplayRecipe generation={generation} available={!!replayWorkflow}
          onReplay={(prompt, seed) => onReplay(generation, replayWorkflow!, prompt, seed)} />
      ) : !imported && generation.prompt && (
        <section>
          <div className="mb-1 flex items-center justify-between">
            <h4 className="text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Prompt</h4>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(generation.prompt).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
              className="flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              <TbCopy size={11} /> {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="whitespace-pre-wrap rounded-md bg-zinc-50 p-2 leading-relaxed dark:bg-zinc-800/60">{generation.prompt}</p>
        </section>
      )}

      <section>
        <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">What made this</h4>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {recipe.map((row) => (
            <div key={row.label} className="contents">
              <dt className="text-zinc-500 dark:text-zinc-400">{row.label}</dt>
              <dd className="min-w-0 break-words">{row.value}</dd>
            </div>
          ))}
        </dl>
        {!imported && generation.costSource !== "provider" && (
          <form
            className="mt-2 flex items-center gap-1.5"
            onSubmit={async (event) => {
              event.preventDefault();
              const price = parsePriceInput(priceText);
              if (price === undefined) {
                setPriceNote("Enter a price in dollars, like 0.04.");
                return;
              }
              try {
                await api.setModelPrice(modelKey, price);
                window.dispatchEvent(new Event("imgimg:prices-changed"));
                setPriceNote(price === null ? "Price cleared." : `Saved. New runs of ${modelKey} will be estimated at $${price} each.`);
                onMetaChanged();
              } catch (err) {
                fail(err, "Could not save the price.");
              }
            }}
          >
            <input
              value={priceText}
              onChange={(event) => setPriceText(event.target.value)}
              placeholder="Price per run, e.g. 0.04"
              aria-label={`Price per run for ${modelKey}`}
              inputMode="decimal"
              className={inputClass}
            />
            <button type="submit" className={chip}>
              Save
            </button>
          </form>
        )}
        {priceNote && <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">{priceNote}</p>}
        {!imported && generation.costSource !== "provider" && !priceNote && (
          <p className="mt-1 text-[11px] text-zinc-400 dark:text-zinc-500">
            This provider does not report what a run cost. Set your own price per run to track spend.
          </p>
        )}
      </section>

      <section>
        <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Tags</h4>
        <div className="flex flex-wrap gap-1">
          {tags.map((tag) => (
            <span key={tag} className={cn(chip, "flex items-center gap-1")}>
              #{tag}
              <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => void saveTags(tags.filter((item) => item !== tag))}>
                <TbX size={10} />
              </button>
            </span>
          ))}
        </div>
        <form
          className="mt-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const next = addTags(tags, tagText);
            setTagText("");
            if (next.length !== tags.length) void saveTags(next);
          }}
        >
          <input
            value={tagText}
            onChange={(event) => setTagText(event.target.value)}
            placeholder="Add tags, separated by commas"
            aria-label="Add tags"
            className={inputClass}
          />
        </form>
      </section>

      <section>
        <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Collections</h4>
        <div className="space-y-1">
          {collections.map((collection) => (
            <label key={collection.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={memberOf.includes(collection.id)}
                onChange={(event) => void setMembership(collection.id, event.target.checked)}
              />
              <span className="truncate">{collection.name}</span>
            </label>
          ))}
        </div>
        <form
          className="mt-1.5"
          onSubmit={async (event) => {
            event.preventDefault();
            const name = collectionName.trim();
            if (!name) return;
            try {
              const created = await api.createCollection(name);
              setCollectionName("");
              await api.setCollectionMembership(created.id, [generation.id], true);
              onPatch({ collectionIds: [...memberOf, created.id] });
              onMetaChanged();
            } catch (err) {
              fail(err, "Could not create the collection.");
            }
          }}
        >
          <input
            value={collectionName}
            onChange={(event) => setCollectionName(event.target.value)}
            placeholder="New collection"
            aria-label="New collection name"
            className={inputClass}
          />
        </form>
      </section>


    </div>
  );
}
