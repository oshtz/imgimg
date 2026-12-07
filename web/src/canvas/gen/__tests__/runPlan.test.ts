import { describe, expect, it } from "vitest";
import type { WorkflowSummary } from "../../../api";
import type { CanvasNode } from "../../types";
import { clearanceOffset, planRun, resolveCells, skeletonSize, type PlanContext } from "../runPlan";
import type { GenerationTarget } from "../targets";

function target(id: string, model: string | null = `owner/${id}`, overrides: Partial<WorkflowSummary> = {}): GenerationTarget {
  return {
    workflow: {
      id,
      label: id,
      outputMode: "single_image",
      ui: { aspectRatio: true, batchSize: false },
      engine: "replicate",
      dynamicModel: true,
      supportsImageInput: true,
      ...overrides,
    },
    providerModelId: model,
  };
}

function context(nodes: CanvasNode[] = []): PlanContext {
  let next = 0;
  return { nodes, viewport: { x: 0, y: 0, scale: 1 }, newId: () => `id-${next++}` };
}

const image = target("replicate-image", "owner/flux");
const sourceNode: CanvasNode = {
  id: "src",
  x: 100,
  y: 100,
  width: 400,
  height: 400,
  naturalWidth: 1024,
  naturalHeight: 1024,
  zIndex: 1,
  src: "/storage/a.png",
  generationId: "gen_src",
};

function overlaps(a: CanvasNode, b: CanvasNode): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

describe("skeletonSize", () => {
  it("sizes by output kind", () => {
    expect(skeletonSize(image, "16:9", 400)).toEqual({ width: 400, height: 225 });
    expect(skeletonSize(image, undefined, 320)).toEqual({ width: 320, height: 320 });
    expect(skeletonSize(target("replicate-video"), undefined, 400)).toEqual({ width: 400, height: 225 });
    expect(skeletonSize(target("replicate-video"), "9:16", 400)).toEqual({ width: 225, height: 400 });
    expect(skeletonSize(target("fal-audio"), "1:1", 400)).toEqual({ width: 320, height: 96 });
    expect(skeletonSize(target("fal-3d", "owner/trellis", { outputMode: "single_mesh" }), "16:9", 400)).toEqual({ width: 360, height: 360 });
  });
});

describe("resolveCells", () => {
  it("prefers explicit cells, then variables, then the bare prompt", () => {
    const explicit = [{ prompt: "a" }, { prompt: "b" }];
    expect(resolveCells({ prompt: "x [V]", targets: [image], cells: explicit, variableValues: { V: ["1"] } })).toEqual({
      cells: explicit,
      gridCols: null,
    });
    const grid = resolveCells({ prompt: "x [V]", targets: [image], variableValues: { V: ["1", "2"] } });
    expect(grid.gridCols).toBe(2);
    expect(grid.cells).toEqual([
      { prompt: "x 1", caption: "1" },
      { prompt: "x 2", caption: "2" },
    ]);
    expect(resolveCells({ prompt: "plain", targets: [image] })).toEqual({ cells: [{ prompt: "plain" }], gridCols: null });
    // Variables without values fall back to the literal prompt.
    expect(resolveCells({ prompt: "x [V]", targets: [image], variableValues: {} }).cells).toEqual([{ prompt: "x [V]" }]);
  });
});

describe("planRun", () => {
  it("returns an empty plan without targets", () => {
    const plan = planRun({ prompt: "a cat", targets: [] }, context());
    expect(plan).toEqual({ frame: null, jobs: [], requested: 0, truncated: false });
  });

  it("places a single result loose, with no frame", () => {
    const plan = planRun({ prompt: "a cat", targets: [image], aspectRatio: "16:9" }, context());
    expect(plan.frame).toBeNull();
    expect(plan.jobs).toHaveLength(1);
    const node = plan.jobs[0]!.node;
    expect(node).toMatchObject({ width: 400, height: 225, loadingStatus: "queued", loadingLabel: "a cat" });
    expect(node.type).toBeUndefined();
    expect(node.sourceNodeId).toBeUndefined();
    expect(node.parentFrameId).toBeUndefined();
    expect(plan.jobs[0]).toMatchObject({ prompt: "a cat", aspectRatio: "16:9", target: image });
  });

  it("lays several results of one prompt out without overlap and without a frame", () => {
    const plan = planRun({ prompt: "a cat", targets: [image], count: 4 }, context());
    expect(plan.frame).toBeNull();
    expect(plan.jobs).toHaveLength(4);
    const nodes = plan.jobs.map((job) => job.node);
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) expect(overlaps(nodes[i]!, nodes[j]!)).toBe(false);
    }
  });

  it("chains an edit to the right of its reference image", () => {
    const plan = planRun(
      { prompt: "make it night", targets: [image], referenceNodes: [sourceNode] },
      context([sourceNode]),
    );
    const node = plan.jobs[0]!.node;
    expect(node.sourceNodeId).toBe("src");
    expect(node.x).toBeGreaterThanOrEqual(sourceNode.x + sourceNode.width);
    expect(node.y).toBe(sourceNode.y);
    expect(overlaps(node, sourceNode)).toBe(false);
  });

  it("frames a model comparison with one column per model", () => {
    const a = target("replicate-image", "owner/flux-pro");
    const b = target("fal-image", "fal-ai/seedream", { engine: "fal" });
    const plan = planRun({ prompt: "a red car on a hill", targets: [a, b], count: 2 }, context());
    expect(plan.frame).toMatchObject({ type: "frame", title: "a red car on a hill" });
    expect(plan.jobs).toHaveLength(4);
    expect(plan.jobs.map((job) => job.node.caption)).toEqual(["flux-pro", "seedream", "flux-pro", "seedream"]);
    const [a1, b1, a2, b2] = plan.jobs.map((job) => job.node);
    expect(a1!.y).toBe(b1!.y);
    expect(b1!.x).toBeGreaterThan(a1!.x);
    expect(a2!.x).toBe(a1!.x);
    expect(a2!.y).toBeGreaterThan(a1!.y);
    expect(b2!.x).toBe(b1!.x);
    const frame = plan.frame!;
    for (const job of plan.jobs) {
      expect(job.node.parentFrameId).toBe(frame.id);
      expect(job.node.x).toBeGreaterThanOrEqual(frame.x);
      expect(job.node.y).toBeGreaterThan(frame.y);
      expect(job.node.x + job.node.width).toBeLessThanOrEqual(frame.x + frame.width);
      expect(job.node.y + job.node.height).toBeLessThanOrEqual(frame.y + frame.height);
    }
  });

  it("frames a variable grid using the grid's own columns", () => {
    const plan = planRun(
      {
        prompt: "a [COLOR] car at [TIME]",
        targets: [image],
        variableValues: { COLOR: ["red", "blue", "green"], TIME: ["dusk", "noon"] },
      },
      context(),
    );
    expect(plan.jobs).toHaveLength(6);
    expect(plan.frame!.title).toBe("a [COLOR] car at [TIME]");
    expect(plan.jobs.map((job) => job.prompt).slice(0, 3)).toEqual([
      "a red car at dusk",
      "a blue car at dusk",
      "a green car at dusk",
    ]);
    expect(plan.jobs[4]!.node.caption).toBe("blue · noon");
    const rowYs = new Set(plan.jobs.map((job) => job.node.y));
    expect(rowYs.size).toBe(2);
    const colXs = new Set(plan.jobs.map((job) => job.node.x));
    expect(colXs.size).toBe(3);
  });

  it("combines model and variable captions", () => {
    const a = target("replicate-image", "owner/flux-pro");
    const b = target("replicate-image", "owner/other");
    const plan = planRun(
      { prompt: "a [COLOR] car", targets: [a, b], variableValues: { COLOR: ["red", "blue"] } },
      context(),
    );
    expect(plan.jobs.map((job) => job.node.caption)).toEqual([
      "flux-pro · red",
      "other · red",
      "flux-pro · blue",
      "other · blue",
    ]);
  });

  it("centres mixed aspect ratios in uniform cells and honours a frame title", () => {
    const plan = planRun(
      {
        prompt: "reframe",
        targets: [image],
        frameTitle: "Social sizes",
        toolId: "reframe",
        cells: [
          { prompt: "p", caption: "1:1", aspectRatio: "1:1" },
          { prompt: "p", caption: "9:16", aspectRatio: "9:16" },
          { prompt: "p", caption: "16:9", aspectRatio: "16:9" },
        ],
        referenceNodes: [sourceNode],
      },
      context([sourceNode]),
    );
    expect(plan.frame!.title).toBe("Social sizes");
    expect(plan.frame!.x).toBeGreaterThanOrEqual(sourceNode.x + sourceNode.width);
    expect(plan.jobs.map((job) => job.aspectRatio)).toEqual(["1:1", "9:16", "16:9"]);
    const [square, tall, wide] = plan.jobs.map((job) => job.node);
    expect(square).toMatchObject({ width: 320, height: 320 });
    expect(tall).toMatchObject({ width: 180, height: 320 });
    expect(wide).toMatchObject({ width: 320, height: 180 });
    // Vertical centres line up across the row.
    expect(wide!.y + wide!.height / 2).toBe(square!.y + square!.height / 2);
    expect(plan.jobs.every((job) => job.node.sourceNodeId === "src")).toBe(true);
  });

  it("caps the number of jobs and reports truncation", () => {
    const values = Array.from({ length: 6 }, (_, i) => `v${i}`);
    const plan = planRun(
      { prompt: "[A]", targets: [image], variableValues: { A: values }, count: 3 },
      { ...context(), maxJobs: 10 },
    );
    expect(plan.requested).toBe(18);
    expect(plan.jobs).toHaveLength(10);
    expect(plan.truncated).toBe(true);
  });

  it("marks video and audio skeletons with their node type and shortens long labels", () => {
    const video = planRun({ prompt: "x".repeat(60), targets: [target("replicate-video")] }, context());
    expect(video.jobs[0]!.node.type).toBe("video");
    expect(video.jobs[0]!.node.loadingLabel).toBe(`${"x".repeat(40)}…`);
    const audio = planRun({ prompt: "  ", targets: [target("fal-audio")] }, context());
    expect(audio.jobs[0]!.node.type).toBe("audio");
    expect(audio.jobs[0]!.node.loadingLabel).toBe("Generating…");
  });
});

describe("clearanceOffset", () => {
  const box = { x: 0, y: 0, width: 100, height: 100 };

  it("is zero when nothing is in the way", () => {
    expect(clearanceOffset([box], [])).toBe(0);
    expect(clearanceOffset([], [box])).toBe(0);
    expect(clearanceOffset([box], [{ x: 500, y: 0, width: 100, height: 100 }])).toBe(0);
  });

  it("slides past everything stacked in the way", () => {
    const first = { x: 0, y: 0, width: 100, height: 100 };
    const second = { x: 0, y: 120, width: 100, height: 100 };
    expect(clearanceOffset([box], [first])).toBe(120);
    expect(clearanceOffset([box], [first, second])).toBe(240);
  });

  it("treats near misses inside the margin as collisions", () => {
    expect(clearanceOffset([box], [{ x: 110, y: 0, width: 50, height: 50 }], 20)).toBe(70);
    expect(clearanceOffset([box], [{ x: 121, y: 0, width: 50, height: 50 }], 20)).toBe(0);
  });
});

describe("planRun — repeated edits", () => {
  it("stacks a second edit below the first instead of on top of it", () => {
    const first = planRun({ prompt: "one", targets: [image], referenceNodes: [sourceNode] }, context([sourceNode]));
    const firstNode = { ...first.jobs[0]!.node, loadingStatus: undefined };
    const second = planRun(
      { prompt: "two", targets: [image], referenceNodes: [sourceNode] },
      context([sourceNode, firstNode]),
    );
    const secondNode = second.jobs[0]!.node;
    expect(secondNode.x).toBe(firstNode.x);
    expect(secondNode.y).toBeGreaterThanOrEqual(firstNode.y + firstNode.height);
    expect(overlaps(secondNode, firstNode)).toBe(false);
    expect(overlaps(secondNode, sourceNode)).toBe(false);
  });

  it("moves a framed tool run clear of an earlier one", () => {
    const cells = [{ prompt: "a", caption: "A" }, { prompt: "b", caption: "B" }];
    const first = planRun({ prompt: "t", targets: [image], cells, referenceNodes: [sourceNode] }, context([sourceNode]));
    const second = planRun(
      { prompt: "t", targets: [image], cells, referenceNodes: [sourceNode] },
      context([sourceNode, first.frame!, ...first.jobs.map((job) => job.node)]),
    );
    expect(overlaps(second.frame!, first.frame!)).toBe(false);
  });
});
