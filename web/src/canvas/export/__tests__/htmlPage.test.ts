import { describe, expect, it } from "vitest";
import { buildHtmlPage, escapeHtml, safeColor, safeMediaSrc, type PageItem } from "../htmlPage";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const MP4 = "data:video/mp4;base64,AAAA";
const MP3 = "data:audio/mpeg;base64,AAAA";
const bounds = { x: 100, y: 100, width: 1000, height: 500 };

describe("escapeHtml", () => {
  it("escapes markup characters", () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'y'`)).toBe("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;");
  });
});

describe("safeMediaSrc", () => {
  it("allows only data URLs of the matching media type", () => {
    expect(safeMediaSrc(PNG, "image")).toBe(PNG);
    expect(safeMediaSrc(MP4, "video")).toBe(MP4);
    expect(safeMediaSrc(MP3, "audio")).toBe(MP3);
    expect(safeMediaSrc(MP4, "image")).toBeNull();
    expect(safeMediaSrc("https://example.com/a.png", "image")).toBeNull();
    expect(safeMediaSrc("javascript:alert(1)", "image")).toBeNull();
    expect(safeMediaSrc("data:text/html;base64,AAAA", "image")).toBeNull();
    expect(safeMediaSrc(undefined, "image")).toBeNull();
    expect(safeMediaSrc(PNG, "text")).toBeNull();
  });

  it("refuses data URLs that could break out of an attribute", () => {
    expect(safeMediaSrc('data:image/png;base64,AA" onerror="alert(1)', "image")).toBeNull();
    expect(safeMediaSrc("data:image/svg+xml,<svg onload=alert(1)>", "image")).toBeNull();
  });
});

describe("safeColor", () => {
  it("allows only hex colours", () => {
    expect(safeColor("#fef08a", "#000")).toBe("#fef08a");
    expect(safeColor("#FFF", "#000")).toBe("#FFF");
    expect(safeColor("red;background:url(x)", "#000")).toBe("#000");
    expect(safeColor(undefined, "#000")).toBe("#000");
  });
});

describe("buildHtmlPage", () => {
  const items: PageItem[] = [
    { kind: "image", x: 100, y: 100, width: 500, height: 250, src: PNG, caption: "flux-pro", prompt: 'a <b>red</b> "car"' },
    { kind: "frame", x: 100, y: 100, width: 1000, height: 500, text: "Hero <shots>" },
    { kind: "text", x: 600, y: 350, width: 200, height: 100, text: "Note & more", color: "#bbf7d0" },
    { kind: "video", x: 600, y: 100, width: 500, height: 250, src: MP4 },
    { kind: "audio", x: 100, y: 400, width: 300, height: 100, src: MP3, caption: "Voice" },
  ];
  const html = buildHtmlPage({ title: "Launch <board>", bounds, items, footer: "Exported 4 Dec 2026" });

  it("is a complete document with no scripts and a locked-down CSP", () => {
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("</html>");
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/https?:\/\//);
  });

  it("escapes every piece of user text", () => {
    expect(html).toContain("<title>Launch &lt;board&gt;</title>");
    expect(html).toContain("<h1>Launch &lt;board&gt;</h1>");
    expect(html).toContain("Hero &lt;shots&gt;");
    expect(html).toContain("a &lt;b&gt;red&lt;/b&gt; &quot;car&quot;");
    expect(html).toContain("Note &amp; more");
    expect(html).not.toContain("<b>red</b>");
  });

  it("positions items as percentages of the board", () => {
    expect(html).toContain("aspect-ratio:1000 / 500");
    expect(html).toContain('<img class="item" style="left:0.000%;top:0.000%;width:50.000%;height:50.000%"');
    expect(html).toContain("left:50.000%;top:50.000%;width:20.000%;height:20.000%;background:#bbf7d0");
  });

  it("draws frames before their contents and embeds playable media", () => {
    expect(html.indexOf('class="frame"')).toBeLessThan(html.indexOf('class="item"'));
    expect(html).toContain(`<video class="item"`);
    expect(html).toContain(`<audio src="${MP3}" controls`);
    expect(html).toContain("<p class=\"meta\">3 items</p>");
    expect(html).toContain("<h3>flux-pro</h3>");
    expect(html).toContain("Exported 4 Dec 2026");
  });

  it("drops media it cannot embed safely and copes with an empty board", () => {
    const unsafe = buildHtmlPage({
      title: "x",
      bounds,
      items: [{ kind: "image", x: 0, y: 0, width: 1, height: 1, src: "https://tracker.example/pixel.png" }],
    });
    expect(unsafe).not.toContain("tracker.example");
    expect(unsafe).not.toContain("<img");
    expect(unsafe).not.toContain("<footer>");

    const empty = buildHtmlPage({ title: "Empty", bounds: { x: 0, y: 0, width: 0, height: 0 }, items: [] });
    expect(empty).toContain("0 items");
    expect(empty).not.toContain('class="board"');

    const single = buildHtmlPage({ title: "One", bounds, items: [items[0]!] });
    expect(single).toContain("1 item<");
  });
});
