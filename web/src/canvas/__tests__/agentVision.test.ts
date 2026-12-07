import { describe, expect, it } from "vitest";
import { attachImages, hasImages, imageLegend, stripImages, visionCandidates } from "../agentVision";

describe("visionCandidates", () => {
  const nodes = [
    { id: "a", src: "a.png" },
    { id: "b", type: "video" as const, src: "b.mp4" },
    { id: "c", src: "c.png", loadingStatus: "running" as const },
    { id: "d", type: "image" as const, src: "d.png" },
    { id: "e" },
    { id: "f", src: "f.png" },
  ];

  it("keeps selected, loaded image nodes", () => {
    const selected = new Set(["a", "b", "c", "d", "e"]);
    expect(visionCandidates(nodes, selected).map((node) => node.id)).toEqual(["a", "d"]);
  });

  it("caps the count", () => {
    const selected = new Set(["a", "d", "f"]);
    expect(visionCandidates(nodes, selected, 2).map((node) => node.id)).toEqual(["a", "d"]);
    expect(visionCandidates(nodes, selected, 0)).toEqual([]);
    expect(visionCandidates(nodes, new Set())).toEqual([]);
  });
});

describe("imageLegend", () => {
  it("names each attached image's node", () => {
    expect(imageLegend([])).toBe("");
    expect(imageLegend(["n1"])).toContain("the selected canvas image — image 1 = node n1");
    expect(imageLegend(["n1", "n2"])).toContain("images — image 1 = node n1, image 2 = node n2");
  });
});

describe("attachImages / stripImages", () => {
  const messages = [
    { role: "user", content: "first" },
    { role: "assistant", content: "ok" },
    { role: "user", content: "make this darker" },
    { role: "tool", content: "{}" },
  ];
  const images = [
    { nodeId: "n1", dataUrl: "data:image/jpeg;base64,AAA" },
    { nodeId: "n2", dataUrl: "data:image/jpeg;base64,BBB" },
  ];

  it("attaches to the latest user message only", () => {
    const result = attachImages(messages, images);
    expect(result).not.toBe(messages);
    expect(result[0]).toBe(messages[0]);
    expect(result[3]).toBe(messages[3]);
    const content = result[2]!.content as unknown as { type: string; text?: string; image_url?: { url: string } }[];
    expect(content).toHaveLength(3);
    expect(content[0]!.text).toMatch(/^make this darker/);
    expect(content[0]!.text).toContain("image 2 = node n2");
    expect(content[1]).toEqual({ type: "image_url", image_url: { url: images[0]!.dataUrl } });
    expect(hasImages(result)).toBe(true);
    // The input is not mutated.
    expect(messages[2]!.content).toBe("make this darker");
  });

  it("is a no-op without images or without a user message", () => {
    expect(attachImages(messages, [])).toBe(messages);
    const noUser = [{ role: "assistant", content: "hi" }];
    expect(attachImages(noUser, images)).toBe(noUser);
    expect(hasImages(messages)).toBe(false);
  });

  it("strips images back to text", () => {
    const stripped = stripImages(attachImages(messages, images));
    expect(hasImages(stripped)).toBe(false);
    expect(stripped[2]!.content).toMatch(/^make this darker/);
    expect(stripped[0]).toBe(messages[0]);
  });

  it("handles a non-string content when attaching", () => {
    const result = attachImages([{ role: "user", content: null }], images.slice(0, 1));
    const content = result[0]!.content as unknown as { text?: string }[];
    expect(content[0]!.text).toContain("image 1 = node n1");
  });
});
