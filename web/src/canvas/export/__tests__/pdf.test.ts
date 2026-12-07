import { describe, expect, it } from "vitest";
import { buildPdf, dataUrlToBytes, fitRect, PAGE, pageContent, pdfString, textWidth, wrapText, type PdfPage } from "../pdf";

const latin1 = new TextDecoder("latin1");
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);

describe("fitRect", () => {
  it("fits inside the box, keeping the aspect ratio", () => {
    expect(fitRect(2000, 1000, 500, 500)).toEqual({ width: 500, height: 250 });
    expect(fitRect(1000, 2000, 500, 500)).toEqual({ width: 250, height: 500 });
  });

  it("honours a maximum scale and rejects degenerate input", () => {
    expect(fitRect(100, 100, 500, 500, 0.75)).toEqual({ width: 75, height: 75 });
    expect(fitRect(0, 100, 500, 500)).toEqual({ width: 0, height: 0 });
    expect(fitRect(100, 100, 0, 500)).toEqual({ width: 0, height: 0 });
  });
});

describe("pdfString", () => {
  it("escapes delimiters and backslashes", () => {
    expect(pdfString("a (b) \\ c")).toBe("a \\(b\\) \\\\ c");
  });

  it("encodes Latin-1 as octal and replaces what the font cannot show", () => {
    expect(pdfString("café")).toBe("caf\\351");
    expect(pdfString("“quote” – it’s…")).toBe('"quote" - it\'s...');
    expect(pdfString("日本 ok")).toBe("?? ok");
    expect(pdfString("a\tb\nc")).toBe("a b c");
    expect(pdfString("emoji 🎨")).toBe("emoji ?");
  });
});

describe("wrapText", () => {
  it("wraps at word boundaries within the width", () => {
    const lines = wrapText("the quick brown fox jumps over the lazy dog", 10, 80);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(textWidth(line, 10)).toBeLessThanOrEqual(80);
    expect(lines.join(" ")).toBe("the quick brown fox jumps over the lazy dog");
  });

  it("keeps paragraphs apart, splits very long words and truncates", () => {
    expect(wrapText("one\ntwo", 10, 500)).toEqual(["one", "two"]);
    const split = wrapText("x".repeat(100), 10, 60);
    expect(split.length).toBeGreaterThan(1);
    expect(split.join("")).toBe("x".repeat(100));
    const truncated = wrapText("alpha beta gamma delta epsilon zeta eta theta", 10, 60, 2);
    expect(truncated).toHaveLength(2);
    expect(truncated[1]!.endsWith("...")).toBe(true);
    expect(wrapText("", 10, 100)).toEqual([]);
  });
});

describe("pageContent", () => {
  it("draws the image centred, then the text below it", () => {
    const page: PdfPage = {
      ...PAGE.a4Landscape,
      image: { jpeg, width: 1600, height: 900 },
      lines: [{ text: "Title", size: 14, bold: true }, { text: "prompt (text)", gray: 0.4 }],
    };
    const content = pageContent(page, "Im0");
    expect(content).toMatch(/^q [\d.]+ 0 0 [\d.]+ [\d.]+ [\d.]+ cm \/Im0 Do Q/);
    expect(content).toContain("/F2 14 Tf 0 g");
    expect(content).toContain("/F1 10 Tf 0.4 g");
    expect(content).toContain("(prompt \\(text\\)) Tj");
    const [, w, h, x] = content.match(/^q ([\d.]+) 0 0 ([\d.]+) ([\d.]+)/)!.map(Number);
    // Centred horizontally, inside the margins, aspect ratio preserved.
    expect(x! + w! / 2).toBeCloseTo(PAGE.a4Landscape.width / 2, 0);
    expect(w! / h!).toBeCloseTo(1600 / 900, 1);
    expect(w!).toBeLessThanOrEqual(PAGE.a4Landscape.width - 72);
  });

  it("handles a text-only page and clamps grey values", () => {
    const content = pageContent({ ...PAGE.a4Portrait, lines: [{ text: "only", gray: 7 }] }, null);
    expect(content).not.toContain("Do");
    expect(content).toContain(" 1 g ");
    expect(pageContent({ ...PAGE.a4Portrait }, null)).toBe("");
  });
});

describe("buildPdf", () => {
  const pages: PdfPage[] = [
    { ...PAGE.a4Landscape, image: { jpeg, width: 4, height: 2 }, lines: [{ text: "Board" }] },
    { ...PAGE.a4Portrait, lines: [{ text: "Notes only" }] },
  ];
  const bytes = buildPdf(pages);
  const text = latin1.decode(bytes);

  it("has a header, a page tree and a trailer", () => {
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(text).toContain("/Type /Pages /Count 2 /Kids [5 0 R 8 0 R]");
    expect(text).toContain("/Filter /DCTDecode /Length 10");
    expect(text).toContain("/Width 4 /Height 2");
    expect(text).toContain("/MediaBox [0 0 841.89 595.28]");
  });

  it("writes a cross-reference table whose offsets point at their objects", () => {
    const startxref = Number(text.match(/startxref\n(\d+)\n%%EOF/)![1]);
    expect(text.slice(startxref, startxref + 5)).toBe("xref\n");
    const table = text.slice(startxref).split("\n");
    const count = Number(table[1]!.split(" ")[1]);
    expect(count).toBe(11); // 10 objects + the free entry
    const entries = table.slice(2, 2 + count);
    expect(entries[0]).toBe("0000000000 65535 f ");
    let inUse = 0;
    entries.forEach((entry, id) => {
      expect(entry).toHaveLength(19);
      if (!entry.endsWith(" n ")) return;
      inUse++;
      const offset = Number(entry.slice(0, 10));
      expect(text.slice(offset, offset + `${id} 0 obj`.length)).toBe(`${id} 0 obj`);
    });
    // Page 2 has no image, so its reserved image object is free.
    expect(inUse).toBe(9);
    expect(entries[10]).toBe("0000000000 00000 f ");
    expect(text).toContain("/Size 11 /Root 1 0 R");
  });

  it("embeds the JPEG bytes untouched and declares stream lengths exactly", () => {
    const marker = text.indexOf("/Filter /DCTDecode");
    const streamStart = text.indexOf("stream\n", marker) + "stream\n".length;
    expect(Array.from(bytes.slice(streamStart, streamStart + jpeg.length))).toEqual(Array.from(jpeg));

    const contentHeader = text.match(/6 0 obj\n<< \/Length (\d+) >>\nstream\n/)!;
    const declared = Number(contentHeader[1]);
    const start = text.indexOf(contentHeader[0]) + contentHeader[0].length;
    expect(text.slice(start + declared, start + declared + "\nendstream".length)).toBe("\nendstream");
  });

  it("produces a valid empty document", () => {
    const empty = latin1.decode(buildPdf([]));
    expect(empty).toContain("/Count 0 /Kids []");
    expect(empty).toContain("/Size 5 /Root 1 0 R");
  });
});

describe("dataUrlToBytes", () => {
  it("decodes base64 data URLs", () => {
    expect(Array.from(dataUrlToBytes("data:image/jpeg;base64,/9j/4A=="))).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(dataUrlToBytes("data:;base64,")).toHaveLength(0);
  });

  it("rejects anything else", () => {
    expect(() => dataUrlToBytes("https://example.com/a.jpg")).toThrow(/Not a base64 data URL/);
    expect(() => dataUrlToBytes("data:text/plain,hello")).toThrow();
  });
});
