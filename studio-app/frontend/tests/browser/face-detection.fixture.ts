import { expect, type Page } from "@playwright/test";
import type { FaceDetectionJob, Recipe } from "../../src/api/types";
import { mockBackend } from "./backend.fixture";
import { faceJob } from "../face-detection.fixture";
export async function mockFaces(page: Page) {
  await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback());
  const backend = await mockBackend(page);
  const state = {
    available: true, protectionAvailable: true, latest: new Map<string, FaceDetectionJob>(), latest404: true,
    posts: [] as { photoId: string; body: unknown; nonce: string | undefined }[], polls: [] as string[], queries: [] as string[], cancellations: [] as string[], retries: [] as string[],
    create: async (photoId: string): Promise<FaceDetectionJob> => faceJob("QUEUED", photoId),
    poll: async (photoId: string, jobId: string): Promise<FaceDetectionJob> => faceJob("SUCCEEDED", photoId, jobId),
  };
  await page.route("**/api/v1/system/capabilities", route => route.fulfill({ json: { data: { tools: [{ toolId: "FACE_PROTECTION", implementationState: "IMPLEMENTED", availability: state.protectionAvailable ? "READY" : "UNAVAILABLE", reason: "" }, { toolId: "FACE_DETECT", implementationState: "IMPLEMENTED", availability: state.available ? "READY" : "UNAVAILABLE", reason: state.available ? "" : "本地检测模型缺失，请检查模型与依赖。" }], worker: {} } } }));
  await page.route(/\/api\/v1\/photos\/([^/]+)\/face-detections(?:\/([^/?]+))?$/, async route => {
    const match = new URL(route.request().url()).pathname.match(/\/photos\/([^/]+)\/face-detections(?:\/([^/]+))?$/)!;
    const photoId = match[1]!, jobId = match[2]; let value: FaceDetectionJob | null;
    if (route.request().method() === "POST") {
      state.posts.push({ photoId, body: route.request().postDataJSON(), nonce: route.request().headers()["x-studio-nonce"] });
      value = await state.create(photoId); state.latest.set(photoId, value);
    } else if (jobId) {
      state.polls.push(jobId); value = await state.poll(photoId, jobId); state.latest.set(photoId, value);
    } else {
      state.queries.push(photoId); value = state.latest.get(photoId) ?? null;
      if (!value && state.latest404) return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "没有检测记录" } } });
    }
    await route.fulfill({ status: route.request().method() === "POST" ? 202 : 200, json: { data: value } });
  });
  await page.route(/\/api\/v1\/jobs\/faces-[^/]+\/(cancel|retry)$/, async route => {
    const [, id, action] = new URL(route.request().url()).pathname.match(/\/jobs\/([^/]+)\/(cancel|retry)$/)!;
    (action === "cancel" ? state.cancellations : state.retries).push(id!);
    await route.fulfill({ json: { data: { id: action === "retry" ? "faces-retry" : id, photoId: "p1", state: action === "retry" ? "RUNNING" : "CANCEL_REQUESTED", progress: 0 } } });
  });
  return { ...backend, state };
}
export async function openRetouch(page: Page, mode = "studio") {
  await page.goto("/#/" + mode + "/project?photoId=p1");
  await expect.poll(() => page.locator(".result-pane img").evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 15000 }).toBeGreaterThan(0);
  await page.getByRole("button", { name: mode === "studio" ? "人像精修" : "美颜", exact: true }).click();
  if (mode === "creative") await page.getByText("手动液化与局部柔肤", { exact: true }).click();
  await expect(page.getByRole("button", { name: "检测人脸", exact: true })).toBeEnabled();
}
export async function detect(page: Page) {
  await page.getByRole("button", { name: "检测人脸", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "选择人脸 1", exact: true })).toBeVisible();
  await expect(page.getByTestId("face-candidate-overlay")).toBeVisible();
}
export async function readDraft(page: Page, id = "p1"): Promise<Recipe | null> {
  return page.evaluate(id => JSON.parse(localStorage.getItem("tart:draft:" + id) || "null")?.recipe ?? null, id);
}
export function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
