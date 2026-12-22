import { useEffect } from "react";
import { toast } from "sonner";
import { isTauri, takeRestoreNotice } from "../tauri-api";

/** After a restart that restored a backup, say how it went. */
export function useRestoreNotice() {
  useEffect(() => {
    if (!isTauri()) return;
    takeRestoreNotice()
      .then((outcome) => {
        if (!outcome) return;
        if (outcome.restored) {
          toast.success("Library restored", {
            description: `Your previous library was kept in ${outcome.detail}. Delete that folder when you no longer need it.`,
            duration: Infinity,
          });
        } else {
          toast.error("The backup was not restored", {
            description: `Your library is unchanged. ${outcome.detail}`,
            duration: Infinity,
          });
        }
      })
      .catch((error) => console.warn("Could not read the restore result:", error));
  }, []);
}
