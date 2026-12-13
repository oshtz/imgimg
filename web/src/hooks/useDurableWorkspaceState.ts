import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { getWorkspaceState, isTauri, saveWorkspaceState } from "../tauri-api";

type WorkspaceStateKey = "iterate_threads" | "audio_metadata";

function readLegacy<T>(key: string, fallback: T): T {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? fallback : JSON.parse(stored) as T;
  } catch {
    return fallback;
  }
}

export function useDurableWorkspaceState<T>(
  key: WorkspaceStateKey,
  legacyKey: string,
  fallback: T,
): [T, Dispatch<SetStateAction<T>>, "ready" | "loading" | "error"] {
  const [value, setValue] = useState<T>(() => readLegacy(legacyKey, fallback));
  const loaded = useRef(value);
  const [status, setStatus] = useState<"ready" | "loading" | "error">(() => isTauri() ? "loading" : "ready");

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void (async () => {
      try {
        const stored = await getWorkspaceState<T>(key);
        if (cancelled) return;
        if (stored !== null) {
          loaded.current = stored;
          setValue(stored);
        } else {
          const legacy = readLegacy(legacyKey, fallback);
          loaded.current = legacy;
          setValue(legacy);
          await saveWorkspaceState(key, legacy);
          localStorage.removeItem(legacyKey);
        }
        if (!cancelled) setStatus("ready");
      } catch (error) {
        console.error(`Failed to load durable workspace state: ${key}`, error);
        if (!cancelled) setStatus("error");
      }
    })();
    return () => { cancelled = true; };
  }, [key, legacyKey]);

  useEffect(() => {
    if (status !== "ready" || !isTauri() || Object.is(loaded.current, value)) return;
    const timeout = window.setTimeout(() => {
      loaded.current = value;
      void saveWorkspaceState(key, value).catch((error) => {
        console.error(`Failed to save durable workspace state: ${key}`, error);
        setStatus("error");
      });
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [key, status, value]);

  return [value, setValue, status];
}
