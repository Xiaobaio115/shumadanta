import { describe, expect, it, vi } from "vitest";
import { api } from "../src/api/client";
import { useTasks } from "../src/stores/tasks";
import { clone } from "../src/domain/recipe";
import type { PreviewTicket } from "../src/api/types";
import { setupR7, openR7, flushPreview, previewJob, deferred } from "./r7.fixture";
setupR7();

describe("preview recovery without changing edits", () => {
  it("rebuilds a broken original with a nonempty URL and preserves a running draft", async () => {
    const editor = await openR7(), doc = editor.active!;
    editor.color("contrast", .3); await flushPreview();
    const before = { draft: clone(doc.draft), history: clone(doc.history), generation: doc.generation, ticket: clone(doc.ticket!), storage: localStorage.getItem("tart:draft:p1"), result: doc.previewUrl };
    vi.mocked(api.draft).mockClear();
    await editor.retryPreview("original");
    expect(api.preview).toHaveBeenCalledWith("p1", "r0");
    expect(doc.originalUrl).toBe("");
    expect(doc.originalPreviewState).toBeTruthy();
    expect(api.draft).not.toHaveBeenCalled(); expect(api.cancel).not.toHaveBeenCalled();
    expect({ draft: doc.draft, history: doc.history, generation: doc.generation, ticket: doc.ticket, storage: localStorage.getItem("tart:draft:p1"), result: doc.previewUrl }).toEqual(before);
    const ticket = await vi.mocked(api.preview).mock.results[0]!.value;
    useTasks().set(previewJob(ticket));
    expect(doc.originalUrl).toContain(ticket.jobId); expect(doc.originalPreviewState).toBe("");
    editor.undoDraft(); expect(doc.dirty).toBe(false); editor.redoDraft(); expect(doc.draft).toEqual(before.draft);
  });
  it("rebuilds only the result and keeps original and recipe identity", async () => {
    const editor = await openR7(), doc = editor.active!, original = doc.originalUrl, generation = doc.generation;
    await editor.retryPreview("result");
    expect(api.preview).toHaveBeenCalledTimes(1); expect(doc.previewUrl).toBe("");
    expect(doc.originalUrl).toBe(original); expect(doc.generation).toBe(generation);
    const ticket = await vi.mocked(api.preview).mock.results[0]!.value;
    useTasks().set(previewJob(ticket)); expect(doc.previewUrl).toContain(ticket.jobId);
    expect(doc.dirty).toBe(false); expect(editor.canUndoDraft).toBe(false);
  });
  it("retries both nonempty sources explicitly without saving a revision", async () => {
    const editor = await openR7(), doc = editor.active!, before = clone(doc.history);
    await editor.retryPreview(); expect(api.preview).toHaveBeenCalledTimes(2);
    expect(doc.originalUrl).toBe(""); expect(doc.previewUrl).toBe(""); expect(doc.history).toEqual(before);
  });
  for (const state of ["FAILED", "CANCELLED", "SUCCEEDED"] as const) {
    it(`shows original ${state} / absent artifact separately from result errors`, async () => {
      const editor = await openR7(), doc = editor.active!;
      doc.previewError = "结果错误保留"; await editor.retryPreview("original");
      const ticket = await vi.mocked(api.preview).mock.results[0]!.value;
      useTasks().set({ ...previewJob(ticket), state, artifacts: [], errorCode: state === "FAILED" ? "SOURCE_UNAVAILABLE" : undefined });
      expect(doc.originalPreviewState).toBe(""); expect(doc.originalPreviewError).toBeTruthy();
      expect(doc.previewError).toBe("结果错误保留"); expect(doc.originalUrl).toBe("");
    });
  }
  it("reports an original request error and clears it after retry success", async () => {
    const editor = await openR7(), doc = editor.active!;
    vi.mocked(api.preview).mockRejectedValueOnce(new Error("连接中断"));
    await editor.retryPreview("original"); expect(doc.originalPreviewError).toContain("连接中断");
    expect(doc.originalPreviewState).toBe(""); expect(doc.previewError).toBe("");
    await editor.retryPreview("original");
    const ticket = await vi.mocked(api.preview).mock.results[1]!.value;
    useTasks().set(previewJob(ticket)); expect(doc.originalPreviewError).toBe(""); expect(doc.originalUrl).toContain(ticket.jobId);
  });
  it("ignores a late original ticket and old task completion after another retry", async () => {
    const editor = await openR7(), doc = editor.active!, delayed = deferred<PreviewTicket>();
    vi.mocked(api.preview).mockImplementationOnce(() => delayed.promise);
    const oldRequest = editor.retryPreview("original");
    await editor.retryPreview("original");
    const latest = await vi.mocked(api.preview).mock.results[1]!.value;
    useTasks().set(previewJob(latest)); const url = doc.originalUrl;
    const old = { ...latest, jobId: "old-original", renderKey: "old-render" };
    delayed.resolve(old); await oldRequest; useTasks().set(previewJob(old));
    expect(doc.originalUrl).toBe(url); expect(doc.originalPreviewError).toBe("");
  });
  it("ignores the failure of an already tracked original replaced by a newer request", async () => {
    const editor = await openR7(), doc = editor.active!;
    await editor.retryPreview("original"); const old = await vi.mocked(api.preview).mock.results[0]!.value;
    await editor.retryPreview("original"); const latest = await vi.mocked(api.preview).mock.results[1]!.value;
    useTasks().set(previewJob(latest)); const url = doc.originalUrl;
    useTasks().set({ ...previewJob(old), state: "FAILED", artifacts: [], errorCode: "OLD_FAILURE" });
    expect(doc.originalUrl).toBe(url); expect(doc.originalPreviewError).toBe("");
  });
  it("explains missing original history instead of waiting forever", async () => {
    const editor = await openR7(), doc = editor.active!; doc.history = [];
    await editor.retryPreview("original");
    expect(doc.originalPreviewError).toBeTruthy(); expect(doc.originalPreviewState).toBe(""); expect(api.preview).not.toHaveBeenCalled();
  });
});
