import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { api } from "../src/api/client";
import type { Health, Photo, Project } from "../src/api/types";
import { useWorkspace } from "../src/stores/workspace";
import { useTasks } from "../src/stores/tasks";
import { useUi } from "../src/stores/ui";
import { photoFixture } from "./r7.fixture";

function pending<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const status = (online = true): Health => ({ status: "ok", workerConfigured: true, workerOnline: online, databaseVersion: 4 });
const project = (id: string): Project => ({ id, name: id, createdAt: "2026-12-03T00:00:00Z" });
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia(); setActivePinia(pinia);
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) });
  vi.spyOn(api, "health").mockResolvedValue(status());
  vi.spyOn(api, "projects").mockResolvedValue({ items: [project("project")] });
  vi.spyOn(api, "capabilities").mockResolvedValue({ tools: [], worker: {} });
  vi.spyOn(api, "photos").mockResolvedValue({ items: [], nextCursor: null });
  vi.spyOn(api, "albums").mockResolvedValue({ items: [] });
  vi.spyOn(useTasks(), "start").mockImplementation(() => {});
  vi.spyOn(useTasks(), "onUpdate");
});
afterEach(() => { disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("connection request ownership", () => {
  it.each(["success", "failure"])("ignores an old health %s after a newer healthy result", async (outcome) => {
    const ws = useWorkspace(), old = pending<Health>(); ws.connected = true;
    vi.mocked(api.health).mockReturnValueOnce(old.promise);
    const first = ws.checkHealth(); await ws.checkHealth();
    if (outcome === "success") old.resolve(status(false)); else old.reject(new Error("old transport"));
    await first; expect(ws.connected).toBe(true); expect(ws.health?.workerOnline).toBe(true);
  });
  it("does not turn a newer connection failure into online from a late healthy response", async () => {
    const ws = useWorkspace(), old = pending<Health>(); ws.connected = true; ws.health = status();
    vi.mocked(api.health).mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error("offline"));
    const first = ws.checkHealth(); await ws.checkHealth(); old.resolve(status()); await first;
    expect(ws.connected).toBe(false); expect(ws.health).toBeNull();
  });
  it.each(["success", "failure"])("ignores an old connect %s after a newer connection", async (outcome) => {
    const ws = useWorkspace(), old = pending<{ items: Project[] }>();
    vi.mocked(api.projects).mockReturnValueOnce(old.promise);
    const first = ws.connect(); await ws.connect(); useUi().error = "current";
    if (outcome === "success") old.resolve({ items: [project("outdated")] }); else old.reject(new Error("old connect"));
    await first; expect(ws.connected).toBe(true); expect(ws.projects.map(p => p.id)).toEqual(["project"]);
    expect(useUi().error).toBe("current"); expect(useTasks().start).toHaveBeenCalledTimes(1);
  });
  it("a full reconnect supersedes an older health failure", async () => {
    const ws = useWorkspace(), old = pending<Health>(); ws.connected = true;
    vi.mocked(api.health).mockReturnValueOnce(old.promise);
    const first = ws.checkHealth(); await ws.connect(); old.reject(new Error("stale")); await first;
    expect(ws.connected).toBe(true); expect(ws.health?.workerOnline).toBe(true);
  });
  it("coalesces disconnected checks and refreshes the same project's library once", async () => {
    const ws = useWorkspace(), health = pending<Health>(); ws.projectId = "project";
    ws.selection = ["selected"]; ws.photoId = "selected"; ws.filters.q = "kept filter";
    vi.mocked(api.health).mockReturnValueOnce(health.promise);
    const reads = [ws.checkHealth(), ws.checkHealth(), ws.checkHealth()]; health.resolve(status()); await Promise.all(reads);
    expect(api.health).toHaveBeenCalledTimes(1); expect(api.projects).toHaveBeenCalledTimes(1);
    expect(api.photos).toHaveBeenCalledTimes(1); expect(api.albums).toHaveBeenCalledTimes(1);
    expect(ws.photoId).toBe("selected"); expect(ws.selection).toEqual(["selected"]); expect(ws.filters.q).toBe("kept filter");
    expect(useTasks().onUpdate).toHaveBeenCalledTimes(1);
  });
  it("does not refresh a project entered after reconnect started", async () => {
    const ws = useWorkspace(), health = pending<Health>(); ws.projectId = "project";
    vi.mocked(api.health).mockReturnValueOnce(health.promise);
    const read = ws.checkHealth(); await ws.openProject("other");
    vi.mocked(api.photos).mockClear(); vi.mocked(api.albums).mockClear(); health.resolve(status()); await read;
    expect(api.photos).not.toHaveBeenCalled(); expect(api.albums).not.toHaveBeenCalled(); expect(ws.projectId).toBe("other");
  });
  it("reports current connect failures and clears an obsolete online health", async () => {
    const ws = useWorkspace(); ws.health = status(); ws.connected = true;
    vi.mocked(api.projects).mockRejectedValueOnce(new Error("catalog unavailable")); await ws.connect();
    expect(ws.connected).toBe(false); expect(ws.health).toBeNull(); expect(useUi().error).toBe("catalog unavailable");
  });
  it.each(["success", "failure"])("ignores connect %s after disposal", async (outcome) => {
    const ws = useWorkspace(), tasks = useTasks(), ui = useUi(), health = pending<Health>();
    vi.mocked(api.health).mockReturnValueOnce(health.promise);
    const read = ws.connect(); ws.$dispose(); ui.error = "kept";
    if (outcome === "success") health.resolve(status()); else health.reject(new Error("disposed")); await read;
    expect(ws.connected).toBe(false); expect(ws.health).toBeNull(); expect(ws.projects).toEqual([]);
    expect(tasks.start).not.toHaveBeenCalled(); expect(tasks.onUpdate).not.toHaveBeenCalled(); expect(ui.error).toBe("kept");
  });
  it.each(["success", "failure"])("ignores health %s after disposal", async (outcome) => {
    const ws = useWorkspace(), health = pending<Health>(); ws.connected = true; ws.health = status(false);
    vi.mocked(api.health).mockReturnValueOnce(health.promise); const read = ws.checkHealth(); ws.$dispose();
    if (outcome === "success") health.resolve(status()); else health.reject(new Error("disposed")); await read;
    expect(ws.connected).toBe(true); expect(ws.health?.workerOnline).toBe(false);
  });
  it("makes no new requests after disposal", async () => {
    const ws = useWorkspace(); ws.$dispose(); await ws.connect(); await ws.checkHealth();
    expect(api.health).not.toHaveBeenCalled(); expect(api.projects).not.toHaveBeenCalled();
  });
  it("starts task updates without waiting for a slow recent thumbnail", async () => {
    const ws = useWorkspace(), photo = pending<Photo>();
    ws.recent = [{ projectId: "project", photoId: "slow", mode: "studio", at: "now" }];
    vi.spyOn(api, "photo").mockReturnValueOnce(photo.promise);
    const read = ws.connect(); await vi.waitFor(() => expect(useTasks().start).toHaveBeenCalledTimes(1));
    ws.$dispose(); photo.resolve({ ...photoFixture(), id: "slow" }); await read; await Promise.resolve();
    expect(ws.photoCache.slow).toBeUndefined();
  });
  it("keeps a newer cached photo when a recent thumbnail response arrives late", async () => {
    const ws = useWorkspace(), photo = pending<Photo>();
    ws.recent = [{ projectId: "project", photoId: "slow", mode: "studio", at: "now" }];
    vi.spyOn(api, "photo").mockReturnValueOnce(photo.promise);
    const read = ws.connect(); await vi.waitFor(() => expect(ws.connected).toBe(true));
    ws.cache({ ...photoFixture(), id: "slow", displayName: "new" });
    photo.resolve({ ...photoFixture(), id: "slow", displayName: "old" }); await read; await Promise.resolve();
    expect(ws.photoCache.slow?.displayName).toBe("new");
  });
  it("ignores a task photo lookup completed after disposal", async () => {
    const ws = useWorkspace(), photo = pending<Photo>(); await ws.connect();
    vi.spyOn(api, "photo").mockReturnValueOnce(photo.promise);
    const listener = vi.mocked(useTasks().onUpdate).mock.calls[0]![0];
    listener({ type: "INGEST", state: "SUCCEEDED", request: {}, photoId: "late" } as Parameters<typeof listener>[0]);
    ws.$dispose(); photo.resolve({ ...photoFixture(), id: "late" }); await Promise.resolve(); await Promise.resolve();
    expect(ws.photoCache.late).toBeUndefined();
  });
  it.each([
    [false, null, "unknown"], [false, status(true), "unknown"],
    [true, null, "unknown"], [true, status(false), "offline"], [true, status(true), "online"],
  ] as const)("reports engine state for connected=%s and health=%s", (connected, health, expected) => {
    const ws = useWorkspace(); ws.connected = connected; ws.health = health;
    expect(ws.engineState).toBe(expected);
    expect(ws.engineLabel).toBe(expected === "unknown" ? "连接状态待确认" : expected === "online" ? "图像引擎在线" : "图像引擎离线");
  });
  it("lets health checks resume after a failed shared reconnect", async () => {
    const ws = useWorkspace(); vi.mocked(api.health).mockRejectedValueOnce(new Error("lost"));
    await Promise.all([ws.checkHealth(), ws.checkHealth()]); expect(ws.connected).toBe(false);
    await ws.checkHealth(); expect(ws.connected).toBe(true); expect(api.health).toHaveBeenCalledTimes(2);
  });
  it("does not let an older reconnect clear the pending newer reconnect", async () => {
    const ws = useWorkspace(), old = pending<Health>(), newer = pending<Health>();
    vi.mocked(api.health).mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);
    const first = ws.connect(), second = ws.connect(); old.resolve(status(false)); await first;
    const third = ws.checkHealth(); expect(api.health).toHaveBeenCalledTimes(2);
    newer.resolve(status()); await Promise.all([second, third]); expect(ws.engineState).toBe("online");
  });
  it("does not duplicate the listener after repeated successful reconnects", async () => {
    const ws = useWorkspace(); await ws.connect(); await ws.connect();
    expect(useTasks().onUpdate).toHaveBeenCalledTimes(1);
  });
});
