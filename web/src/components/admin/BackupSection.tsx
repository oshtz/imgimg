import { useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { createLibraryBackup, restoreLibraryBackup } from "../../tauri-api";
import { extractError } from "../../utils/extractError";
import { ConfirmDialog } from "./ConfirmDialog";

const ZIP = [{ name: "ZIP archive", extensions: ["zip"] }];
const buttonClassName =
  "rounded-lg border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900";

function formatSize(bytes: number) {
  const mb = bytes / 1024 ** 2;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb.toFixed(1)} MB`;
}

export function BackupSection() {
  const [busy, setBusy] = useState<"backup" | "restore" | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toRestore, setToRestore] = useState<string | null>(null);

  async function backUp() {
    setDone(null);
    setError(null);
    try {
      const day = new Date().toISOString().slice(0, 10);
      const destination = await save({ defaultPath: `imgimg-backup-${day}.zip`, filters: ZIP });
      if (!destination) return;
      setBusy("backup");
      const { files, bytes } = await createLibraryBackup(destination);
      setDone(`Saved ${files} ${files === 1 ? "file" : "files"} (${formatSize(bytes)}) to ${destination}`);
    } catch (e) {
      setError(extractError(e, "Backup failed"));
    } finally {
      setBusy(null);
    }
  }

  async function chooseBackup() {
    setDone(null);
    setError(null);
    try {
      const source = await open({ multiple: false, directory: false, filters: ZIP });
      if (typeof source === "string") setToRestore(source);
    } catch (e) {
      setError(extractError(e, "Could not open the file picker"));
    }
  }

  async function restore(source: string) {
    setToRestore(null);
    setBusy("restore");
    try {
      // On success the app restarts, so the buttons stay disabled.
      await restoreLibraryBackup(source);
    } catch (e) {
      setError(extractError(e, "Restore failed"));
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Backup</h2>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Save your whole library to one file, or bring it back on this or another computer.
        </p>
      </div>

      <section className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
        <h3 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Back up library</h3>
        <p className="mb-4 mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Includes generations, media files, boards, prompts, workflows and most settings. API keys and
          interface preferences are not included.
        </p>
        <button type="button" className={buttonClassName} disabled={busy !== null} onClick={() => void backUp()}>
          {busy === "backup" ? "Backing up…" : "Back up…"}
        </button>
      </section>

      <section className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
        <h3 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Restore library</h3>
        <p className="mb-4 mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Replaces the current library and restarts the app. The current library is kept in a separate folder.
        </p>
        <button type="button" className={buttonClassName} disabled={busy !== null} onClick={() => void chooseBackup()}>
          {busy === "restore" ? "Checking the backup…" : "Restore from backup…"}
        </button>
      </section>

      {done && <p role="status" className="break-words text-sm text-zinc-700 dark:text-zinc-300">{done}</p>}
      {error && <p role="alert" className="break-words text-sm text-red-600 dark:text-red-400">{error}</p>}

      <ConfirmDialog
        isOpen={toRestore !== null}
        title="Restore this backup?"
        message="It replaces your current library and restarts the app. Your current library is moved to a separate folder, not deleted."
        confirmLabel="Restore and restart"
        onCancel={() => setToRestore(null)}
        onConfirm={() => { if (toRestore) void restore(toRestore); }}
      />
    </div>
  );
}
