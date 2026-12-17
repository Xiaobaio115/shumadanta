import { describe, expect, it } from "vitest";
import { createOverlay } from "../src/domain/creative";
import { defaultRecipe } from "../src/domain/recipe";
import { overlayBox, transformOverlay, framingKey, compositionReady, inputFocused } from "../src/domain/overlay-transform";
const frame = { left: 100, top: 80, width: 900, height: 600 };
describe("R7 final composition overlay geometry", () => {
  it.each([undefined, "STAR"] as const)("uses short-edge size and R6 content aspect for %s", shape => {
    const layer = createOverlay(shape), box = overlayBox(layer, frame);
    expect(box).toEqual({ x: 450, y: 300, width: 180, height: shape ? 180 : 72 });
  });
  it.each([.5, 1, 2.5])("normalizes movement after zoom %s, pan and rotated portrait composition", zoom => {
    const rect = { left: -300, top: 120, width: 600 * zoom, height: 900 * zoom };
    const moved = transformOverlay(createOverlay("STAR"), "move", { x: 250, y: 300 }, { x: 250 + rect.width * .1, y: 300 + rect.height * .07 }, rect);
    expect(moved.x).toBeCloseTo(.6); expect(moved.y).toBeCloseTo(.57);
  });
  it("clamps centers to R6 bounds without constraining off-canvas corners", () => {
    const layer = createOverlay("STAR");
    const moved = transformOverlay(layer, "move", { x: 0, y: 0 }, { x: -10000, y: 10000 }, frame);
    expect(moved).toMatchObject({ x: 0, y: 1, size: .3 });
  });
  it.each([0, 90, -135])("scales uniformly along the rotated corner diagonal (%s degrees)", rotation => {
    const layer = { ...createOverlay(), rotation }, box = overlayBox(layer, frame), angle = rotation * Math.PI / 180;
    const dx = box.width / 2 * Math.cos(angle) - box.height / 2 * Math.sin(angle), dy = box.width / 2 * Math.sin(angle) + box.height / 2 * Math.cos(angle);
    const center = { x: frame.left + box.x, y: frame.top + box.y };
    const scaled = transformOverlay(layer, "scale-se", { x: center.x + dx, y: center.y + dy }, { x: center.x + 2 * dx, y: center.y + 2 * dy }, frame);
    expect(scaled.size).toBeCloseTo(.6); expect(scaled.rotation).toBe(rotation); expect(scaled.x).toBe(.5);
  });
  it("clamps scaling across the center at .05 and beyond the image at 1", () => {
    const layer = createOverlay("STAR"), start = { x: 640, y: 470 };
    expect(transformOverlay(layer, "scale-se", start, { x: 500, y: 330 }, frame).size).toBe(.05);
    expect(transformOverlay(layer, "scale-se", start, { x: 2000, y: 2000 }, frame).size).toBe(1);
  });
  it("rotates clockwise in screen coordinates and wraps into [-180,180]", () => {
    const layer = createOverlay("STAR"), start = { x: 550, y: 200 }, end = { x: 730, y: 380 };
    expect(transformOverlay(layer, "rotate", start, end, frame).rotation).toBe(90);
    expect(transformOverlay({ ...layer, rotation: 150 }, "rotate", start, end, frame).rotation).toBe(-120);
    expect(transformOverlay(layer, "rotate", start, { x: 550, y: 380 }, frame).rotation).toBe(0);
  });
  it("ignores invalid frame sizes and nonfinite pointer input", () => {
    const layer = createOverlay("STAR");
    for (const rect of [{ ...frame, width: 0 }, { ...frame, height: NaN }]) expect(transformOverlay(layer, "move", { x: 0, y: 0 }, { x: 10, y: 10 }, rect).x).toBe(.5);
    expect(transformOverlay(layer, "move", { x: 0, y: 0 }, { x: Infinity, y: 10 }, frame).x).toBe(.5);
  });
  it("blocks unchanged-aspect crops and flips until that composition and URL have loaded", () => {
    const recipe = defaultRecipe(), rendered = framingKey(recipe);
    expect(compositionReady(recipe, rendered, "old", "old")).toBe(true);
    recipe.framing.crop = { x: .1, y: .1, width: .8, height: .8 };
    expect(compositionReady(recipe, rendered, "old", "old")).toBe(false);
    expect(compositionReady(recipe, framingKey(recipe), "old", "new")).toBe(false);
    expect(compositionReady(recipe, framingKey(recipe), "new", "new")).toBe(true);
    const cropped = framingKey(recipe); recipe.framing.flipX = true;
    expect(compositionReady(recipe, cropped, "new", "new")).toBe(false);
    expect(compositionReady(recipe, framingKey(recipe), "", "")).toBe(false);
  });
  it("does not let pending color-only edits change final composition readiness", () => {
    const recipe = defaultRecipe(), rendered = framingKey(recipe); recipe.detail.clarity = .5;
    expect(compositionReady(recipe, rendered, "image", "image")).toBe(true);
  });
  it("recognizes editable targets without requiring DOM globals", () => {
    expect(inputFocused(null)).toBe(false);
    const target = { closest: (selector: string) => selector.includes('contenteditable') ? {} : null };
    expect(inputFocused(target as unknown as EventTarget)).toBe(true);
  });
});
