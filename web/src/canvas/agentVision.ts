import type { CanvasNode } from "./types";

/** Longest edge, in pixels, of an image shown to the agent. */
export const VISION_MAX_EDGE = 768;
/** Most images attached to one message. */
export const VISION_MAX_IMAGES = 4;

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

type Message = { role: string; content: unknown };

/** The selected nodes the agent can be shown: loaded images, in selection order, capped. */
export function visionCandidates<T extends Pick<CanvasNode, "id" | "type" | "src" | "loadingStatus">>(
  nodes: T[],
  selectedIds: ReadonlySet<string>,
  max: number = VISION_MAX_IMAGES,
): T[] {
  return nodes
    .filter((node) => selectedIds.has(node.id))
    .filter((node) => (!node.type || node.type === "image") && Boolean(node.src) && !node.loadingStatus)
    .slice(0, Math.max(0, max));
}

/** A line telling the agent which attached image is which node. */
export function imageLegend(nodeIds: string[]): string {
  if (nodeIds.length === 0) return "";
  const list = nodeIds.map((id, index) => `image ${index + 1} = node ${id}`).join(", ");
  return `\n\n[Attached: the selected canvas image${nodeIds.length === 1 ? "" : "s"} — ${list}]`;
}

/**
 * Attach images to the most recent user message, turning its text into a
 * multi-part content array. Returns the input untouched when there is nothing
 * to attach or no user message to attach to.
 */
export function attachImages<M extends Message>(messages: M[], images: { nodeId: string; dataUrl: string }[]): M[] {
  if (images.length === 0) return messages;
  let index = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === "user") {
      index = i;
      break;
    }
  }
  if (index < 0) return messages;
  const target = messages[index]!;
  const text = typeof target.content === "string" ? target.content : "";
  const parts: ContentPart[] = [
    { type: "text", text: text + imageLegend(images.map((image) => image.nodeId)) },
    ...images.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } })),
  ];
  const next = messages.slice();
  next[index] = { ...target, content: parts };
  return next;
}

export function hasImages(messages: Message[]): boolean {
  return messages.some(
    (message) => Array.isArray(message.content) && message.content.some((part) => (part as ContentPart)?.type === "image_url"),
  );
}

/** Reduce multi-part messages back to their text, dropping any images. */
export function stripImages<M extends Message>(messages: M[]): M[] {
  return messages.map((message) => {
    if (!Array.isArray(message.content)) return message;
    const text = (message.content as ContentPart[])
      .filter((part): part is Extract<ContentPart, { type: "text" }> => part?.type === "text")
      .map((part) => part.text)
      .join("\n");
    return { ...message, content: text };
  });
}
