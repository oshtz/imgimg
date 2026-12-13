// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BoardControls, ExportButton } from "../BoardMenu";
import { CanvasContextMenu } from "../../CanvasContextMenu";
import { NodeActionBar } from "../../NodeActionBar";
import { selectionActions } from "../../selection/selectionActions";
import type { CanvasNode } from "../../types";

afterEach(cleanup);

const menuState = { hasNodes: true, layersOpen: false, minimapOn: false, snapToGrid: true, showLineage: false };
const image: CanvasNode = {
  id: "n1", src: "data:image/png;base64,AA", x: 0, y: 200, width: 100, height: 100, naturalWidth: 100, naturalHeight: 100, zIndex: 1,
  generationId: "g1", prompt: "a fox",
};
const can = { inpaint: true, outpaint: true, removeBackground: true, upscale: true, exportPng: true };
const viewport = { x: 0, y: 0, scale: 1 };

describe("BoardControls", () => {
  it("opens the board menu from the board's name and reports the choice", () => {
    const onSelect = vi.fn();
    render(createElement(BoardControls, { boardName: "Moodboard", menu: menuState, onSelect, libraryOpen: false, onToggleLibrary: vi.fn() }));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Moodboard/ }));
    expect(screen.getByRole("menuitemcheckbox", { name: "Snap to grid" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitem", { name: "Insert template…" }));
    expect(onSelect).toHaveBeenCalledWith("template");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps the menu open while toggles are flipped, and closes on Escape", () => {
    const onSelect = vi.fn();
    render(createElement(BoardControls, { boardName: "Moodboard", menu: menuState, onSelect, libraryOpen: false, onToggleLibrary: vi.fn() }));
    fireEvent.click(screen.getByRole("button", { name: /Moodboard/ }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Minimap" }));
    expect(onSelect).toHaveBeenCalledWith("minimap");
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("toggles the library and shows whether it is open", () => {
    const onToggleLibrary = vi.fn();
    render(createElement(BoardControls, { boardName: "B", menu: menuState, onSelect: vi.fn(), libraryOpen: true, onToggleLibrary }));
    const button = screen.getByRole("button", { name: "Library" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(onToggleLibrary).toHaveBeenCalledTimes(1);
  });
});

describe("ExportButton", () => {
  it("offers the three formats and reports the one chosen", () => {
    const onExport = vi.fn();
    render(createElement(ExportButton, { scope: "board", disabled: false, onExport }));
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /PDF/ }));
    expect(onExport).toHaveBeenCalledWith("pdf");
  });

  it("cannot be opened when there is nothing to export", () => {
    render(createElement(ExportButton, { scope: "board", disabled: true, onExport: vi.fn() }));
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("selection bar and right-click menu", () => {
  const actions = selectionActions([image], can);

  it("shows a few buttons, with the rest behind More", () => {
    const onAction = vi.fn();
    render(createElement(NodeActionBar, { nodes: [image], viewport, actions, onAction, alignOpen: false, onAlignOpenChange: vi.fn() }));
    const bar = screen.getByRole("toolbar", { name: "Selection" });
    expect([...bar.querySelectorAll(":scope > button")].map((button) => button.getAttribute("aria-label"))).toEqual([
      "Tools", "History", "Variations", "Crop", "Delete",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Crop" }));
    expect(onAction).toHaveBeenLastCalledWith("crop");

    expect(screen.queryByRole("menuitem", { name: "Upscale" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Load prompt and model" }));
    expect(onAction).toHaveBeenLastCalledWith("reuse-settings");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("marks a button as pressed while its popover is open", () => {
    render(
      createElement(NodeActionBar, {
        nodes: [image], viewport, actions, onAction: vi.fn(), openIds: new Set(["tools"] as const), alignOpen: false, onAlignOpenChange: vi.fn(),
      }),
    );
    expect(screen.getByRole("button", { name: "Tools" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Crop" }).getAttribute("aria-pressed")).toBeNull();
  });

  it("lists the same actions on right-click as the bar and its menu together", () => {
    const onAction = vi.fn();
    const onClose = vi.fn();
    render(createElement(CanvasContextMenu, { actions, x: 10, y: 10, onAction, onClose }));
    const labels = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(labels).toEqual(actions.map((action) => action.label));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(onClose).toHaveBeenCalled();
    expect(onAction).toHaveBeenCalledWith("delete");
  });

  it("renders nothing on right-click when there is nothing to do", () => {
    const { container } = render(createElement(CanvasContextMenu, { actions: [], x: 0, y: 0, onAction: vi.fn(), onClose: vi.fn() }));
    expect(container.firstChild).toBeNull();
  });
});
