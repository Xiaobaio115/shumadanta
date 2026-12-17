import { describe, expect, it } from "vitest";
import { writeAlphaInspection } from "../src/domain/alpha-inspection";
import type { AlphaInspection } from "../src/stores/canvas-view";
import fixture from "./fixtures/r57-inspection-worker.json";

function draw(source: number[], weights: number[], view: AlphaInspection, inverted = false) {
  const result = new Uint8ClampedArray(source.length);
  writeAlphaInspection(result, new Uint8ClampedArray(source), new Float32Array(weights), inverted, view);
  return [...result];
}
describe("R57 solid mask inspection matches actual Worker compositing", () => {
  it.each(['on-white', 'on-gray', 'on-black'] as const)("matches frozen Worker pixels for %s including source alpha and inversion", view => {
    expect(draw(fixture.source.flat(), fixture.seed, view, true)).toEqual(fixture.outputs[view].flatMap(pixel => [...pixel, 255]));
  });
  it("shows half black on white and half white on black as 188, not encoded-space 128", () => {
    expect(draw([0, 0, 0, 255], [.5], 'on-white')).toEqual([188, 188, 188, 255]);
    expect(draw([255, 255, 255, 255], [.5], 'on-black')).toEqual([188, 188, 188, 255]);
  });
  it.each(['on-white', 'on-gray', 'on-black'] as const)("keeps opaque colour exact and ignores hidden RGB for %s", view => {
    const level = view === 'on-white' ? 255 : view === 'on-gray' ? 128 : 0;
    expect(draw([11, 84, 208, 255, 255, 0, 255, 0], [1, 1], view)).toEqual([11, 84, 208, 255, level, level, level, 255]);
    expect(draw([231, 42, 7, 255], [0], view)).toEqual([level, level, level, 255]);
  });
  it("preserves orange coverage and black/white effective alpha", () => {
    expect(draw([14, 71, 200, 128], [.5], 'overlay')).toEqual([255, 167, 79, 28]);
    expect(draw([14, 71, 200, 128], [.5], 'matte')).toEqual([64, 64, 64, 255]);
    expect(draw([14, 71, 200, 128], [.25], 'matte', true)).toEqual([96, 96, 96, 255]);
  });
  it("leaves source and mask arrays unchanged across all views", () => {
    const source = new Uint8ClampedArray(fixture.source.flat()), weights = new Float32Array(fixture.seed);
    const original = source.slice(), seed = weights.slice(), output = new Uint8ClampedArray(source.length);
    for (const view of ['overlay','matte','on-white','on-gray','on-black'] as const) writeAlphaInspection(output, source, weights, true, view);
    expect(source).toEqual(original); expect(weights).toEqual(seed);
  });
});
