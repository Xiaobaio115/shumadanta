import { describe, expect, it } from "vitest";
import { plainNavigation, rangeKey } from "../src/domain/keyboard-navigation";

describe("view-only keyboard controls", () => {
  it.each([
    ["Home", 50, 0], ["End", 50, 100], ["ArrowLeft", 1, 0],
    ["ArrowRight", 99, 100], ["ArrowDown", 52, 50], ["ArrowUp", 48, 50],
    ["PageDown", 50, 30], ["PageUp", 90, 100], ["Tab", 50, null],
    ["Escape", 50, null], ["Enter", 50, null],
  ] as const)("split %s from %s produces %s", (key, from, to) => {
    expect(rangeKey(key, from, 0, 100, 2)).toBe(to);
  });
  it("right sidebar grows towards the left; Home and End keep physical width meanings", () => {
    expect(rangeKey("ArrowLeft", 304, 280, 360, 8, true)).toBe(312);
    expect(rangeKey("ArrowRight", 280, 280, 360, 8, true)).toBe(280);
    expect(rangeKey("Home", 304, 280, 360, 8, true)).toBe(280);
    expect(rangeKey("End", 304, 280, 360, 8, true)).toBe(360);
  });
  const idle = { altKey: false, ctrlKey: false, metaKey: false, isComposing: false, defaultPrevented: false };
  it.each(["altKey", "ctrlKey", "metaKey", "isComposing", "defaultPrevented"] as const)("does not intercept %s", flag => {
    expect(plainNavigation({ ...idle, [flag]: true })).toBe(false);
  });
  it("accepts plain view keys", () => expect(plainNavigation(idle)).toBe(true));
});
