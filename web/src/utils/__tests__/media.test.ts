import { describe, expect, it } from "vitest";
import {
  formatDuration,
  mediaKindForAsset,
  mediaKindForFile,
  mediaKindForUrl,
  thumbnailUrl,
  urlExtension,
} from "../media";

describe("urlExtension", () => {
  it("reads the extension and ignores query, hash and dotted directories", () => {
    expect(urlExtension("/storage/gen_1_asset.PNG?v=1#x")).toBe("png");
    expect(urlExtension("https://cdn.example.com/a.b/clip.mp4")).toBe("mp4");
    expect(urlExtension("/storage/a.b/noext")).toBe("");
    expect(urlExtension("/storage/.hidden")).toBe("");
  });
});

describe("mediaKindForUrl", () => {
  it("classifies by extension", () => {
    expect(mediaKindForUrl("/storage/x.mp4")).toBe("video");
    expect(mediaKindForUrl("/storage/x.webm?v=2")).toBe("video");
    expect(mediaKindForUrl("/storage/x.wav")).toBe("audio");
    expect(mediaKindForUrl("/storage/x.png")).toBe("image");
    expect(mediaKindForUrl("/storage/x")).toBe("image");
  });

  it("classifies data URLs by MIME type and tolerates empty input", () => {
    expect(mediaKindForUrl("data:video/mp4;base64,AAAA")).toBe("video");
    expect(mediaKindForUrl("data:audio/mpeg;base64,AAAA")).toBe("audio");
    expect(mediaKindForUrl("data:image/png;base64,AAAA")).toBe("image");
    expect(mediaKindForUrl(null)).toBe("image");
    expect(mediaKindForUrl(undefined)).toBe("image");
  });
});

describe("mediaKindForAsset", () => {
  it("trusts an explicit media type, otherwise the extension", () => {
    expect(mediaKindForAsset({ type: "video", url: "/storage/x.bin" })).toBe("video");
    expect(mediaKindForAsset({ type: "audio", url: "/storage/x.bin" })).toBe("audio");
    // Providers store video output under the generic "image" type.
    expect(mediaKindForAsset({ type: "image", url: "/storage/x.mp4" })).toBe("video");
    expect(mediaKindForAsset({ type: "square", url: "/storage/x.png" })).toBe("image");
  });
});

describe("mediaKindForFile", () => {
  it("uses MIME type first, then extension", () => {
    expect(mediaKindForFile({ type: "image/png", name: "a" })).toBe("image");
    expect(mediaKindForFile({ type: "video/quicktime", name: "a" })).toBe("video");
    expect(mediaKindForFile({ type: "audio/wav", name: "a" })).toBe("audio");
    expect(mediaKindForFile({ type: "", name: "clip.MOV" })).toBe("video");
    expect(mediaKindForFile({ type: "", name: "voice.flac" })).toBe("audio");
    expect(mediaKindForFile({ type: "", name: "pic.webp" })).toBe("image");
    expect(mediaKindForFile({ type: "application/pdf", name: "doc.pdf" })).toBeNull();
  });
});

describe("thumbnailUrl", () => {
  it("derives the sibling thumbnail for storage images and keeps the query", () => {
    expect(thumbnailUrl("/storage/gen_1_asset_a.png")).toBe("/storage/gen_1_asset_a.thumb.jpg");
    expect(thumbnailUrl("/storage/gen_1_asset_a.JPEG?v=2026")).toBe("/storage/gen_1_asset_a.thumb.jpg?v=2026");
    expect(
      thumbnailUrl("asset://localhost/%2FUsers%2Fme%2Fstorage%2Fgen_1_asset_a.webp?v=1"),
    ).toBe("asset://localhost/%2FUsers%2Fme%2Fstorage%2Fgen_1_asset_a.thumb.jpg?v=1");
    expect(
      thumbnailUrl("http://asset.localhost/C%3A%5CUsers%5Cme%5Cstorage%5Cgen_1_asset_a.png"),
    ).toBe("http://asset.localhost/C%3A%5CUsers%5Cme%5Cstorage%5Cgen_1_asset_a.thumb.jpg");
  });

  it("returns null when there can be no thumbnail", () => {
    expect(thumbnailUrl("/storage/gen_1_asset_a.mp4")).toBeNull();
    expect(thumbnailUrl("/storage/gen_1_asset_a.thumb.jpg")).toBeNull();
    expect(thumbnailUrl("https://replicate.delivery/out.png")).toBeNull();
    expect(thumbnailUrl("blob:tauri://localhost/abc")).toBeNull();
    expect(thumbnailUrl("data:image/png;base64,AAAA")).toBeNull();
    expect(thumbnailUrl("")).toBeNull();
    expect(thumbnailUrl(null)).toBeNull();
  });
});

describe("formatDuration", () => {
  it("formats seconds as m:ss and rejects invalid values", () => {
    expect(formatDuration(5)).toBe("0:05");
    expect(formatDuration(65.4)).toBe("1:05");
    expect(formatDuration(600)).toBe("10:00");
    expect(formatDuration(null)).toBe("");
    expect(formatDuration(Number.NaN)).toBe("");
    expect(formatDuration(-3)).toBe("");
  });
});
