import { describe, expect, it } from "vitest";
import type {
  BrushStroke, ColorParams, LocalAdjustment, LocalColor, LocalTint, SelectionMask,
} from "../src/api/types";
import {
  newPortraitDetail, type PortraitDetailKind, type PortraitDetailLayer,
} from "../src/domain/portrait-details";
import { summarizePortraitDetails } from "../src/domain/portrait-detail-summary";
import { zeroColor } from "../src/domain/recipe";

const stroke = (overrides: Partial<BrushStroke> = {}): BrushStroke => ({
  mode: "ADD", radius: .04, hardness: .6, opacity: .8, points: [[.5, .5]], ...overrides,
});
const brush = (strokes: BrushStroke[] = [stroke()], inverted = false): SelectionMask => ({
  kind: "BRUSH", version: 1, inverted, strokes,
});
const detail = (kind: PortraitDetailKind = "teeth", mask = brush()): PortraitDetailLayer => ({
  ...newPortraitDetail(kind, "summary-test"), mask,
});
const colorDetail = (kind: "teeth" | "eyes" = "teeth"): LocalColor => detail(kind) as LocalColor;
const tintDetail = (): LocalTint => detail("blush") as LocalTint;
const entry = (layer: LocalAdjustment) => summarizePortraitDetails([layer]).entries[0]!;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

const invalidAdds: [string, Partial<BrushStroke>][] = [
  ["zero opacity", { opacity: 0 }],
  ["negative opacity", { opacity: -.1 }],
  ["opacity above one", { opacity: 1.01 }],
  ["NaN opacity", { opacity: NaN }],
  ["infinite opacity", { opacity: Infinity }],
  ["zero radius", { radius: 0 }],
  ["negative radius", { radius: -.1 }],
  ["radius below the worker minimum", { radius: .0019 }],
  ["radius above the worker maximum", { radius: .5001 }],
  ["NaN radius", { radius: NaN }],
  ["infinite radius", { radius: Infinity }],
  ["negative hardness", { hardness: -.1 }],
  ["hardness above one", { hardness: 1.01 }],
  ["NaN hardness", { hardness: NaN }],
  ["no points", { points: [] }],
  ["too many points in a stroke", { points: Array.from({ length: 257 }, () => [.5, .5]) }],
  ["NaN coordinate", { points: [[NaN, .5]] }],
  ["infinite coordinate", { points: [[.5, Infinity]] }],
  ["coordinate below zero", { points: [[-.01, .5]] }],
  ["coordinate above one", { points: [[.5, 1.01]] }],
  ["valid point followed by an invalid point", { points: [[.5, .5], [2, .5]] }],
];

const customMasks: [string, SelectionMask][] = [
  ["radial", { kind: "RADIAL", x1: .2, y1: .3, x2: .6, y2: .7, feather: .4, inverted: false }],
  ["linear", { kind: "LINEAR", x1: .2, y1: .3, x2: .6, y2: .7, feather: .4, inverted: true }],
  ["protected radial", {
    kind: "PROTECTED_RADIAL", version: 1, x1: .2, y1: .3, x2: .6, y2: .7,
    feather: .4, inverted: false, protection: 1,
    features: [
      { id: "eye-1", x: .3, y: .3, rx: .1, ry: .1, angle: 0, enabled: true },
      { id: "eye-2", x: .7, y: .3, rx: .1, ry: .1, angle: 0, enabled: true },
      { id: "mouth", x: .5, y: .7, rx: .1, ry: .1, angle: 0, enabled: true },
    ],
  }],
  ["polygon", {
    kind: "POLYGON", version: 1, points: [[.2, .3], [.4, .3], [.3, .4]], feather: .01, inverted: false,
  }],
  ["subject alpha without brush strokes", {
    kind: "ALPHA", version: 1, feather: 0, inverted: false, classes: [],
  }],
  ["transformed alpha with only erasing strokes", {
    kind: "ALPHA", version: 4, feather: 0, inverted: false, classes: ["FACE_SKIN"],
    offsetX: 1, offsetY: -1, scale: .25, rotation: 180, strokes: [stroke({ mode: "ERASE" })],
  }],
];

const colorFields: (keyof ColorParams)[] = [
  "exposureEv", "temperatureOffset", "tint", "contrast", "highlights", "shadows", "saturation",
];

describe("R38 portrait detail summary", () => {
  it("returns an empty summary when there are no layers", () => {
    expect(summarizePortraitDetails([])).toEqual({ total: 0, entries: [] });
  });

  it("recognizes only the existing complete IDs with their matching layer kinds", () => {
    const teeth = colorDetail(), blush = tintDetail();
    const unrelated: LocalAdjustment[] = [
      { ...teeth, id: "local-color-1" },
      { ...blush, id: "local-tint-1" },
      { ...teeth, id: "manual-portrait-teeth-" },
      { ...teeth, id: "manual-portrait-eyes-" },
      { ...blush, id: "manual-portrait-blush-" },
      { ...teeth, id: "manual-portrait-teeth" },
      { ...teeth, id: "manual-portrait-teethish-1" },
      { ...teeth, id: "manual-portrait-Teeth-1" },
      { ...teeth, id: "copy-manual-portrait-teeth-1" },
      { ...teeth, id: "auto-lip-face-1-upper" },
      { ...teeth, id: "manual-portrait-skin-1" },
      { ...teeth, id: blush.id },
      { ...blush, id: teeth.id },
      { ...blush, id: "manual-portrait-eyes-1" },
      { id: teeth.id, version: 1, enabled: true, kind: "LOCAL_EXPOSURE", exposureEv: .2, mask: brush() },
    ];
    expect(summarizePortraitDetails(unrelated)).toEqual({ total: 0, entries: [] });
    expect(summarizePortraitDetails([unrelated[0]!, teeth, unrelated[1]!, blush]).entries.map(item => item.id))
      .toEqual([teeth.id, blush.id]);
  });

  it("counts retained layers in input order, including multiple regions and every status", () => {
    const blush = { ...tintDetail(), enabled: false };
    const eyes = newPortraitDetail("eyes", "empty");
    const teeth = colorDetail();
    teeth.params = zeroColor();
    const secondBlush = { ...tintDetail(), id: "manual-portrait-blush-second-region" };
    expect(summarizePortraitDetails([blush, eyes, teeth, secondBlush])).toEqual({
      total: 4,
      entries: [
        { id: blush.id, label: "腮红上色", status: "disabled", statusLabel: "已停用" },
        { id: eyes.id, label: "眼睛提亮", status: "empty", statusLabel: "尚未涂选" },
        { id: teeth.id, label: "牙齿净白", status: "zero", statusLabel: "强度为零" },
        { id: secondBlush.id, label: "腮红上色", status: "configured", statusLabel: "已保留参数" },
      ],
    });
  });

  it("gives disabled state precedence over empty coverage and zero or nonzero parameters", () => {
    for (const kind of ["teeth", "eyes", "blush"] as const) {
      for (const mask of [brush(), brush([]), brush([], true)]) {
        for (const zero of [false, true]) {
          const layer = detail(kind, mask);
          layer.enabled = false;
          if (zero) {
            if (layer.kind === "LOCAL_TINT") layer.params.amount = 0;
            else layer.params = zeroColor();
          }
          expect(entry(layer)).toMatchObject({ status: "disabled", statusLabel: "已停用" });
        }
      }
    }
  });

  it.each(["teeth", "eyes", "blush"] as const)("reports an untouched %s entry as empty", kind => {
    expect(entry(newPortraitDetail(kind, "untouched")))
      .toMatchObject({ status: "empty", statusLabel: "尚未涂选" });
  });

  it("does not count erasing or transparent strokes as an added selection", () => {
    const masks = [brush([]), brush([stroke({ mode: "ERASE" })]), brush([
      stroke({ mode: "ADD", opacity: 0 }), stroke({ mode: "ERASE" }),
    ])];
    for (const mask of masks) expect(entry(detail("teeth", mask)).status).toBe("empty");
  });

  it.each(invalidAdds)("does not infer coverage from an ADD with %s", (_name, overrides) => {
    expect(entry(detail("teeth", brush([stroke(overrides)]))).status).toBe("empty");
  });

  it.each([
    ["a single point", {}],
    ["repeated points", { points: [[.5, .5], [.5, .5]] }],
    ["zero hardness", { hardness: 0 }],
    ["fully hard brush", { hardness: 1 }],
    ["minimum radius at the source boundary", { radius: .002, points: [[0, 1]] }],
    ["maximum radius and opacity", { radius: .5, opacity: 1 }],
    ["tiny positive opacity", { opacity: Number.EPSILON }],
  ] satisfies [string, Partial<BrushStroke>][])("retains parameters for %s without promising pixels", (_name, overrides) => {
    expect(entry(detail("teeth", brush([stroke(overrides)]))))
      .toMatchObject({ status: "configured", statusLabel: "已保留参数" });
  });

  it("finds a valid ADD among empty, transparent and erasing strokes", () => {
    const mask = brush([
      stroke({ points: [] }), stroke({ opacity: 0 }), stroke({ mode: "ERASE" }), stroke(),
    ]);
    expect(entry(detail("eyes", mask))).toMatchObject({ status: "configured", statusLabel: "已保留参数" });
  });

  it("does not claim a pixel effect or attempt to resolve a later complete erase", () => {
    const add = stroke({ hardness: 1, opacity: 1 });
    const erase = { ...add, mode: "ERASE" as const };
    for (const strokes of [[add, erase], [erase, add]]) {
      expect(entry(detail("eyes", brush(strokes))))
        .toMatchObject({ status: "configured", statusLabel: "已保留参数" });
    }
  });

  it("does not mark an inverted brush empty merely because it has no effective ADD", () => {
    for (const strokes of [[], [stroke({ opacity: 0 })], [stroke({ mode: "ERASE" })]]) {
      const layer = detail("eyes", brush(strokes, true));
      expect(entry(layer)).toMatchObject({ status: "configured", statusLabel: "已保留参数" });
    }
  });

  it.each(customMasks)("retains the parameters of a custom %s mask without rasterizing", (_name, mask) => {
    const layer = colorDetail();
    layer.mask = mask;
    expect(entry(layer)).toMatchObject({ status: "configured", statusLabel: "已保留参数" });
    layer.params = zeroColor();
    expect(entry(layer)).toMatchObject({ status: "zero", statusLabel: "强度为零" });
  });

  it.each(["teeth", "eyes", "blush"] as const)("prioritizes empty coverage over zero %s strength", kind => {
    const layer = detail(kind, brush([]));
    if (layer.kind === "LOCAL_TINT") layer.params.amount = 0;
    else layer.params = zeroColor();
    expect(entry(layer).status).toBe("empty");
    layer.mask = brush([], true);
    expect(entry(layer)).toMatchObject({ status: "zero", statusLabel: "强度为零" });
  });

  it.each(["teeth", "eyes"] as const)("reports all-zero %s color parameters as zero", kind => {
    const layer = colorDetail(kind);
    layer.params = { ...zeroColor(), exposureEv: -0 };
    expect(entry(layer)).toMatchObject({ status: "zero", statusLabel: "强度为零" });
  });

  it.each(colorFields)("includes professional-mode %s edits when deciding color strength", key => {
    for (const kind of ["teeth", "eyes"] as const) {
      for (const value of [-.1, .1]) {
        const layer = colorDetail(kind);
        layer.params = { ...zeroColor(), [key]: value };
        expect(entry(layer)).toMatchObject({ status: "configured", statusLabel: "已保留参数" });
      }
    }
  });

  it("does not round tiny nonzero color parameters down to zero", () => {
    const layer = colorDetail();
    for (const exposureEv of [-Number.EPSILON, Number.EPSILON]) {
      layer.params = { ...zeroColor(), exposureEv };
      expect(entry(layer).status).toBe("configured");
    }
  });

  it("uses only blush amount for zero strength, independent of color and luminance preservation", () => {
    const layer = tintDetail();
    for (const color of ["#000000", "#ffffff", "#d36f84"]) {
      for (const preserveLuminance of [false, true]) {
        for (const amount of [0, -0]) {
          layer.params = { color, preserveLuminance, amount };
          expect(entry(layer)).toMatchObject({ status: "zero", statusLabel: "强度为零" });
        }
        layer.params.amount = Number.EPSILON;
        expect(entry(layer)).toMatchObject({ status: "configured", statusLabel: "已保留参数" });
      }
    }
  });

  it("does not mutate frozen input or share output objects across calls", () => {
    const layers: LocalAdjustment[] = [
      detail("teeth", brush([stroke(), stroke({ mode: "ERASE" })])),
      newPortraitDetail("eyes", "untouched"),
      { ...tintDetail(), enabled: false },
      { ...colorDetail(), id: "unrelated-color-layer" },
    ];
    const before = structuredClone(layers);
    deepFreeze(layers);
    const first = summarizePortraitDetails(layers);
    const second = summarizePortraitDetails(layers);
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(first.entries).not.toBe(second.entries);
    expect(first.entries[0]).not.toBe(second.entries[0]);
    first.entries[0]!.id = "changed-output";
    first.entries[0]!.statusLabel = "changed-output";
    first.entries.pop();
    expect(layers).toEqual(before);
    expect(summarizePortraitDetails(layers)).toEqual(second);
  });
});
