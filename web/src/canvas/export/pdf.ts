/**
 * A minimal PDF writer: pages made of JPEG images and lines of text. It exists
 * so boards can be exported without pulling in a PDF library; it writes only
 * the handful of PDF features that needs.
 */

export type PdfImage = {
  /** JPEG file bytes. */
  jpeg: Uint8Array;
  /** Pixel size of the JPEG. */
  width: number;
  height: number;
};

export type PdfTextLine = { text: string; size?: number; bold?: boolean; gray?: number };

export type PdfPage = {
  /** Page size in points (1/72 inch). */
  width: number;
  height: number;
  image?: PdfImage;
  /** Lines drawn under the image (or from the top when there is none). */
  lines?: PdfTextLine[];
};

export const PAGE = {
  a4Landscape: { width: 841.89, height: 595.28 },
  a4Portrait: { width: 595.28, height: 841.89 },
} as const;

const MARGIN = 36;
const LINE_GAP = 1.35;

/** Fit a box inside another, preserving aspect ratio, never enlarging past `maxScale`. */
export function fitRect(
  width: number,
  height: number,
  boxWidth: number,
  boxHeight: number,
  maxScale = Number.POSITIVE_INFINITY,
): { width: number; height: number } {
  if (!(width > 0) || !(height > 0) || !(boxWidth > 0) || !(boxHeight > 0)) return { width: 0, height: 0 };
  const scale = Math.min(boxWidth / width, boxHeight / height, maxScale);
  return { width: width * scale, height: height * scale };
}

/**
 * Encode text for a PDF literal string in WinAnsi. Characters the standard
 * fonts cannot show are replaced with "?" rather than corrupting the file.
 */
export function pdfString(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (char === "\\" || char === "(" || char === ")") out += `\\${char}`;
    else if (code >= 32 && code <= 126) out += char;
    else if (code >= 160 && code <= 255) out += `\\${code.toString(8).padStart(3, "0")}`;
    else if (char === "‘" || char === "’") out += "'";
    else if (char === "“" || char === "”") out += '"';
    else if (char === "–" || char === "—") out += "-";
    else if (char === "…") out += "...";
    else if (char === "\t" || char === "\n" || char === "\r") out += " ";
    else out += "?";
  }
  return out;
}

/** Approximate width of Helvetica text, in points. Good enough for wrapping. */
export function textWidth(text: string, size: number): number {
  let units = 0;
  for (const char of text) {
    if ("iljtfI.,:;'|! ".includes(char)) units += 0.28;
    else if ("mwMW@".includes(char)) units += 0.85;
    else if (char >= "A" && char <= "Z") units += 0.68;
    else units += 0.52;
  }
  return units * size;
}

/** Greedy word wrap to a width in points; very long words are split. */
export function wrapText(text: string, size: number, maxWidth: number, maxLines = Number.POSITIVE_INFINITY): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let current = "";
    for (const rawWord of paragraph.split(/\s+/).filter(Boolean)) {
      let word = rawWord;
      while (textWidth(word, size) > maxWidth && word.length > 1) {
        // Split an over-long word at the last character that fits.
        let cut = word.length - 1;
        while (cut > 1 && textWidth(word.slice(0, cut), size) > maxWidth) cut--;
        if (current) {
          lines.push(current);
          current = "";
        }
        lines.push(word.slice(0, cut));
        word = word.slice(cut);
      }
      const candidate = current ? `${current} ${word}` : word;
      if (current && textWidth(candidate, size) > maxWidth) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
  }
  if (lines.length > maxLines) {
    const kept = lines.slice(0, Math.max(1, maxLines));
    kept[kept.length - 1] = `${kept[kept.length - 1]!.replace(/\s+\S*$/, "")}...`;
    return kept;
  }
  return lines;
}

function num(value: number): string {
  return Number(value.toFixed(2)).toString();
}

/** The content stream for one page: the image at the top, text below it. */
export function pageContent(page: PdfPage, imageName: string | null): string {
  const ops: string[] = [];
  const usableWidth = page.width - MARGIN * 2;
  const lines = page.lines ?? [];
  const textHeight = lines.reduce((sum, line) => sum + (line.size ?? 10) * LINE_GAP, 0);
  let cursor = page.height - MARGIN;

  if (page.image && imageName) {
    const available = Math.max(0, page.height - MARGIN * 2 - (lines.length > 0 ? textHeight + 12 : 0));
    // Never blow an image up past 1 px = 0.75 pt (96 dpi); small images stay sharp.
    const fitted = fitRect(page.image.width, page.image.height, usableWidth, available, 0.75);
    const x = (page.width - fitted.width) / 2;
    const y = cursor - fitted.height;
    ops.push(`q ${num(fitted.width)} 0 0 ${num(fitted.height)} ${num(x)} ${num(y)} cm /${imageName} Do Q`);
    cursor = y - 12;
  }

  for (const line of lines) {
    const size = line.size ?? 10;
    cursor -= size;
    const gray = Math.min(1, Math.max(0, line.gray ?? 0));
    ops.push(`BT /${line.bold ? "F2" : "F1"} ${num(size)} Tf ${num(gray)} g ${num(MARGIN)} ${num(cursor)} Td (${pdfString(line.text)}) Tj ET`);
    cursor -= size * (LINE_GAP - 1);
  }
  return ops.join("\n");
}

const encoder = new TextEncoder();

/** Assemble a PDF file from pages. */
export function buildPdf(pages: PdfPage[]): Uint8Array {
  // Object numbering: 1 catalog, 2 page tree, 3 Helvetica, 4 Helvetica-Bold,
  // then per page: page, content, and (when present) image.
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (data: string | Uint8Array) => {
    const bytes = typeof data === "string" ? encoder.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const beginObject = (id: number) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
  };

  const ids = pages.map((page, index) => {
    const base = 5 + index * 3;
    return { page: base, content: base + 1, image: page.image ? base + 2 : null };
  });
  const totalObjects = 4 + pages.length * 3;

  // "%PDF" header plus a comment of high bytes, which marks the file as binary.
  push("%PDF-1.4\n");
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  beginObject(1);
  push("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  beginObject(2);
  push(`<< /Type /Pages /Count ${pages.length} /Kids [${ids.map((id) => `${id.page} 0 R`).join(" ")}] >>\nendobj\n`);
  beginObject(3);
  push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n");
  beginObject(4);
  push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n");

  pages.forEach((page, index) => {
    const id = ids[index]!;
    const imageName = id.image ? `Im${index}` : null;
    const content = encoder.encode(pageContent(page, imageName));
    const xobject = id.image ? ` /XObject << /${imageName} ${id.image} 0 R >>` : "";

    beginObject(id.page);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobject} >> /Contents ${id.content} 0 R >>\nendobj\n`,
    );

    beginObject(id.content);
    push(`<< /Length ${content.length} >>\nstream\n`);
    push(content);
    push("\nendstream\nendobj\n");

    if (id.image && page.image) {
      beginObject(id.image);
      push(
        `<< /Type /XObject /Subtype /Image /Width ${Math.round(page.image.width)} /Height ${Math.round(page.image.height)} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.image.jpeg.length} >>\nstream\n`,
      );
      push(page.image.jpeg);
      push("\nendstream\nendobj\n");
    }
  });

  const xrefOffset = length;
  let xref = `xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= totalObjects; id++) {
    const offset = offsets[id];
    // Ids reserved for images a page does not have are marked free.
    xref += offset === undefined ? "0000000000 00000 f \n" : `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  push(xref);
  push(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let position = 0;
  for (const chunk of chunks) {
    out.set(chunk, position);
    position += chunk.length;
  }
  return out;
}

/** Decode a base64 data URL into its bytes. Throws on anything else. */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const match = /^data:[^;,]*;base64,(.*)$/s.exec(dataUrl);
  if (!match) throw new Error("Not a base64 data URL");
  const binary = atob(match[1]!);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
