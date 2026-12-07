import { save } from "@tauri-apps/plugin-dialog";
import { writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import type { ApiBaseUrl } from "../../api";
import { captureVideoFrame, fitWithin, nodeImageDataUrl, nodeImageUrl } from "../gen/referenceImages";
import { meshStillForNode } from "../mesh/meshStills";
import { STICKY_COLORS } from "../TextNode";
import type { CanvasNode } from "../types";
import { boundsOf, exportFileName, exportTitle, readingOrder, resolveExportNodes } from "./exportTargets";
import { buildHtmlPage, type PageItem } from "./htmlPage";
import { buildPdf, dataUrlToBytes, PAGE, wrapText, type PdfPage } from "./pdf";
import { overviewScale, renderBoard } from "./boardRender";

/** Longest edge of an image embedded in an export. */
const MAX_IMAGE_EDGE = 2048;
/** Largest video or audio file embedded in an HTML export. */
const MAX_EMBED_BYTES = 40 * 1024 * 1024;

export type ExportInput = {
  apiBaseUrl: ApiBaseUrl;
  nodes: CanvasNode[];
  selectedIds: ReadonlySet<string>;
  /** Name used for the title and file name when no single frame is exported. */
  boardName: string;
};

export type ExportResult =
  | { status: "saved"; path: string; skipped: number }
  | { status: "cancelled" }
  | { status: "empty" };

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode image"));
    img.src = dataUrl;
  });
}

/**
 * A node's image as it appears on the canvas — cropped if it has a crop — as
 * a data URL no larger than `MAX_IMAGE_EDGE`. `format` "jpeg" flattens
 * transparency onto white; "auto" keeps the original bytes when no change is needed.
 */
async function renderedImage(
  apiBaseUrl: ApiBaseUrl,
  node: CanvasNode,
  format: "auto" | "jpeg",
): Promise<{ dataUrl: string; width: number; height: number }> {
  const original = await nodeImageDataUrl(apiBaseUrl, node);
  const image = await loadImage(original);
  const crop = node.crop ?? { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight };
  const size = fitWithin(crop.width, crop.height, MAX_IMAGE_EDGE);
  const untouched = !node.crop && size.width === image.naturalWidth && size.height === image.naturalHeight;
  if (untouched && (format === "auto" || original.startsWith("data:image/jpeg"))) {
    return { dataUrl: original, width: image.naturalWidth, height: image.naturalHeight };
  }
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable");
  const keepAlpha = format === "auto" && !original.startsWith("data:image/jpeg");
  if (!keepAlpha) {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, size.width, size.height);
  }
  context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, size.width, size.height);
  return {
    dataUrl: keepAlpha ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.9),
    width: size.width,
    height: size.height,
  };
}

async function mediaDataUrl(apiBaseUrl: ApiBaseUrl, node: CanvasNode): Promise<string | null> {
  const url = nodeImageUrl(apiBaseUrl, node);
  if (!url) return null;
  const response = await fetch(url);
  if (!response.ok) return null;
  const blob = await response.blob();
  if (blob.size > MAX_EMBED_BYTES) return null;
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

function today(): string {
  return new Date().toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Export the selection (or the whole board) as one self-contained HTML file. */
export async function exportBoardAsHtml(input: ExportInput): Promise<ExportResult> {
  const nodes = resolveExportNodes(input.nodes, input.selectedIds);
  if (nodes.length === 0) return { status: "empty" };
  const title = exportTitle(nodes, input.boardName);

  // Ask where to save first: nothing is read or encoded if the user cancels.
  const path = await save({ defaultPath: exportFileName(title, "html"), filters: [{ name: "Web page", extensions: ["html"] }] });
  if (!path) return { status: "cancelled" };

  let skipped = 0;
  const items: PageItem[] = [];
  for (const node of nodes) {
    const box = { x: node.x, y: node.y, width: node.width, height: node.height };
    if (node.type === "frame") {
      items.push({ kind: "frame", ...box, text: node.title });
    } else if (node.type === "text") {
      items.push({ kind: "text", ...box, text: node.text, color: STICKY_COLORS[node.stickyColor ?? "yellow"]?.bg });
    } else if (node.type === "video" || node.type === "audio") {
      const src = await mediaDataUrl(input.apiBaseUrl, node).catch(() => null);
      if (!src) {
        skipped++;
        continue;
      }
      items.push({ kind: node.type, ...box, src, caption: node.caption ?? node.title, prompt: node.prompt });
    } else if (node.type === "mesh") {
      // A 3D model goes out as a picture of its current view.
      const still = await meshPicture(input.apiBaseUrl, node);
      if (!still) {
        skipped++;
        continue;
      }
      items.push({ kind: "image", ...box, src: still.toDataURL("image/png"), caption: node.caption ?? node.title });
    } else if (!node.type || node.type === "image") {
      try {
        const rendered = await renderedImage(input.apiBaseUrl, node, "auto");
        items.push({ kind: "image", ...box, src: rendered.dataUrl, caption: node.caption, prompt: node.prompt });
      } catch {
        skipped++;
      }
    }
    // Shapes and drawings are part of the canvas, not of a shareable page.
  }

  const footer = [
    `Exported ${today()}`,
    skipped > 0 ? `${skipped} item${skipped === 1 ? " was" : "s were"} too large or unreadable and left out` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  await writeTextFile(path, buildHtmlPage({ title, bounds: boundsOf(nodes, 20), items, footer }));
  return { status: "saved", path, skipped };
}

/** The picture of a 3D model as the board shows it, or null if it cannot be drawn. */
async function meshPicture(apiBaseUrl: ApiBaseUrl, node: CanvasNode): Promise<HTMLCanvasElement | null> {
  const url = nodeImageUrl(apiBaseUrl, node);
  if (!url) return null;
  try {
    return await meshStillForNode(node, url);
  } catch {
    return null;
  }
}

/** Longest edge, in pixels, of the board overview on the first PDF page. */
const OVERVIEW_MAX_EDGE = 3000;

/**
 * Draw the whole board to a JPEG from its data, so the result does not depend
 * on where the canvas is panned or zoomed and includes off-screen items.
 */
async function boardOverview(
  apiBaseUrl: ApiBaseUrl,
  nodes: CanvasNode[],
): Promise<{ jpeg: Uint8Array; width: number; height: number } | null> {
  const bounds = boundsOf(nodes, 24);
  if (!(bounds.width > 0) || !(bounds.height > 0)) return null;
  const pictures = new Map<string, { source: CanvasImageSource; width: number; height: number }>();
  for (const node of nodes) {
    try {
      if (!node.type || node.type === "image") {
        if (!node.src) continue;
        const image = await loadImage(await nodeImageDataUrl(apiBaseUrl, node));
        pictures.set(node.id, { source: image, width: image.naturalWidth, height: image.naturalHeight });
      } else if (node.type === "mesh") {
        const still = await meshPicture(apiBaseUrl, node);
        if (still) pictures.set(node.id, { source: still, width: still.width, height: still.height });
      } else if (node.type === "video") {
        const url = nodeImageUrl(apiBaseUrl, node);
        if (!url) continue;
        const image = await loadImage(await captureVideoFrame(url, "first"));
        pictures.set(node.id, { source: image, width: image.naturalWidth, height: image.naturalHeight });
      }
    } catch {
      // Drawn as a labelled placeholder instead.
    }
  }
  const scale = overviewScale(bounds, OVERVIEW_MAX_EDGE);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bounds.width * scale));
  canvas.height = Math.max(1, Math.round(bounds.height * scale));
  const context = canvas.getContext("2d");
  if (!context) return null;
  renderBoard(context, { nodes, bounds, scale, pictures, stickyColors: STICKY_COLORS });
  return { jpeg: dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.9)), width: canvas.width, height: canvas.height };
}

/** Export the selection (or the whole board) as a PDF: the board, then one image per page. */
export async function exportBoardAsPdf(input: ExportInput): Promise<ExportResult> {
  const nodes = resolveExportNodes(input.nodes, input.selectedIds);
  if (nodes.length === 0) return { status: "empty" };
  const title = exportTitle(nodes, input.boardName);

  const path = await save({ defaultPath: exportFileName(title, "pdf"), filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (!path) return { status: "cancelled" };

  const pages: PdfPage[] = [];
  let skipped = 0;
  const textWidthPt = PAGE.a4Landscape.width - 72;

  // Page 1: the board as laid out.
  try {
    const overview = await boardOverview(input.apiBaseUrl, nodes);
    if (overview) {
      pages.push({
        ...PAGE.a4Landscape,
        image: overview,
        lines: [{ text: title, size: 16, bold: true }, { text: `Exported ${today()}`, size: 9, gray: 0.45 }],
      });
    }
  } catch {
    // The overview is a nicety; the per-image pages below still carry the content.
  }

  const images = readingOrder(nodes.filter((node) => (!node.type || node.type === "image") && node.src));
  for (const node of images) {
    try {
      const rendered = await renderedImage(input.apiBaseUrl, node, "jpeg");
      const lines = [
        ...(node.caption ? [{ text: node.caption, size: 12, bold: true }] : []),
        ...(node.prompt ? wrapText(node.prompt, 9, textWidthPt, 6).map((text) => ({ text, size: 9, gray: 0.35 })) : []),
      ];
      pages.push({
        ...PAGE.a4Landscape,
        image: { jpeg: dataUrlToBytes(rendered.dataUrl), width: rendered.width, height: rendered.height },
        lines,
      });
    } catch {
      skipped++;
    }
  }

  if (pages.length === 0) return { status: "empty" };
  await writeFile(path, buildPdf(pages));
  return { status: "saved", path, skipped };
}
