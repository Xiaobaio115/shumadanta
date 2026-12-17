import { describe, expect, it, vi } from "vitest";
import { api } from "../src/api/client";
import { useTasks } from "../src/stores/tasks";
import { useAssistant } from "../src/stores/assistant";
import { clone } from "../src/domain/recipe";
import { framingKey } from "../src/domain/overlay-transform";
import type { PreviewTicket } from "../src/api/types";
import { setupR7, photoFixture, openR7, flushPreview, previewJob, deferred } from "./r7.fixture";
setupR7();
describe("R7 quality and preview identity", () => {
  it("defaults draft requests to FAST while initial exact cache and original remain exact", async () => {
    const editor = await openR7(), doc = editor.active!;
    expect(doc.draftPreviewQuality).toBe("FAST"); expect(doc.previewQuality).toBe("EXACT"); expect(api.preview).not.toHaveBeenCalled();
    editor.color("contrast", .2); await flushPreview(); expect(vi.mocked(api.draft).mock.calls[0]![6]).toBe("FAST"); expect(doc.previewQuality).toBe("EXACT");
    useTasks().set(previewJob(doc.ticket!)); expect(doc.previewQuality).toBe("FAST"); expect(doc.originalUrl).toContain("proxy");
  });
  it("quality switches do not change recipe, hashes, dirty state, history, or draft generation", async () => {
    const editor = await openR7(), doc = editor.active!;
    editor.color("contrast", .2); await flushPreview(); useTasks().set(previewJob(doc.ticket!));
    const before = { recipe: clone(doc.draft), base: clone(doc.base), hash: doc.hash, dirty: doc.dirty, history: clone(doc.history), generation: doc.generation, storage: localStorage.getItem("tart:draft:p1") }, url = doc.previewUrl;
    editor.setPreviewQuality("EXACT"); expect(doc.previewQuality).toBe("FAST"); expect(doc.previewUrl).toBe(url); await flushPreview();
    expect(doc.requestedPreviewQuality).toBe("EXACT"); expect(doc.previewQuality).toBe("FAST");
    expect({ recipe: doc.draft, base: doc.base, hash: doc.hash, dirty: doc.dirty, history: doc.history, generation: doc.generation, storage: localStorage.getItem("tart:draft:p1") }).toEqual(before);
    useTasks().set(previewJob(doc.ticket!)); expect(doc.previewQuality).toBe("EXACT");
    editor.undoDraft(); expect(doc.draft).toEqual(before.base); expect(editor.canUndoDraft).toBe(false);
  });
  it("can request a quality on a clean draft without creating recovery or undo history", async () => {
    const editor = await openR7(), doc = editor.active!, recipe = clone(doc.draft);
    editor.setPreviewQuality("EXACT"); await flushPreview(); editor.setPreviewQuality("FAST"); await flushPreview();
    expect(doc.draft).toEqual(recipe); expect(doc.dirty).toBe(false); expect(editor.canUndoDraft).toBe(false); expect(localStorage.getItem("tart:draft:p1")).toBeNull(); expect(vi.mocked(api.draft).mock.calls.map(c => c[6])).toEqual(["EXACT", "FAST"]);
  });
  it("rejects old successes, failures and progress with the same draft hash but another renderKey/quality", async () => {
    const editor = await openR7(), doc = editor.active!, tasks = useTasks();
    editor.color("contrast", .2); await flushPreview(); const fast = clone(doc.ticket!); tasks.set(previewJob(fast)); const fastUrl = doc.previewUrl;
    editor.setPreviewQuality("EXACT"); await flushPreview(); const exact = clone(doc.ticket!), state = doc.previewState;
    expect(exact.draftHash).toBe(fast.draftHash); expect(exact.renderKey).not.toBe(fast.renderKey);
    const job = previewJob(exact);
    for (const status of ["SUCCEEDED", "FAILED", "RUNNING"] as const) {
      tasks.set({ ...job, state: status, request: { ...job.request, renderKey: fast.renderKey } });
      tasks.set({ ...job, state: status, request: { ...job.request, previewQuality: "FAST" } });
      tasks.set({ ...previewJob(fast), state: status });
    }
    expect(doc.previewUrl).toBe(fastUrl); expect(doc.previewQuality).toBe("FAST"); expect(doc.previewState).toBe(state); expect(doc.previewError).toBe("");
    tasks.set(job); expect(doc.previewQuality).toBe("EXACT"); const exactUrl = doc.previewUrl; tasks.set(previewJob(fast)); expect(doc.previewUrl).toBe(exactUrl);
  });
  it("does not accept a delayed request after FAST/EXACT/FAST changes, even if abort is ignored", async () => {
    const editor = await openR7(), doc = editor.active!, delayed = deferred<PreviewTicket>();
    vi.mocked(api.draft).mockImplementationOnce(() => delayed.promise);
    editor.color("contrast", .2); await flushPreview();
    editor.setPreviewQuality("EXACT"); await flushPreview(); editor.setPreviewQuality("FAST"); await flushPreview(); const latest = clone(doc.ticket!);
    delayed.resolve({ ...latest, jobId: "late-job", renderKey: "late-render" }); await Promise.resolve(); await Promise.resolve();
    expect(doc.ticket).toEqual(latest); useTasks().set(previewJob({ ...latest, jobId: "late-job", renderKey: "late-render" })); expect(doc.previewUrl).toContain("proxy");
    useTasks().set(previewJob(latest)); expect(doc.previewUrl).toContain(latest.jobId);
  });
  it("does not cancel a newer request if a delayed cache hit returns the same job id", async () => {
    const editor = await openR7(), doc = editor.active!, delayed = deferred<PreviewTicket>();
    vi.mocked(api.draft).mockImplementationOnce(() => delayed.promise);
    editor.color("contrast", .2); await flushPreview(); editor.setPreviewQuality("EXACT"); await flushPreview(); editor.setPreviewQuality("FAST"); await flushPreview();
    const latest = clone(doc.ticket!); vi.mocked(api.cancel).mockClear(); delayed.resolve(latest); await Promise.resolve(); await Promise.resolve();
    expect(api.cancel).not.toHaveBeenCalled(); expect(doc.ticket).toEqual(latest);
  });
  it("restores FAST Photo caches as FAST, then separately requests saved and original EXACT", async () => {
    const photo = photoFixture(); photo.previewQuality = "FAST"; photo.previewArtifactId = "fast-cache"; vi.mocked(api.photo).mockResolvedValue(photo);
    const editor = await openR7(), doc = editor.active!;
    expect(doc.previewUrl).toContain("fast-cache"); expect(doc.previewQuality).toBe("FAST"); expect(doc.originalUrl).toBe(""); expect(api.preview).toHaveBeenCalledTimes(2);
    const [saved, original] = await Promise.all(vi.mocked(api.preview).mock.results.map(r => r.value as Promise<PreviewTicket>));
    useTasks().set(previewJob(original!)); expect(doc.originalUrl).toContain(original!.jobId); expect(doc.previewQuality).toBe("FAST");
    useTasks().set(previewJob(saved!)); expect(doc.previewQuality).toBe("EXACT"); expect(doc.previewUrl).toContain(saved!.jobId);
  });
  it("null cache quality cannot be treated as exact and missing artifacts have no current quality", async () => {
    const photo = photoFixture(); photo.previewArtifactId = null; photo.previewQuality = null; vi.mocked(api.photo).mockResolvedValue(photo);
    const editor = await openR7(); expect(editor.active!.previewQuality).toBeNull(); expect(editor.active!.previewFraming).toBeNull(); expect(api.preview).toHaveBeenCalledTimes(2);
  });
  it("a late saved EXACT response cannot replace a newer FAST draft", async () => {
    const photo = photoFixture(); photo.previewQuality = "FAST"; vi.mocked(api.photo).mockResolvedValue(photo);
    const editor = await openR7(), doc = editor.active!, saved = await vi.mocked(api.preview).mock.results[0]!.value;
    editor.color("contrast", .2); await flushPreview(); useTasks().set(previewJob(doc.ticket!)); const url = doc.previewUrl;
    useTasks().set(previewJob(saved)); expect(doc.previewQuality).toBe("FAST"); expect(doc.previewUrl).toBe(url);
  });
  for (const cached of [false, true]) it(`accepts shared saved/original EXACT job with cached=${cached}`, async () => {
    const photo = photoFixture(); photo.previewQuality = "FAST"; vi.mocked(api.photo).mockResolvedValue(photo);
    const ticket: PreviewTicket = { jobId: "shared-exact", revisionId: "r0", renderKey: "exact-cache", previewQuality: "EXACT" };
    vi.mocked(api.preview).mockResolvedValue(ticket);
    if (cached) useTasks().set(previewJob(ticket));
    const editor = await openR7(), doc = editor.active!;
    if (!cached) { expect(doc.previewQuality).toBe("FAST"); useTasks().set(previewJob(ticket)); }
    expect(doc.previewQuality).toBe("EXACT"); expect(doc.previewUrl).toContain("image-shared-exact"); expect(doc.originalUrl).toBe(doc.previewUrl);
  });
  it("tracks the rendered composition, not the waiting crop or an obsolete job", async () => {
    const editor = await openR7(), doc = editor.active!, rendered = doc.previewFraming;
    editor.crop({ x: .1, y: .1, width: .8, height: .8 }); await flushPreview(); const old = clone(doc.ticket!);
    expect(doc.previewFraming).toBe(rendered); editor.rotate(); await flushPreview(); const newest = clone(doc.ticket!);
    useTasks().set(previewJob(old)); expect(doc.previewFraming).toBe(rendered); useTasks().set(previewJob(newest)); expect(doc.previewFraming).toBe(framingKey(doc.draft));
  });
  it("accepts a pre-R7 exact job without request quality, but never as FAST", async () => {
    const editor = await openR7(), doc = editor.active!; editor.setPreviewQuality("EXACT"); await flushPreview();
    const old = previewJob(doc.ticket!); delete old.request.previewQuality; useTasks().set(old); expect(doc.previewUrl).toContain(old.id);
    editor.setPreviewQuality("FAST"); await flushPreview(); const fast = previewJob(doc.ticket!); delete fast.request.previewQuality; useTasks().set(fast); expect(doc.previewUrl).toContain(old.id);
  });
  it("keeps assistant candidates EXACT and confirmable when only editor quality changes", async () => {
    const editor = await openR7(), assistant = useAssistant(); await assistant.generate("NATURAL_BRIGHT");
    const candidate = assistant.candidate!; expect(candidate.ticket!.previewQuality).toBe("EXACT"); useTasks().set(previewJob(candidate.ticket!)); expect(assistant.canApply).toBe(true);
    editor.setPreviewQuality("EXACT"); await flushPreview(); editor.setPreviewQuality("FAST"); await flushPreview(); expect(assistant.canApply).toBe(true); expect(assistant.candidate!.ticket!.previewQuality).toBe("EXACT");
    expect(await assistant.apply()).toBe(true); expect(editor.canUndoDraft).toBe(true); editor.undoDraft(); expect(editor.active!.dirty).toBe(false);
  });
});
