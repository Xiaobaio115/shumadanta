import { describe, it, expect, vi } from "vitest";
import { setupR7, openR7, flushPreview } from "./r7.fixture";
import { useCanvasView } from "../src/stores/canvas-view";
import { useWorkspace } from "../src/stores/workspace";
import { api } from "../src/api/client";
import { clone } from "../src/domain/recipe";
setupR7();
describe("canvas transparency inspection", () => {
  it.each(["white", "gray", "black"])("restores %s only in studio; creative stays simple and returning restores the choice", value => {
    localStorage.setItem("tart:canvas-backdrop", JSON.stringify(value));
    const view = useCanvasView(), ws = useWorkspace();
    ws.setMode("studio"); expect(view.backdrop).toBe(value);
    ws.setMode("creative"); expect(view.backdrop).toBe("checker");
    ws.setMode("studio"); expect(view.backdrop).toBe(value);
  });
  it.each([null, {}, 42, "url(https://invalid.example)", "WHITE"])("rejects untrusted persisted preference %j", value => {
    localStorage.setItem("tart:canvas-backdrop", JSON.stringify(value));
    const view = useCanvasView(); expect(view.backdrop).toBe("checker");
    view.setBackdrop(value); expect(view.studioBackdrop).toBe("checker");
  });
  it("changes viewing preferences without touching the shared draft, undo state, saved revision or render request", async () => {
    const editor = await openR7(); await flushPreview();
    const initial = clone(editor.active!.draft);
    editor.color("exposureEv", .3); await flushPreview();
    const doc = editor.active!, before = clone(doc.draft), generation = doc.generation, revision = doc.basisId;
    const calls = vi.mocked(api.draft).mock.calls.length;
    const view = useCanvasView();
    for (const value of ["white", "gray", "black", "checker"]) view.setBackdrop(value);
    await flushPreview();
    expect(doc.draft).toEqual(before); expect(doc.generation).toBe(generation); expect(doc.basisId).toBe(revision);
    expect(api.draft).toHaveBeenCalledTimes(calls);
    editor.undoDraft(); expect(doc.draft).toEqual(initial);
    editor.redoDraft(); expect(doc.draft).toEqual(before);
  });
  it("still works when browser preference storage is unavailable", () => {
    vi.stubGlobal("localStorage", { getItem() { throw Error("blocked"); }, setItem() { throw Error("blocked"); } });
    const view = useCanvasView(); expect(view.backdrop).toBe("checker");
    expect(() => view.setBackdrop("black")).not.toThrow(); expect(view.backdrop).toBe("black");
  });
});


describe("studio alpha inspection preference", () => {
  it("restores monochrome only in studio and does not erase it when switching to creative", () => {
    localStorage.setItem("tart:alpha-inspection", JSON.stringify("matte"));
    const view = useCanvasView(), ws = useWorkspace();
    ws.setMode("studio"); expect(view.alphaInspection).toBe("matte");
    ws.setMode("creative"); expect(view.alphaInspection).toBe("overlay");
    ws.setMode("studio"); expect(view.alphaInspection).toBe("matte");
  });
  it.each([null, {}, 12, "black", "MATTE"])("rejects invalid persisted and assigned inspection %j", value => {
    localStorage.setItem("tart:alpha-inspection", JSON.stringify(value));
    const view = useCanvasView(); expect(view.alphaInspection).toBe("overlay");
    view.setAlphaInspection(value); expect(view.studioAlphaInspection).toBe("overlay");
  });
  it("keeps the draft, redo path, revision and renderer untouched when switching inspection", async () => {
    const editor = await openR7(); await flushPreview();
    const original = clone(editor.active!.draft);
    editor.color("exposureEv", .4); await flushPreview();
    const changed = clone(editor.active!.draft); editor.undoDraft(); await flushPreview();
    const doc = editor.active!, generation = doc.generation, revision = doc.basisId, requests = vi.mocked(api.draft).mock.calls.length;
    const view = useCanvasView(); view.setAlphaInspection("matte"); view.setAlphaInspection("on-white"); view.setAlphaInspection("on-black"); view.setAlphaInspection("on-gray"); view.setAlphaInspection("overlay");
    await flushPreview(); expect(doc.draft).toEqual(original); expect(doc.generation).toBe(generation); expect(doc.basisId).toBe(revision);
    expect(api.draft).toHaveBeenCalledTimes(requests); editor.redoDraft(); expect(doc.draft).toEqual(changed);
  });
  it("works even if browser preferences cannot be persisted", () => {
    vi.stubGlobal("localStorage", { getItem() { throw Error("blocked"); }, setItem() { throw Error("blocked"); } });
    const view = useCanvasView(); expect(() => view.setAlphaInspection("matte")).not.toThrow();
    expect(view.studioAlphaInspection).toBe("matte");
  });
});

describe("manual brush inspection", () => {
  it("stores the brush choice separately and leaves creative on the orange overlay", () => {
    localStorage.setItem("tart:brush-inspection", JSON.stringify("on-gray"));
    const view = useCanvasView(), ws = useWorkspace();
    ws.setMode("studio"); expect(view.brushView.label).toBe("中灰底检查");
    view.setAlphaInspection("on-white"); view.setBrushInspection("matte");
    expect(view.alphaInspection).toBe("on-white"); expect(view.brushView.value).toBe("matte");
    ws.setMode("creative"); expect(view.brushInspection).toBe("overlay");
    view.setBrushInspection("on-black"); ws.setMode("studio"); expect(view.brushInspection).toBe("matte");
    expect(JSON.parse(localStorage.getItem("tart:brush-inspection")!)).toBe("matte");
  });
  it("rejects stale values and never enters draft history or requests rendering", async () => {
    localStorage.setItem("tart:brush-inspection", JSON.stringify("unknown"));
    const editor = await openR7(); useWorkspace().setMode("studio"); await flushPreview();
    const view = useCanvasView(); view.setBrushInspection({}); expect(view.brushInspection).toBe("overlay");
    const before = clone(editor.active!.draft);
    editor.color("exposureEv", .4); await flushPreview(); const after = clone(editor.active!.draft);
    editor.undoDraft(); await flushPreview(); const requests = vi.mocked(api.draft).mock.calls.length;
    for (const value of ["matte", "on-white", "on-black", "on-gray", "overlay"]) {
      view.setBrushInspection(value); expect(view.brushView.value).toBe(value);
    }
    await flushPreview(); expect(editor.active!.draft).toEqual(before);
    expect(vi.mocked(api.draft)).toHaveBeenCalledTimes(requests);
    editor.redoDraft(); expect(editor.active!.draft).toEqual(after);
  });
});
