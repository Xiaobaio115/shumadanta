import { effectScope, type EffectScope } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDisplayDensity } from "../src/composables/useDisplayDensity";

let scope: EffectScope;
let dpr: number;
const queries: { media: string; listeners: Set<() => void> }[] = [];
const events = new Map<string, Set<() => void>>();
beforeEach(() => {
  dpr = 1; queries.length = 0; events.clear(); scope = effectScope();
  vi.stubGlobal("window", {
    get devicePixelRatio() { return dpr; },
    matchMedia: (media: string) => {
      const query = { media, listeners: new Set<() => void>() }; queries.push(query);
      return { addEventListener: (_type: string, callback: () => void) => query.listeners.add(callback),
        removeEventListener: (_type: string, callback: () => void) => query.listeners.delete(callback) };
    },
    addEventListener: (type: string, callback: () => void) => {
      if (!events.has(type)) events.set(type, new Set()); events.get(type)!.add(callback);
    },
    removeEventListener: (type: string, callback: () => void) => events.get(type)?.delete(callback),
  });
});
afterEach(() => { scope.stop(); vi.unstubAllGlobals(); });
const dispatch = (type: string) => [...(events.get(type) ?? [])].forEach(callback => callback());
describe("display density lifecycle", () => {
  it("tracks repeated density-only changes and detaches the previous resolution listener", () => {
    const density = scope.run(useDisplayDensity)!;
    for (const next of [2, 1.25, 1.5, 1]) {
      const previous = queries.at(-1)!; dpr = next; [...previous.listeners].forEach(callback => callback());
      expect(density.value).toBe(next); expect(previous.listeners.size).toBe(0);
      expect(queries.at(-1)!.media).toBe(`(resolution: ${next}dppx)`);
    }
  });
  it("updates from resize or focus if a resolution notification was missed", () => {
    const density = scope.run(useDisplayDensity)!;
    dpr = 2; dispatch("resize"); expect(density.value).toBe(2);
    dpr = 1.25; dispatch("focus"); expect(density.value).toBe(1.25);
    const count = queries.length; dispatch("resize"); dispatch("focus"); expect(queries.length).toBe(count);
  });
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("normalizes invalid density %s", value => {
    dpr = value; const density = scope.run(useDisplayDensity)!; expect(density.value).toBe(1);
    dpr = 2; dispatch("resize"); dpr = value; dispatch("resize"); expect(density.value).toBe(1);
  });
  it("removes all listeners on unmount and ignores an already queued event", () => {
    const density = scope.run(useDisplayDensity)!; const queued = [...queries[0]!.listeners][0]!;
    scope.stop(); expect(queries.every(query => query.listeners.size === 0)).toBe(true);
    expect([...events.values()].every(listeners => listeners.size === 0)).toBe(true);
    dpr = 2; queued(); dispatch("resize"); expect(density.value).toBe(1); expect(queries).toHaveLength(1);
  });
});
