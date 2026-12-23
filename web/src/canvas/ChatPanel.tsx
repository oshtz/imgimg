import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { extractError } from "../utils/extractError";
import { TbSend, TbX, TbLoader2, TbWand, TbMessagePlus, TbPlayerStop, TbAdjustmentsHorizontal, TbCube, TbRoute, TbHistory, TbTrash } from "react-icons/tb";
import { useCanvas } from "./CanvasProvider";
import { canvasReducer, type CanvasAction } from "./canvasReducer";
import { streamCanvasChat, createGeneration } from "../client";
import * as tauri from "../tauri-api";
import type { ApiBaseUrl, DiscoveredModel, WorkflowSummary, CanvasChatMessage as ApiChatMessage, CanvasNodeSummary } from "../api";
import type { Asset, Model } from "../types";
import { ProviderModelPicker } from "../components/ReplicateModelPicker";
import { MenuList, type MenuEntry } from "./chrome/MenuList";
import { useDismiss } from "./chrome/useDismiss";
import { engineLabel, modelPickerEngine } from "./chrome/engines";
import type { ChatMessage, ToolCallInfo } from "./types";
import { findFreePosition, findFreePositionsForBatch, dimensionsFromAspectRatio } from "./placement";
import { aspectRatioToSize, isAspectRatio } from "../workflows";
import type { CanvasNode } from "./types";
import { MessageBubble } from "./chat/MessageBubble";
import { LoRaPicker } from "./chat/LoRaPicker";
import { WorkflowPicker } from "./chat/WorkflowPicker";
import { ConfirmDialog } from "../components/admin/ConfirmDialog";
import { buildGenerateImageRequest, GENERATION_TOOL_NAMES, validateCanvasAgentToolArgs } from "./agentTools";
import { attachImages, hasImages, stripImages, visionCandidates, VISION_MAX_EDGE } from "./agentVision";
import { downscaledDataUrl, nodeImageDataUrl } from "./gen/referenceImages";
import type { RunRequest } from "./gen/runPlan";
import type { RunOutcome } from "./gen/useCanvasGenerate";
import { findTool } from "./tools/catalog";
import { isTargetReady } from "./tools/toolModels";
import type { CanvasTools } from "./tools/useCanvasTools";
import { stoppedAssistantContent } from "./chat/status";

type Props = {
  apiBaseUrl: ApiBaseUrl;
  canvasWorkflowId: string;
  selectedModelId: string;
  models: Model[];
  workflows: WorkflowSummary[];
  assetUrl: (asset: Asset) => string;
  onRegisterGeneration: (params: {
    generationId: string;
    jobId: string;
    workflowId: string;
    modelId: string;
    prompt: string;
    queuePosition?: number | null;
    imageInputUrl?: string | null;
    width?: number;
    height?: number;
  }) => void;
  onLoadingNode: (action: "add" | "update", data: any) => void;
  onClose: () => void;
  /** Shared generation engine: plans placement, adds placeholders, starts jobs. */
  runGeneration: (request: RunRequest) => Promise<RunOutcome>;
  /** Named tools and the models they run on. */
  tools: CanvasTools;
  activeEngine: string;
  /** Providers the agent can generate with; more than one makes it a choice. */
  engines: string[];
  onEngineChange: (engine: string) => void;
  pinnedReplicateModels: DiscoveredModel[];
  onPinReplicateModel: (model: DiscoveredModel) => void;
  onUnpinReplicateModel: (modelId: string) => void;
};

export function ChatPanel({
  apiBaseUrl,
  canvasWorkflowId,
  selectedModelId,
  models,
  workflows,
  assetUrl,
  onRegisterGeneration,
  onLoadingNode,
  onClose,
  runGeneration,
  tools,
  activeEngine,
  engines,
  onEngineChange,
  pinnedReplicateModels,
  onPinReplicateModel,
  onUnpinReplicateModel,
}: Props) {
  const { state, dispatch, canvasId } = useCanvas();
  const [inputText, setInputText] = useState("");
  const [threadListOpen, setThreadListOpen] = useState(false);
  const [threads, setThreads] = useState<{ id: string; title: string; updatedAt: string }[]>([]);
  const [loraPickerOpen, setLoraPickerOpen] = useState(false);
  const [workflowPickerOpen, setWorkflowPickerOpen] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [waitingForFirstToken, setWaitingForFirstToken] = useState(false);
  const [autoAccept, setAutoAccept] = useState(() => localStorage.getItem("imgimg.canvas.autoAccept") === "true");
  const autoAcceptRef = useRef(autoAccept);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamReaderRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const loopIterationRef = useRef(0);
  // One reply can make several board changes before React renders any of them.
  // Each needs to see the ones before it, or new items land on top of each other.
  const boardRef = useRef(state);
  boardRef.current = state;
  // Replies the agent gave, or the user answered, since this panel opened. Only
  // these are followed up, so opening an old conversation never starts work.
  const liveMessageIds = useRef(new Set<string>());
  /** First frame made by each reply; images from the same reply go into it. */
  const frameByMessage = useRef(new Map<string, string>());
  // Map generationId → frameId for auto-parenting generated images into frames
  const pendingFrameForGenRef = useRef<Map<string, string>>(new Map());
  // Enough automatic steps to carry a brief through plan → generate → edit → arrange.
  const MAX_LOOP_ITERATIONS = 8;
  // Whether the agent is shown the selected images, and the images for the turn in progress.
  const [seeImages, setSeeImages] = useState(() => localStorage.getItem("imgimg.canvas.agentVision") !== "false");
  useEffect(() => {
    localStorage.setItem("imgimg.canvas.agentVision", String(seeImages));
  }, [seeImages]);
  const turnImagesRef = useRef<{ nodeId: string; dataUrl: string }[]>([]);
  const visionNodes = useMemo(
    () => visionCandidates(state.nodes, state.selectedNodeIds),
    [state.nodes, state.selectedNodeIds],
  );
  const [loopStep, setLoopStep] = useState(0);
  const [panelWidth, setPanelWidth] = useState(() => {
    const saved = localStorage.getItem("imgimg.canvas.chatPanelWidth");
    return saved ? Math.max(280, Math.min(700, Number(saved))) : 380;
  });
  const TEXT_SIZES = [11, 12, 13, 14, 15, 16] as const;
  const [textSize, setTextSize] = useState(() => {
    const saved = localStorage.getItem("imgimg.canvas.chatTextSize");
    return saved ? Math.max(11, Math.min(16, Number(saved))) : 13;
  });
  const [showToolDetails, setShowToolDetails] = useState(() => localStorage.getItem("imgimg.canvas.showToolDetails") !== "false");
  const resizingRef = useRef(false);
  const [confirmNewThread, setConfirmNewThread] = useState(false);

  // Everything that tunes the agent rather than talks to it lives in one menu.
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsRef = useRef<HTMLDivElement>(null);
  useDismiss(optionsOpen, optionsRef, () => setOptionsOpen(false));
  const optionEntries: MenuEntry[] = [
    ...(engines.length > 1
      ? [
          { kind: "heading" as const, id: "heading-engine", label: "Generate with" },
          ...engines.map((engine) => ({ id: `engine:${engine}`, label: engineLabel(engine), checked: engine === activeEngine })),
          { kind: "separator" as const, id: "sep-engine" },
        ]
      : []),
    {
      id: "workflows",
      label: "Workflows the agent may use…",
      hint: state.pinnedWorkflowIds.length > 0 ? `${state.pinnedWorkflowIds.length} chosen` : "All of them",
    },
    ...(activeEngine === "comfyui"
      ? [{ id: "loras", label: "LoRA models…", hint: state.pinnedModelIds.length > 0 ? `${state.pinnedModelIds.length} chosen` : "None" }]
      : []),
    { kind: "separator" as const, id: "sep-behaviour" },
    { id: "auto-accept", label: "Generate without asking first", checked: autoAccept },
    { id: "see-images", label: "Let the agent see selected images", checked: seeImages },
    { kind: "separator" as const, id: "sep-display" },
    { id: "tool-details", label: "Show what each step did", checked: showToolDetails },
    { id: "text-size", label: "Text size", hint: `${textSize}px · click to change` },
  ];
  const runOption = (id: string) => {
    if (id.startsWith("engine:")) {
      const engine = id.slice("engine:".length);
      if (engine !== activeEngine) {
        // A model belongs to one provider; it cannot follow the switch.
        dispatch({ type: "SET_PROVIDER_MODEL", modelId: null });
        onEngineChange(engine);
      }
    } else if (id === "workflows") {
      setOptionsOpen(false);
      setLoraPickerOpen(false);
      setThreadListOpen(false);
      setWorkflowPickerOpen(true);
    } else if (id === "loras") {
      setOptionsOpen(false);
      setWorkflowPickerOpen(false);
      setThreadListOpen(false);
      setLoraPickerOpen(true);
    } else if (id === "auto-accept") {
      setAutoAccept((current) => !current);
    } else if (id === "see-images") {
      setSeeImages((current) => !current);
    } else if (id === "tool-details") {
      const next = !showToolDetails;
      setShowToolDetails(next);
      localStorage.setItem("imgimg.canvas.showToolDetails", String(next));
    } else if (id === "text-size") {
      const next = TEXT_SIZES[(TEXT_SIZES.indexOf(textSize as (typeof TEXT_SIZES)[number]) + 1) % TEXT_SIZES.length]!;
      setTextSize(next);
      localStorage.setItem("imgimg.canvas.chatTextSize", String(next));
    }
  };
  const pickerEngine = modelPickerEngine(activeEngine);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const maxStepsNotifiedRef = useRef(false);

  useEffect(() => {
    autoAcceptRef.current = autoAccept;
    localStorage.setItem("imgimg.canvas.autoAccept", String(autoAccept));
  }, [autoAccept]);

  // Track whether the user is pinned to the bottom of the message list, so we
  // don't yank them back down when they've scrolled up to read while streaming.
  const handleMessagesScroll = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  // Auto-scroll to bottom on new messages, but only if already near the bottom.
  useEffect(() => {
    if (stickToBottomRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [state.chatMessages]);

  // Auto-save current thread to DB (debounced)
  const pendingThreadSave = useRef<(() => void) | null>(null);
  const savedMessages = useRef<ChatMessage[] | null>(null);
  useEffect(() => {
    pendingThreadSave.current = null;
    if (!canvasId || state.chatMessages.length === 0 || streaming || savedMessages.current === state.chatMessages) return;
    const save = () => {
      pendingThreadSave.current = null;
      savedMessages.current = state.chatMessages;
      // A board remembers its messages but not their thread. The first message's
      // id is the same every time, so reopening a board does not save a copy.
      const threadId = state.activeThreadId || state.chatMessages[0]!.id;
      // Derive title from first user message
      const firstUser = state.chatMessages.find((m) => m.role === "user");
      const title = firstUser?.content?.slice(0, 60) || "New Thread";
      if (!state.activeThreadId) {
        dispatch({ type: "SET_ACTIVE_THREAD", threadId });
      }
      tauri.saveChatThread({ id: threadId, canvasId, title, messages: state.chatMessages as any }).catch(() => {});
    };
    pendingThreadSave.current = save;
    const timer = setTimeout(save, 1500);
    return () => clearTimeout(timer);
  }, [state.chatMessages, state.activeThreadId, canvasId, streaming, dispatch]);

  // Load thread list when panel opens
  const refreshThreadList = useCallback(() => {
    if (!canvasId) return;
    tauri.listChatThreads(canvasId).then(setThreads).catch(() => {});
  }, [canvasId]);

  useEffect(() => {
    if (threadListOpen) refreshThreadList();
  }, [threadListOpen, refreshThreadList]);

  // Auto-resize textarea
  const resizeTextarea = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
  }, []);

  // Build a summary of what's on the canvas for agent context
  const buildCanvasContext = useCallback((): CanvasNodeSummary[] => {
    // First entry is a synthetic "viewport" node so the agent knows the visible area
    const vp = state.viewport;
    const vpW = (typeof window !== "undefined" ? window.innerWidth : 1200) / vp.scale;
    const vpH = (typeof window !== "undefined" ? window.innerHeight : 800) / vp.scale;
    const viewportSummary: CanvasNodeSummary = {
      id: "__viewport__",
      type: "viewport",
      width: Math.round(vpW),
      height: Math.round(vpH),
      x: Math.round(-vp.x / vp.scale),
      y: Math.round(-vp.y / vp.scale),
    };

    return [viewportSummary, ...state.nodes.map((n) => ({
      id: n.id,
      type: n.type || "image",
      prompt: n.prompt,
      assetType: n.asset?.type,
      src: n.src || undefined,
      width: n.width,
      height: n.height,
      x: n.x,
      y: n.y,
      text: n.text,
      title: n.title,
      parentFrameId: n.parentFrameId,
      locked: n.locked || undefined,
      caption: n.caption,
      selected: state.selectedNodeIds.has(n.id) || undefined,
      status: n.loadingStatus && n.loadingStatus !== "failed" ? ("generating" as const) : undefined,
    }))];
  }, [state.nodes, state.viewport, state.selectedNodeIds]);

  // Build conversation history for the API (excluding tool call UI state).
  // Caps at MAX_API_MESSAGES to prevent unbounded context growth.
  const MAX_API_MESSAGES = 80;

  const buildApiMessages = useCallback((source: ChatMessage[] = state.chatMessages): ApiChatMessage[] => {
    const msgs: ApiChatMessage[] = [];
    for (const m of source) {
      if (m.role === "user") {
        msgs.push({ role: "user", content: m.content });
      } else if (m.role === "assistant") {
        // Providers refuse a tool call that has no result, so leave out the unanswered
        // ones and any that were cut short when the app closed.
        const toolCalls = m.toolCalls
          ?.filter((tc) => tc.status === "completed" || tc.status === "failed" || tc.status === "rejected")
          .map((tc) => ({
            id: tc.id,
            type: "function" as const,
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
          }));
        if (!m.content && !toolCalls?.length) continue;
        msgs.push({
          role: "assistant",
          content: m.content || null,
          ...(toolCalls && toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        });
        // Add tool results for all resolved tool calls (including rejections)
        if (m.toolCalls) {
          for (const tc of m.toolCalls) {
            if (tc.status === "completed" || tc.status === "failed") {
              msgs.push({
                role: "tool",
                content: tc.result
                  ? JSON.stringify(tc.result)
                  : tc.status === "failed" ? "Tool execution failed" : "Tool executed successfully",
                tool_call_id: tc.id,
              });
            } else if (tc.status === "rejected") {
              // Inform the agent that the user rejected this tool call
              msgs.push({
                role: "tool",
                content: JSON.stringify({ rejected: true, reason: "User declined this generation. Adjust your approach or ask what they would prefer instead." }),
                tool_call_id: tc.id,
              });
            }
          }
        }
      }
    }

    // Cap the number of messages sent to avoid hitting context limits.
    // Keep the most recent messages, ensuring we don't break tool_call / tool pairs.
    if (msgs.length > MAX_API_MESSAGES) {
      let startIdx = msgs.length - MAX_API_MESSAGES;
      // Ensure we don't start in the middle of a tool result sequence —
      // skip forward to the next user or assistant message without tool_call_id.
      while (startIdx < msgs.length && msgs[startIdx].role === "tool") {
        startIdx++;
      }
      return msgs.slice(startIdx);
    }

    return msgs;
  }, [state.chatMessages]);

  // Handle tool call approval — dispatches to the right handler based on tool name
  const handleApproveToolCall = useCallback(
    async (messageId: string, toolCall: ToolCallInfo, precomputedPos?: { x: number; y: number }) => {
      liveMessageIds.current.add(messageId);
      dispatch({
        type: "UPDATE_TOOL_CALL_STATUS",
        messageId,
        toolCallId: toolCall.id,
        status: "executing",
      });

      const args = toolCall.arguments;
      let loadingNodeIdToRemove: string | null = null;
      const { nodes, viewport } = boardRef.current;
      const change = (action: CanvasAction) => {
        boardRef.current = canvasReducer(boardRef.current, action);
        dispatch(action);
      };
      const validationContext = { workflows, nodes };

      try {
        switch (toolCall.name) {
          case "generate_image": {
            const request = buildGenerateImageRequest({
              args,
              workflows,
              selectedModelId,
              activeEngine,
              selectedProviderModelId: state.selectedProviderModelId,
            });
            if (!request.ok) throw new Error(request.error);

            const pendingId = crypto.randomUUID();
            loadingNodeIdToRemove = pendingId;
            const { workflowId, prompt, aspectRatio, modelId, providerOverrides } = request.value;

            const { width: skelW, height: skelH } = dimensionsFromAspectRatio(aspectRatio);
            const pos = precomputedPos ?? findFreePosition(nodes, viewport, skelW, skelH);

            const placeholder = {
              id: pendingId,
              x: pos.x,
              y: pos.y,
              width: skelW,
              height: skelH,
              naturalWidth: skelW,
              naturalHeight: skelH,
              zIndex: 0,
              loadingStatus: "queued",
              loadingLabel: prompt.slice(0, 60),
            } satisfies CanvasNode;
            boardRef.current = canvasReducer(boardRef.current, { type: "ADD_NODE", node: placeholder });
            onLoadingNode("add", placeholder);

            const size = aspectRatio && isAspectRatio(aspectRatio) ? aspectRatioToSize(aspectRatio) : null;

            const result = await createGeneration(apiBaseUrl, {
              modelId,
              prompt,
              workflowId,
              width: size?.width,
              height: size?.height,
              aspectRatio,
              ...providerOverrides,
            });

            onRegisterGeneration({
              generationId: result.generationId,
              jobId: result.jobId,
              workflowId,
              modelId,
              prompt,
              queuePosition: result.queuePosition,
              width: size?.width,
              height: size?.height,
            });

            dispatch({
              type: "UPDATE_TOOL_CALL_STATUS",
              messageId,
              toolCallId: toolCall.id,
              status: "completed",
              result: { generationId: result.generationId, nodeId: pendingId },
            });

            // Check if a create_frame in the same message created a frame — auto-parent this generation's images to it
            const frameId = frameByMessage.current.get(messageId)
              ?? state.chatMessages.find((m) => m.id === messageId)?.toolCalls
                ?.find((tc) => tc.name === "create_frame" && tc.result?.nodeId)?.result?.nodeId;
            if (frameId) pendingFrameForGenRef.current.set(result.generationId, frameId);

            onLoadingNode("update", {
              id: pendingId,
              updates: { loadingStatus: "running", generationId: result.generationId },
            });
            loadingNodeIdToRemove = null;
            return; // early return to skip the generic completed dispatch below
          }

          case "edit_image":
          case "apply_tool":
          case "generate_video": {
            const validation = validateCanvasAgentToolArgs(toolCall.name, args, validationContext);
            if (!validation.ok) throw new Error(validation.error);
            const value = validation.value;
            const nodeById = (id: string) => nodes.find((n) => n.id === id)!;
            let outcome: Awaited<ReturnType<CanvasTools["runTool"]>>;

            if (toolCall.name === "apply_tool") {
              const tool = findTool(value.tool_id as string)!;
              outcome = await tools.runTool(tool, nodeById(value.node_id as string), value.variant_ids as string[] | undefined);
            } else if (toolCall.name === "edit_image") {
              const target = tools.models.edit;
              if (!isTargetReady(target)) {
                throw new Error("No image-editing model is set. Ask the user to pick one under Tools → models (select an image, open Tools, click the gear).");
              }
              outcome = await runGeneration({
                prompt: value.instruction as string,
                targets: [target],
                aspectRatio: value.aspect_ratio as string | undefined,
                referenceNodes: (value.node_ids as string[]).map(nodeById),
                toolId: "edit",
              });
            } else {
              const target = tools.models.video;
              if (!isTargetReady(target)) {
                throw new Error("No video model is set. Ask the user to pick one under Tools → models (select an image, open Tools, click the gear).");
              }
              const referenceId = value.reference_node_id as string | undefined;
              outcome = await runGeneration({
                prompt: value.prompt as string,
                targets: [target],
                aspectRatio: value.aspect_ratio as string | undefined,
                referenceNodes: referenceId ? [nodeById(referenceId)] : [],
              });
            }

            if (!outcome.ok) throw new Error(outcome.error);
            if (outcome.started === 0) throw new Error("The generation could not be started. Check the provider in Settings.");
            dispatch({
              type: "UPDATE_TOOL_CALL_STATUS",
              messageId,
              toolCallId: toolCall.id,
              status: "completed",
              result: {
                generationId: outcome.generationIds[0],
                nodeId: outcome.nodeIds[0],
                nodeIds: outcome.nodeIds,
                startedCount: outcome.started,
              },
            });
            return;
          }

          case "delete_nodes": {
            const validation = validateCanvasAgentToolArgs(toolCall.name, args, validationContext);
            if (!validation.ok) throw new Error(validation.error);
            const existing = validation.value.node_ids as string[];
            change({ type: "REMOVE_NODES", ids: existing });
            dispatch({
              type: "UPDATE_TOOL_CALL_STATUS",
              messageId,
              toolCallId: toolCall.id,
              status: "completed",
              result: { success: true, deletedCount: existing.length },
            });
            return;
          }

          case "move_nodes": {
            const validation = validateCanvasAgentToolArgs(toolCall.name, args, validationContext);
            if (!validation.ok) throw new Error(validation.error);
            const moves = validation.value.moves as Array<{ node_id: string; x: number; y: number }>;
            let movedCount = 0;
            for (const move of moves) {
              change({ type: "UPDATE_NODE", id: move.node_id, updates: { x: move.x, y: move.y } });
              movedCount++;
            }
            dispatch({
              type: "UPDATE_TOOL_CALL_STATUS",
              messageId,
              toolCallId: toolCall.id,
              status: "completed",
              result: { success: true, movedCount },
            });
            return;
          }

          case "add_text_note": {
            const validation = validateCanvasAgentToolArgs(toolCall.name, args, validationContext);
            if (!validation.ok) throw new Error(validation.error);
            const validated = validation.value as { text: string; color: string; x?: number; y?: number };
            const text = validated.text;
            const noteW = 200;
            const noteH = 150;
            const pos = (validated.x != null && validated.y != null)
              ? { x: validated.x, y: validated.y }
              : findFreePosition(nodes, viewport, noteW, noteH);
            const noteId = crypto.randomUUID();
            const note: CanvasNode = {
              id: noteId,
              type: "text",
              src: "",
              x: pos.x,
              y: pos.y,
              width: noteW,
              height: noteH,
              naturalWidth: noteW,
              naturalHeight: noteH,
              zIndex: 0,
              text,
              stickyColor: validated.color as any,
            };
            change({ type: "ADD_NODE", node: note });
            dispatch({
              type: "UPDATE_TOOL_CALL_STATUS",
              messageId,
              toolCallId: toolCall.id,
              status: "completed",
              result: { success: true, nodeId: noteId },
            });
            return;
          }

          case "create_frame": {
            const validation = validateCanvasAgentToolArgs(toolCall.name, args, validationContext);
            if (!validation.ok) throw new Error(validation.error);
            const validated = validation.value as { title: string; node_ids?: string[]; x?: number; y?: number; width?: number; height?: number };
            const title = validated.title;
            const nodeIds = validated.node_ids || [];
            const FRAME_PADDING = 40;
            let fx: number, fy: number, fw: number, fh: number;

            if (nodeIds.length > 0) {
              const childNodes = nodes.filter((n) => nodeIds.includes(n.id));
              if (childNodes.length > 0) {
                const minX = Math.min(...childNodes.map((n) => n.x));
                const minY = Math.min(...childNodes.map((n) => n.y));
                const maxX = Math.max(...childNodes.map((n) => n.x + n.width));
                const maxY = Math.max(...childNodes.map((n) => n.y + n.height));
                fx = minX - FRAME_PADDING;
                fy = minY - FRAME_PADDING - 30; // extra space for title
                fw = maxX - minX + FRAME_PADDING * 2;
                fh = maxY - minY + FRAME_PADDING * 2 + 30;
              } else {
                fx = validated.x ?? 0;
                fy = validated.y ?? 0;
                fw = validated.width ?? 800;
                fh = validated.height ?? 600;
              }
            } else {
              const defaultPos = findFreePosition(nodes, viewport, validated.width ?? 800, validated.height ?? 600);
              fx = validated.x ?? defaultPos.x;
              fy = validated.y ?? defaultPos.y;
              fw = validated.width ?? 800;
              fh = validated.height ?? 600;
            }

            const frameId = crypto.randomUUID();
            const frame: CanvasNode = {
              id: frameId,
              type: "frame",
              src: "",
              x: fx,
              y: fy,
              width: fw,
              height: fh,
              naturalWidth: fw,
              naturalHeight: fh,
              zIndex: 0,
              title,
            };
            if (!frameByMessage.current.has(messageId)) frameByMessage.current.set(messageId, frameId);
            change({ type: "ADD_NODE", node: frame });

            // Parent the specified nodes to this frame
            if (nodeIds.length > 0) {
              change({ type: "SET_PARENT_FRAME", nodeIds, frameId });
            }

            dispatch({
              type: "UPDATE_TOOL_CALL_STATUS",
              messageId,
              toolCallId: toolCall.id,
              status: "completed",
              result: { success: true, nodeId: frameId },
            });

            // Link any sibling generate_image calls to this frame for auto-parenting
            const siblingMsg = state.chatMessages.find((m) => m.id === messageId);
            siblingMsg?.toolCalls?.forEach((tc) => {
              if (tc.name === "generate_image" && tc.result?.generationId) {
                pendingFrameForGenRef.current.set(tc.result.generationId as string, frameId);
              }
            });
            return;
          }

          case "arrange_nodes": {
            const validation = validateCanvasAgentToolArgs(toolCall.name, args, validationContext);
            if (!validation.ok) throw new Error(validation.error);
            const nodeIds = validation.value.node_ids as string[];
            const arrangement = validation.value.arrangement as string;

            if (arrangement === "auto_grid" || arrangement === "auto_tree" || arrangement === "auto_masonry") {
              const mode = arrangement === "auto_tree" ? "tree" : arrangement === "auto_masonry" ? "masonry" : "grid";
              change({ type: "AUTO_ARRANGE", ids: nodeIds, mode: mode as "grid" | "tree" | "masonry" });
            } else if (arrangement.startsWith("distribute_")) {
              const axis = arrangement === "distribute_horizontal" ? "horizontal" : "vertical";
              change({ type: "DISTRIBUTE_NODES", ids: nodeIds, axis });
            } else {
              // align_left -> left, align_center -> center, etc.
              const edge = arrangement.replace("align_", "") as "left" | "center" | "right" | "top" | "middle" | "bottom";
              change({ type: "ALIGN_NODES", ids: nodeIds, edge });
            }

            dispatch({
              type: "UPDATE_TOOL_CALL_STATUS",
              messageId,
              toolCallId: toolCall.id,
              status: "completed",
              result: { success: true, arrangedCount: nodeIds.length },
            });
            return;
          }

          case "resize_nodes": {
            const validation = validateCanvasAgentToolArgs(toolCall.name, args, validationContext);
            if (!validation.ok) throw new Error(validation.error);
            const nodeIds = validation.value.node_ids as string[];
            const target = validation.value.target as "small" | "medium" | "large" | "original";
            change({ type: "NORMALIZE_SIZE", ids: nodeIds, target });

            dispatch({
              type: "UPDATE_TOOL_CALL_STATUS",
              messageId,
              toolCallId: toolCall.id,
              status: "completed",
              result: { success: true, resizedCount: nodeIds.length },
            });
            return;
          }

          default: {
            dispatch({
              type: "UPDATE_TOOL_CALL_STATUS",
              messageId,
              toolCallId: toolCall.id,
              status: "failed",
              result: { error: `Unknown tool: ${toolCall.name}` },
            });
            return;
          }
        }
      } catch (err) {
        if (loadingNodeIdToRemove) {
          dispatch({ type: "REMOVE_NODE", id: loadingNodeIdToRemove });
        }
        const msg = extractError(err, "Tool execution failed");
        console.warn("[canvas-agent] tool execution failed", {
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          error: msg,
        });
        dispatch({
          type: "UPDATE_TOOL_CALL_STATUS",
          messageId,
          toolCallId: toolCall.id,
          status: "failed",
          result: { error: msg },
        });
      }
    },
    [apiBaseUrl, selectedModelId, workflows, activeEngine, state.selectedProviderModelId, state.chatMessages, dispatch, onRegisterGeneration, onLoadingNode, runGeneration, tools]
  );

  // Handle tool call rejection
  const handleRejectToolCall = useCallback(
    (messageId: string, toolCallId: string) => {
      dispatch({
        type: "UPDATE_TOOL_CALL_STATUS",
        messageId,
        toolCallId,
        status: "rejected",
      });
    },
    [dispatch]
  );

  // Abort streaming
  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    void streamReaderRef.current?.cancel();
    abortRef.current = null;
  }, []);

  // Leaving the board ends the agent's work: it has nowhere to put the results.
  // What was said is saved now, because the timer goes with the panel.
  useEffect(() => () => {
    handleStop();
    pendingThreadSave.current?.();
  }, [handleStop]);

  const startWork = useCallback(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);
    setWaitingForFirstToken(true);
    return controller;
  }, []);
  const endWork = useCallback(() => {
    abortRef.current = null;
    setStreaming(false);
    setWaitingForFirstToken(false);
  }, []);

  // Core streaming function — reusable for initial send and agentic loop continuations
  const streamAgentTurn = useCallback(async (apiMessages: ApiChatMessage[], canvasContext: CanvasNodeSummary[], controller: AbortController): Promise<void> => {
    const assistantMsgId = crypto.randomUUID();
    liveMessageIds.current.add(assistantMsgId);
    const createdAt = Date.now();
    const show = (updates: Partial<ChatMessage>) => dispatch({ type: "UPDATE_CHAT_MESSAGE", id: assistantMsgId, updates });
    dispatch({
      type: "ADD_CHAT_MESSAGE",
      message: { id: assistantMsgId, role: "assistant", content: "", createdAt },
    });

    let accumulatedText = "";
    const toolCalls: ToolCallInfo[] = [];

    /** Ask once and show the reply as it arrives. Returns the provider's error, if any. */
    const ask = async (messages: ApiChatMessage[]): Promise<string | null> => {
      if (controller.signal.aborted) return null;
      const response = await streamCanvasChat(apiBaseUrl, {
        canvasWorkflowId,
        messages,
        canvasContext,
        pinnedModelIds: state.pinnedModelIds.length > 0 ? state.pinnedModelIds : undefined,
        pinnedWorkflowIds: state.pinnedWorkflowIds.length > 0 ? state.pinnedWorkflowIds : undefined,
        providerModelId: activeEngine !== "comfyui" && state.selectedProviderModelId ? state.selectedProviderModelId : undefined,
      });
      if (!response.ok) return response.text();
      const reader = response.body?.getReader();
      if (!reader) return "No response stream";

      const decoder = new TextDecoder();
      let buffer = "";
      let receivedDone = false;
      let error: string | null = null;

      try {
        streamReaderRef.current = reader;
        while (true) {
          if (controller.signal.aborted) {
            void reader.cancel();
            break;
          }

          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;

            if (trimmed.startsWith("event:")) continue;
            if (!trimmed.startsWith("data:")) continue;

            try {
              const data = JSON.parse(trimmed.slice(5).trim());

              if (data.content) {
                accumulatedText += data.content;
                setWaitingForFirstToken(false);
                show({ content: accumulatedText });
              }

              if (data.tool_call) {
                setWaitingForFirstToken(false);
                if (toolCalls.some((tc) => tc.id === data.tool_call.id)) continue;
                let args: Record<string, any> = {};
                try {
                  args = JSON.parse(data.tool_call.function.arguments);
                } catch { /* malformed args */ }

                toolCalls.push({
                  id: data.tool_call.id,
                  name: data.tool_call.function.name,
                  arguments: args,
                  status: "pending",
                });
                show({ toolCalls: [...toolCalls] });
              }

              if (data.finish_reason) {
                receivedDone = true;
              }

              if (data.message) {
                error = String(data.message);
              }
            } catch {
              // skip unparseable
            }
          }
        }
      } finally {
        streamReaderRef.current = null;
        reader.releaseLock();
      }

      // Detect incomplete stream
      if (!error && !receivedDone && !controller.signal.aborted && accumulatedText.length > 0) {
        accumulatedText += "\n\n_[Response may be incomplete — connection was interrupted]_";
        show({ content: accumulatedText });
      }
      return error;
    };

    try {
      let error = await ask(apiMessages);

      // A model that cannot read images rejects the request outright. Carry
      // on without them rather than failing the turn, and say so.
      if (error && !accumulatedText && toolCalls.length === 0 && hasImages(apiMessages)) {
        error = await ask(stripImages(apiMessages));
        if (!error && !controller.signal.aborted) {
          turnImagesRef.current = [];
          // The notice goes above the reply, which has to stay last to be followed up.
          dispatch({ type: "REMOVE_CHAT_MESSAGE", id: assistantMsgId });
          dispatch({
            type: "ADD_CHAT_MESSAGE",
            message: {
              id: crypto.randomUUID(),
              role: "system",
              content: "The agent's model could not read the attached images, so it continued without seeing them. Choose a vision-capable agent model in Settings to let it look at your canvas.",
              createdAt,
            },
          });
          dispatch({
            type: "ADD_CHAT_MESSAGE",
            message: { id: assistantMsgId, role: "assistant", content: accumulatedText, toolCalls: [...toolCalls], createdAt },
          });
        }
      }

      if (controller.signal.aborted) {
        show({ content: stoppedAssistantContent(accumulatedText) });
        return;
      }

      if (error) {
        // A message that starts with "Error:" offers a retry.
        show({ content: accumulatedText ? `${accumulatedText}\n\nError: ${error}` : `Error: ${error}` });
      }

      // Auto-execute non-generation tools immediately (they're undoable)
      // For generate_image, respect auto-accept toggle
      if (toolCalls.length > 0) {
        const nonGenPending = toolCalls.filter((tc) => !GENERATION_TOOL_NAMES.has(tc.name));
        const genPending = toolCalls.filter((tc) => GENERATION_TOOL_NAMES.has(tc.name));

        // Auto-execute non-generation tools
        for (const tc of nonGenPending) {
          void handleApproveToolCall(assistantMsgId, tc);
        }

        // Auto-accept generation tools if toggle is on
        if (autoAcceptRef.current && genPending.length > 0) {
          const firstAR = genPending[0]?.arguments?.aspect_ratio as string | undefined;
          const { width: batchW, height: batchH } = dimensionsFromAspectRatio(firstAR);
          const positions = findFreePositionsForBatch(boardRef.current.nodes, boardRef.current.viewport, genPending.length, batchW, batchH);
          // Plain generations get positions worked out together, so they can
          // start at once. Tools that build on existing nodes plan their own
          // placement and run one at a time so they see each other's results.
          const sequential: ToolCallInfo[] = [];
          genPending.forEach((tc, i) => {
            if (tc.name === "generate_image") void handleApproveToolCall(assistantMsgId, tc, positions[i]);
            else sequential.push(tc);
          });
          void (async () => {
            for (const tc of sequential) await handleApproveToolCall(assistantMsgId, tc);
          })();
        }
      }
    } catch (err) {
      show({ content: controller.signal.aborted ? stoppedAssistantContent(accumulatedText) : `Error: ${extractError(err, "Chat error")}` });
    }
  }, [apiBaseUrl, canvasWorkflowId, dispatch, handleApproveToolCall, state.pinnedModelIds, state.pinnedWorkflowIds, activeEngine, state.selectedProviderModelId]);

  // Auto-parent generated image nodes to frames from the same agent turn
  useEffect(() => {
    const pending = pendingFrameForGenRef.current;
    if (pending.size === 0) return;
    for (const [generationId, frameId] of pending.entries()) {
      const imageNodes = state.nodes.filter(
        (n) => n.generationId === generationId && !n.parentFrameId
      );
      if (imageNodes.length > 0) {
        dispatch({
          type: "SET_PARENT_FRAME",
          nodeIds: imageNodes.map((n) => n.id),
          frameId,
        });
        pending.delete(generationId);
      }
    }
  }, [state.nodes, dispatch]);

  // Agentic loop: when the latest assistant message has all tool calls resolved,
  // automatically send results back for follow-up reasoning
  useEffect(() => {
    if (streaming) return;

    const msgs = state.chatMessages;
    if (msgs.length === 0) return;

    const lastMsg = msgs[msgs.length - 1];
    if (lastMsg.role !== "assistant") return;
    if (!lastMsg.toolCalls || lastMsg.toolCalls.length === 0) return;
    if (!liveMessageIds.current.has(lastMsg.id)) return;

    // Check if all tool calls are resolved (completed, failed, or rejected)
    const allResolved = lastMsg.toolCalls.every(
      (tc) => tc.status === "completed" || tc.status === "failed" || tc.status === "rejected"
    );
    if (!allResolved) return;

    // Check if any are still pending (waiting for user approval on generate_image)
    const hasPending = lastMsg.toolCalls.some((tc) => tc.status === "pending");
    if (hasPending) return;

    // Don't loop if user manually rejected all tool calls
    const allRejected = lastMsg.toolCalls.every((tc) => tc.status === "rejected");
    if (allRejected) return;

    // Reached the automatic-step cap — notify once instead of stopping silently.
    if (loopIterationRef.current >= MAX_LOOP_ITERATIONS) {
      if (!maxStepsNotifiedRef.current) {
        maxStepsNotifiedRef.current = true;
        dispatch({
          type: "ADD_CHAT_MESSAGE",
          message: {
            id: crypto.randomUUID(),
            role: "system",
            content: `Paused after ${MAX_LOOP_ITERATIONS} automatic steps. Send a message to continue.`,
            createdAt: Date.now(),
          },
        });
      }
      return;
    }

    // Trigger follow-up turn
    loopIterationRef.current++;
    setLoopStep(loopIterationRef.current);
    const controller = startWork();

    const apiMessages = attachImages(buildApiMessages(), turnImagesRef.current);
    const canvasContext = buildCanvasContext();

    void streamAgentTurn(apiMessages, canvasContext, controller).then(endWork);
  }, [state.chatMessages, streaming, buildApiMessages, buildCanvasContext, streamAgentTurn, startWork, endWork, dispatch]);

  const sendText = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text || streaming) return;

    setInputText("");
    const controller = startWork();
    loopIterationRef.current = 0;
    setLoopStep(0);
    maxStepsNotifiedRef.current = false;
    stickToBottomRef.current = true;

    // Reset textarea height
    if (textareaRef.current) textareaRef.current.style.height = "auto";

    // Add user message
    dispatch({
      type: "ADD_CHAT_MESSAGE",
      message: { id: crypto.randomUUID(), role: "user", content: text, createdAt: Date.now() },
    });

    // Show the agent what is selected: small copies, for this turn only.
    turnImagesRef.current = [];
    if (seeImages && visionNodes.length > 0) {
      const images = await Promise.all(
        visionNodes.map(async (node) => {
          try {
            const full = await nodeImageDataUrl(apiBaseUrl, node);
            return { nodeId: node.id, dataUrl: await downscaledDataUrl(full, VISION_MAX_EDGE) };
          } catch {
            return null; // an unreadable image is simply not shown
          }
        }),
      );
      turnImagesRef.current = images.filter((image): image is { nodeId: string; dataUrl: string } => image !== null);
    }

    const history = buildApiMessages();
    history.push({ role: "user", content: text });
    const apiMessages = attachImages(history, turnImagesRef.current);

    await streamAgentTurn(apiMessages, buildCanvasContext(), controller);
    endWork();
  }, [streaming, dispatch, buildApiMessages, buildCanvasContext, streamAgentTurn, startWork, endWork, seeImages, visionNodes, apiBaseUrl]);

  const handleSend = useCallback(() => {
    void sendText(inputText);
  }, [sendText, inputText]);

  // Retry: drop the failed assistant message and re-run the agent from the
  // existing history. Works for first-turn and agentic-loop-turn errors alike.
  const handleRetry = useCallback((errorMsgId: string) => {
    if (streaming) return;
    const idx = state.chatMessages.findIndex((m) => m.id === errorMsgId);
    if (idx < 0) return;
    const remaining = state.chatMessages.filter((m) => m.id !== errorMsgId);
    // Need at least one user message to have something to retry.
    if (!remaining.some((m) => m.role === "user")) return;

    dispatch({ type: "REMOVE_CHAT_MESSAGE", id: errorMsgId });
    const controller = startWork();
    loopIterationRef.current = 0;
    setLoopStep(0);
    maxStepsNotifiedRef.current = false;
    stickToBottomRef.current = true;

    void streamAgentTurn(attachImages(buildApiMessages(remaining), turnImagesRef.current), buildCanvasContext(), controller).then(endWork);
  }, [state.chatMessages, streaming, dispatch, buildApiMessages, buildCanvasContext, streamAgentTurn, startWork, endWork]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // While an input method is open, Enter confirms its text.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    resizingRef.current = true;
    const startX = e.clientX;
    const startWidth = panelWidth;

    const onMouseMove = (ev: MouseEvent) => {
      if (!resizingRef.current) return;
      const delta = startX - ev.clientX; // dragging left = wider
      const newWidth = Math.max(280, Math.min(700, startWidth + delta));
      setPanelWidth(newWidth);
    };

    const onMouseUp = () => {
      resizingRef.current = false;
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setPanelWidth((w) => {
        localStorage.setItem("imgimg.canvas.chatPanelWidth", String(w));
        return w;
      });
    };

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  }, [panelWidth]);

  return (
    <div
      className="pointer-events-auto relative flex h-full shrink-0 flex-col overflow-hidden rounded-xl select-text border border-zinc-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
      style={{ width: panelWidth }}
    >
      {/* Resize handle */}
      <div
        onMouseDown={handleResizeStart}
        className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize hover:bg-zinc-400/30 active:bg-zinc-400/50 transition-colors"
      />
      {/* Header */}
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-200 px-4 dark:border-zinc-700">
        <div className="flex items-center gap-2">
          <TbWand size={16} className="text-zinc-500" />
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Agent</h3>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => { setThreadListOpen((p) => !p); setLoraPickerOpen(false); setWorkflowPickerOpen(false); }}
            className={`rounded-md p-1 transition-colors ${threadListOpen ? "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100" : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"}`}
            title="Earlier conversations"
            aria-label="Earlier conversations"
            aria-pressed={threadListOpen}
          >
            <TbHistory size={16} />
          </button>
          <button
            onClick={() => {
              if (state.chatMessages.length === 0) {
                dispatch({ type: "CLEAR_CHAT" });
                setThreadListOpen(false);
              } else {
                setConfirmNewThread(true);
              }
            }}
            disabled={streaming}
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 disabled:cursor-not-allowed disabled:text-zinc-300 disabled:hover:bg-transparent dark:hover:bg-zinc-800 dark:hover:text-zinc-300 dark:disabled:text-zinc-600"
            title="New conversation"
            aria-label="New conversation"
          >
            <TbMessagePlus size={16} />
          </button>
          <div ref={optionsRef} className="relative">
            <button
              onClick={() => setOptionsOpen((open) => !open)}
              className={`rounded-md p-1 transition-colors ${optionsOpen ? "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100" : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"}`}
              title="Agent options"
              aria-label="Agent options"
              aria-haspopup="menu"
              aria-expanded={optionsOpen}
            >
              <TbAdjustmentsHorizontal size={16} />
            </button>
            {optionsOpen && (
              <MenuList
                label="Agent options"
                className="absolute right-0 top-full z-50 mt-1.5 w-64"
                entries={optionEntries}
                onSelect={runOption}
              />
            )}
          </div>
          <button
            onClick={onClose}
            title="Close"
            aria-label="Close the agent"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
          >
            <TbX size={16} />
          </button>
        </div>
      </div>

      {/* Pinned LoRAs bar (comfyui only) */}
      {activeEngine === "comfyui" && state.pinnedModelIds.length > 0 && !loraPickerOpen && (
        <div className="flex flex-wrap items-center gap-1 border-b border-zinc-200 px-4 py-2 dark:border-zinc-700">
          <TbCube size={12} className="shrink-0 text-zinc-400" />
          {state.pinnedModelIds.map((id) => {
            const model = models.find((m) => m.id === id);
            return (
              <span key={id} className="inline-flex items-center gap-1 rounded-full bg-accent-sky/15 px-2 py-0.5 text-[11px] font-medium text-accent-sky dark:bg-accent-sky/20">
                {model?.name ?? id}
                <button
                  onClick={() => dispatch({ type: "SET_PINNED_MODELS", modelIds: state.pinnedModelIds.filter((mid) => mid !== id) })}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-accent-sky/20 dark:hover:bg-accent-sky/30"
                >
                  <TbX size={10} />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {/* LoRA picker popover (comfyui only) */}
      {activeEngine === "comfyui" && loraPickerOpen && (
        <LoRaPicker
          models={models}
          pinnedIds={state.pinnedModelIds}
          onChangePinned={(ids) => dispatch({ type: "SET_PINNED_MODELS", modelIds: ids })}
          onClose={() => setLoraPickerOpen(false)}
        />
      )}

      {/* Pinned workflows bar */}
      {state.pinnedWorkflowIds.length > 0 && !workflowPickerOpen && (
        <div className="flex flex-wrap items-center gap-1 border-b border-zinc-200 px-4 py-2 dark:border-zinc-700">
          <TbRoute size={12} className="shrink-0 text-zinc-400" />
          {state.pinnedWorkflowIds.map((id) => {
            const wf = workflows.find((w) => w.id === id);
            return (
              <span key={id} className="inline-flex items-center gap-1 rounded-full bg-accent-sky/15 px-2 py-0.5 text-[11px] font-medium text-accent-sky dark:bg-accent-sky/20">
                {wf?.label ?? id}
                <button
                  onClick={() => dispatch({ type: "SET_PINNED_WORKFLOWS", workflowIds: state.pinnedWorkflowIds.filter((wid) => wid !== id) })}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-accent-sky/20 dark:hover:bg-accent-sky/30"
                >
                  <TbX size={10} />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {/* Workflow picker popover */}
      {workflowPickerOpen && (
        <WorkflowPicker
          workflows={workflows}
          pinnedIds={state.pinnedWorkflowIds}
          onChangePinned={(ids) => dispatch({ type: "SET_PINNED_WORKFLOWS", workflowIds: ids })}
          onClose={() => setWorkflowPickerOpen(false)}
        />
      )}

      {/* Thread history panel */}
      {threadListOpen && (
        <div className="flex max-h-[300px] flex-col border-b border-zinc-200 dark:border-zinc-700">
          <div className="flex items-center justify-between px-4 py-2">
            <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">Earlier conversations</span>
            <button
              onClick={() => setThreadListOpen(false)}
              className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-300"
            >
              <TbX size={14} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {threads.length === 0 && (
              <p className="px-4 py-4 text-center text-xs text-zinc-400">No earlier conversations yet</p>
            )}
            {threads.map((t) => (
              <button
                key={t.id}
                disabled={streaming}
                onClick={async () => {
                  pendingThreadSave.current?.();
                  const thread = await tauri.getChatThread(t.id);
                  if (thread) {
                    dispatch({ type: "LOAD_THREAD", threadId: thread.id, messages: thread.messages as any });
                    setThreadListOpen(false);
                  }
                }}
                className={`flex w-full items-start gap-2 px-4 py-2 text-left transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-zinc-800 ${state.activeThreadId === t.id ? "bg-zinc-100 dark:bg-zinc-800" : ""}`}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-zinc-800 dark:text-zinc-200">{t.title}</div>
                  <div className="text-[10px] text-zinc-400">{new Date(t.updatedAt).toLocaleDateString()}</div>
                </div>
                <button
                  onClick={async (e) => {
                    e.stopPropagation();
                    await tauri.deleteChatThread(t.id);
                    if (state.activeThreadId === t.id) {
                      dispatch({ type: "CLEAR_CHAT" });
                    }
                    refreshThreadList();
                  }}
                  className="shrink-0 rounded p-0.5 text-zinc-300 hover:text-red-500 dark:text-zinc-600 dark:hover:text-red-400"
                  title="Delete thread"
                >
                  <TbTrash size={12} />
                </button>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* The image model the agent generates with, from the provider chosen in the options menu */}
      {pickerEngine && (
        <div className="border-b border-zinc-200 px-4 py-2 dark:border-zinc-700">
          <ProviderModelPicker
            apiBaseUrl={apiBaseUrl}
            provider={pickerEngine}
            selectedModelId={state.selectedProviderModelId}
            onSelect={(modelId) => dispatch({ type: "SET_PROVIDER_MODEL", modelId })}
            onClear={() => dispatch({ type: "SET_PROVIDER_MODEL", modelId: null })}
            assetType="image"
            compact
            // Pinned models are kept for Replicate only.
            pinnedModels={pickerEngine === "replicate" ? pinnedReplicateModels : []}
            onPin={pickerEngine === "replicate" ? onPinReplicateModel : undefined}
            onUnpin={pickerEngine === "replicate" ? onUnpinReplicateModel : undefined}
          />
        </div>
      )}

      {/* Messages */}
      <div ref={messagesContainerRef} onScroll={handleMessagesScroll} className="min-h-0 flex-1 overflow-y-auto px-4 py-4" style={{ fontSize: `${textSize}px` }}>
        {state.chatMessages.length === 0 && !streaming && (
          <div className="flex h-full items-center justify-center">
            <p className="text-center text-sm text-zinc-400 dark:text-zinc-500">
              Describe what you want to create.
              <br />
              The agent will pick the right workflow and generate images for your canvas.
            </p>
          </div>
        )}
        {state.chatMessages.map((msg, i) => (
          <MessageBubble
            key={msg.id}
            message={msg}
            assetUrl={assetUrl}
            workflows={workflows}
            textSize={textSize}
            showToolDetails={showToolDetails}
            isStreaming={streaming && !waitingForFirstToken && i === state.chatMessages.length - 1 && msg.role === "assistant"}
            onApproveToolCall={(tc) => handleApproveToolCall(msg.id, tc)}
            onRejectToolCall={(tcId) => handleRejectToolCall(msg.id, tcId)}
            onRetry={() => handleRetry(msg.id)}
            onDismiss={() => dispatch({ type: "REMOVE_CHAT_MESSAGE", id: msg.id })}
          />
        ))}
        {/* Suggestion chips after agent finishes */}
        {!streaming && state.chatMessages.length > 0 && (() => {
          const lastMsg = state.chatMessages[state.chatMessages.length - 1];
          if (lastMsg.role !== "assistant") return null;
          const hadGen = lastMsg.toolCalls?.some((tc) => tc.name === "generate_image" && tc.status === "completed");
          const hadNote = lastMsg.toolCalls?.some((tc) => tc.name === "add_text_note" && tc.status === "completed");
          const suggestions: string[] = [];
          if (hadGen) {
            suggestions.push("Generate another variation");
            suggestions.push("Try a different style");
            suggestions.push("Generate 4 variations");
          } else if (hadNote) {
            suggestions.push("Illustrate this concept");
            suggestions.push("Expand on this idea");
          }
          if (state.nodes.length > 3) {
            suggestions.push("Organize the canvas");
          }
          if (suggestions.length === 0) return null;
          return (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {suggestions.map((s) => (
                <button
                  key={s}
                  onClick={() => void sendText(s)}
                  className="rounded-full border border-zinc-200 px-3 py-1 text-[0.8em] text-zinc-600 transition-colors hover:border-accent-sky hover:text-accent-sky dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-accent-sky dark:hover:text-accent-sky"
                >
                  {s}
                </button>
              ))}
            </div>
          );
        })()}
        {waitingForFirstToken && (
          <div className="mb-3 flex items-center gap-2">
            <div className="flex items-center gap-2 rounded-xl bg-zinc-100 px-3.5 py-2.5 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
              <TbLoader2 className="animate-spin" size={14} />
              {loopStep > 0 ? `Agent working... (step ${loopStep + 1}/${MAX_LOOP_ITERATIONS + 1})` : "Thinking..."}
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="border-t border-zinc-200 px-4 py-3 dark:border-zinc-700">
        {seeImages && visionNodes.length > 0 && (
          <p className="mb-2 text-[11px] text-zinc-500 dark:text-zinc-400" title="Small copies of the selected images go to the agent's model so it can look at them. Turn this off in Agent options.">
            The agent can see {visionNodes.length === 1 ? "the selected image" : `${visionNodes.length} selected images`}.
          </p>
        )}
        {/* One box like the canvas prompt bar: Send sits inside it, and turns into Stop while the agent works. */}
        <div className="flex items-end gap-1 rounded-xl border border-zinc-200 bg-zinc-50 p-1 transition-colors focus-within:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-800 dark:focus-within:border-zinc-500">
          <textarea
            ref={textareaRef}
            value={inputText}
            onChange={(e) => {
              setInputText(e.target.value);
              resizeTextarea();
            }}
            onKeyDown={handleKeyDown}
            placeholder="Describe what to create..."
            aria-label="Message the agent"
            disabled={streaming}
            rows={1}
            className="max-h-[120px] min-h-8 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm leading-5 text-zinc-900 placeholder-zinc-400 outline-hidden disabled:opacity-50 dark:text-zinc-100 dark:placeholder-zinc-500"
          />
          {streaming ? (
            <button
              type="button"
              onClick={handleStop}
              title="Stop"
              aria-label="Stop the agent"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-200 text-zinc-700 transition-colors hover:bg-red-100 hover:text-red-600 dark:bg-zinc-700 dark:text-zinc-200 dark:hover:bg-red-900/40 dark:hover:text-red-300"
            >
              <TbPlayerStop size={15} />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={!inputText.trim()}
              title="Send (Enter)"
              aria-label="Send"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white transition-colors hover:bg-zinc-700 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-400 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white dark:disabled:bg-zinc-700 dark:disabled:text-zinc-500"
            >
              <TbSend size={15} />
            </button>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmNewThread}
        title="Start a new thread?"
        message="This clears the current conversation from the panel. Saved threads stay in your history."
        confirmLabel="New Thread"
        cancelLabel="Cancel"
        isDestructive={false}
        onConfirm={() => {
          pendingThreadSave.current?.();
          dispatch({ type: "CLEAR_CHAT" });
          setThreadListOpen(false);
          setConfirmNewThread(false);
        }}
        onCancel={() => setConfirmNewThread(false)}
      />
    </div>
  );
}
