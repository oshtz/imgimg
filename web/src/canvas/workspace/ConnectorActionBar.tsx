import { TbTrash } from "react-icons/tb";
type Viewport = { x: number; y: number; scale: number };

type Connector = {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  color?: string;
  arrowEnd?: boolean;
};

type Node = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

const CONN_COLORS = [
  { color: "#18181b", label: "Black" },
  { color: "#3f3f46", label: "Dark Gray" },
  { color: "#71717a", label: "Gray" },
  { color: "#a1a1aa", label: "Light Gray" },
  { color: "#d4d4d8", label: "Silver" },
  { color: "#ffffff", label: "White" },
];

type Props = {
  connector: Connector;
  fromNode: Node;
  toNode: Node;
  viewport: Viewport;
  dispatch: (action: any) => void;
  onDeselect: () => void;
};

export function ConnectorActionBar({ connector, fromNode, toNode, viewport, dispatch, onDeselect }: Props) {
  const midX = (fromNode.x + fromNode.width / 2 + toNode.x + toNode.width / 2) / 2;
  const midY = (fromNode.y + fromNode.height / 2 + toNode.y + toNode.height / 2) / 2;
  const screenX = midX * viewport.scale + viewport.x;
  const screenY = midY * viewport.scale + viewport.y - 48;

  return (
    <div
      className="absolute z-30 flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-1.5 py-0.5 shadow-lg dark:border-zinc-700 dark:bg-zinc-800"
      style={{ left: screenX, top: screenY, transform: "translateX(-50%)" }}
    >
      {CONN_COLORS.map((c) => (
        <button
          key={c.color}
          onClick={() => dispatch({ type: "UPDATE_CONNECTOR", id: connector.id, updates: { color: c.color } })}
          className="h-5 w-5 rounded-full border-2 transition-transform hover:scale-110"
          style={{
            backgroundColor: c.color,
            borderColor: (connector.color ?? "#71717a") === c.color ? "#fff" : "transparent",
            boxShadow: (connector.color ?? "#71717a") === c.color ? `0 0 0 2px ${c.color}` : undefined,
          }}
          title={c.label}
        />
      ))}
      <div className="mx-1 h-4 w-px bg-zinc-200 dark:bg-zinc-700" />
      <button
        onClick={() => dispatch({ type: "UPDATE_CONNECTOR", id: connector.id, updates: { arrowEnd: connector.arrowEnd === false ? true : false } })}
        className={[
          "rounded-md p-1.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-700",
        ].join(" ")}
        title="Toggle arrowhead"
      >
        {connector.arrowEnd !== false ? "Arrow" : "Line"}
      </button>
      <div className="mx-1 h-4 w-px bg-zinc-200 dark:bg-zinc-700" />
      <button
        onClick={() => {
          dispatch({ type: "REMOVE_CONNECTOR", id: connector.id });
          onDeselect();
        }}
        className="rounded-md p-1.5 text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
        title="Delete connector"
        aria-label="Delete connector"
      >
        <TbTrash size={15} />
      </button>
    </div>
  );
}
