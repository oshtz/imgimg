import { TbX } from "react-icons/tb";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CanvasProvider, useCanvas } from "./CanvasProvider";
import { InfiniteCanvas } from "./InfiniteCanvas";
import { CanvasToolbar } from "./CanvasToolbar";
import { CanvasContextMenu } from "./CanvasContextMenu";
import { NodeActionBar } from "./NodeActionBar";
import { ChatPanel } from "./ChatPanel";
import { CanvasInpaintOverlay } from "./CanvasInpaintOverlay";
import { CanvasOutpaintPanel } from "./CanvasOutpaintPanel";
import { CanvasCropOverlay } from "./CanvasCropOverlay";
import { CanvasMinimap } from "./CanvasMinimap";
import { LayersPanel } from "./LayersPanel";
import { PresentationMode } from "./PresentationMode";
import { TemplatePicker } from "./TemplatePicker";
import { ConfirmDialog } from "../components/admin/ConfirmDialog";
import { ExplorePopover } from "./ExplorePopover";

import type { CanvasWorkspaceProps } from "./workspace/types";
import { useKeyboardShortcuts } from "./workspace/useKeyboardShortcuts";
import { useClipboardPaste } from "./workspace/useClipboardPaste";
import { useDragDrop } from "./workspace/useDragDrop";
import { useAutoPlacement } from "./workspace/useAutoPlacement";
import { useExplore } from "./workspace/useExplore";
import { useCanvasActions } from "./workspace/useCanvasActions";
import { useEngineSelection } from "./workspace/useEngineSelection";
import { ConnectorActionBar } from "./workspace/ConnectorActionBar";
import { InlineTextEditor } from "./workspace/InlineTextEditor";
import { MediaPlayerOverlay } from "./MediaPlayerOverlay";
import { MeshOrbitOverlay } from "./MeshOrbitOverlay";
import { resolvedAssetUrl } from "./ImageNode";
import { getGeneration } from "../tauri-api";
import { runnableWorkflows } from "./gen/composerState";
import { importMedia } from "../client";
import { extractError } from "../utils/extractError";
import type { CanvasNode } from "./types";
import { MESH_ACCEPT, meshFormatOf } from "./mesh/meshFormats";
import { renderMeshView as renderMeshPicture } from "./mesh/meshStills";
import { lookOf, nextOrientation } from "./mesh/meshView";
import { CanvasComposer } from "./gen/CanvasComposer";
import { usePipelineRun } from "./gen/usePipelineRun";
import { isReferenceCandidate } from "./gen/referenceImages";
import { useCanvasGenerate } from "./gen/useCanvasGenerate";
import { ToolMenu } from "./tools/ToolMenu";
import { useCanvasTools } from "./tools/useCanvasTools";
import { findTool } from "./tools/catalog";
import { useCanvasThread } from "./gen/useCanvasThread";
import { comparisonFrame } from "./workspace/comparisonFrame";
import { useMediaImport } from "./workspace/useMediaImport";
import { primaryAsset, takeDraggedLibraryItem, type LibraryDragPayload } from "./importMedia";
import { LibraryDrawer } from "../library/LibraryDrawer";
import { exportBoardAsHtml, exportBoardAsPdf } from "./export/exportBoard";
import { CANVAS_COMMAND_EVENT, PALETTE_OPEN_EVENT, type CanvasCommandDetail } from "../lib/commandPalette";
import { composerSidePadding, CORNER_GAP, cornerBottomOffset, ZOOM_CONTROL } from "./workspace/overlayLayout";
import { BoardControls, ExportButton } from "./chrome/BoardMenu";
import type { BoardMenuId } from "./chrome/boardMenuEntries";
import { newFrame, newStickyNote, screenToBoard } from "./chrome/newNodes";
import { ZoomControls } from "./ZoomControls";
import { exportCanvasAsImage } from "./exportCanvas";
import { selectionActions, type SelectionActionId } from "./selection/selectionActions";
import { rerunSeed, type ComposerSeed } from "./gen/rerun";

const CHAT_OPEN_KEY = "imgimg.canvas.agentOpen.v2";
const MINIMAP_KEY = "imgimg.canvas.minimap.v1";

function CanvasWorkspaceInner({
  apiBaseUrl,
  canvasWorkflowId,
  boardName = "Board",
  starterPrompt,
  onStarterPromptUsed,
  selectedModelId,
  models,
  presets,
  threadStore,
  history,
  workflows,
  assetUrl,
  onRegisterGeneration,
  currentUser,
  providerStatus,
  pinnedReplicateModels,
  onPinReplicateModel,
  onUnpinReplicateModel,
  featureWorkflows,
  savedPrompts,
  onSavedPromptsChange,
}: CanvasWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const { state, dispatch, loading, needsInitialFit, saving, saveError, retrySave } = useCanvas();
  const [contextMenu, setContextMenu] = useState<{ nodeId: string; x: number; y: number } | null>(null);
  // Closed until asked for: the prompt bar is the way in, the agent is one click away.
  const [chatOpen, setChatOpen] = useState(() => {
    try { return localStorage.getItem(CHAT_OPEN_KEY) === "true"; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem(CHAT_OPEN_KEY, String(chatOpen)); } catch { /* lasts for this session only */ }
  }, [chatOpen]);
  // Once opened, the panel is only hidden: the agent may still be working, and a
  // message may be half written.
  const chatUsed = useRef(chatOpen);
  if (chatOpen) chatUsed.current = true;
  const [composerHeight, setComposerHeight] = useState(0);
  const [layersOpen, setLayersOpen] = useState(false);
  // Off until asked for, from the board menu or the command palette.
  const [minimapOn, setMinimapOn] = useState(() => {
    try { return localStorage.getItem(MINIMAP_KEY) === "true"; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem(MINIMAP_KEY, String(minimapOn)); } catch { /* lasts for this session only */ }
  }, [minimapOn]);
  const [libraryOpen, setLibraryOpen] = useState(() => {
    try { return localStorage.getItem("imgimg.canvas.libraryOpen") === "true"; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem("imgimg.canvas.libraryOpen", String(libraryOpen)); } catch {}
  }, [libraryOpen]);
  const LIBRARY_WIDTH = 340 + 12;
  // Prompt handed to the prompt bar from elsewhere (library "reuse prompt", command palette).
  const [composerSeed, setComposerSeed] = useState<ComposerSeed | null>(null);
  const [openHistory, setOpenHistory] = useState<{ id: string; assetId?: string }>();
  useEffect(() => {
    if (!starterPrompt || loading) return;
    setComposerSeed({ key: Date.now(), prompt: starterPrompt });
    onStarterPromptUsed?.();
  }, [starterPrompt, onStarterPromptUsed, loading]);
  useEffect(() => {
    if (!libraryOpen) setOpenHistory(undefined);
  }, [libraryOpen]);
  const [presenting, setPresenting] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [canvasHintDismissed, setCanvasHintDismissedRaw] = useState(() => {
    try { return localStorage.getItem("imgimg.canvas.hintDismissed") === "true"; } catch { return false; }
  });
  const setCanvasHintDismissed = useCallback((v: boolean) => {
    setCanvasHintDismissedRaw(v);
    try { localStorage.setItem("imgimg.canvas.hintDismissed", String(v)); } catch {}
  }, []);
  // Internal clipboard for copy/paste
  const clipboardRef = useRef<import("./types").CanvasNode[]>([]);
  // Inline text editing for sticky notes and frame titles
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  // Konva stage ref (exposed from InfiniteCanvas for export)
  const [stageRef, setStageRef] = useState<import("konva").default.Stage | null>(null);
  // Imperative drag-follow for the action bar
  const actionBarWrapperRef = useRef<HTMLDivElement>(null);
  const viewportScaleRef = useRef(state.viewport.scale);
  viewportScaleRef.current = state.viewport.scale;
  // Draw tool settings (ephemeral, not undoable)
  const [drawColor, setDrawColor] = useState("#1e293b");
  const [drawWidth, setDrawWidth] = useState(3);
  // Selected connector (for connector action bar)
  const [selectedConnectorId, setSelectedConnectorId] = useState<string | null>(null);

  // ─── Engine selection ──────────────────────────────────────────────────────
  const { activeEngine, setActiveEngine, availableEngines, activeWorkflowId, subWorkflows } = useEngineSelection({
    workflows,
    canvasWorkflowId,
    activeEngineFromState: state.activeEngine,
    providerStatus,
    dispatch,
  });

  // Explore popover / tool menu / media player — all close when selection changes
  const [explorePopoverOpen, setExplorePopoverOpen] = useState(false);
  const [toolMenuOpen, setToolMenuOpen] = useState(false);
  const [alignOpen, setAlignOpen] = useState(false);
  const [playingNodeId, setPlayingNodeId] = useState<string | null>(null);
  /** 3D model being orbited in place. */
  const [orbitingNodeId, setOrbitingNodeId] = useState<string | null>(null);
  const meshInputRef = useRef<HTMLInputElement>(null);
  /** Where the model picked in the file dialog should land. */
  const meshDropPoint = useRef<{ x: number; y: number } | null>(null);
  const prevSelectedRef = useRef(state.selectedNodeIds);
  useEffect(() => {
    if (prevSelectedRef.current !== state.selectedNodeIds) {
      prevSelectedRef.current = state.selectedNodeIds;
      setExplorePopoverOpen(false);
      setToolMenuOpen(false);
      setAlignOpen(false);
      setPlayingNodeId((current) => (current && state.selectedNodeIds.has(current) ? current : null));
    }
  }, [state.selectedNodeIds]);

  // Width the agent panel covers, so the prompt bar centres in the visible canvas.
  const chatWrapperRef = useRef<HTMLDivElement>(null);
  const [chatInset, setChatInset] = useState(0);
  useEffect(() => {
    const el = chatWrapperRef.current;
    if (!chatOpen || !el) {
      setChatInset(0);
      return;
    }
    const measure = () => setChatInset(el.offsetWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [chatOpen]);

  // Keep the floating pieces off each other: the prompt bar centres in what is
  // visible, and the bottom-left corner (zoom, then minimap or layers above it)
  // moves up when the bar leaves no room beside it.
  const editingItem = state.editMode === "crop" || state.editMode === "inpaint" || state.editMode === "outpaint";
  const composerShown = !loading && !editingItem;
  const leftInset = libraryOpen ? LIBRARY_WIDTH : 0;
  const sidePadding = composerSidePadding(chatOpen);
  const cornerLeft = leftInset + 16;
  const zoomBottom = cornerBottomOffset({
    containerWidth: dimensions.width,
    leftInset,
    rightInset: chatInset,
    sidePadding,
    composerHeight: composerShown ? composerHeight : 0,
    panelWidth: ZOOM_CONTROL.width,
  });
  const aboveZoom = zoomBottom + ZOOM_CONTROL.height + CORNER_GAP;

  // Measure container
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        setDimensions({ width: entry.contentRect.width, height: entry.contentRect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Auto-fit viewport to content on initial load when no persisted viewport exists
  const didInitialFitRef = useRef(false);
  useEffect(() => {
    if (
      !loading &&
      needsInitialFit &&
      !didInitialFitRef.current &&
      dimensions.width > 0 &&
      dimensions.height > 0 &&
      state.nodes.length > 0
    ) {
      didInitialFitRef.current = true;
      dispatch({
        type: "FIT_TO_CONTENT",
        containerWidth: dimensions.width,
        containerHeight: dimensions.height,
      });
    }
  }, [loading, needsInitialFit, dimensions, state.nodes.length, dispatch]);

  // Track pending inpaint/outpaint operations: maps generationId -> { nodeId, previousAssetCount }
  const pendingInpaintOps = useRef<Map<string, { nodeId: string; prevAssetCount: number }>>(new Map());

  // ─── Auto-placement ────────────────────────────────────────────────────────
  useAutoPlacement({
    loading,
    history,
    nodes: state.nodes,
    viewport: state.viewport,
    chatMessages: state.chatMessages,
    assetUrl,
    dispatch,
    currentUser,
    pendingInpaintOps,
  });

  // ─── Keyboard shortcuts ────────────────────────────────────────────────────
  useKeyboardShortcuts({
    selectedNodeIds: state.selectedNodeIds,
    nodes: state.nodes,
    dimensions,
    dispatch,
    selectedConnectorId,
    setSelectedConnectorId,
    setContextMenu,
    clipboardRef,
  });

  // ─── Importing files and library items ────────────────────────────────────
  const { importFiles, placeLibraryItem, attachImages } = useMediaImport({ apiBaseUrl, assetUrl, dispatch, currentUser });
  const handleDropLibraryItem = useCallback(
    (payload: LibraryDragPayload, center: { x: number; y: number }) => {
      const item = takeDraggedLibraryItem(payload);
      if (item) void placeLibraryItem(item, center);
    },
    [placeLibraryItem],
  );

  // ─── System clipboard paste ────────────────────────────────────────────────
  useClipboardPaste({
    viewport: state.viewport,
    dimensions,
    dispatch,
    onImportFiles: importFiles,
  });

  // ─── Drag and drop ─────────────────────────────────────────────────────────
  const { handleDragOver, handleDragLeave, handleDrop } = useDragDrop({
    viewport: state.viewport,
    containerRef,
    dispatch,
    setDragOver,
    onImportFiles: importFiles,
    onDropLibraryItem: handleDropLibraryItem,
  });

  const handleContextMenu = useCallback(
    (e: { nodeId: string; x: number; y: number }) => setContextMenu(e),
    []
  );

  // Track whether a drag is in progress so we can show/hide the action bar
  const [isDragging, setIsDragging] = useState(false);
  const handleDragDelta = useCallback((dx: number, dy: number) => {
    if (dx === 0 && dy === 0) {
      setIsDragging(false);
    } else {
      setIsDragging(true);
    }
  }, []);

  // ─── Explore (variation) handler ──────────────────────────────────────────
  const { handleExplore, handleQuickExplore } = useExplore({
    apiBaseUrl,
    workflows,
    nodes: state.nodes,
    history,
    dispatch,
    onRegisterGeneration,
    setExplorePopoverOpen,
  });

  // ─── Remove background ───────────────────────────────────────────────────
  const { handleRemoveBackground } = useCanvasActions({
    apiBaseUrl,
    onRegisterGeneration,
  });

  // ─── Generation engine (prompt bar, tools, chains, agent) ─────────────────
  const { run: runGeneration, busy: generationBusy, replay, retry, pipelineStep } = useCanvasGenerate({
    apiBaseUrl,
    nodes: state.nodes,
    viewport: state.viewport,
    dispatch,
    onRegisterGeneration,
  });
  const tools = useCanvasTools({
    apiBaseUrl,
    workflows,
    providerStatus,
    nodes: state.nodes,
    run: runGeneration,
  });
  function selectImage(id: string) {
    dispatch({ type: "SELECT_NODE", id });
    dispatch({ type: "FIT_TO_SELECTION", ids: [id], containerWidth: dimensions.width, containerHeight: dimensions.height });
  }
  const thread = useCanvasThread(threadStore, state.nodes, selectImage, runGeneration);
  const [attaching, setAttaching] = useState(false);
  const pipeline = usePipelineRun(state.nodes, tools.runnable, pipelineStep);
  const upscaleTool = findTool("upscale");
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  // ─── Derived selection state ──────────────────────────────────────────────
  const selectedNodes = useMemo(
    () => state.nodes.filter((n) => state.selectedNodeIds.has(n.id)),
    [state.nodes, state.selectedNodeIds]
  );
  // Imports finish asynchronously. Send references in selection order, even when a later file loaded first.
  const composerSelection = useMemo(() => {
    if (selectedNodes.length < 2) return selectedNodes;
    const byId = new Map(selectedNodes.map((node) => [node.id, node]));
    return Array.from(state.selectedNodeIds, (id) => byId.get(id)).filter((n): n is CanvasNode => !!n);
  }, [selectedNodes, state.selectedNodeIds]);
  const singleSelectedNode = selectedNodes.length === 1 ? selectedNodes[0] : null;

  // Cropping, inpainting and outpainting work on one item. If it is deleted or
  // the selection changes, end them: the board stays locked until they end.
  useEffect(() => {
    if (editingItem && !singleSelectedNode) dispatch({ type: "SET_EDIT_MODE", mode: "select" });
  }, [editingItem, singleSelectedNode, dispatch]);

  // ─── Export as a shareable page or PDF ────────────────────────────────────
  const handleExport = useCallback(
    async (format: "html" | "pdf") => {
      const input = { apiBaseUrl, nodes: state.nodes, selectedIds: state.selectedNodeIds, boardName };
      setActionError(null);
      setNotice(format === "pdf" ? "Preparing PDF…" : "Preparing page…");
      try {
        const result = format === "pdf" ? await exportBoardAsPdf(input) : await exportBoardAsHtml(input);
        if (result.status === "saved") {
          setNotice(
            `Saved to ${result.path}` +
              (result.skipped > 0 ? ` (${result.skipped} item${result.skipped === 1 ? "" : "s"} left out)` : ""),
          );
        } else if (result.status === "empty") {
          setNotice(null);
          setActionError("There is nothing to export yet.");
        } else {
          setNotice(null);
        }
      } catch (err) {
        setNotice(null);
        setActionError(`Export failed: ${extractError(err, "unknown error")}`);
      }
    },
    [apiBaseUrl, state.nodes, state.selectedNodeIds, boardName],
  );

  // ─── Board-wide actions (board menu, export button, command palette) ──────
  const exportPng = () => {
    if (!stageRef) return;
    void exportCanvasAsImage(stageRef, selectedNodes.length > 0 ? selectedNodes : state.nodes);
  };
  const clearBoard = () => {
    if (state.nodes.length === 0) dispatch({ type: "CLEAR_CANVAS" });
    else setClearConfirmOpen(true);
  };
  const runBoardCommand = (id: string, at?: { x: number; y: number }) => {
    // Where a new item goes: under the pointer if the command was asked for there, else mid-view.
    const rect = containerRef.current?.getBoundingClientRect();
    const screenPoint = at && rect
      ? { x: at.x - rect.left, y: at.y - rect.top }
      : { x: (leftInset + dimensions.width - chatInset) / 2, y: dimensions.height / 2 };
    const boardPoint = screenToBoard(screenPoint, state.viewport);
    switch (id) {
      case "focus-prompt":
        document.querySelector<HTMLTextAreaElement>("[data-canvas-prompt]")?.focus();
        break;
      case "toggle-library":
        setLibraryOpen((open) => !open);
        break;
      case "toggle-chat":
        setChatOpen((open) => !open);
        break;
      case "export-html":
        void handleExport("html");
        break;
      case "export-pdf":
        void handleExport("pdf");
        break;
      case "export-png":
        exportPng();
        break;
      case "add-note": {
        const note = newStickyNote(boardPoint);
        dispatch({ type: "ADD_NODE", node: note });
        dispatch({ type: "SELECT_NODE", id: note.id });
        break;
      }
      case "add-model":
        meshDropPoint.current = boardPoint;
        meshInputRef.current?.click();
        break;
      case "add-frame": {
        const frame = newFrame(boardPoint);
        dispatch({ type: "ADD_NODE", node: frame });
        dispatch({ type: "SELECT_NODE", id: frame.id });
        break;
      }
      case "template":
        setTemplatePickerOpen(true);
        break;
      case "present":
        if (state.nodes.length > 0) setPresenting(true);
        break;
      case "fit":
        if (state.nodes.length > 0) dispatch({ type: "FIT_TO_CONTENT", containerWidth: dimensions.width, containerHeight: dimensions.height });
        break;
      case "layers":
      case "toggle-layers":
        setLayersOpen((open) => !open);
        break;
      case "minimap":
      case "toggle-minimap":
        setMinimapOn((on) => !on);
        break;
      case "snap":
      case "toggle-snap":
        dispatch({ type: "TOGGLE_SNAP_TO_GRID" });
        break;
      case "lineage":
      case "toggle-lineage":
        dispatch({ type: "TOGGLE_LINEAGE" });
        break;
      case "clear":
        clearBoard();
        break;
    }
  };
  const runBoardCommandRef = useRef(runBoardCommand);
  runBoardCommandRef.current = runBoardCommand;
  useEffect(() => {
    const onCommand = (event: Event) => {
      const detail = (event as CustomEvent<CanvasCommandDetail>).detail;
      if (detail?.id) runBoardCommandRef.current(detail.id, detail.at);
    };
    window.addEventListener(CANVAS_COMMAND_EVENT, onCommand);
    return () => window.removeEventListener(CANVAS_COMMAND_EVENT, onCommand);
  }, []);
  // ─── What can be done to the selection (bar, overflow menu, right-click) ──
  const selectionList = useMemo(
    () =>
      selectionActions(selectedNodes, {
        inpaint: Boolean(featureWorkflows?.inpaintWorkflowId),
        outpaint: Boolean(featureWorkflows?.outpaintWorkflowId),
        removeBackground: Boolean(featureWorkflows?.rembgWorkflowId),
        upscale: Boolean(upscaleTool && tools.models.upscale),
        exportPng: Boolean(stageRef),
      }),
    [selectedNodes, featureWorkflows, upscaleTool, tools.models.upscale, stageRef],
  );
  const openActionIds = useMemo(() => {
    const open = new Set<SelectionActionId>();
    if (toolMenuOpen) open.add("tools");
    if (explorePopoverOpen) open.add("variations");
    if (orbitingNodeId) open.add("orbit");
    return open;
  }, [toolMenuOpen, explorePopoverOpen, orbitingNodeId]);

  // Orbiting belongs to the one selected model: it ends when the selection moves on.
  useEffect(() => {
    if (orbitingNodeId && singleSelectedNode?.id !== orbitingNodeId) setOrbitingNodeId(null);
  }, [orbitingNodeId, singleSelectedNode?.id]);

  /**
   * Make a picture of a 3D model from its current view and put it beside the
   * model as an ordinary image, selected, so the next prompt uses it as its
   * reference. This is how 3D enters a generation: models take images, not meshes.
   */
  const renderMeshView = async (node: CanvasNode) => {
    const url = resolvedAssetUrl(apiBaseUrl, node);
    if (!url) return;
    setNotice("Rendering the view…");
    try {
      const picture = await renderMeshPicture(url, lookOf(node), { width: node.width, height: node.height });
      const id = crypto.randomUUID();
      const base = {
        id,
        x: Math.round(node.x + node.width + 24),
        y: node.y,
        width: node.width,
        height: node.height,
        naturalWidth: picture.width,
        naturalHeight: picture.height,
        zIndex: 0,
        sourceNodeId: node.id,
        caption: node.title ? `${node.title} · view` : "3D view",
      };
      let stored: Partial<CanvasNode> = { src: picture.dataUrl };
      try {
        // Stored in the library so it survives a restart and can be sent to a model.
        const generation = await importMedia(apiBaseUrl, picture.dataUrl, `${node.title ?? "3D model"} view.png`);
        const asset = primaryAsset(generation);
        if (asset) stored = { src: assetUrl(asset), asset, generationId: generation.id };
      } catch {
        // Outside the desktop app the picture still works for this session.
      }
      dispatch({ type: "ADD_NODE", node: { ...base, ...stored } });
      dispatch({ type: "SELECT_NODE", id });
      setNotice("View rendered. It is selected, so your next prompt uses it as the reference.");
    } catch (err) {
      setNotice(null);
      setActionError(extractError(err, "The view could not be rendered."));
    }
  };
  const runSelectionAction = (id: SelectionActionId) => {
    const ids = selectedNodes.map((node) => node.id);
    const node = singleSelectedNode;
    switch (id) {
      case "play":
        if (node) setPlayingNodeId(node.id);
        break;
      case "orbit":
        if (node) setOrbitingNodeId((current) => (current === node.id ? null : node.id));
        break;
      case "render-view":
        if (node) void renderMeshView(node);
        break;
      case "reset-view":
        if (node) dispatch({ type: "UPDATE_NODE", id: node.id, updates: { meshView: undefined, meshLight: undefined } });
        break;
      case "fix-orientation":
        if (node) dispatch({ type: "UPDATE_NODE", id: node.id, updates: { meshOrientation: nextOrientation(node.meshOrientation) } });
        break;
      case "tools":
        setExplorePopoverOpen(false);
        setToolMenuOpen((open) => !open);
        break;
      case "variations":
        setToolMenuOpen(false);
        setExplorePopoverOpen((open) => !open);
        break;
      case "crop":
      case "inpaint":
      case "outpaint":
        dispatch({ type: "SET_EDIT_MODE", mode: id });
        break;
      case "upscale":
        if (node && upscaleTool) {
          void tools.runTool(upscaleTool, node).then((result) => {
            if (!result.ok) setActionError(result.error);
          });
        }
        break;
      case "remove-background":
        if (node) handleRemoveBackground(node);
        break;
      case "align":
        setAlignOpen(true);
        break;
      case "history":
        if (node?.generationId) {
          setOpenHistory({ id: node.generationId, assetId: node.asset?.id });
          setLibraryOpen(true);
        }
        break;
      case "retry":
        if (node) void retry(node).catch((err) => setActionError(extractError(err, "Retry failed.")));
        break;
      case "reuse-settings":
        if (node?.generationId) {
          void getGeneration(node.generationId).then((entry) => {
            if (!entry || !runnableWorkflows(workflows, providerStatus).some((w) => w.id === entry.workflowUsed)) {
              setActionError("The saved workflow is unavailable. Your prompt and model were left unchanged.");
              return;
            }
            setComposerSeed(rerunSeed(entry, Date.now()));
          }).catch((err) => setActionError(extractError(err, "Could not load settings.")));
        }
        break;
      case "copy-prompt":
        if (node?.prompt) {
          void navigator.clipboard.writeText(node.prompt).then(
            () => setNotice("Prompt copied."),
            () => setActionError("Could not copy the prompt."),
          );
        }
        break;
      case "zoom":
        dispatch({ type: "FIT_TO_SELECTION", ids, containerWidth: dimensions.width, containerHeight: dimensions.height });
        break;
      case "duplicate":
        if (ids.length === 1) dispatch({ type: "DUPLICATE_NODE", id: ids[0]! });
        else dispatch({ type: "DUPLICATE_NODES", ids });
        break;
      case "front":
        if (ids.length === 1) dispatch({ type: "BRING_TO_FRONT", id: ids[0]! });
        else dispatch({ type: "BRING_TO_FRONT_BATCH", ids });
        break;
      case "back":
        if (ids.length === 1) dispatch({ type: "SEND_TO_BACK", id: ids[0]! });
        else dispatch({ type: "SEND_TO_BACK_BATCH", ids });
        break;
      case "lock":
        dispatch({ type: "TOGGLE_LOCK", ids });
        break;
      case "download":
        if (node?.src) {
          const link = document.createElement("a");
          link.href = node.src;
          link.download =
            node.type === "mesh"
              ? `${node.title ?? "model"}.${meshFormatOf(node.src) ?? "glb"}`
              : `canvas-image-${node.id.slice(0, 8)}.png`;
          link.click();
        }
        break;
      case "export-png":
        exportPng();
        break;
      case "export-html":
        void handleExport("html");
        break;
      case "export-pdf":
        void handleExport("pdf");
        break;
      case "delete":
        dispatch({ type: "REMOVE_NODES", ids });
        break;
    }
  };

  useEffect(() => {
    if (!actionError) return;
    const timer = setTimeout(() => setActionError(null), 6000);
    return () => clearTimeout(timer);
  }, [actionError]);

  // Refresh the library whenever another generation finishes.
  const libraryCenter = {
    x: ((LIBRARY_WIDTH + Math.max(LIBRARY_WIDTH + 1, dimensions.width - chatInset)) / 2 - state.viewport.x) / state.viewport.scale,
    y: (dimensions.height / 2 - state.viewport.y) / state.viewport.scale,
  };
  const succeededCount = useMemo(() => history.filter((g) => g.status === "succeeded").length, [history]);


  return (
    <div className="relative flex h-full min-h-0 flex-1">
      {/* Main canvas area. Dragging here moves, pans, orbits or lassos; it must
          never start a text selection across the board's labels and overlays.
          Panels with text worth copying (library, agent chat) opt back in. */}
      <div
        data-canvas-bounds
        className="relative flex min-w-0 flex-1 select-none flex-col"
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* Drop indicator */}
        {dragOver && (
          <div className="pointer-events-none absolute inset-0 z-50 border-4 border-dashed border-zinc-400 bg-zinc-100/10" />
        )}

        <section className="sr-only focus-within:not-sr-only focus-within:absolute focus-within:left-3 focus-within:top-14 focus-within:z-50 focus-within:max-h-64 focus-within:overflow-auto focus-within:rounded-lg focus-within:bg-white focus-within:p-3 focus-within:shadow-lg dark:focus-within:bg-zinc-900" aria-label="Canvas objects">
          <h2 className="text-sm font-semibold">Canvas objects</h2>
          {state.nodes.length === 0 ? <p className="text-xs">No objects</p> : (
            <ul className="mt-2 space-y-1">
              {state.nodes.map((node, index) => (
                <li key={node.id}>
                  <button type="button" onClick={() => dispatch({ type: "SELECT_NODE", id: node.id })} aria-pressed={state.selectedNodeIds.has(node.id)} className="rounded px-2 py-1 text-left text-xs focus:ring-2 focus:ring-zinc-500">
                    {node.type ?? "image"} object {index + 1}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Top edge: the board and library on the left, drawing tools in the middle, export on the right */}
        <div className="absolute left-3 top-3 z-20">
          <BoardControls
            boardName={boardName}
            menu={{ hasNodes: state.nodes.length > 0, layersOpen, minimapOn, snapToGrid: state.snapToGrid, showLineage: state.showLineage }}
            onSelect={(id: BoardMenuId) => runBoardCommand(id)}
            libraryOpen={libraryOpen}
            onToggleLibrary={() => setLibraryOpen((open) => !open)}
          />
        </div>
        <div className="absolute left-1/2 top-3 z-20 -translate-x-1/2">
          <CanvasToolbar containerWidth={dimensions.width} containerHeight={dimensions.height} drawColor={drawColor} drawWidth={drawWidth} onDrawColorChange={setDrawColor} onDrawWidthChange={setDrawWidth} />
        </div>
        <div className="absolute right-3 top-3 z-20 flex items-center gap-2">
          {!loading && (
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400" role="status" aria-live="polite">
              {saveError ? (
                <button type="button" onClick={retrySave} className="text-red-600 hover:underline dark:text-red-400">
                  Save failed · Retry
                </button>
              ) : saving ? "Saving…" : null}
            </div>
          )}
          <ExportButton
            scope={state.selectedNodeIds.size > 0 ? "selection" : "board"}
            disabled={state.nodes.length === 0}
            onExport={(format) => runBoardCommand(`export-${format}`)}
          />
        </div>

        {/* Canvas */}
        <div ref={containerRef} className="min-h-0 flex-1">
          {dimensions.width > 0 && dimensions.height > 0 && (
            <InfiniteCanvas
              width={dimensions.width}
              height={dimensions.height}
              apiBaseUrl={apiBaseUrl}
              locked={state.editMode !== "select" && state.editMode !== "connect" && state.editMode !== "draw"}
              onContextMenu={handleContextMenu}
              onEmptyContextMenu={(point) => {
                setContextMenu(null);
                window.dispatchEvent(new CustomEvent(PALETTE_OPEN_EVENT, { detail: point }));
              }}
              onEmptyDblClick={() => {
                if (state.editMode === "select") setLibraryOpen(true);
              }}
              editingNodeId={editingNodeId}
              onDragDelta={handleDragDelta}
              onStageRef={setStageRef}
              drawColor={drawColor}
              drawWidth={drawWidth}
              selectedConnectorId={selectedConnectorId}
              onConnectorSelect={setSelectedConnectorId}
              playingNodeId={playingNodeId}
              orbitingNodeId={orbitingNodeId}
              onNodeDblClick={(nodeId) => {
                const n = state.nodes.find((nd) => nd.id === nodeId);
                if (!n) return;
                if (n.type === "text" || n.type === "frame") {
                  setEditingNodeId(nodeId);
                } else if (n.type === "video" || n.type === "audio") {
                  dispatch({ type: "SELECT_NODE", id: nodeId });
                  if (n.src && !n.loadingStatus) setPlayingNodeId(nodeId);
                } else if (n.type === "mesh") {
                  dispatch({ type: "SELECT_NODE", id: nodeId });
                  if (n.src && !n.loadingStatus && !n.locked) setOrbitingNodeId(nodeId);
                } else if (n.type && n.type !== "image") {
                  // Shapes and drawings have nothing to crop.
                  dispatch({ type: "SELECT_NODE", id: nodeId });
                } else {
                  dispatch({ type: "SELECT_NODE", id: nodeId });
                  dispatch({ type: "SET_EDIT_MODE", mode: "crop" });
                }
              }}
            />
          )}

          {/* Initial load overlay, centred in the canvas the side panels leave visible */}
          {loading && (
            <div className="pointer-events-none absolute inset-y-0 z-30 flex items-center justify-center" style={{ left: leftInset, right: chatInset }}>
              <div className="flex flex-col items-center gap-3 rounded-xl border border-zinc-200 bg-white px-8 py-6 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-zinc-300 border-t-zinc-500 dark:border-zinc-600 dark:border-t-zinc-400" />
                <span className="text-sm font-medium text-zinc-500 dark:text-zinc-400">Loading canvas...</span>
              </div>
            </div>
          )}

          {/* Empty canvas hint */}
          {!loading && state.nodes.length === 0 && !canvasHintDismissed && (
            <div className="pointer-events-none absolute inset-y-0 z-20 flex items-center justify-center" style={{ left: leftInset, right: chatInset }}>
              <div className="pointer-events-auto flex max-w-xs flex-col gap-2 rounded-xl border border-zinc-200 bg-white px-6 py-5 text-center shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
                <p className="text-sm text-zinc-600 dark:text-zinc-300">
                  Describe what you want in the bar below and it lands here. Select a result to edit it, relight it, or turn it into video.
                </p>
                <p className="text-xs text-zinc-400 dark:text-zinc-500">
                  You can also drop in your own images, video and audio.
                </p>
                <button
                  type="button"
                  onClick={() => setCanvasHintDismissed(true)}
                  className="mt-1 self-end rounded-md px-3 py-1 text-xs font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Library drawer */}
        {libraryOpen && (
          <div className="pointer-events-none absolute inset-y-0 left-0 z-30 flex pb-3 pl-3 pt-14">
            <LibraryDrawer
              apiBaseUrl={apiBaseUrl}
              assetUrl={assetUrl}
              workflows={workflows}
              refreshKey={succeededCount}
              openHistory={openHistory}
              showLineage={state.showLineage}
              onToggleLineage={() => dispatch({ type: "TOGGLE_LINEAGE" })}
              runnable={tools.runnable}
              onPlaceComparison={async (items, title) => {
                if (!items.length) return;
                const { frame, children } = comparisonFrame(items, title, state.nodes, state.viewport, assetUrl);
                dispatch({ type: "ADD_NODE", node: frame });
                for (const node of children) dispatch({ type: "ADD_NODE", node, transient: true });
                setLibraryOpen(false);
                dispatch({ type: "SELECT_NODE", id: frame.id });
                dispatch({ type: "FIT_TO_SELECTION", ids: [frame.id], containerWidth: dimensions.width, containerHeight: dimensions.height });
              }}
              threadControls={threadStore && {
                store: threadStore, history,
                onContinue: async (saved, latest) => {
                  const last = saved?.turns.at(-1);
                  const workflow = tools.runnable.find((w) => w.id === last?.workflowId);
                  if (last && !workflow) throw new Error("The last model is unavailable. Check its provider in Settings.");
                  if (latest && workflow?.supportsImageInput) {
                    const existing = state.nodes.find((n) => !n.hidden && n.asset?.id === latest.asset.id);
                    const id = existing?.id ?? await placeLibraryItem(latest, libraryCenter);
                    selectImage(id);
                  } else if (saved) {
                    dispatch({ type: "SELECT_NODE", id: null });
                  }
                  thread.enter(saved?.id ?? "");
                  setComposerSeed({ key: Date.now(), edit: true, prompt: "", workflowId: last?.workflowId, providerModelId: last?.providerModelId });
                  setLibraryOpen(false);
                },
              }}
              pipelines={{
                runnable: tools.runnable,
                selectedImageId: singleSelectedNode && isReferenceCandidate(singleSelectedNode) ? singleSelectedNode.id : undefined,
                running: pipeline.running,
                onRun: (saved, useSelection) => {
                  pipeline.start(saved, useSelection ? singleSelectedNode ?? undefined : undefined);
                  setLibraryOpen(false);
                },
              }}
              onReplay={(generation, workflow, prompt, seed) => replay(generation, workflow, prompt, seed, singleSelectedNode ?? undefined)}
              onEdit={async (item) => {
                const existing = state.nodes.find((node) => !node.hidden && node.asset?.id === item.asset.id);
                const id = existing?.id ?? await placeLibraryItem(item, libraryCenter);
                selectImage(id);
                setLibraryOpen(false);
                setComposerSeed({ key: Date.now(), prompt: "", edit: true });
              }}
              onClose={() => setLibraryOpen(false)}
              onReusePrompt={(prompt) => setComposerSeed({ key: Date.now(), prompt })}
              savedPrompts={savedPrompts}
              onSavedPromptsChange={onSavedPromptsChange}
              onPlace={(item) => {
                void placeLibraryItem(item, libraryCenter).then((nodeId) => dispatch({ type: "SELECT_NODE", id: nodeId }));
              }}
            />
          </div>
        )}

        {/* Bottom-left corner: zoom, with the layers panel or the minimap above it when switched on */}
        {dimensions.width > 0 && (
          <div className="absolute z-20" style={{ left: cornerLeft, bottom: zoomBottom }}>
            <ZoomControls containerWidth={dimensions.width} containerHeight={dimensions.height} />
          </div>
        )}
        {layersOpen && (
          <LayersPanel onClose={() => setLayersOpen(false)} containerWidth={dimensions.width} containerHeight={dimensions.height} left={cornerLeft} bottom={aboveZoom} />
        )}
        {minimapOn && !layersOpen && dimensions.width > 0 && dimensions.height > 0 && (
          <CanvasMinimap containerWidth={dimensions.width} containerHeight={dimensions.height} left={cornerLeft} bottom={aboveZoom} />
        )}

        {/* Selection bar (floating above the selected items) */}
        {selectedNodes.length > 0 && state.editMode === "select" && !isDragging && (
          <div ref={actionBarWrapperRef}>
            <NodeActionBar
              nodes={selectedNodes}
              viewport={state.viewport}
              actions={selectionList}
              onAction={runSelectionAction}
              openIds={openActionIds}
              alignOpen={alignOpen}
              onAlignOpenChange={setAlignOpen}
            />
          </div>
        )}

        {/* Explore popover (anchored below the action bar / above the selected node) */}
        {explorePopoverOpen && singleSelectedNode && singleSelectedNode.generationId && (() => {
          const bbMinY = singleSelectedNode.y;
          const bbMaxY = singleSelectedNode.y + singleSelectedNode.height;
          const bbCenterX = singleSelectedNode.x + singleSelectedNode.width / 2;
          const screenCenterX = bbCenterX * state.viewport.scale + state.viewport.x;
          const screenTopY = bbMinY * state.viewport.scale + state.viewport.y - 56;
          const screenBottomY = bbMaxY * state.viewport.scale + state.viewport.y + 12;
          const flipBelow = screenTopY < 320;
          return (
            <ExplorePopover
              anchorX={screenCenterX}
              anchorY={flipBelow ? screenBottomY : screenTopY}
              above={!flipBelow}
              onExplore={(options) => handleExplore(singleSelectedNode, options)}
              onQuickExplore={() => handleQuickExplore(singleSelectedNode)}
              onClose={() => setExplorePopoverOpen(false)}
            />
          );
        })()}

        {/* Tool menu (anchored like the explore popover) */}
        {toolMenuOpen && singleSelectedNode && state.editMode === "select" && (() => {
          const centerX = (singleSelectedNode.x + singleSelectedNode.width / 2) * state.viewport.scale + state.viewport.x;
          const topY = singleSelectedNode.y * state.viewport.scale + state.viewport.y - 56;
          const bottomY = (singleSelectedNode.y + singleSelectedNode.height) * state.viewport.scale + state.viewport.y + 12;
          const flipBelow = topY < 380;
          const half = 144 + 8;
          return (
            <ToolMenu
              apiBaseUrl={apiBaseUrl}
              tools={tools}
              node={singleSelectedNode}
              anchorX={Math.min(Math.max(centerX, half), Math.max(half, dimensions.width - half))}
              anchorY={flipBelow ? Math.min(bottomY, Math.max(60, dimensions.height - 320)) : topY}
              above={!flipBelow}
              onClose={() => setToolMenuOpen(false)}
            />
          );
        })()}

        {/* Video / audio player over the node being played */}
        {playingNodeId && (() => {
          const playing = state.nodes.find((n) => n.id === playingNodeId);
          if (!playing || !playing.src) return null;
          return (
            <MediaPlayerOverlay
              node={playing}
              viewport={state.viewport}
              apiBaseUrl={apiBaseUrl}
              onClose={() => setPlayingNodeId(null)}
            />
          );
        })()}

        {/* Orbit a 3D model in place */}
        {orbitingNodeId && (() => {
          const orbiting = state.nodes.find((n) => n.id === orbitingNodeId);
          if (!orbiting || !orbiting.src) return null;
          return (
            <MeshOrbitOverlay
              key={orbiting.id}
              node={orbiting}
              viewport={state.viewport}
              apiBaseUrl={apiBaseUrl}
              onChange={(look) => dispatch({ type: "UPDATE_NODE", id: orbiting.id, updates: look })}
              onClose={() => setOrbitingNodeId(null)}
            />
          );
        })()}

        {/* File dialog for "Add a 3D model" */}
        <input
          ref={meshInputRef}
          type="file"
          accept={MESH_ACCEPT}
          multiple
          hidden
          aria-hidden
          tabIndex={-1}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            const center = meshDropPoint.current ?? screenToBoard({ x: dimensions.width / 2, y: dimensions.height / 2 }, state.viewport);
            if (files.length > 0) importFiles(files, center);
          }}
        />

        {/* Connector action bar (floating at connector midpoint) */}
        {selectedConnectorId && (() => {
          const conn = state.connectors.find((c) => c.id === selectedConnectorId);
          if (!conn) return null;
          const fromNode = state.nodes.find((n) => n.id === conn.fromNodeId);
          const toNode = state.nodes.find((n) => n.id === conn.toNodeId);
          if (!fromNode || !toNode) return null;
          return (
            <ConnectorActionBar
              connector={conn}
              fromNode={fromNode}
              toNode={toNode}
              viewport={state.viewport}
              dispatch={dispatch}
              onDeselect={() => setSelectedConnectorId(null)}
            />
          );
        })()}

        {/* Inpaint overlay (single-select only) */}
        {singleSelectedNode && state.editMode === "inpaint" && (
          <CanvasInpaintOverlay
            node={singleSelectedNode}
            viewport={state.viewport}
            apiBaseUrl={apiBaseUrl}
            onComplete={(_src, _w, _h) => {
              if (singleSelectedNode.generationId) {
                const gen = history.find((g) => g.id === singleSelectedNode.generationId);
                pendingInpaintOps.current.set(singleSelectedNode.generationId, {
                  nodeId: singleSelectedNode.id,
                  prevAssetCount: gen?.assets.length ?? 0,
                });
              }
              dispatch({ type: "SET_EDIT_MODE", mode: "select" });
            }}
            onCancel={() => dispatch({ type: "SET_EDIT_MODE", mode: "select" })}
          />
        )}

        {/* Outpaint panel (single-select only) */}
        {singleSelectedNode && state.editMode === "outpaint" && (
          <CanvasOutpaintPanel
            node={singleSelectedNode}
            viewport={state.viewport}
            apiBaseUrl={apiBaseUrl}
            modelId={selectedModelId}
            outpaintWorkflowId={featureWorkflows?.outpaintWorkflowId ?? ""}
            onComplete={(result) => {
              const scale = Math.min(400 / result.naturalWidth, 400 / result.naturalHeight, 1);
              const skelW = Math.round(result.naturalWidth * scale);
              const skelH = Math.round(result.naturalHeight * scale);
              const skelX = singleSelectedNode.x + singleSelectedNode.width + 40;
              const skelY = singleSelectedNode.y;
              const skelId = crypto.randomUUID();

              dispatch({
                type: "ADD_NODE",
                node: {
                  id: skelId,
                  x: skelX,
                  y: skelY,
                  width: skelW,
                  height: skelH,
                  naturalWidth: result.naturalWidth,
                  naturalHeight: result.naturalHeight,
                  zIndex: 0,
                  generationId: result.generationId,
                  loadingStatus: "running",
                  loadingLabel: "Outpainting...",
                  sourceNodeId: singleSelectedNode.id,
                },
              });

              onRegisterGeneration({
                generationId: result.generationId,
                jobId: result.jobId,
                workflowId: featureWorkflows?.outpaintWorkflowId ?? "outpaint-new",
                modelId: selectedModelId,
                prompt: "outpaint",
                queuePosition: result.queuePosition,
                width: result.naturalWidth,
                height: result.naturalHeight,
              });

              dispatch({ type: "SET_EDIT_MODE", mode: "select" });
            }}
            onCancel={() => dispatch({ type: "SET_EDIT_MODE", mode: "select" })}
          />
        )}

        {/* Crop overlay (single-select only) */}
        {singleSelectedNode && state.editMode === "crop" && (
          <CanvasCropOverlay
            node={singleSelectedNode}
            viewport={state.viewport}
            apiBaseUrl={apiBaseUrl}
            onApply={(crop) => {
              const cropAspect = crop.width / crop.height;
              const currentArea = singleSelectedNode.width * singleSelectedNode.height;
              const newHeight = Math.sqrt(currentArea / cropAspect);
              const newWidth = newHeight * cropAspect;
              dispatch({
                type: "UPDATE_NODE",
                id: singleSelectedNode.id,
                updates: { crop, width: Math.round(newWidth), height: Math.round(newHeight) },
              });
              dispatch({ type: "SET_EDIT_MODE", mode: "select" });
            }}
            onReset={() => {
              const fullAspect = singleSelectedNode.naturalWidth / singleSelectedNode.naturalHeight;
              const currentArea = singleSelectedNode.width * singleSelectedNode.height;
              const newHeight = Math.sqrt(currentArea / fullAspect);
              const newWidth = newHeight * fullAspect;
              dispatch({
                type: "UPDATE_NODE",
                id: singleSelectedNode.id,
                updates: { crop: undefined, width: Math.round(newWidth), height: Math.round(newHeight) },
              });
              dispatch({ type: "SET_EDIT_MODE", mode: "select" });
            }}
            onCancel={() => dispatch({ type: "SET_EDIT_MODE", mode: "select" })}
          />
        )}

        {/* Inline text editor for sticky notes and frame titles */}
        {editingNodeId && (() => {
          const editNode = state.nodes.find((n) => n.id === editingNodeId);
          if (!editNode) return null;
          return (
            <InlineTextEditor
              editingNodeId={editingNodeId}
              node={editNode}
              viewport={state.viewport}
              dispatch={dispatch}
              onClose={() => setEditingNodeId(null)}
            />
          );
        })()}

        {/* Context menu */}
        {contextMenu && (
          <CanvasContextMenu
            actions={selectionList}
            x={contextMenu.x}
            y={contextMenu.y}
            onAction={runSelectionAction}
            onClose={() => setContextMenu(null)}
          />
        )}

        {/* Prompt bar */}
        {composerShown && (
          <CanvasComposer
            models={models}
            barHeight={composerHeight}
            apiBaseUrl={apiBaseUrl}
            workflows={workflows}
            providerStatus={providerStatus}
            selectedNodes={composerSelection}
            savedPrompts={savedPrompts}
            presets={presets}
            thread={threadStore && thread}
            onAttachImages={async (files) => {
              if (attaching || !files.length) return;
              setAttaching(true);
              try {
                const center = screenToBoard({ x: dimensions.width / 2, y: dimensions.height / 2 }, state.viewport);
                if (!await attachImages(files, center)) setActionError("Some images could not be attached. Check the selection before generating.");
              } catch (error) {
                setActionError(extractError(error, "Could not attach the images."));
              } finally {
                setAttaching(false);
              }
            }}
            run={thread.submit}
            busy={generationBusy || attaching || thread.waiting}
            rightInset={chatInset}
            leftInset={leftInset}
            sidePadding={sidePadding}
            onHeightChange={setComposerHeight}
            seed={composerSeed}
          />
        )}

        {/* Tool / chain status */}
        {(actionError || notice || pipeline.message || tools.chainStatus) && (
          <div
            role="status"
            className="absolute left-1/2 top-14 z-30 flex max-w-md -translate-x-1/2 items-center gap-2 rounded-lg border border-zinc-200 bg-white py-1.5 pl-3 pr-1.5 text-xs text-zinc-700 shadow-lg dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
          >
            <span className={`min-w-0 break-words ${actionError ? "text-red-600 dark:text-red-400" : ""}`}>{actionError ?? notice ?? (pipeline.message || tools.chainStatus)}</span>
            {pipeline.running && !actionError && !notice ? (
              <button type="button" onClick={pipeline.stop} className="shrink-0 font-medium hover:underline">Stop workflow</button>
            ) : <button
              type="button"
              aria-label="Dismiss"
              onClick={() => { setActionError(null); setNotice(null); tools.clearChainStatus(); if (!pipeline.running) pipeline.dismiss(); }}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
            >
              <TbX size={12} />
            </button>}
          </div>
        )}

        {/* Chat toggle. The open panel has its own close button, so this only shows while it is closed. */}
        {!chatOpen && (
          <button
            onClick={() => setChatOpen(true)}
            className="absolute bottom-4 right-4 z-30 flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 shadow-xs transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            title="Open the canvas agent"
            aria-label="Open the canvas agent"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            Agent
          </button>
        )}
      </div>

      {/* Presentation mode overlay */}
      {presenting && (
        <PresentationMode onExit={() => setPresenting(false)} containerWidth={dimensions.width} containerHeight={dimensions.height} />
      )}

      {/* Template picker modal */}
      {templatePickerOpen && (
        <TemplatePicker
          containerWidth={dimensions.width}
          containerHeight={dimensions.height}
          onClose={() => setTemplatePickerOpen(false)}
        />
      )}

      <ConfirmDialog
        isOpen={clearConfirmOpen}
        title="Clear board"
        message="Clear everything from this board? You can undo this until you close the board."
        confirmLabel="Clear"
        onConfirm={() => {
          setClearConfirmOpen(false);
          dispatch({ type: "CLEAR_CANVAS" });
        }}
        onCancel={() => setClearConfirmOpen(false)}
      />

      {/* Chat panel (floating overlay) */}
      {chatUsed.current && (
        <div ref={chatWrapperRef} className="pointer-events-none absolute inset-y-0 right-0 z-20 flex pb-3 pr-3 pt-14" style={{ visibility: chatOpen ? undefined : "hidden" }}>
          <ChatPanel
            apiBaseUrl={apiBaseUrl}
            canvasWorkflowId={activeWorkflowId}
            selectedModelId={selectedModelId}
            models={models}
            workflows={subWorkflows}
            assetUrl={assetUrl}
            onRegisterGeneration={onRegisterGeneration}
            onLoadingNode={(action, data) => {
              if (action === "add") {
                dispatch({ type: "ADD_NODE", node: data as any });
              } else if (action === "update") {
                // Loading-status churn folds into the skeleton's ADD_NODE undo entry.
                dispatch({ type: "UPDATE_NODE", id: data.id, updates: data.updates, transient: true });
              }
            }}
            onClose={() => setChatOpen(false)}
            runGeneration={runGeneration}
            tools={tools}
            activeEngine={activeEngine}
            engines={availableEngines}
            onEngineChange={setActiveEngine}
            pinnedReplicateModels={pinnedReplicateModels}
            onPinReplicateModel={onPinReplicateModel}
            onUnpinReplicateModel={onUnpinReplicateModel}
          />
        </div>
      )}
    </div>
  );
}

export function CanvasWorkspace(props: CanvasWorkspaceProps) {
  return (
    <CanvasProvider apiBaseUrl={props.apiBaseUrl} canvasId={props.canvasId} currentUser={props.currentUser}>
      <CanvasWorkspaceInner {...props} />
    </CanvasProvider>
  );
}
