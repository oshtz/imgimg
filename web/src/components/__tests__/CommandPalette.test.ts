// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "../CommandPalette";
import type { PaletteCommand } from "../../lib/commandPalette";

const commands: PaletteCommand[] = [
  { id: "board:1", title: "Launch board", group: "Boards" },
  { id: "board:2", title: "Moodboard", group: "Boards" },
  { id: "settings:api-keys", title: "API keys", group: "Settings", keywords: "replicate" },
];

beforeAll(() => {
  // jsdom has no layout, so it does not implement this.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

function open(onRun = vi.fn(), onClose = vi.fn()) {
  render(React.createElement(CommandPalette, { commands, onRun, onClose }));
  return { onRun, onClose, input: screen.getByRole("combobox") as HTMLInputElement };
}

describe("CommandPalette", () => {
  it("lists every command under its heading and focuses the search box", () => {
    const { input } = open();
    expect(document.activeElement).toBe(input);
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByText("Boards")).toBeTruthy();
    expect(screen.getAllByRole("option")[0]!.getAttribute("aria-selected")).toBe("true");
  });

  it("filters as you type and runs the highlighted command on Enter", () => {
    const { input, onRun, onClose } = open();
    fireEvent.change(input, { target: { value: "replicate" } });
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]!.textContent).toContain("API keys");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRun).toHaveBeenCalledWith(commands[2]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("moves with the arrow keys, wrapping around", () => {
    const { input, onRun } = open();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]!.getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe("command-board:2");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getAllByRole("option")[2]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRun).toHaveBeenCalledWith(commands[2]);
  });

  it("runs a command on click and closes on Escape or the backdrop", () => {
    const first = open();
    fireEvent.click(screen.getByText("Moodboard"));
    expect(first.onRun).toHaveBeenCalledWith(commands[1]);
    cleanup();

    const second = open();
    fireEvent.keyDown(second.input, { key: "Escape" });
    expect(second.onClose).toHaveBeenCalledTimes(1);
    expect(second.onRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /close command palette/i }));
    expect(second.onClose).toHaveBeenCalledTimes(2);
  });

  it("says so when nothing matches and does nothing on Enter", () => {
    const { input, onRun, onClose } = open();
    fireEvent.change(input, { target: { value: "zzzz" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRun).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
