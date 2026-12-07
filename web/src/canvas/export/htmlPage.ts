import type { Bounds } from "./exportTargets";

export type PageItemKind = "image" | "video" | "audio" | "text" | "frame";

/** One thing on the exported page, positioned in board coordinates. */
export type PageItem = {
  kind: PageItemKind;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Embedded media, as a data URL. */
  src?: string;
  /** Sticky note text or frame title. */
  text?: string;
  /** Sticky note background colour. */
  color?: string;
  caption?: string;
  prompt?: string;
};

export type PageInput = {
  title: string;
  bounds: Bounds;
  items: PageItem[];
  /** Shown in the footer, e.g. "Exported 4 Dec 2026". */
  footer?: string;
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Only data URLs of media types are embedded; anything else is dropped. */
export function safeMediaSrc(src: string | undefined, kind: PageItemKind): string | null {
  if (!src) return null;
  const prefix = kind === "image" ? "data:image/" : kind === "video" ? "data:video/" : kind === "audio" ? "data:audio/" : null;
  if (!prefix || !src.startsWith(prefix)) return null;
  // A data URL cannot contain a quote unless it is malformed; refuse those.
  if (/["'<>\s]/.test(src)) return null;
  return src;
}

/** Colours are written into a style attribute, so only plain hex is allowed. */
export function safeColor(color: string | undefined, fallback: string): string {
  return color && /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : fallback;
}

function percent(value: number, total: number): string {
  if (!(total > 0)) return "0%";
  return `${((value / total) * 100).toFixed(3)}%`;
}

function boardItem(item: PageItem, bounds: Bounds): string {
  const style = [
    `left:${percent(item.x - bounds.x, bounds.width)}`,
    `top:${percent(item.y - bounds.y, bounds.height)}`,
    `width:${percent(item.width, bounds.width)}`,
    `height:${percent(item.height, bounds.height)}`,
  ].join(";");
  const label = escapeHtml(item.caption || item.prompt || item.kind);

  if (item.kind === "frame") {
    return `<div class="frame" style="${style}"><span>${escapeHtml(item.text || "Frame")}</span></div>`;
  }
  if (item.kind === "text") {
    return `<div class="note" style="${style};background:${safeColor(item.color, "#fef08a")}">${escapeHtml(item.text ?? "")}</div>`;
  }
  const src = safeMediaSrc(item.src, item.kind);
  if (!src) return "";
  if (item.kind === "image") return `<img class="item" style="${style}" src="${src}" alt="${label}">`;
  if (item.kind === "video") return `<video class="item" style="${style}" src="${src}" controls playsinline preload="metadata"></video>`;
  return `<div class="item audio" style="${style}"><audio src="${src}" controls preload="metadata"></audio></div>`;
}

function detailCard(item: PageItem): string {
  const src = safeMediaSrc(item.src, item.kind);
  if (!src) return "";
  const media =
    item.kind === "image"
      ? `<img src="${src}" alt="${escapeHtml(item.caption || item.prompt || "image")}" loading="lazy">`
      : item.kind === "video"
        ? `<video src="${src}" controls playsinline preload="metadata"></video>`
        : `<audio src="${src}" controls preload="metadata"></audio>`;
  const caption = item.caption ? `<h3>${escapeHtml(item.caption)}</h3>` : "";
  const prompt = item.prompt ? `<p>${escapeHtml(item.prompt)}</p>` : "";
  return `<figure>${media}${caption || prompt ? `<figcaption>${caption}${prompt}</figcaption>` : ""}</figure>`;
}

const STYLES = `
:root{color-scheme:light dark;--bg:#fafafa;--fg:#18181b;--muted:#71717a;--line:#e4e4e7;--card:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#09090b;--fg:#f4f4f5;--muted:#a1a1aa;--line:#27272a;--card:#18181b}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1200px;margin:0 auto;padding:40px 24px 64px}
h1{font-size:28px;line-height:1.2;margin:0 0 4px;text-wrap:balance}
.meta{color:var(--muted);font-size:13px;margin:0 0 28px}
.board{position:relative;width:100%;border:1px solid var(--line);border-radius:12px;background:var(--card);overflow:hidden}
.board .item{position:absolute;object-fit:cover;border-radius:4px}
.board .audio{display:flex;align-items:center}
.board .audio audio{width:100%}
.board .frame{position:absolute;border:1px dashed var(--line);border-radius:8px}
.board .frame span{position:absolute;left:8px;top:4px;font-size:11px;color:var(--muted);white-space:nowrap}
.board .note{position:absolute;padding:clamp(4px,1.2vw,16px);border-radius:4px;color:#18181b;font-size:clamp(8px,1.1vw,14px);line-height:1.35;overflow:hidden;white-space:pre-wrap}
h2{font-size:16px;margin:40px 0 16px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:20px}
figure{margin:0;border:1px solid var(--line);border-radius:10px;background:var(--card);overflow:hidden}
figure img,figure video{display:block;width:100%;height:auto}
figure audio{display:block;width:calc(100% - 24px);margin:12px}
figcaption{padding:10px 12px 12px}
figcaption h3{font-size:13px;margin:0 0 4px}
figcaption p{font-size:13px;color:var(--muted);margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
footer{margin-top:40px;color:var(--muted);font-size:12px}
@media print{main{padding:0}.board,figure{break-inside:avoid}}
`.trim();

/**
 * A single self-contained HTML file: the board laid out as it was on the
 * canvas, then every image, video and clip with its caption and prompt. No
 * scripts and no network requests, so it opens anywhere and can be emailed.
 */
export function buildHtmlPage(input: PageInput): string {
  const { bounds } = input;
  const aspect = bounds.width > 0 && bounds.height > 0 ? `${bounds.width} / ${bounds.height}` : "16 / 9";
  // Frames first so they sit behind their contents.
  const ordered = [...input.items.filter((item) => item.kind === "frame"), ...input.items.filter((item) => item.kind !== "frame")];
  const board = ordered.map((item) => boardItem(item, bounds)).filter(Boolean).join("\n");
  const media = input.items.filter((item) => item.kind === "image" || item.kind === "video" || item.kind === "audio");
  const cards = media.map(detailCard).filter(Boolean).join("\n");
  const title = escapeHtml(input.title);
  const count = media.length;

  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    // Nothing on the page may load from anywhere: media is embedded, scripts are not used.
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'">`,
    `<title>${title}</title>`,
    `<style>${STYLES}</style>`,
    "</head>",
    "<body>",
    "<main>",
    `<h1>${title}</h1>`,
    `<p class="meta">${count} item${count === 1 ? "" : "s"}</p>`,
    board ? `<div class="board" style="aspect-ratio:${aspect}">\n${board}\n</div>` : "",
    cards ? `<h2>Items</h2>\n<div class="grid">\n${cards}\n</div>` : "",
    input.footer ? `<footer>${escapeHtml(input.footer)}</footer>` : "",
    "</main>",
    "</body>",
    "</html>",
  ]
    .filter(Boolean)
    .join("\n");
}
