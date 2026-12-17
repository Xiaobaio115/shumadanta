import { afterEach, describe, expect, it, vi } from "vitest";
import { zeroColor } from "../src/domain/recipe";
import { analyzePixels, blendColor, colorPresets, suggestColorFromImage } from "../src/domain/color-tools";

function pixels(values: number[], alpha = 255) {
  return new Uint8ClampedArray(values.flatMap(value => [value, value, value, alpha]));
}
function gradient(low: number, high: number, count = 256) {
  return Array.from({ length: count }, (_, i) => Math.round(low + (high - low) * i / (count - 1)));
}
afterEach(() => vi.unstubAllGlobals());

describe("parameter presets", () => {
  it("has unique immutable presets in the existing renderer's ranges", () => {
    expect(new Set(colorPresets.map(x => x.id)).size).toBe(5);
    for (const preset of colorPresets) {
      expect(Object.isFrozen(preset.params)).toBe(true);
      expect(blendColor(zeroColor(), preset.params, 1)).toEqual(preset.params);
    }
  });
  it("preserves exact base values at zero intensity and never mutates inputs", () => {
    const base = { ...zeroColor(), exposureEv: 0.123456789, tint: -0.3456789 };
    const snapshot = { ...base };
    const result = blendColor(base, colorPresets[2]!.params, 0);
    expect(result).toEqual(snapshot);
    expect(result).not.toBe(base);
    expect(base).toEqual(snapshot);
  });
  it("blends once from the captured base and reaches its target at full intensity", () => {
    const base = { ...zeroColor(), exposureEv: 0.8, saturation: 0.4 };
    const target = { ...zeroColor(), exposureEv: -0.2, saturation: -1 };
    expect(blendColor(base, target, 0.5).exposureEv).toBeCloseTo(0.3);
    expect(blendColor(base, target, 0.5).saturation).toBeCloseTo(-0.3);
    expect(blendColor(base, target, 1)).toEqual(target);
    expect(blendColor(base, target, -1)).toEqual(base);
    expect(blendColor(base, target, 2)).toEqual(target);
  });
  it("clamps external target values and rejects nonfinite or invalid base values", () => {
    expect(blendColor(zeroColor(), { ...zeroColor(), exposureEv: 80, tint: -5 }, 1))
      .toEqual({ ...zeroColor(), exposureEv: 5, tint: -1 });
    expect(() => blendColor(zeroColor(), zeroColor(), NaN)).toThrow();
    expect(() => blendColor(zeroColor(), { ...zeroColor(), tint: Infinity }, 0)).toThrow();
    expect(() => blendColor({ ...zeroColor(), saturation: 2 }, zeroColor(), 0)).toThrow();
  });
});

describe("local luminance suggestions", () => {
  it("gives bounded lift for a dark textured scene", () => {
    const suggestion = analyzePixels(pixels(gradient(15, 110)), 256, 1);
    expect(suggestion.algorithm).toBe("luma-rules-v1");
    expect(suggestion.params.exposureEv).toBeGreaterThan(0);
    expect(suggestion.params.exposureEv).toBeLessThanOrEqual(0.75);
    expect(suggestion.params.shadows).toBeGreaterThan(0);
    expect(suggestion.params.temperatureOffset).toBe(0);
    expect(suggestion.params.saturation).toBe(0);
    expect(suggestion.reasons.join("")).toContain("不代表美学评分");
  });
  it("suggests reducing a very bright textured scene without promising recovery", () => {
    const suggestion = analyzePixels(pixels(gradient(170, 255)), 256, 1);
    expect(suggestion.params.exposureEv).toBeLessThan(0);
    expect(suggestion.params.exposureEv).toBeGreaterThanOrEqual(-0.65);
    expect(suggestion.params.highlights).toBeLessThan(0);
  });
  it.each([0, 128, 255])("does not invent corrections for a flat %i scene", value => {
    const suggestion = analyzePixels(pixels(Array(64).fill(value)), 8, 8);
    expect(suggestion.params).toEqual(zeroColor());
    expect(suggestion.warnings.join("")).toContain("无法可靠判断曝光意图");
  });
  it("keeps neutral controls for a moderate, normally exposed gradient", () => {
    const suggestion = analyzePixels(pixels(gradient(100, 155)), 256, 1);
    expect(suggestion.params).toEqual(zeroColor());
  });
  it("excludes fully transparent and nearly invisible colored areas", () => {
    const visible = pixels(gradient(15, 110));
    const transparent = pixels(Array(768).fill(255), 0);
    const mixed = new Uint8ClampedArray([...visible, ...transparent]);
    const expected = analyzePixels(visible, 256, 1);
    const actual = analyzePixels(mixed, 1024, 1);
    expect(actual.params).toEqual(expected.params);
    expect(actual.stats).toEqual(expected.stats);
    expect(actual.warnings.join("")).toContain("透明区域已排除");
    expect(() => analyzePixels(pixels(Array(64).fill(0), 0), 8, 8)).toThrow("可见像素");
  });
  it("weights partially transparent pixels and protects bright regions", () => {
    const black = pixels(Array(100).fill(0), 32);
    const white = pixels(Array(100).fill(255));
    const mixed = new Uint8ClampedArray([...black, ...white]);
    const result = analyzePixels(mixed, 200, 1);
    expect(result.stats.highlightFraction).toBeCloseTo(255 / 287);
    const backlit = analyzePixels(pixels([...Array(180).fill(15), ...Array(76).fill(250)]), 256, 1);
    expect(backlit.params.exposureEv).toBeLessThanOrEqual(0.05);
    expect(backlit.params.shadows).toBeGreaterThan(0);
    expect(backlit.params.highlights).toBeLessThan(0);
    expect(backlit.warnings.join("")).toContain("已限制整体提亮");
  });
  it("rejects malformed sizes and keeps all outputs finite and bounded", () => {
    expect(() => analyzePixels(new Uint8Array(0), 0, 0)).toThrow();
    expect(() => analyzePixels(new Uint8Array(4), 2, 1)).toThrow();
    expect(() => analyzePixels(new Uint8Array(4), 1.5, 1)).toThrow();
    for (let low = 0; low <= 240; low += 20) {
      const result = analyzePixels(pixels(gradient(low, 255)), 256, 1);
      for (const [key, value] of Object.entries(result.params)) {
        expect(Number.isFinite(value)).toBe(true);
        expect(Math.abs(value)).toBeLessThanOrEqual(key === "exposureEv" ? 0.75 : 0.4);
      }
    }
  });
});

describe("original preview sampling boundary", () => {
  it("honors cancellation before reading an image", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(suggestColorFromImage("/api/v1/artifacts/test/content", controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
  });
  it("rejects external or non-artifact URLs without a network request", async () => {
    vi.stubGlobal("window", { location: { href: "http://127.0.0.1:8080/", origin: "http://127.0.0.1:8080" } });
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    await expect(suggestColorFromImage("https://example.invalid/p.jpg")).rejects.toThrow("本机照片");
    await expect(suggestColorFromImage("/api/v1/projects")).rejects.toThrow("本机照片");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("reports missing image responses instead of producing a fake suggestion", async () => {
    vi.stubGlobal("window", { location: { href: "http://127.0.0.1:8080/", origin: "http://127.0.0.1:8080" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 410 })));
    await expect(suggestColorFromImage("/api/v1/artifacts/test/content")).rejects.toThrow("410");
  });
  it("closes decoded image resources when a later cancellation occurs", async () => {
    const controller = new AbortController();
    vi.stubGlobal("window", { location: { href: "http://127.0.0.1:8080/", origin: "http://127.0.0.1:8080" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new Blob(["image"], { type: "image/png" }))));
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn().mockImplementation(async () => {
      controller.abort(); return { width: 10, height: 10, close };
    }));
    await expect(suggestColorFromImage("/api/v1/artifacts/test/content", controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(close).toHaveBeenCalledOnce();
  });
});
