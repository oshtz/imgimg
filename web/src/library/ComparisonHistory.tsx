import { useEffect, useState } from "react";
import { TbCube, TbMusic, TbRefresh, TbVideo } from "react-icons/tb";
import type { ApiBaseUrl, CompareGroup } from "../api";
import type { LibraryItem } from "../canvas/importMedia";
import { isMeshAsset } from "../canvas/mesh/meshFormats";
import { NON_PLACEABLE_TYPES } from "../canvas/workspace/types";
import { getCompareGroups } from "../client";
import { getGeneration } from "../tauri-api";
import type { Asset, Generation } from "../types";
import { extractError } from "../utils/extractError";
import { mediaKindForAsset, thumbnailUrl } from "../utils/media";

type Props = {
  apiBaseUrl: ApiBaseUrl;
  refreshKey: number;
  assetUrl: (asset: Asset) => string;
  onPlace: (items: LibraryItem[], title: string) => Promise<void>;
  onReusePrompt: (prompt: string) => void;
  onOpen: (generation: Generation) => void;
};

function outputs(entry: Pick<Generation, "assets"> & { status: string }) {
  return entry.status === "succeeded"
    ? entry.assets.filter((asset) => asset.isActive !== false && !NON_PLACEABLE_TYPES.has(asset.type))
    : [];
}

function Preview({ asset, url }: { asset: Asset; url: string }) {
  const kind = mediaKindForAsset(asset);
  if (isMeshAsset(asset)) return <TbCube />;
  if (kind === "audio") return <TbMusic />;
  if (kind === "video") return <TbVideo />;
  return (
    <img alt="" loading="lazy" className="size-full object-cover" src={thumbnailUrl(url) ?? url}
      onError={(e) => { if (e.currentTarget.getAttribute("src") !== url) e.currentTarget.src = url; }} />
  );
}

export function ComparisonHistory({ apiBaseUrl, refreshKey, assetUrl, onPlace, onOpen, onReusePrompt }: Props) {
  const [groups, setGroups] = useState<CompareGroup[]>([]);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void getCompareGroups(apiBaseUrl)
      .then((response) => { if (active) setGroups(response.groups); })
      .catch((err) => { if (active) setError(extractError(err, "Could not load comparisons.")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [apiBaseUrl, refreshKey, reload]);

  // The list carries only summaries. Fetch the current versions when opening or placing.
  async function loadResults(ids: string[], title?: string) {
    setBusy(true);
    setError("");
    try {
      const results = await Promise.all(ids.map(getGeneration));
      if (title === undefined) {
        if (!results[0]) throw new Error("This result was deleted. Refresh comparisons.");
        onOpen(results[0]);
      } else {
        const items = results.flatMap((generation) =>
          generation ? outputs(generation).map((asset) => ({ generation, asset })) : [],
        );
        if (!items.length) throw new Error("These results are no longer available. Refresh comparisons.");
        await onPlace(items, title);
      }
    } catch (err) {
      setError(extractError(err, "Could not load comparison results."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col text-xs text-zinc-700 dark:text-zinc-200">
      <div className="flex items-center justify-between px-3 pt-2">
        <h4 className="font-medium">Recent comparisons</h4>
        <button type="button" aria-label="Refresh comparisons" className="rounded p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          disabled={loading || busy} onClick={() => setReload((value) => value + 1)}>
          <TbRefresh className={loading ? "animate-spin" : ""} size={14} />
        </button>
      </div>
      {error && <p role="alert" className="px-3 py-2 text-red-600 dark:text-red-400">{error}</p>}
      <div className="min-h-0 flex-1 divide-y divide-zinc-200 overflow-y-auto px-3 dark:divide-zinc-700">
        {!error && !groups.length && <p className="py-3 text-zinc-500 dark:text-zinc-400">
          {loading ? "Loading…" : "Compare models in the prompt bar to see their results here."}
        </p>}
        {groups.map((group) => {
          const completed = group.entries.filter((entry) => outputs(entry).length > 0);
          return (
            <section key={group.groupId} className="space-y-2 py-3">
              <div className="flex items-baseline justify-between gap-1.5">
                <h5 title={group.prompt} className="line-clamp-2 break-words font-medium">{group.prompt || "Untitled comparison"}</h5>
                <time dateTime={group.createdAt} className="shrink-0 text-[10px] text-zinc-500 dark:text-zinc-400">
                  {new Date(group.createdAt).toLocaleDateString()}
                </time>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {group.entries.map((entry) => {
                  const asset = outputs(entry)[0];
                  return (
                    <button key={entry.generationId} type="button" title={entry.workflowLabel}
                      aria-label={`Open ${entry.workflowLabel} (${entry.status})`} disabled={busy}
                      onClick={() => void loadResults([entry.generationId])}
                      className="min-w-0 text-left hover:underline">
                      <span className="flex aspect-video items-center justify-center overflow-hidden rounded-md bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                        {asset ? <Preview asset={asset} url={assetUrl(asset)} /> : entry.status === "succeeded" ? "Missing" : entry.status}
                      </span>
                      <span className="mt-1 line-clamp-2 break-all text-[11px]">{entry.workflowLabel}</span>
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center justify-between">
                <button type="button" className="hover:underline" disabled={!group.prompt} onClick={() => onReusePrompt(group.prompt)}>Reuse prompt</button>
                <button type="button" disabled={busy || !completed.length}
                  className="rounded-md border border-zinc-200 px-2 py-1 disabled:opacity-40 dark:border-zinc-700"
                  onClick={() => void loadResults(completed.map((entry) => entry.generationId), group.prompt)}>
                  Add to canvas
                </button>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
