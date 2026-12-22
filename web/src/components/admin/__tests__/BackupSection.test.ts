// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ createLibraryBackup: vi.fn(), restoreLibraryBackup: vi.fn() }));
const dialog = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("../../../tauri-api", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => dialog);

import { BackupSection } from "../BackupSection";

beforeEach(() => {
  vi.resetAllMocks();
  render(createElement(BackupSection));
});
afterEach(cleanup);

describe("backing up", () => {
  it("saves where the user chose and says what was saved", async () => {
    dialog.save.mockResolvedValue("/tmp/library.zip");
    api.createLibraryBackup.mockResolvedValue({ files: 3, bytes: 5 * 1024 ** 2 });
    fireEvent.click(screen.getByText("Back up…"));
    expect((await screen.findByRole("status")).textContent).toBe("Saved 3 files (5.0 MB) to /tmp/library.zip");
    expect(api.createLibraryBackup).toHaveBeenCalledWith("/tmp/library.zip");
  });

  it("does nothing when the file picker is cancelled", async () => {
    dialog.save.mockResolvedValue(null);
    fireEvent.click(screen.getByText("Back up…"));
    await waitFor(() => expect(dialog.save).toHaveBeenCalled());
    expect(api.createLibraryBackup).not.toHaveBeenCalled();
  });
});

describe("restoring", () => {
  it("asks before replacing the library", async () => {
    dialog.open.mockResolvedValue("/tmp/library.zip");
    fireEvent.click(screen.getByText("Restore from backup…"));
    await screen.findByRole("dialog");
    expect(api.restoreLibraryBackup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Cancel", { selector: "button" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.restoreLibraryBackup).not.toHaveBeenCalled();
  });

  it("shows why a backup was refused and lets the user try again", async () => {
    dialog.open.mockResolvedValue("/tmp/photos.zip");
    api.restoreLibraryBackup.mockRejectedValue(new Error("This ZIP is not an imgimg backup."));
    fireEvent.click(screen.getByText("Restore from backup…"));
    fireEvent.click(await screen.findByText("Restore and restart"));
    expect((await screen.findByRole("alert")).textContent).toContain("not an imgimg backup");
    expect((screen.getByText("Restore from backup…") as HTMLButtonElement).disabled).toBe(false);
  });
});
