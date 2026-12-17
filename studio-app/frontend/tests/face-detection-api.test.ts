import { afterEach, describe, expect, it, vi } from "vitest";
import { faceDetectionApi } from "../src/api/face-detection";
import { faceJob } from "./face-detection.fixture";
afterEach(() => vi.unstubAllGlobals());
describe("R8 API envelope and latest lookup", () => {
  it.each([null, faceJob()])("unwraps latest data including null", async data => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ data }), { status: 200 })));
    expect(await faceDetectionApi.latest("p1")).toEqual(data);
  });
  it("treats only latest 404 as no record", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "not found" } }), { status: 404 })));
    expect(await faceDetectionApi.latest("p1")).toBeNull(); await expect(faceDetectionApi.get("p1", "missing")).rejects.toMatchObject({ status: 404 });
  });
  it("does not hide server errors as empty results", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: "DATABASE_ERROR", message: "failed" } }), { status: 500 })));
    await expect(faceDetectionApi.latest("p1")).rejects.toMatchObject({ status: 500 });
  });
  it("submits empty JSON with nonce and unwraps the accepted job", async () => {
    const fetch = vi.fn().mockImplementation(async (url: string) => new Response(JSON.stringify({ data: url.endsWith("bootstrap") ? { nonce: "test-nonce" } : faceJob("QUEUED") }), { status: url.endsWith("bootstrap") ? 200 : 202 }));
    vi.stubGlobal("fetch", fetch); expect(await faceDetectionApi.create("photo/1")).toEqual(faceJob("QUEUED"));
    const [url, options] = fetch.mock.calls.find(c => c[0].includes("face-detections"))!;
    expect(url).toBe("/api/v1/photos/photo%2F1/face-detections"); expect(options.method).toBe("POST"); expect(options.body).toBe("{}"); expect(options.headers.get("X-Studio-Nonce")).toBe("test-nonce");
  });
});
