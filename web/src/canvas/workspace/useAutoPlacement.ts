import { useEffect, useMemo, useRef, useState } from "react";
import { getGeneration } from "../../tauri-api";
import type { CanvasNode } from "../types";
import type { Asset, Generation } from "../../types";
import { findFreePositionsForBatch } from "../placement";
import { placementSize } from "../mediaLayout";
import { mediaKindForAsset } from "../../utils/media";
import { isMeshAsset, meshTitle } from "../mesh/meshFormats";
import { DEFAULT_MESH_FRAME } from "../mesh/meshView";
import { NON_PLACEABLE_TYPES } from "./types";

/** Node `type` for a placed asset: undefined keeps the image default. */
function nodeTypeForAsset(asset: Asset): "video" | "audio" | "mesh" | undefined {
  if (isMeshAsset(asset)) return "mesh";
  const kind = mediaKindForAsset(asset);
  return kind === "image" ? undefined : kind;
}

function isActive(gen: Generation) {
  return gen.status === "queued" || gen.status === "running" || gen.status === "cancel_requested";
}

type Viewport = { x: number; y: number; scale: number };

type Params = {
  loading: boolean;
  history: Generation[];
  nodes: CanvasNode[];
  viewport: Viewport;
  chatMessages: any[];
  assetUrl: (asset: Asset) => string;
  dispatch: (action: any) => void;
  currentUser: { id: string; email: string } | null;
  pendingInpaintOps: React.MutableRefObject<Map<string, { nodeId: string; prevAssetCount: number }>>;
};

export function useAutoPlacement({
  loading,
  history,
  nodes,
  viewport,
  chatMessages,
  assetUrl,
  dispatch,
  currentUser,
  pendingInpaintOps,
}: Params) {
  // Build an index of generation IDs from completed chat tool calls.
  const canvasGenerationIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of chatMessages) {
      if (!m.toolCalls) continue;
      for (const tc of m.toolCalls) {
        // Only older tool calls lack a cell. A missing linked cell means the
        // user removed it and must not be recreated from chat.
        if (tc.status === "completed" && tc.result?.generationId && !tc.result.nodeId) {
          ids.add(tc.result.generationId);
        }
      }
    }
    return ids;
  }, [chatMessages]);

  const placedGenerationIds = useRef<Set<string>>(new Set());

  // On initial load only: seed placedGenerationIds from chat tool call results
  const initialSeedDone = useRef(false);
  useEffect(() => {
    // Always seed from current nodes (skip loading skeletons)
    for (const n of nodes) {
      if (n.generationId && !n.loadingStatus) placedGenerationIds.current.add(n.generationId);
    }
    if (!initialSeedDone.current && !loading) {
      initialSeedDone.current = true;
      const nodeGenIds = new Set(nodes.map((n) => n.generationId).filter(Boolean));
      const succeededIds = new Set(history.filter((g) => g.status === "succeeded" && g.assets.length > 0).map((g) => g.id));
      for (const id of canvasGenerationIds) {
        if (!nodeGenIds.has(id) && succeededIds.has(id)) {
          placedGenerationIds.current.add(id);
        }
      }
    }
  }, [nodes, canvasGenerationIds, loading, history]);

  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  // A fast job can finish before registration, so even a queued entry in
  // recent history may be stale. Give normal events time to arrive first.
  const recent = useMemo(() => new Map(history.map((gen) => [gen.id, gen])), [history]);
  const pending = useMemo(() => {
    const ids = new Map<string, boolean>();
    for (const node of nodes) {
      if (!node.loadingStatus || node.loadingStatus === "failed" || !node.generationId) continue;
      const gen = recent.get(node.generationId);
      if (!gen || isActive(gen)) ids.set(node.generationId, !gen);
    }
    return JSON.stringify([...ids]);
  }, [nodes, recent]);
  const [recovered, setRecovered] = useState(new Map<string, Generation | null>());
  useEffect(() => {
    if (loading || pending === "[]") {
      setRecovered((prev) => prev.size ? new Map() : prev);
      return;
    }
    const jobs: [string, boolean][] = JSON.parse(pending);
    let cancelled = false;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    async function refresh(id: string, delay: number) {
      try {
        const gen = await getGeneration(id);
        if (cancelled) return;
        if (!gen || !isActive(gen)) {
          setRecovered((prev) => new Map(prev).set(id, gen));
          return;
        }
      } catch (error) {
        console.error("Could not load canvas generation", error);
      }
      if (!cancelled) timers.set(id, setTimeout(() => refresh(id, Math.min(delay * 2, 30_000)), delay));
    }
    for (const [id, missing] of jobs) {
      if (missing) void refresh(id, 5000);
      else timers.set(id, setTimeout(() => refresh(id, 10_000), 5000));
    }
    return () => {
      cancelled = true;
      timers.forEach((timer) => clearTimeout(timer));
    };
  }, [loading, pending]);

  useEffect(() => {
    if (loading) return;

    // The cell is the durable link to the job. Quitting, switching boards or
    // undoing a deletion may restore it after the job has already finished.
    const ready: { gen: Generation; slot?: CanvasNode }[] = [];
    for (const node of nodes) {
      if (!node.loadingStatus || !node.generationId) continue;
      const live = recent.get(node.generationId);
      const gen = (!live || isActive(live)) && recovered.has(node.generationId) ? recovered.get(node.generationId) : live;
      if (gen === undefined) continue;
      if (gen?.status === "succeeded") {
        ready.push({ gen, slot: node });
        continue;
      }
      if (gen && isActive(gen)) {
        // Retry assigns a new ID. Stale events for the old one must not
        // reopen a failed cell restored from the saved board.
        if (node.loadingStatus === "failed") continue;
        const status = gen.status === "queued" ? "queued" : "running";
        if (node.loadingStatus !== status) {
          dispatch({ type: "UPDATE_NODE", id: node.id, transient: true, updates: { loadingStatus: status } });
        }
        continue;
      }
      const label = !gen ? "Generation no longer available"
        : gen.status === "interrupted" ? "Interrupted" : gen.status === "cancelled" ? "Cancelled" : "Failed";
      const loadingLabel = gen?.error ? `${label}: ${gen.error}` : label;
      if (node.loadingStatus !== "failed" || node.loadingLabel !== loadingLabel) {
        dispatch({ type: "UPDATE_NODE", id: node.id, transient: true, updates: { loadingStatus: "failed", loadingLabel } });
      }
    }

    for (const id of canvasGenerationIds) {
      const gen = recent.get(id);
      if (gen?.status === "succeeded" && !placedGenerationIds.current.has(id) && !ready.some((item) => item.gen.id === id)) {
        ready.push({ gen });
      }
    }

    for (const { gen, slot: existingLoadingNode } of ready) {
      const placeableAssets = gen.assets.filter(
        (a) => a.isActive !== false && !NON_PLACEABLE_TYPES.has(a.type)
      );

      if (placeableAssets.length === 0) continue;

      placedGenerationIds.current.add(gen.id);

      const isMesh = isMeshAsset(placeableAssets[0]!);
      const primaryKind = mediaKindForAsset(placeableAssets[0]!);
      const defaultEdge = primaryKind === "image" && !isMesh ? 400 : null;
      const genW = isMesh ? DEFAULT_MESH_FRAME.width : gen.width ?? defaultEdge ?? 0;
      const genH = isMesh ? DEFAULT_MESH_FRAME.height : gen.height ?? defaultEdge ?? 0;
      // A 3D model sits in a square frame seen through the board's camera.
      const { width: placementW, height: placementH } = isMesh ? DEFAULT_MESH_FRAME : placementSize(primaryKind, genW, genH);
      const meshFields = isMesh ? { title: meshTitle(gen.prompt) } : {};
      const naturalW = genW > 0 ? genW : placementW;
      const naturalH = genH > 0 ? genH : placementH;

      if (existingLoadingNode) {
        const asset = placeableAssets[0];
        const url = assetUrl(asset);
        dispatch({
          type: "UPDATE_NODE",
          id: existingLoadingNode.id,
          // Folds into the skeleton's ADD_NODE so the generation is one undo step.
          transient: true,
          updates: {
            src: url,
            type: nodeTypeForAsset(asset),
            naturalWidth: naturalW,
            naturalHeight: naturalH,
            // A skeleton is sized for an image; video and audio results adopt
            // their own shape once the asset kind is known.
            ...(primaryKind === "image" && !isMesh ? {} : { width: placementW, height: placementH }),
            ...meshFields,
            asset,
            loadingStatus: undefined,
            loadingLabel: undefined,
            prompt: gen.prompt || undefined,
            placedBy: currentUser ? { userId: currentUser.id, email: currentUser.email } : undefined,
          },
        });

        if (placeableAssets.length > 1) {
          for (let i = 1; i < placeableAssets.length; i++) {
            const extraAsset = placeableAssets[i];
            const extraUrl = assetUrl(extraAsset);
            dispatch({
              type: "ADD_NODE",
              // Extra images of the same generation fold into the skeleton anchor.
              transient: true,
              node: {
                id: crypto.randomUUID(),
                type: nodeTypeForAsset(extraAsset),
                src: extraUrl,
                x: existingLoadingNode.x + (existingLoadingNode.width + 20) * i,
                y: existingLoadingNode.y,
                width: existingLoadingNode.width,
                height: existingLoadingNode.height,
                naturalWidth: naturalW,
                naturalHeight: naturalH,
                zIndex: 0,
                caption: existingLoadingNode.caption,
                parentFrameId: existingLoadingNode.parentFrameId,
                generationId: gen.id,
                asset: extraAsset,
                placedBy: currentUser ? { userId: currentUser.id, email: currentUser.email } : undefined,
                prompt: gen.prompt || undefined,
                sourceNodeId: existingLoadingNode.sourceNodeId,
              },
            });
          }
        }
      } else {
        const positions = findFreePositionsForBatch(
          nodes, viewportRef.current, placeableAssets.length, placementW, placementH
        );

        placeableAssets.forEach((asset, i) => {
          const url = assetUrl(asset);
          const pos = positions[i] ?? { x: 0, y: 0 };
          dispatch({
            type: "ADD_NODE",
            // First image is the undo anchor; the rest of the set fold into it.
            transient: i > 0,
            node: {
              id: crypto.randomUUID(),
              type: nodeTypeForAsset(asset),
              src: url,
              x: pos.x,
              y: pos.y,
              width: placementW,
              height: placementH,
              naturalWidth: naturalW,
              naturalHeight: naturalH,
              zIndex: 0,
              generationId: gen.id,
              asset,
              ...meshFields,
              placedBy: currentUser ? { userId: currentUser.id, email: currentUser.email } : undefined,
              prompt: gen.prompt || undefined,
            },
          });
        });
      }
    }
  }, [loading, recent, recovered, nodes, assetUrl, canvasGenerationIds, dispatch, currentUser]);

  // Watch for inpaint/outpaint results
  useEffect(() => {
    if (pendingInpaintOps.current.size === 0) return;
    for (const [genId, { nodeId, prevAssetCount }] of pendingInpaintOps.current) {
      const gen = history.find((g) => g.id === genId);
      if (!gen) continue;
      if (gen.assets.length > prevAssetCount) {
        const newAsset = gen.assets[gen.assets.length - 1];
        if (newAsset) {
          const url = assetUrl(newAsset);
          // Single atomic action so an inpaint/outpaint is one consistent undo
          // step (image + asset together, not a half-reverted intermediate).
          dispatch({
            type: "REPLACE_NODE_IMAGE",
            id: nodeId,
            src: url,
            naturalWidth: gen.width ?? 1024,
            naturalHeight: gen.height ?? 1024,
            asset: newAsset,
          });
          pendingInpaintOps.current.delete(genId);
        }
      }
    }
  }, [history, assetUrl, dispatch, pendingInpaintOps]);

  return { canvasGenerationIds };
}
