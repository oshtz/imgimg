import { vi } from "vitest";

/**
 * jsdom has no canvas drawing. Give Konva a context that accepts every call, so
 * its real stage, nodes and events run. What was painted cannot be checked.
 */
export function stubCanvasContext() {
  const context: Record<string | symbol, unknown> = {
    measureText: (text: string) => ({ width: text.length * 7, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
  };
  const proxy = new Proxy(context, {
    get: (target, key) => (key in target ? target[key] : () => undefined),
    set: (target, key, value) => { target[key] = value; return true; },
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(proxy as never);
}
