import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import type { Job, Recipe } from "../../src/api/types";
import { recipeHash } from "../../src/domain/recipe";
import { mockBackend } from "./backend.fixture";
import { deferred, readDraft } from "./face-detection.fixture";

// Real browser, fixture HTTP only. Distinct solid PNGs identify which job the
// browser actually decoded. No worker execution or denoising-quality assertion.
test.use({ channel: "msedge", headless: true, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const pixels = (page: Page) => page.getByTestId("detail-pixels");
const toggle = (page: Page) => page.getByTestId("detail-loupe");
const loupe = (page: Page) => page.getByRole("region", { name: "原尺寸局部检查" });
const mode = (page: Page, name: string) => page.getByRole("navigation", { name: "工作模式" })
  .getByRole("button", { name, exact: true }).click();
type Body = { recipe: Recipe; draftHash: string; basisRevisionId: string;
  previewQuality: string; maxEdge: number; detailRegion: { x: number; y: number } };
type ResponsePlan = "ok" | "late" | "running" | "failed" | "wrong-box" | "broken-image";

async function setup(page: Page, ...plans: ResponsePlan[]) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/")
    ? route.abort() : route.fallback());
  const backend = await mockBackend(page);
  const detail = backend.photos.p1!.currentRevision!.recipe.detail;
  detail.denoise = .35;
  detail.colorDenoise = { method: "CHROMA_LOCAL_V1", amount: .45 };
  const calls: Body[] = [], reads: string[] = [];
  const release = deferred<void>();
  const images = new Map<string, Buffer>();
  await page.route("**/api/v1/projects/project/{albums,background-sources}", route =>
    route.fulfill({ json: { data: { items: [] } } }));
  await page.route("**/api/v1/artifacts/loupe-*/content", route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
    reads.push(id);
    return route.fulfill({ contentType: "image/png", body: images.get(id)! });
  });
  // Extend only regional POSTs. Job polling, cancellation, standard previews and
  // the two editor documents are all handled by the existing backend fixture.
  await page.route("**/api/v1/photos/*/draft-previews", async route => {
    const request = route.request(), body = request.postDataJSON() as Body;
    if (!body.detailRegion) return route.fallback();
    const photoId = new URL(request.url()).pathname.split("/").at(-2)!;
    expect(request.method()).toBe("POST");
    expect(request.headers()).toMatchObject({ "x-studio-nonce": "fixture-nonce", "if-match": '"1"' });
    expect(body).toMatchObject({ previewQuality: "EXACT", maxEdge: 256, basisRevisionId: `${photoId}-r0`,
      recipe: { source: { photoId } } });
    expect(body.draftHash).toBe(await recipeHash(body.recipe));
    const index = calls.push(body), plan = plans[index - 1] ?? "ok";
    const id = `region-${index}`, renderKey = `detail-${index}`, artifact = `loupe-${index}`;
    const { x, y } = body.detailRegion;
    // Both fixture photos are 342 x 512, unrotated and uncropped.
    const left = Math.min(86, Math.max(0, Math.floor(x * 342) - 128));
    const top = Math.min(256, Math.max(0, Math.floor(y * 512) - 128));
    const png = await page.evaluate(n => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = `rgb(${n * 30}, 90, 140)`;
      ctx.fillRect(0, 0, 256, 256);
      return canvas.toDataURL().split(",")[1]!;
    }, index);
    const bytes = Buffer.from(png, "base64");
    images.set(artifact, plan === "broken-image" ? Buffer.from("not a PNG") : bytes);
    const now = new Date().toISOString();
    const job: Job = { id, photoId, revisionId: body.basisRevisionId, type: "PREVIEW",
      state: "SUCCEEDED", progress: 1, stage: "complete", createdAt: now, updatedAt: now,
      request: { ...body, renderKey }, metrics: { detailRegion: { fullWidth: 342, fullHeight: 512,
        width: 256, height: 256, left: plan === "wrong-box" ? left + 1 : left, top } },
      artifacts: [{ id: artifact, role: "PREVIEW", width: 256, height: 256, mime: "image/png",
        size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
        url: `/api/v1/artifacts/${artifact}/content` }] };
    if (plan === "failed" || plan === "running") {
      job.state = plan === "failed" ? "FAILED" : "RUNNING";
      if (plan === "failed") job.errorCode = "IMAGE_PROCESSING_FAILED";
      job.progress = .2; job.stage = "render"; job.artifacts = []; delete job.metrics;
    }
    backend.jobs[id] = job;
    if (plan === "late") await release.promise;
    await route.fulfill({ status: 202, json: { data: { previewQuality: "EXACT", jobId: id,
      revisionId: body.basisRevisionId, renderKey, draftHash: body.draftHash }, requestId: id } });
  });
  await page.goto("/#/studio/project?photoId=p1");
  await expect(page.locator(".result-pane img")).toHaveJSProperty("naturalWidth", 342);
  await page.getByRole("button", { name: "细节增强", exact: true }).click();
  await toggle(page).click();
  const cancellations = () => backend.writes.filter(w => w.path.startsWith("/jobs/region-") && w.path.endsWith("/cancel"))
    .map(w => w.path);
  return { calls, reads, backend, release, cancellations, errors };
}

async function expectImage(page: Page, index: number) {
  const img = pixels(page);
  await expect(img).toHaveAttribute("src", `/api/v1/artifacts/loupe-${index}/content`);
  await expect(img).toBeVisible();
  await expect(img).toHaveJSProperty("naturalWidth", 256);
  await expect(img).toHaveJSProperty("naturalHeight", 256);
  expect(await img.evaluate((image: HTMLImageElement) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  })).toEqual([index * 30, 90, 140, 255]);
  await expect(page.locator(".result-pane img")).not.toHaveAttribute("src", /loupe-/);
  await expect(loupe(page).getByRole("alert")).toHaveCount(0);
}

test("DPR changes keep both axes at one device pixel per source pixel without another render", async ({ page }) => {
  const s = await setup(page);
  await expectImage(page, 1);
  expect(s.calls[0]!.detailRegion).toEqual({ x: .5, y: .5 });
  await expect(loupe(page)).toContainText(/X 43\s+Y 128/);
  const cdp = await page.context().newCDPSession(page);
  for (const dpr of [2, 1.25, 1, 1.5]) {
    if (dpr !== 2) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { ...page.viewportSize()!, deviceScaleFactor: dpr, mobile: false });
      // Edge emulation does not consistently dispatch matchMedia events on its own.
      await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    }
    await expect.poll(() => pixels(page).evaluate((img: HTMLImageElement) => {
      const r = img.getBoundingClientRect(), scale = window.devicePixelRatio;
      return [scale, Math.abs(r.width * scale - img.naturalWidth) < .05,
        Math.abs(r.height * scale - img.naturalHeight) < .05];
    })).toEqual([dpr, true, true]);
  }
  await expectImage(page, 1);
  expect(s.calls).toHaveLength(1);
  expect(s.errors).toEqual([]);
});

test("a late POST after moving the crop is cancelled by its own id and cannot replace newer pixels", async ({ page }) => {
  const s = await setup(page, "late");
  try {
    await expect.poll(() => !!s.backend.jobs["region-1"]).toBe(true);
    await page.getByTestId("detail-map").press("Shift+ArrowDown");
    await expect(loupe(page)).toContainText(/X 43\s+Y 192/);
    await expectImage(page, 2);
  } finally { s.release.resolve(); }
  await expect.poll(s.cancellations).toEqual(["/jobs/region-1/cancel"]);
  await expectImage(page, 2);
  expect(s.reads).toEqual(["loupe-2"]);
  expect(s.calls[1]!.draftHash).toBe(s.calls[0]!.draftHash);
  expect(s.errors).toEqual([]);
});

test("closing while polling cancels the running job and reopening gets a fresh crop", async ({ page }) => {
  const s = await setup(page, "running");
  await expect(loupe(page).getByRole("status")).toContainText("正在计算");
  await toggle(page).click();
  await expect.poll(s.cancellations).toEqual(["/jobs/region-1/cancel"]);
  expect(s.backend.jobs["region-1"]!.state).toBe("CANCELLED");
  await expect(pixels(page)).toHaveCount(0);
  await toggle(page).click();
  await expectImage(page, 2);
  expect(s.errors).toEqual([]);
});

for (const [plan, message] of [
  ["failed", "图像处理失败"],
  ["wrong-box", "局部预览与取景范围不符"],
  ["broken-image", "局部图像无法读取"],
] as const) {
  test(`${plan}: retry keeps the same draft and crop and replaces the failed result`, async ({ page }) => {
    const s = await setup(page, plan);
    const alert = loupe(page).getByRole("alert");
    await expect(alert).toContainText(message);
    await expect(pixels(page)).toHaveCount(0);
    expect(s.reads).toEqual(plan === "broken-image" ? ["loupe-1"] : []);
    await alert.getByRole("button", { name: "重试" }).click();
    await expectImage(page, 2);
    expect(s.calls).toHaveLength(2);
    expect(s.calls[1]).toEqual(s.calls[0]);
    expect(await readDraft(page)).toBeNull();
    expect(s.errors).toEqual([]);
  });
}

test("bypass is local, restores the cached original and resets on a parameter edit", async ({ page }) => {
  const s = await setup(page);
  await expectImage(page, 1);
  const current = loupe(page).getByRole("button", { name: "当前效果" });
  const bypass = page.getByTestId("detail-bypass");
  const full = await page.locator(".result-pane img").getAttribute("src");
  await bypass.click();
  await expectImage(page, 2);
  await expect(pixels(page)).toHaveAttribute("alt", "关闭两项降噪后的局部");
  const expected = structuredClone(s.calls[0]!.recipe);
  expect(expected.detail).toMatchObject({ denoise: .35, colorDenoise: { amount: .45 } });
  expected.detail.denoise = expected.detail.colorDenoise!.amount = 0;
  expect(s.calls[1]!.recipe).toEqual(expected);
  expect(s.calls[1]!.draftHash).not.toBe(s.calls[0]!.draftHash);
  await current.click();
  await expectImage(page, 1);
  await bypass.click();
  await expectImage(page, 2);
  expect(s.calls).toHaveLength(2);
  expect(await readDraft(page)).toBeNull();
  expect(s.backend.writes.filter(w => w.path.endsWith("/draft-previews"))).toEqual([]);
  expect(await page.locator(".result-pane img").getAttribute("src")).toBe(full);
  await page.getByTestId("detail-clarity").fill("0.38");
  await expect(current).toHaveAttribute("aria-pressed", "true");
  await expect(bypass).toHaveAttribute("aria-pressed", "false");
  await expectImage(page, 3);
  await expect(pixels(page)).toHaveAttribute("alt", "当前成片局部");
  const edited = structuredClone(s.calls[0]!.recipe);
  edited.detail.clarity = .38;
  expect(s.calls[2]!.recipe).toEqual(edited);
  expect(await readDraft(page)).toEqual(edited);
  const standard = s.backend.writes.filter(w => w.path.endsWith("/draft-previews"));
  expect(standard).toHaveLength(1);
  expect(standard[0]!.body).toMatchObject({ recipe: edited, maxEdge: 1600, draftHash: s.calls[2]!.draftHash });
  expect(standard[0]!.body).not.toHaveProperty("detailRegion");
  await expect(page.locator(".result-pane img")).toHaveAttribute("src", /artifacts\/edit-job-/);
  expect(s.errors).toEqual([]);
});

test("mode switch tears down a delayed ticket and returns to the newly edited draft", async ({ page }) => {
  const s = await setup(page, "late");
  try {
    await expect.poll(() => !!s.backend.jobs["region-1"]).toBe(true);
    await mode(page, "轻松创作");
    await page.getByRole("button", { name: "细节", exact: true }).click();
    await expect(toggle(page)).toHaveCount(0);
    const denoise = page.getByTestId("detail-denoise-range");
    await denoise.press("ArrowRight");
    await expect(denoise).toHaveValue("0.36");
    await expect.poll(async () => (await readDraft(page))?.detail.denoise).toBe(.36);
    await expect(page.locator(".result-pane img")).toHaveAttribute("src", /artifacts\/edit-job-/);
    expect(s.calls).toHaveLength(1);
    await mode(page, "专业工作室");
    await page.getByRole("button", { name: "细节增强", exact: true }).click();
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    await toggle(page).click();
    await expectImage(page, 2);
  } finally { s.release.resolve(); }
  await expect.poll(s.cancellations).toEqual(["/jobs/region-1/cancel"]);
  await expectImage(page, 2);
  expect(s.reads).toEqual(["loupe-2"]);
  expect(s.calls[1]!.recipe).toEqual(await readDraft(page));
  expect(s.calls[1]!.recipe.detail.denoise).toBe(.36);
  expect(s.errors).toEqual([]);
});

test("a pending crop cannot follow the editor to another photo", async ({ page }) => {
  const s = await setup(page, "running");
  await expect(loupe(page).getByRole("status")).toContainText("正在计算");
  await page.getByRole("button", { name: "打开 光影练习.png", exact: true }).first().click();
  await expect.poll(s.cancellations).toEqual(["/jobs/region-1/cancel"]);
  await expect(page.locator(".result-pane img")).toHaveAttribute("src", /proxy-p2/);
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
  await toggle(page).click();
  await expectImage(page, 2);
  expect(s.calls.map(c => c.basisRevisionId)).toEqual(["p1-r0", "p2-r0"]);
  expect(s.reads).toEqual(["loupe-2"]);
  await expect(page.getByTestId("detail-bypass")).toHaveCount(0);
  expect(s.errors).toEqual([]);
});
