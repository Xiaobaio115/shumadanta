import { describe, expect, it, vi } from "vitest";
import { useOverlays } from "../src/stores/overlays";
import { useWorkspace } from "../src/stores/workspace";
import { useMasks } from "../src/stores/masks";
import { useReshape } from "../src/stores/reshape";
import { api } from "../src/api/client";
import { clone } from "../src/domain/recipe";
import { setupR7, openR7, flushPreview } from "./r7.fixture";
setupR7();
const frame = { left: 100, top: 80, width: 900, height: 600 }, start = { x: 550, y: 380 }, end = { x: 640, y: 422 };
describe("R7 atomic shared overlay gestures", () => {
  it("defers all recipe writes until pointerup, then emits one preview and one undo entry", async () => {
    const editor = await openR7(), overlays = useOverlays(), doc = editor.active!, original = clone(doc.draft), update = vi.spyOn(editor, "update");
    overlays.start(); expect(overlays.beginTransform("move", start, frame)).toBe(true);
    for (let i = 1; i <= 20; i++) overlays.moveTransform({ x: start.x + i * 4, y: start.y + i * 2 });
    await flushPreview(); expect(doc.draft).toEqual(original); expect(update).not.toHaveBeenCalled(); expect(api.draft).not.toHaveBeenCalled();
    expect(overlays.commitTransform(end)).toBe(true); expect(update).toHaveBeenCalledTimes(1);
    expect(overlays.selected!.x).toBeCloseTo(.6); expect(overlays.selected!.y).toBeCloseTo(.57);
    await flushPreview(); expect(api.draft).toHaveBeenCalledTimes(1); const transformed = clone(doc.draft);
    editor.undoDraft(); expect(doc.draft).toEqual(original); expect(editor.canUndoDraft).toBe(false);
    editor.redoDraft(); expect(doc.draft).toEqual(transformed); expect(overlays.commitTransform(end)).toBe(false);
  });
  it("a click without movement creates no dirty state or undo entry", async () => {
    const editor = await openR7(), overlays = useOverlays(); overlays.start(); overlays.beginTransform("move", start, frame); overlays.commitTransform(start);
    expect(editor.active!.dirty).toBe(false); expect(editor.canUndoDraft).toBe(false); await flushPreview(); expect(api.draft).not.toHaveBeenCalled();
  });
  it.each(["cancel", "mode", "photo", "draft", "direct-draft", "crop", "masks", "reshape", "disabled", "busy", "history", "selection"])("cancels without a late commit after %s changes", async cause => {
    const editor = await openR7(), overlays = useOverlays(), doc = editor.active!;
    overlays.start(); overlays.beginTransform("move", start, frame); overlays.moveTransform(end);
    if (cause === "cancel") overlays.cancelTransform();
    if (cause === "mode") useWorkspace().mode = "creative";
    if (cause === "photo") useWorkspace().photoId = "other";
    if (cause === "draft") editor.color("contrast", .2);
    if (cause === "direct-draft") doc.draft.detail.clarity = .4;
    if (cause === "crop") doc.cropEditing = true;
    if (cause === "masks") useMasks().editing = true;
    if (cause === "reshape") useReshape().start();
    if (cause === "disabled") doc.draft.overlays[0]!.enabled = false;
    if (cause === "busy") doc.busy = true;
    if (cause === "history") doc.basisId = "other-revision";
    if (cause === "selection") overlays.selectedId = "missing";
    const snapshot = clone(doc.draft); expect(overlays.pending).toBeNull(); expect(overlays.commitTransform(end)).toBe(false); expect(doc.draft).toEqual(snapshot);
  });
  it("makes crop, mask and reshape mutually exclusive with canvas editing", async () => {
    const editor = await openR7(), overlays = useOverlays(), masks = useMasks(), reshape = useReshape();
    editor.active!.cropEditing = true; masks.editing = true; reshape.editing = true;
    overlays.start(); expect(editor.active!.cropEditing).toBe(false); expect(masks.editing).toBe(false); expect(reshape.editing).toBe(false); expect(overlays.editing).toBe(true);
    masks.editing = true; expect(overlays.editing).toBe(false);
  });
  it("rejects disabled layers and stale framing even if its displayed aspect is unchanged", async () => {
    const editor = await openR7(), overlays = useOverlays();
    editor.active!.draft.overlays[0]!.enabled = false; overlays.start(); expect(overlays.editing).toBe(false);
    editor.active!.draft.overlays[0]!.enabled = true; overlays.start(); editor.active!.draft.framing.flipX = true;
    expect(overlays.beginTransform("move", start, frame)).toBe(false); expect(overlays.pending).toBeNull();
  });
});
