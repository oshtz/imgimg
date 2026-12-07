import type { CanvasNode, StickyColor } from "./types";

export const STARTER_BOARD_NAME = "Start here";

type StarterNote = { title: string; body: string; color: StickyColor };

/** What a first-time user can do, in the order they would discover it. */
export const STARTER_NOTES: StarterNote[] = [
  {
    title: "1 · Describe it",
    body: "Type in the bar at the bottom and press Enter. Choose Image, Video or Audio, and a model.",
    color: "yellow",
  },
  {
    title: "2 · Build on it",
    body: "Select an image and use it as a reference for the next prompt, or press Tools: relight, new angles, close-ups, social sizes, animate.",
    color: "blue",
  },
  {
    title: "3 · Try variations",
    body: "Write [COLOR] in a prompt and list values to get a labelled grid. Press Compare to run one prompt on several models.",
    color: "green",
  },
  {
    title: "4 · Brief the agent",
    body: "Open the chat (bottom right) and describe a whole board. It can see the images you select.",
    color: "pink",
  },
  {
    title: "Your library",
    body: "Everything you make is kept in the Library (top left), with its prompt and settings. Double-click empty canvas to open it.",
    color: "orange",
  },
  {
    title: "Share it",
    body: "Export a frame or a selection as a web page or a PDF (top right). Right-click empty canvas to search every action.",
    color: "purple",
  },
];

const ORIGIN = { x: 60, y: 90 };
const NOTE = { width: 260, height: 180 };
const GAP = 20;
const PADDING = { side: 25, top: 60, bottom: 30 };
const COLUMNS = 3;

/** The persisted state of a board. Matches what the canvas saves and loads. */
export type StarterBoardState = {
  nodes: CanvasNode[];
  chatMessages: [];
  chatWorkflowId: null;
  nextZIndex: number;
  connectors: [];
};

/**
 * A first board for a new user: one frame of notes that explain the canvas,
 * laid out to fit an ordinary window without scrolling.
 */
export function buildStarterBoard(newId: () => string = () => crypto.randomUUID()): StarterBoardState {
  const rows = Math.ceil(STARTER_NOTES.length / COLUMNS);
  const frameId = newId();
  const frame: CanvasNode = {
    id: frameId,
    type: "frame",
    src: "",
    title: "Welcome to imgimg",
    x: ORIGIN.x,
    y: ORIGIN.y,
    width: PADDING.side * 2 + COLUMNS * NOTE.width + (COLUMNS - 1) * GAP,
    height: PADDING.top + rows * NOTE.height + (rows - 1) * GAP + PADDING.bottom,
    naturalWidth: 0,
    naturalHeight: 0,
    zIndex: 1,
  };
  frame.naturalWidth = frame.width;
  frame.naturalHeight = frame.height;

  const notes: CanvasNode[] = STARTER_NOTES.map((note, index) => ({
    id: newId(),
    type: "text",
    src: "",
    text: `${note.title}\n\n${note.body}`,
    stickyColor: note.color,
    parentFrameId: frameId,
    x: ORIGIN.x + PADDING.side + (index % COLUMNS) * (NOTE.width + GAP),
    y: ORIGIN.y + PADDING.top + Math.floor(index / COLUMNS) * (NOTE.height + GAP),
    width: NOTE.width,
    height: NOTE.height,
    naturalWidth: NOTE.width,
    naturalHeight: NOTE.height,
    zIndex: index + 2,
  }));

  return {
    nodes: [frame, ...notes],
    chatMessages: [],
    chatWorkflowId: null,
    nextZIndex: notes.length + 2,
    connectors: [],
  };
}

/**
 * The board to open at launch: the one the user was last on if it still
 * exists, otherwise their first. Null when they have none.
 */
export function pickHomeCanvas(canvases: ReadonlyArray<{ id: string }>, lastActiveId: string | null): string | null {
  if (canvases.length === 0) return null;
  if (lastActiveId && canvases.some((canvas) => canvas.id === lastActiveId)) return lastActiveId;
  return canvases[0]!.id;
}
