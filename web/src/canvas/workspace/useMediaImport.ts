import { useCallback } from "react";
import type { ApiBaseUrl } from "../../api";
import { importMedia } from "../../client";
import type { Asset } from "../../types";
import { extractError } from "../../utils/extractError";
import { mediaKindForFile } from "../../utils/media";
import { nodeForAsset, primaryAsset, staggered, type LibraryItem } from "../importMedia";
import { DEFAULT_MEDIA_SIZE, placementSize } from "../mediaLayout";
import { isMeshAsset, isMeshFile } from "../mesh/meshFormats";
import { DEFAULT_MESH_FRAME } from "../mesh/meshView";

type Params = {
  apiBaseUrl: ApiBaseUrl;
  assetUrl: (asset: Asset) => string;
  dispatch: (action: any) => void;
  currentUser: { id: string; email: string } | null;
};

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });
}

function measureImage(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const img = new window.Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * Puts files and library items on the canvas (images, video, audio and 3D
 * models). Dropped and pasted files are
 * stored in the library first, so they survive a restart and can be used as
 * inputs like anything generated in the app.
 */
export function useMediaImport({ apiBaseUrl, assetUrl, dispatch, currentUser }: Params) {
  const placedBy = currentUser ? { userId: currentUser.id, email: currentUser.email } : undefined;

  const importFile = useCallback(
    async (file: File, center: { x: number; y: number }) => {
      const kind = mediaKindForFile(file);
      const mesh = !kind && isMeshFile(file);
      if (!kind && !mesh) return;

      // Measure images up front so the placeholder already has the right shape.
      const objectUrl = URL.createObjectURL(file);
      const natural = kind === "image" ? await measureImage(objectUrl) : null;
      const size = natural
        ? placementSize("image", natural.width, natural.height)
        : kind
          ? { ...DEFAULT_MEDIA_SIZE[kind] }
          : { ...DEFAULT_MESH_FRAME };
      const nodeId = crypto.randomUUID();
      dispatch({
        type: "ADD_NODE",
        node: {
          id: nodeId,
          x: Math.round(center.x - size.width / 2),
          y: Math.round(center.y - size.height / 2),
          width: size.width,
          height: size.height,
          naturalWidth: natural?.width ?? size.width,
          naturalHeight: natural?.height ?? size.height,
          zIndex: 0,
          loadingStatus: "running",
          loadingLabel: `Importing ${file.name}`.slice(0, 48),
        },
      });

      try {
        const generation = await importMedia(apiBaseUrl, await readAsDataUrl(file), file.name);
        const asset = primaryAsset(generation);
        if (!asset) throw new Error("The imported file could not be stored.");
        const { id: _id, zIndex: _z, ...fields } = nodeForAsset({
          id: nodeId,
          generation,
          asset,
          url: assetUrl(asset),
          center,
          natural,
          placedBy,
        });
        URL.revokeObjectURL(objectUrl);
        dispatch({
          type: "UPDATE_NODE",
          id: nodeId,
          transient: true,
          updates: { ...fields, loadingStatus: undefined, loadingLabel: undefined },
        });
        return nodeId;
      } catch (err) {
        if (kind === "image" && natural) {
          // Outside the desktop app (or if storing failed) keep the image
          // usable for this session rather than losing the drop.
          dispatch({
            type: "UPDATE_NODE",
            id: nodeId,
            transient: true,
            updates: { src: objectUrl, loadingStatus: undefined, loadingLabel: undefined },
          });
          return nodeId;
        }
        URL.revokeObjectURL(objectUrl);
        dispatch({
          type: "UPDATE_NODE",
          id: nodeId,
          transient: true,
          updates: { loadingStatus: "failed", loadingLabel: `Import failed: ${extractError(err, "unsupported file")}` },
        });
        setTimeout(() => dispatch({ type: "REMOVE_NODE", id: nodeId }), 6000);
      }
    },
    // placedBy is derived from currentUser.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [apiBaseUrl, assetUrl, dispatch, currentUser],
  );

  const importFiles = useCallback(
    (files: File[], center: { x: number; y: number }) => {
      files
        .filter((file) => mediaKindForFile(file) !== null || isMeshFile(file))
        .forEach((file, index) => void importFile(file, staggered(center, index)));
    },
    [importFile],
  );

  /** Place an asset that is already in the library. */
  const placeLibraryItem = useCallback(
    async (item: LibraryItem, center: { x: number; y: number }) => {
      const url = assetUrl(item.asset);
      const hasSize = Boolean(item.generation.width && item.generation.height);
      const node = nodeForAsset({
        id: crypto.randomUUID(),
        generation: item.generation,
        asset: item.asset,
        url,
        center,
        natural: !hasSize && item.asset.type !== "video" && item.asset.type !== "audio" && !isMeshAsset(item.asset) ? await measureImage(url) : null,
        placedBy,
      });
      dispatch({ type: "ADD_NODE", node });
      return node.id;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assetUrl, dispatch, currentUser],
  );

  async function attachImages(files: File[], center: { x: number; y: number }) {
    const ids = await Promise.all(files.map((file, index) => importFile(file, staggered(center, index))));
    if (ids.some(Boolean)) dispatch({ type: "SELECT_NODES", ids: ids.filter(Boolean) });
    return ids.every(Boolean);
  }

  return { importFiles, placeLibraryItem, attachImages };
}
