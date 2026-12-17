import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { api } from "../src/api/client";
import { useWorkspace } from "../src/stores/workspace";
import { useUi } from "../src/stores/ui";
import { useTasks } from "../src/stores/tasks";
import type { ImportResult, Project } from "../src/api/types";

function pending<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const receipt = (): ImportResult => ({ importGroupId: "group-a", photoIds: ["photo-a"], ingestJobIds: ["job-a"], rejected: [] });
let pinia: ReturnType<typeof createPinia>;
let files: File[];
beforeEach(() => {
  pinia = createPinia(); setActivePinia(pinia);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.spyOn(api, "photos").mockResolvedValue({ items: [], nextCursor: null });
  vi.spyOn(api, "albums").mockResolvedValue({ items: [] });
  vi.spyOn(useTasks(), "add").mockImplementation(() => {});
  useWorkspace().projectId = "a";
  files = [new File(["photo"], "source.png")];
});
afterEach(() => { disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("photo import request ownership", () => {
  it("records successful imports in the original project without refreshing the next project", async () => {
    const ws = useWorkspace(), gate = pending<ImportResult>(); vi.spyOn(api, "import").mockReturnValue(gate.promise);
    const importing = ws.importFiles(files, "first"); await ws.openProject("b");
    const count = vi.mocked(api.photos).mock.calls.length; useUi().notice = "new project";
    gate.resolve(receipt()); expect(await importing).toEqual(receipt());
    expect(api.photos).toHaveBeenCalledTimes(count); expect(ws.importResults).toEqual([]);
    expect(ws.groups.a).toEqual([{ id: "group-a", name: "first" }]); expect(ws.groups.b).toBeUndefined();
    expect(useTasks().add).toHaveBeenCalledWith("job-a"); expect(useUi().notice).toBe("new project");
  });
  it("rejects the old receipt after A to B to A navigation", async () => {
    const ws = useWorkspace(), gate = pending<ImportResult>(); vi.spyOn(api, "import").mockReturnValue(gate.promise);
    const importing = ws.importFiles(files, "first"); await ws.openProject("b"); await ws.openProject("a");
    const count = vi.mocked(api.photos).mock.calls.length; gate.resolve(receipt()); await importing;
    expect(api.photos).toHaveBeenCalledTimes(count); expect(ws.importResults).toEqual([]);
  });
  it("clears the displayed import receipt when entering another project", async () => {
    const ws = useWorkspace(); ws.importResults = [{ name: "old.png", failed: false, message: "done" }];
    await ws.openProject("b"); expect(ws.importResults).toEqual([]);
  });
  it("does not publish results if navigation occurs during the post-import list refresh", async () => {
    const ws = useWorkspace(), gate = pending<{ items: []; nextCursor: null }>();
    vi.spyOn(api, "import").mockResolvedValue(receipt()); vi.mocked(api.photos).mockReturnValueOnce(gate.promise);
    const importing = ws.importFiles(files, "first"); await vi.waitFor(() => expect(api.photos).toHaveBeenCalledTimes(1));
    await ws.openProject("b"); useUi().notice = "b"; gate.resolve({ items: [], nextCursor: null }); await importing;
    expect(ws.importResults).toEqual([]); expect(useUi().notice).toBe("b");
  });
  it("freezes the input file list before asynchronous work", async () => {
    const ws = useWorkspace(), gate = pending<ImportResult>(); const upload = vi.spyOn(api, "import").mockReturnValue(gate.promise);
    const original = files[0]; const importing = ws.importFiles(files, "first"); files.push(new File(["next"], "next.png"));
    expect(upload.mock.calls[0]![1]).toEqual([original]); gate.resolve(receipt()); await importing;
  });
  it("retries the same uncertain submission with the same idempotency key", async () => {
    const ws = useWorkspace(); const upload = vi.spyOn(api, "import").mockRejectedValueOnce(new Error("lost response")).mockResolvedValue(receipt());
    await expect(ws.importFiles(files, "first")).rejects.toThrow("lost response");
    expect(await ws.importFiles(files, "first", true)).toEqual(receipt());
    expect(upload.mock.calls[1]).toEqual(upload.mock.calls[0]); expect(ws.importBusy).toBe(false);
  });
  it.each(["project", "visit", "files", "group"])("refuses an unsafe retry after a change of %s", async change => {
    const ws = useWorkspace(); const upload = vi.spyOn(api, "import").mockRejectedValueOnce(new Error("lost response")).mockResolvedValue(receipt());
    await expect(ws.importFiles(files, "first")).rejects.toThrow();
    if (change === "project" || change === "visit") await ws.openProject("b");
    if (change === "visit") await ws.openProject("a");
    const nextFiles = change === "files" ? [new File(["other"], "source.png")] : files;
    await expect(ws.importFiles(nextFiles, change === "group" ? "second" : "first", true)).rejects.toThrow(/重新选择/);
    expect(upload).toHaveBeenCalledTimes(1); expect(ws.importBusy).toBe(false);
  });
  it("starts an explicitly new import with a new key after a failure", async () => {
    const ws = useWorkspace(); const upload = vi.spyOn(api, "import").mockRejectedValueOnce(new Error("lost response")).mockResolvedValue(receipt());
    await expect(ws.importFiles(files, "first")).rejects.toThrow(); await ws.openProject("b");
    await ws.importFiles(files, "second"); expect(upload.mock.calls[1]![0]).toBe("b");
    expect(upload.mock.calls[1]![2]).not.toBe(upload.mock.calls[0]![2]);
  });
  it("reports committed import even when the list cannot refresh, without sending another upload", async () => {
    const ws = useWorkspace(); const upload = vi.spyOn(api, "import").mockResolvedValue(receipt());
    vi.mocked(api.photos).mockRejectedValueOnce(new Error("offline"));
    expect(await ws.importFiles(files, "first")).toEqual(receipt());
    expect(useUi().error).toBe(""); expect(useUi().notice).toContain("未能"); expect(useUi().notice).toContain("无需重复导入"); expect(upload).toHaveBeenCalledTimes(1);
  });
  it("preserves an unrelated error when refreshing an accepted import fails", async () => {
    const ws = useWorkspace(); useUi().error = "另一张照片保存失败";
    vi.spyOn(api, "import").mockResolvedValue(receipt()); vi.mocked(api.photos).mockRejectedValueOnce(new Error("offline"));
    await ws.importFiles(files, "first"); expect(useUi().error).toBe("另一张照片保存失败");
    expect(useUi().notice).toContain("无需重复导入");
  });
  it("does not label an accepted photo with the rejected file name when hidden by a filter", async () => {
    const ws = useWorkspace(); files.push(new File(["valid"], "valid.png"));
    vi.spyOn(api, "import").mockResolvedValue({ ...receipt(), rejected: [{ name: "source.png", message: "invalid" }] });
    await ws.importFiles(files, "first");
    expect(ws.importResults.find(r => r.photoId === "photo-a")!.name).not.toBe("source.png");
    expect(ws.importResults.find(r => r.failed)!.name).toBe("source.png");
  });
  it("does not mutate disposed stores or start task polling after completion", async () => {
    const ws = useWorkspace(), gate = pending<ImportResult>(); vi.spyOn(api, "import").mockReturnValue(gate.promise);
    const importing = ws.importFiles(files, "first"); ws.$dispose(); gate.resolve(receipt()); await importing;
    expect(api.photos).not.toHaveBeenCalled(); expect(useTasks().add).not.toHaveBeenCalled(); expect(ws.importResults).toEqual([]);
  });
  it("does not redirect a newer project visit when project creation returns late", async () => {
    const ws = useWorkspace(), gate = pending<Project>(); vi.spyOn(api, "createProject").mockReturnValue(gate.promise);
    const creating = ws.create("new"); await ws.openProject("b");
    gate.resolve({ id: "created", name: "new" } as Project); await creating;
    expect(ws.projectId).toBe("b"); expect(ws.projects.some(p => p.id === "created")).toBe(true);
  });
});
