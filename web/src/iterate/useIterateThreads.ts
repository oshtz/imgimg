import { useDurableWorkspaceState } from "../hooks/useDurableWorkspaceState";
import { usePersistedString } from "../hooks/usePersistedState";
import type { IterateThread } from "./iterateState";

// One owner across view/board switches, including while a turn is being submitted.
export function useIterateThreads() {
  const [threads, setThreads, status] = useDurableWorkspaceState<IterateThread[]>("iterate_threads", "imgimg.iterate.threads.v1", []);
  const [activeThreadId, setActiveThreadId] = usePersistedString("imgimg.iterate.activeThread.v1", "");
  return { threads, setThreads, status, activeThreadId, setActiveThreadId };
}

export type ThreadStore = ReturnType<typeof useIterateThreads>;
