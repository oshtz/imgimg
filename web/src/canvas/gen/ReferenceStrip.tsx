import type { ApiBaseUrl } from "../../api";
import type { CanvasNode } from "../types";
import { nodeImageUrl } from "./referenceImages";

type Props = {
  apiBaseUrl: ApiBaseUrl;
  nodes: CanvasNode[];
  limit: number;
  onOrder: (ids: string[]) => void;
};

export function ReferenceStrip({ apiBaseUrl, nodes, limit, onOrder }: Props) {
  function move(id: string, to: number) {
    if (to < 0 || to >= nodes.length || !nodes.some((node) => node.id === id)) return;
    const ids = nodes.map((node) => node.id).filter((item) => item !== id);
    ids.splice(to, 0, id);
    onOrder(ids);
  }

  return (
    <div className="flex min-w-0 gap-1 overflow-x-auto py-1">
      {nodes.map((node, index) => (
        <button type="button" key={node.id} draggable={nodes.length > 1}
          className={`relative size-9 shrink-0 overflow-hidden rounded-md focus-visible:outline-offset-[-2px] ${index >= limit ? "opacity-40" : ""}`}
          title={nodes.length > 1 ? "Drag or use arrow keys to reorder. The first image anchors the branch." : "Reference image"}
          aria-label={`Reference ${index + 1}${index >= limit ? ", excluded" : ""}`}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            move(node.id, index + (event.key === "ArrowLeft" ? -1 : 1));
          }}
          onDragStart={(event) => event.dataTransfer.setData("application/x-imgimg-reference", node.id)}
          onDragOver={(event) => { event.stopPropagation(); event.preventDefault(); }}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            move(event.dataTransfer.getData("application/x-imgimg-reference"), index);
          }}>
          <img src={nodeImageUrl(apiBaseUrl, node) ?? undefined} draggable={false} alt="" className="size-full object-cover" />
          <span className="absolute bottom-0 left-0 rounded-tr bg-black/70 px-1 text-[10px] text-white">{index + 1}</span>
        </button>
      ))}
    </div>
  );
}
