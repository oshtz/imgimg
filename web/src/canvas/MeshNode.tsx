import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Group, Image, Rect, Text } from "react-konva";
import type Konva from "konva";
import type { ApiBaseUrl } from "../client";
import { KonvaLockIcon } from "./KonvaLockIcon";
import { KonvaShimmerRect } from "./KonvaShimmerRect";
import { resolvedAssetUrl } from "./ImageNode";
import { cachedStill, meshStill } from "./mesh/meshStills";
import { lookOf, stillKey, stillSize } from "./mesh/meshView";
import type { CanvasEditMode, CanvasNode } from "./types";

/**
 * A 3D model on the board.
 *
 * The model is drawn through the shared isometric camera into a still that
 * fills the item's frame, on a transparent background, so it sits among the
 * images and notes and behaves like them: it selects, drags, scales, stacks,
 * groups, locks and exports the same way. Orbiting happens in an overlay (see
 * MeshOrbitOverlay), in place.
 */

type Props = {
  node: CanvasNode;
  isSelected: boolean;
  editMode: CanvasEditMode;
  panActive?: boolean;
  apiBaseUrl: ApiBaseUrl;
  /** True while the orbit overlay is drawing this model itself. */
  isOrbiting?: boolean;
  onSelect: (nodeId: string, additive: boolean) => void;
  onDragStart: (nodeId: string) => void;
  onDragMove: (nodeId: string, dx: number, dy: number) => void;
  onDragEnd: (nodeId: string, dx: number, dy: number) => void;
  onContextMenu: (nodeId: string, e: Konva.KonvaEventObject<MouseEvent>) => void;
  onGroupRef?: (id: string, ref: Konva.Group | null) => void;
  onDblClick?: (nodeId: string) => void;
};

type Picture = { canvas: HTMLCanvasElement | null; error: string | null };

/** The current still of a model item; keeps showing the last one while a new one is drawn. */
function useMeshPicture(node: CanvasNode, url: string | null | undefined): Picture {
  const look = lookOf(node);
  const frame = { width: node.width, height: node.height };
  const key = url ? stillKey(url, look, stillSize(frame.width, frame.height)) : "";
  const [picture, setPicture] = useState<Picture>(() => ({
    canvas: url ? cachedStill(node.id, url, look, frame) : null,
    error: null,
  }));

  useEffect(() => {
    if (!url) {
      setPicture({ canvas: null, error: null });
      return;
    }
    let active = true;
    meshStill(node.id, url, look, frame).then(
      (canvas) => {
        if (active) setPicture({ canvas, error: null });
      },
      (error: unknown) => {
        if (active) setPicture({ canvas: null, error: error instanceof Error && error.name === "MeshLoadError" ? error.message : "This 3D model could not be shown." });
      },
    );
    return () => {
      active = false;
    };
    // `key` changes exactly when the picture would.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id, key]);

  return picture;
}

export const MeshNode = memo(function MeshNode({
  node, isSelected, editMode, panActive, apiBaseUrl, isOrbiting,
  onSelect, onDragStart, onDragMove, onDragEnd, onContextMenu, onGroupRef, onDblClick,
}: Props) {
  const groupRef = useRef<Konva.Group>(null);
  const dragStartPos = useRef<{ x: number; y: number } | null>(null);
  const isDark = document.documentElement.classList.contains("dark");
  const url = resolvedAssetUrl(apiBaseUrl, node);
  const { canvas, error } = useMeshPicture(node, url);

  useEffect(() => {
    onGroupRef?.(node.id, groupRef.current);
    return () => onGroupRef?.(node.id, null);
  }, [node.id, onGroupRef]);

  const handleClick = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      if (e.evt.button !== 0 || panActive) return;
      onSelect(node.id, e.evt.shiftKey || e.evt.metaKey || e.evt.ctrlKey);
    },
    [node.id, onSelect, panActive],
  );
  const handleContextMenu = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => onContextMenu(node.id, e),
    [node.id, onContextMenu],
  );
  const handleDragStart = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      dragStartPos.current = { x: e.evt.clientX, y: e.evt.clientY };
      onDragStart(node.id);
    },
    [node.id, onDragStart],
  );
  const handleDragMove = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      if (!dragStartPos.current) return;
      const scale = e.target.getStage()!.scaleX();
      const dx = (e.evt.clientX - dragStartPos.current.x) / scale;
      const dy = (e.evt.clientY - dragStartPos.current.y) / scale;
      e.target.position({ x: node.x, y: node.y });
      onDragMove(node.id, dx, dy);
    },
    [node.id, node.x, node.y, onDragMove],
  );
  const handleDragEnd = useCallback(
    (e: Konva.KonvaEventObject<DragEvent>) => {
      if (!dragStartPos.current) {
        onDragEnd(node.id, 0, 0);
        return;
      }
      const scale = e.target.getStage()!.scaleX();
      const dx = (e.evt.clientX - dragStartPos.current.x) / scale;
      const dy = (e.evt.clientY - dragStartPos.current.y) / scale;
      dragStartPos.current = null;
      onDragEnd(node.id, dx, dy);
    },
    [node.id, onDragEnd],
  );

  const draggable = editMode === "select" && !node.locked && !panActive && !isOrbiting;
  const { width, height } = node;
  const inkSoft = isDark ? "#a1a1aa" : "#71717a";

  return (
    <Group
      ref={groupRef}
      x={node.x}
      y={node.y}
      width={width}
      height={height}
      draggable={draggable}
      onClick={handleClick}
      onTap={handleClick}
      onDblClick={() => onDblClick?.(node.id)}
      onDblTap={() => onDblClick?.(node.id)}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragEnd={handleDragEnd}
      onContextMenu={handleContextMenu}
    >
      {/* The whole frame is the model's handle, not only its opaque pixels. */}
      <Rect width={width} height={height} fill="rgba(0,0,0,0.001)" />
      {canvas ? (
        <Image image={canvas} width={width} height={height} opacity={isOrbiting ? 0 : 1} listening={false} />
      ) : error ? (
        <>
          <Rect
            width={width}
            height={height}
            cornerRadius={8}
            fill={isDark ? "#18181b" : "#f4f4f5"}
            stroke={isDark ? "#3f3f46" : "#d4d4d8"}
            strokeWidth={1}
            dash={[6, 4]}
            listening={false}
          />
          <Text
            text={`${node.title ?? "3D model"}\n\n${error}`}
            x={12}
            y={12}
            width={Math.max(10, width - 24)}
            height={Math.max(10, height - 24)}
            fontSize={12}
            lineHeight={1.35}
            fill={inkSoft}
            align="center"
            verticalAlign="middle"
            listening={false}
          />
        </>
      ) : (
        <KonvaShimmerRect
          width={width}
          height={height}
          baseColor={isDark ? "#27272a" : "#d4d4d8"}
          highlightColor={isDark ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.4)"}
          opacity={0.6}
        />
      )}

      {node.caption && (
        <Text text={node.caption} x={0} y={height + 6} width={width} fontSize={12} fill={inkSoft} wrap="none" ellipsis listening={false} />
      )}
      {isSelected && !isOrbiting && <Rect width={width} height={height} stroke="#3b82f6" strokeWidth={2} listening={false} />}
      {node.locked && <KonvaLockIcon x={4} y={4} size={14} />}
    </Group>
  );
});
