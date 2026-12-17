import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api } from "../src/api/client";
import { useWorkspace } from "../src/stores/workspace";
import { photoFixture } from "./r7.fixture";
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia(); setActivePinia(pinia);
  vi.spyOn(api, "photos").mockResolvedValue({ items: [], nextCursor: null });
  vi.spyOn(api, "albums").mockResolvedValue({ items: [] });
});
afterEach(() => { disposePinia(pinia); vi.restoreAllMocks(); });
function setup() {
  const ws = useWorkspace(); ws.projectId = "project";
  ws.photos = Array.from({ length: 6 }, (_, i) => ({ ...photoFixture(), id: `p${i+1}`, photoId: `p${i+1}` }));
  return ws;
}
describe("photo range selection", () => {
  it("expands then contracts a range instead of accumulating every visited photo", () => {
    const ws = setup(); ws.select("p2"); ws.select("p5", false, true);
    expect(ws.selection).toEqual(["p2", "p3", "p4", "p5"]);
    ws.select("p3", false, true); expect(ws.selection).toEqual(["p2", "p3"]);
  });
  it("crosses the fixed anchor in either direction", () => {
    const ws = setup(); ws.select("p4"); ws.select("p6", false, true); ws.select("p2", false, true);
    expect(ws.selection).toEqual(["p2", "p3", "p4"]);
    ws.select("p4", false, true); expect(ws.selection).toEqual(["p4"]);
  });
  it("Ctrl click updates the anchor for a subsequent ordinary Shift range", () => {
    const ws = setup(); ws.select("p1"); ws.select("p4", true); ws.select("p6", false, true);
    expect(ws.selection).toEqual(["p4", "p5", "p6"]);
  });
  it("Ctrl Shift contracts only the active range and preserves discrete selection", () => {
    const ws = setup(); ws.select("p1"); ws.select("p4", true); ws.select("p6", true, true);
    expect(ws.selection).toEqual(["p1", "p4", "p5", "p6"]);
    ws.select("p5", true, true); expect(ws.selection).toEqual(["p1", "p4", "p5"]);
    ws.select("p4", true, true); expect(ws.selection).toEqual(["p1", "p4"]);
  });
  it("keeps explicitly selected overlapping photos when an additive range contracts", () => {
    const ws = setup(); ws.select("p5"); ws.select("p2", true);
    ws.select("p6", true, true); ws.select("p3", true, true);
    expect(ws.selection).toEqual(["p5", "p2", "p3"]);
  });
  it("uses the newly visible target when filtering hides the anchor", () => {
    const ws = setup(); ws.select("p1"); ws.photos = ws.photos.slice(2);
    ws.select("p4", false, true); expect(ws.selection).toEqual(["p1", "p4"]);
    ws.select("p6", false, true); expect(ws.selection).toEqual(["p1", "p4", "p5", "p6"]);
    ws.select("p5", false, true); expect(ws.selection).toEqual(["p1", "p4", "p5"]);
  });
  it("preserves filtered-out selections while replacing the visible range", () => {
    const ws = setup(); ws.selection = ["hidden"]; ws.select("p3", true);
    ws.select("p5", false, true); ws.select("p4", false, true);
    expect(ws.selection).toEqual(["hidden", "p3", "p4"]);
  });
  it("clearing the selection resets the old range and anchor", () => {
    const ws = setup(); ws.select("p1"); ws.select("p5", false, true); ws.photoId = "p5";
    ws.selection = []; ws.select("p3", false, true); expect(ws.selection).toEqual(["p3"]);
    ws.select("p4", false, true); expect(ws.selection).toEqual(["p3", "p4"]);
  });
  it("a replaced selection can anchor to its current visible photo", () => {
    const ws = setup(); ws.select("p1"); ws.photoId = "p4"; ws.selection = ["p2", "p4"];
    ws.select("p5", false, true); expect(ws.selection).toEqual(["p4", "p5"]);
  });
  it("in-place external selection clearing also resets the anchor", () => {
    const ws = setup(); ws.select("p1"); ws.selection.splice(0); ws.select("p4", false, true);
    expect(ws.selection).toEqual(["p4"]);
  });
  it("project changes cannot carry an old anchor into the next project", async () => {
    const ws = setup(); const photos = [...ws.photos]; ws.select("p1"); ws.select("p5", false, true);
    await ws.openProject("next"); ws.photos = photos; ws.select("p4", false, true);
    expect(ws.selection).toEqual(["p4"]);
  });
  it("ignores stale photo IDs without destroying the current range", () => {
    const ws = setup(); ws.select("p2"); ws.select("missing", true); ws.select("p4", false, true);
    expect(ws.selection).toEqual(["p2", "p3", "p4"]);
  });
  it("batch inspection can select a known same-project photo outside the active filter", () => {
    const ws = setup(); ws.cache(ws.photos[0]!); ws.photos = ws.photos.slice(1);
    ws.select("p3"); ws.select("p1"); expect(ws.selection).toEqual(["p1"]);
    ws.select("p3", false, true); expect(ws.selection).toEqual(["p1", "p3"]);
    ws.photoCache.p1!.projectId = "other"; ws.select("p1");
    expect(ws.selection).toEqual(["p1", "p3"]);
  });
  it("range follows current sorted order", () => {
    const ws = setup(); ws.select("p3"); ws.select("p5", false, true); ws.photos.reverse();
    ws.select("p1", false, true); expect(ws.selection).toEqual(["p3", "p2", "p1"]);
  });
});
