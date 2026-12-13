import { useEffect, useState } from "react";
import { TbChevronDown, TbMessageCircle, TbPlus, TbTrash } from "react-icons/tb";
import { findLatestThreadImage, pickImageAsset, type IterateThread } from "../iterate/iterateState";
import type { ThreadStore } from "../iterate/useIterateThreads";
import { getGeneration } from "../tauri-api";
import type { Asset, Generation } from "../types";
import { extractError } from "../utils/extractError";
import type { LibraryItem } from "../canvas/importMedia";

export type ThreadControls = {
  store: ThreadStore;
  history: Generation[];
  onContinue: (thread?: IterateThread, item?: LibraryItem) => Promise<void>;
};

type Props = ThreadControls & {
  assetUrl: (asset: Asset) => string;
  onOpen: (generation: Generation) => void;
};

export function ThreadHistory(props: Props) {
  const { store, onContinue } = props;
  const [expanded, setExpanded] = useState(store.activeThreadId);
  if (store.status !== "ready") return <p className="p-3 text-xs">{store.status === "loading" ? "Loading threads…" : "Thread storage is unavailable."}</p>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3 text-xs text-zinc-700 dark:text-zinc-200">
      <button type="button" className="mb-2 flex items-center gap-1 rounded-md border border-zinc-200 px-2 py-1.5 dark:border-zinc-700"
        onClick={() => void onContinue()}><TbPlus />New thread</button>
      {!store.threads.length && <p>Start a thread to use each result as the next prompt’s reference.</p>}
      {store.threads.map((thread) => (
        <section key={thread.id} className="border-t border-zinc-200 dark:border-zinc-700">
          <button type="button" className="flex w-full items-center gap-2 py-2 text-left" aria-expanded={expanded === thread.id}
            onClick={() => setExpanded(expanded === thread.id ? "" : thread.id)}>
            <TbMessageCircle size={15} /><span className="min-w-0 flex-1 truncate font-medium">{thread.title}</span>
            <span className="text-zinc-500">{thread.turns.length}</span>
            <TbChevronDown className={expanded === thread.id ? "rotate-180" : ""} />
          </button>
          {expanded === thread.id && <Turns {...props} thread={thread} />}
        </section>
      ))}
    </div>
  );
}

function Turns({ thread, history, assetUrl, onOpen, onContinue, store }: Props & { thread: IterateThread }) {
  const [older, setOlder] = useState<Generation[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  // The normal history feed is bounded. Read older turns only for the expanded thread.
  const missing = JSON.stringify(thread.turns.map((turn) => turn.generationId).filter((id) => id && !history.some((g) => g.id === id)));
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const ids: string[] = JSON.parse(missing);
    void Promise.all(ids.map((id) => getGeneration(id))).then((result) => {
      if (active) setOlder(result.filter((g): g is Generation => !!g));
    }).catch((err) => {
      if (active) setError(extractError(err, "Could not read the thread."));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [missing]);

  const generations = [...older, ...history];
  const latest = findLatestThreadImage(thread, generations);
  const last = generations.find((g) => g.id === thread.turns.at(-1)?.generationId);
  const pending = last && ["queued", "running", "cancel_requested"].includes(last.status);
  return (
    <div className="space-y-2 pb-3">
      {thread.turns.map((turn) => {
        const result = generations.find((g) => g.id === turn.generationId);
        const asset = result && pickImageAsset(result);
        return (
          <button key={turn.id} type="button" disabled={!asset} onClick={() => result && onOpen(result)}
            className="flex w-full items-center gap-2 rounded-md p-1 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800">
            {asset && <img className="size-10 rounded object-cover" alt="" src={assetUrl(asset)} />}
            <span className="min-w-0">
              <span className="line-clamp-2 break-words">{turn.prompt}</span>
              <span className="block truncate text-[11px] text-zinc-500">{turn.providerModelId || turn.workflowId} · {result?.status ?? (loading ? "Loading…" : "Unavailable")}</span>
            </span>
          </button>
        );
      })}
      {error && <p role="alert" className="text-red-500">{error}</p>}
      <div className="flex items-center justify-between">
        {confirm ? <>
          <button type="button" onClick={() => setConfirm(false)}>Cancel</button>
          <button type="button" className="text-red-500" onClick={() => {
            store.setThreads((prev) => prev.filter((t) => t.id !== thread.id));
            if (store.activeThreadId === thread.id) store.setActiveThreadId("");
          }}>Delete thread</button>
        </> : <>
          <button type="button" aria-label="Remove thread" className="p-1" onClick={() => setConfirm(true)}><TbTrash size={15} /></button>
          <button type="button" disabled={loading || pending} className="rounded-md bg-zinc-900 px-2 py-1.5 text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
            onClick={() => void onContinue(thread, latest ?? undefined).catch((err) => setError(extractError(err, "Could not continue the thread.")))}>
            {pending ? "Waiting for result…" : latest ? "Continue from latest image" : "Continue thread"}
          </button>
        </>}
      </div>
    </div>
  );
}
