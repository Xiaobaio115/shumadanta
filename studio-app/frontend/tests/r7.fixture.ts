import { beforeEach, afterEach, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api } from "../src/api/client";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { defaultRecipe, clone } from "../src/domain/recipe";
import * as recipeTools from "../src/domain/recipe";
import { createOverlay } from "../src/domain/creative";
import type { Photo, Revision, Job, PreviewTicket } from "../src/api/types";
export function photoFixture(): Photo {
  const recipe = defaultRecipe(); recipe.overlays = [createOverlay("STAR")];
  const revision: Revision = { id: "r0", photoId: "p1", parentId: null, seq: 0, recipeVersion: 2, recipe, recipeHash: "base", label: "原图", createdAt: "2026-11-26T00:00:00Z" };
  return { id: "p1", photoId: "p1", projectId: "project", displayName: "test.png", importState: "READY", format: "PNG", isRaw: false, width: 2400, height: 1600, orientation: 1, metadata: {}, currentRevisionId: "r0", currentRevision: revision, version: 1, organization: { favorite: false, rating: 0, version: 0 }, thumbnailArtifactId: "thumb", previewArtifactId: "proxy", previewQuality: "EXACT", processingState: "READY", createdAt: revision.createdAt };
}
export function setupR7() {
  let pinia: ReturnType<typeof createPinia>;
  beforeEach(() => {
    vi.useFakeTimers(); pinia = createPinia(); setActivePinia(pinia);
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k,v), removeItem: (k: string) => storage.delete(k) });
    useWorkspace().projectId = "project";
    const photo = photoFixture();
    vi.spyOn(api, "photo").mockResolvedValue(photo);
    vi.spyOn(api, "revisions").mockResolvedValue({ items: [clone(photo.currentRevision!)] });
    vi.spyOn(recipeTools, "recipeHash").mockImplementation(async r => JSON.stringify(r));
    vi.spyOn(api, "cancel").mockResolvedValue({} as Job);
    let serial = 0;
    vi.spyOn(api, "preview").mockImplementation(async (_id, revisionId, previewQuality = "EXACT") => ({ jobId: "saved-" + ++serial, revisionId, renderKey: "saved-" + serial, previewQuality }));
    vi.spyOn(api, "draft").mockImplementation(async (_id, _v, revisionId, _r, draftHash, _signal, previewQuality = "EXACT") => ({ jobId: "draft-" + ++serial, revisionId, draftHash, renderKey: previewQuality + "-" + serial, previewQuality }));
  });
  afterEach(async () => { await Promise.resolve(); disposePinia(pinia); vi.clearAllTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
}
export async function openR7() { const editor = useEditor(); await editor.open("p1"); return editor; }
export async function flushPreview() { await vi.advanceTimersByTimeAsync(451); }
export function previewJob(ticket: PreviewTicket): Job {
  return { id: ticket.jobId, type: "PREVIEW", state: "SUCCEEDED", photoId: "p1", revisionId: ticket.revisionId, progress: 1, stage: "complete", request: { basisRevisionId: ticket.revisionId, draftHash: ticket.draftHash, renderKey: ticket.renderKey, previewQuality: ticket.previewQuality }, artifacts: [{ id: "image-" + ticket.jobId, role: "PREVIEW", mime: "image/png", width: 900, height: 600, size: 20, sha256: "fixture", url: "/fixture.png" }], createdAt: "2026-11-26", updatedAt: "2026-11-26" };
}
export function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
