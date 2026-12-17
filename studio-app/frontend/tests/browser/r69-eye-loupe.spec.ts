import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import type { Job, Photo, Recipe } from "../../src/api/types";
import { defaultRecipe, recipeHash } from "../../src/domain/recipe";
import { cullingRun } from "../culling.fixture";
import { reviewJob } from "../culling-faces.fixture";
import { mockCulling } from "./culling.fixture";
import { deferred, readDraft } from "./face-detection.fixture";

// HTTP fixtures only. The distinct PNGs identify the decoded job, not recognition quality.
test.use({ channel: "msedge", headless: true, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const compare = (page: Page) => page.getByRole("dialog", { name: "原始代理比对", exact: true });
const review = (page: Page) => compare(page).locator('.culling-face-review[data-photo-id="p1"]');
const eye = (page: Page, side: "left" | "right") => review(page).getByTestId(`eye-${side}`);
const pixels = (page: Page) => review(page).getByTestId("eye-pixels");
const zoom = (page: Page) => review(page).getByTestId("eye-zoom");
const editor = (page: Page) => page.locator(".result-pane img");
const drafts = (page: Page) => page.evaluate(() => ["p1", "p2"].map(id => localStorage.getItem(`tart:draft:${id}`)));
type Body = { recipe: Recipe; draftHash: string; basisRevisionId: string; previewQuality: string;
  maxEdge: number; detailRegion: { x: number; y: number } };
type Plan = "late" | "running" | "failed" | "wrong-box" | "broken-image" | "ok";

async function setup(page: Page, plan: Plan = "ok", dirty = false) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/")
    ? route.abort() : route.fallback());
  const backend = await mockCulling(page);
  const run = backend.register(cullingRun());
  run.items[0]!.decision = "KEEP";
  const analysis = run.items[0]!.analysis!;
  const fine = reviewJob(), detection = fine.detection!;
  detection.width = detection.detectorWidth = analysis.width;
  detection.height = detection.detectorHeight = analysis.height;
  detection.sourceSha256 = analysis.sourceSha256;
  // Reverse model sides on the second face, retaining known screen left/right positions.
  const second = structuredClone(detection.faces[0]!);
  second.id = "face-2";
  second.y += .2;
  for (const point of [...second.landmarks, ...second.mesh!]) {
    point[0] = 1 - point[0];
    point[1] += .2;
  }
  detection.faces.push(second);
  await page.route("**/api/v1/projects/project/{albums,background-sources}", route =>
    route.fulfill({ json: { data: { items: [] } } }));
  await page.route("**/api/v1/photos/p1/face-landmarks", route => route.fulfill({ json: { data: fine } }));
  await page.goto("/#/studio/project?photoId=p1");
  await expect(editor(page)).toHaveJSProperty("naturalWidth", 342);
  if (dirty) {
    await page.getByLabel("曝光数值").fill("0.75");
    await page.getByLabel("曝光数值").press("Tab");
    await expect(page.locator(".save-status")).toHaveText("未保存");
    await expect(editor(page)).toHaveAttribute("src", /edit-job-/);
    await expect.poll(async () => (await readDraft(page))?.colorNodes[0]?.params.exposureEv).toBe(.75);
  }
  await page.getByRole("button", { name: "全选", exact: true }).click();
  await page.getByRole("button", { name: "辅助选片", exact: true }).click();
  await expect(page.getByLabel("选片历史")).toHaveValue(run.id);
  await page.getByTestId("culling-photo-p1").getByRole("button", { name: /查看原始代理/ }).click();
  await review(page).getByRole("button", { name: "检查人脸", exact: true }).click();
  await expect(review(page).getByTestId("face-expression-review")).toBeVisible();
  await expect(eye(page, "left")).toHaveAccessibleName("画面左眼");
  await expect(eye(page, "right")).toHaveAccessibleName("画面右眼");

  // The photo GET now returns a newer, edited revision than the open editor document.
  // Ingest has applied EXIF 6 already, so the stored grid matches analysis.
  const photo = structuredClone(backend.photos.p1!);
  photo.version = 7;
  photo.currentRevisionId = photo.currentRevision!.id = "p1-r6";
  photo.orientation = 6;
  photo.width = analysis.width;
  photo.height = analysis.height;
  const source = { photoId: "p1", originalSha256: analysis.sourceSha256, orientation: 6 };
  photo.currentRevision!.recipe.source = { ...source };
  photo.currentRevision!.recipe.framing.rotateQuarterTurns = 1;
  photo.currentRevision!.recipe.detail.denoise = .45;
  const neutral = { ...defaultRecipe(), source };
  const hash = await recipeHash(neutral);
  const events: string[] = [], calls: Body[] = [], reads: string[] = [];
  let completed: Job | undefined;
  const release = deferred<void>(), images = new Map<string, Buffer>();
  await page.route("**/api/v1/photos/p1", route => {
    events.push(route.request().method());
    return route.fulfill({ json: { data: photo } });
  });
  await page.route("**/api/v1/artifacts/eye-*/content", route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
    reads.push(id);
    return route.fulfill({ contentType: "image/png", body: images.get(id)! });
  });
  // R68 regional ticket and PNG contract. Polling and cancellation use mockCulling's backend.
  await page.route("**/api/v1/photos/*/draft-previews", async route => {
    const request = route.request(), body = request.postDataJSON() as Body;
    if (!body.detailRegion) return route.fallback();
    events.push(request.method());
    expect(new URL(request.url()).pathname).toBe("/api/v1/photos/p1/draft-previews");
    expect(request.headers()).toMatchObject({ "x-studio-nonce": "fixture-nonce", "if-match": `"${photo.version}"` });
    expect(body).toEqual({ basisRevisionId: photo.currentRevisionId, draftHash: hash, recipe: neutral,
      maxEdge: 256, previewQuality: "EXACT", detailRegion: { x: expect.any(Number), y: expect.any(Number) } });
    const index = calls.push(body), response = index === 1 ? plan : "ok";
    const id = `eye-job-${index}`, renderKey = `eye-key-${index}`, artifact = `eye-${index}`;
    const { x, y } = body.detailRegion;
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
    images.set(artifact, response === "broken-image" ? Buffer.from("invalid PNG") : bytes);
    const now = new Date().toISOString();
    const job: Job = { id, photoId: "p1", revisionId: body.basisRevisionId, type: "PREVIEW",
      state: "SUCCEEDED", progress: 1, stage: "complete", createdAt: now, updatedAt: now,
      request: { ...body, renderKey }, metrics: { detailRegion: { fullWidth: 342, fullHeight: 512,
        width: 256, height: 256, left: response === "wrong-box" ? left + 1 : left, top } },
      artifacts: [{ id: artifact, role: "PREVIEW", width: 256, height: 256, mime: "image/png",
        size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
        url: `/api/v1/artifacts/${artifact}/content` }] };
    if (response === "failed" || response === "running") {
      if (response === "running") completed = structuredClone(job);
      job.state = response === "failed" ? "FAILED" : "RUNNING";
      if (response === "failed") job.errorCode = "IMAGE_PROCESSING_FAILED";
      job.progress = .2; job.stage = "render"; job.artifacts = []; delete job.metrics;
    }
    backend.jobs[id] = job;
    if (response === "late") await release.promise;
    await route.fulfill({ status: 202, json: { data: { previewQuality: "EXACT", jobId: id,
      revisionId: body.basisRevisionId, renderKey, draftHash: body.draftHash }, requestId: id } });
  });
  const writesBefore = backend.editorWrites.length;
  const cancellations = () => backend.editorWrites.slice(writesBefore).map(write => write.path);
  function finishRunning() {
    if (!completed || backend.jobs[completed.id]?.state !== "RUNNING") throw new Error("Original job no longer running");
    backend.jobs[completed.id] = completed;
  }
  return { backend, photo, events, calls, reads, release, cancellations, finishRunning, errors };
}

async function expectImage(page: Page, index: number) {
  const img = pixels(page);
  await expect(img).toHaveAttribute("src", `/api/v1/artifacts/eye-${index}/content`);
  await expect(img).toBeVisible();
  await expect(img).toHaveJSProperty("naturalWidth", 256);
  await expect(img).toHaveJSProperty("naturalHeight", 256);
  expect(await img.evaluate((image: HTMLImageElement) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  })).toEqual([index * 30, 90, 140, 255]);
  await expect(editor(page)).not.toHaveAttribute("src", /artifacts\/eye-/);
  await expect(review(page).getByRole("alert")).toHaveCount(0);
}

function expectCenter(body: Body, x: number, y: number) {
  expect(body.detailRegion.x).toBeCloseTo(x, 6);
  expect(body.detailRegion.y).toBeCloseTo(y, 6);
}

test("screen eyes use a fresh source-only EXACT recipe without changing editor drafts or decisions", async ({ page }) => {
  const s = await setup(page, "ok", true);
  const before = await drafts(page), preview = await editor(page).getAttribute("src");
  expect(before[0]).toBeTruthy();
  expect(before[1]).toBeNull();
  await eye(page, "left").click();
  await expectImage(page, 1);
  expectCenter(s.calls[0]!, .4, .4375);
  expect(await drafts(page)).toEqual(before);
  await eye(page, "right").click();
  await expectImage(page, 2);
  expectCenter(s.calls[1]!, .6, .4375);
  await expect(eye(page, "right")).toHaveAttribute("aria-pressed", "true");
  await expect(eye(page, "left")).toHaveAttribute("aria-pressed", "false");
  // A revision change must invalidate even an already cached left crop.
  s.photo.version++;
  s.photo.currentRevisionId = s.photo.currentRevision!.id = "p1-r7";
  await eye(page, "left").click();
  await expectImage(page, 3);
  expectCenter(s.calls[2]!, .4, .4375);
  await eye(page, "left").click();
  await expect(pixels(page)).toHaveCount(0);
  await expect(zoom(page)).toHaveCount(0);
  await expect(review(page).locator(".face-review-crop")).toBeVisible();
  expect(s.events).toEqual(["GET", "POST", "GET", "POST", "GET", "POST"]);
  await page.keyboard.press("Escape");
  await expect(compare(page)).toHaveCount(0);
  await expect(page.getByTestId("culling-photo-p1").getByRole("button", { name: "保留", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await page.getByRole("dialog", { name: "辅助选片", exact: true }).getByRole("button", { name: "关闭对话框" }).click();
  await expect(page.getByLabel("曝光数值")).toHaveValue("0.75");
  await expect(page.locator(".save-status")).toHaveText("未保存");
  await expect(editor(page)).toHaveAttribute("src", preview!);
  expect(await drafts(page)).toEqual(before);
  expect(s.backend.writes).toEqual([]);
  expect(s.cancellations()).toEqual([]);
  expect(s.errors).toEqual([]);
});

for (const action of ["other eye", "other face", "same eye", "close comparison", "creative mode"] as const) {
  test(`late ticket after ${action} cancels only its own job and never decodes stale pixels`, async ({ page }) => {
    const s = await setup(page, "late");
    const replaced = action === "other eye" || action === "other face";
    try {
      await eye(page, "left").click();
      await expect.poll(() => !!s.backend.jobs["eye-job-1"]).toBe(true);
      expectCenter(s.calls[0]!, .4, .4375);
      if (action === "other eye") {
        await eye(page, "right").click();
      } else if (action === "other face") {
        await review(page).getByLabel("查看哪张人脸").selectOption("1");
        await expect(zoom(page)).toHaveCount(0);
        await expect(eye(page, "left")).toHaveAttribute("aria-pressed", "false");
        await eye(page, "left").click();
      } else if (action === "same eye") {
        await eye(page, "left").click();
        await expect(review(page).locator(".face-review-crop")).toBeVisible();
      } else if (action === "close comparison") {
        await page.keyboard.press("Escape");
        await expect(compare(page)).toHaveCount(0);
      } else {
        // Change the SPA route without dismissing either modal or reloading the document.
        await page.evaluate(() => { location.hash = "/creative/project?photoId=p1"; });
        await expect(review(page)).toContainText("看看眼睛状态");
        await expect(review(page).getByTestId("face-expression-review")).toBeVisible();
        for (const id of ["eye-left", "eye-right", "eye-zoom", "eye-pixels"])
          await expect(page.getByTestId(id)).toHaveCount(0);
      }
      if (replaced) {
        await expectImage(page, 2);
        expectCenter(s.calls[1]!, action === "other eye" ? .6 : .4, action === "other eye" ? .4375 : .6375);
      }
    } finally { s.release.resolve(); }
    await expect.poll(s.cancellations).toEqual(["/jobs/eye-job-1/cancel"]);
    if (replaced) await expectImage(page, 2);
    else await expect(page.getByTestId("eye-pixels")).toHaveCount(0);
    expect(s.reads).toEqual(replaced ? ["eye-2"] : []);
    expect(s.calls).toHaveLength(replaced ? 2 : 1);
    expect(await drafts(page)).toEqual([null, null]);
    expect(s.errors).toEqual([]);
  });
}

test("closing a running crop cancels polling and reopening gets a new job", async ({ page }) => {
  const s = await setup(page, "running");
  await eye(page, "right").click();
  await expect(review(page)).toContainText("正在计算原尺寸局部");
  await eye(page, "right").click();
  await expect.poll(s.cancellations).toEqual(["/jobs/eye-job-1/cancel"]);
  expect(s.backend.jobs["eye-job-1"]!.state).toBe("CANCELLED");
  await eye(page, "right").click();
  await expectImage(page, 2);
  expect(s.reads).toEqual(["eye-2"]);
  expect(s.errors).toEqual([]);
});

for (const [plan, message] of [
  ["failed", "图像处理失败"], ["wrong-box", "局部预览与取景范围不符"], ["broken-image", "局部图像无法读取"],
] as const) {
  test(`${plan} rejects unusable results and retry refreshes the same eye`, async ({ page }) => {
    const s = await setup(page, plan);
    await eye(page, "right").click();
    const alert = review(page).getByRole("alert");
    await expect(alert).toContainText(message);
    await expect(pixels(page)).toHaveCount(0);
    expect(s.reads).toEqual(plan === "broken-image" ? ["eye-1"] : []);
    await alert.getByRole("button", { name: "重试" }).click();
    await expectImage(page, 2);
    expect(s.events).toEqual(["GET", "POST", "GET", "POST"]);
    expectCenter(s.calls[0]!, .6, .4375);
    expect(s.calls[1]).toEqual(s.calls[0]);
    expect(await readDraft(page)).toBeNull();
    expect(s.errors).toEqual([]);
  });
}

const mismatches: Record<string, (photo: Photo) => void> = {
  "photo id": p => { p.id = "p2"; },
  "missing currentRevisionId": p => { p.currentRevisionId = null; },
  "revision id": p => { p.currentRevision!.id = "p1-r5"; },
  "missing source": p => { delete p.currentRevision!.recipe.source; },
  "source photo": p => { p.currentRevision!.recipe.source!.photoId = "p2"; },
  "source hash": p => { p.currentRevision!.recipe.source!.originalSha256 = "b".repeat(64); },
  "source orientation": p => { p.currentRevision!.recipe.source!.orientation = 8; },
  "upright width": p => { p.width = 343; },
  "upright height": p => { p.height = 513; },
};

test("each inconsistent photo field blocks rendering until a valid retry", async ({ page }) => {
  const s = await setup(page);
  const valid = structuredClone(s.photo);
  const alert = review(page).getByRole("alert");
  const retry = alert.getByRole("button", { name: "重试" });
  let attempts = 0;
  for (const [name, invalidate] of Object.entries(mismatches)) {
    await test.step(name, async () => {
      Object.assign(s.photo, structuredClone(valid));
      invalidate(s.photo);
      if (attempts++ === 0) await eye(page, "left").click();
      else await retry.click();
      await expect.poll(() => s.events.length).toBe(attempts);
      await expect(alert).toContainText("照片与定位结果不一致");
      await expect(pixels(page)).toHaveCount(0);
      expect(s.calls).toHaveLength(0);
    });
  }
  Object.assign(s.photo, valid);
  await retry.click();
  await expectImage(page, 1);
  expect(s.events).toEqual([...Array(attempts + 1).fill("GET"), "POST"]);
  expect(s.errors).toEqual([]);
});

test("100% and 200% preserve physical pixel scale across live DPR changes without rerendering", async ({ page }) => {
  const s = await setup(page);
  await eye(page, "left").click();
  await expectImage(page, 1);
  const cdp = await page.context().newCDPSession(page);
  for (const dpr of [2, 1.25, 1.5, 1]) {
    if (dpr !== 2) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { ...page.viewportSize()!, deviceScaleFactor: dpr, mobile: false });
      await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    }
    for (const scale of [1, 2]) {
      await expect(zoom(page)).toHaveText(`${scale * 100}%`);
      await expect.poll(() => pixels(page).evaluate((image: HTMLImageElement, factor) => {
        const r = image.getBoundingClientRect(), density = window.devicePixelRatio;
        return [density, Math.abs(r.width * density - image.naturalWidth * factor) < .05,
          Math.abs(r.height * density - image.naturalHeight * factor) < .05];
      }, scale)).toEqual([dpr, true, true]);
      await zoom(page).click();
    }
  }
  await expectImage(page, 1);
  expect(s.events).toEqual(["GET", "POST"]);
  expect(s.reads).toEqual(["eye-1"]);
  expect(s.errors).toEqual([]);
});

test("same-run periodic GET keeps the selected face, side, zoom and running job", async ({ page }) => {
  const s = await setup(page, "running");
  const faces = review(page).getByLabel("查看哪张人脸");
  await faces.selectOption("1");
  await eye(page, "right").click();
  await expect(review(page)).toContainText("正在计算原尺寸局部");
  await zoom(page).click();
  await expect(zoom(page)).toHaveText("200%");
  expectCenter(s.calls[0]!, .6, .6375);

  // Wait for the actual background refresh, then another polling cycle so Vue has
  // processed the fresh objects. Neither navigation nor an explicit refresh is used.
  const refresh = await page.waitForResponse(r => r.request().method() === "GET" &&
    new URL(r.url()).pathname === "/api/v1/culling-runs/cull-1", { timeout: 10000 });
  expect(refresh.ok()).toBe(true);
  expect((await refresh.json()).data).toMatchObject({ id: "cull-1", state: "SUCCEEDED", version: 0 });
  await page.waitForResponse(r => /\/jobs\/eye-job-\d+(?:\/cancel)?$/.test(r.url()));
  await expect(faces).toHaveValue("1");
  await expect(eye(page, "right")).toHaveAttribute("aria-pressed", "true");
  await expect(zoom(page)).toHaveText("200%");
  expect(s.cancellations()).toEqual([]);
  expect(s.events).toEqual(["GET", "POST"]);
  await expect(review(page)).toContainText("正在计算原尺寸局部");
  s.finishRunning();
  await expectImage(page, 1);
  await expect(pixels(page)).toHaveAttribute("alt", /画面右眼.*200%/);
  expect(s.reads).toEqual(["eye-1"]);
  expect(s.cancellations()).toEqual([]);
  expect(s.events).toEqual(["GET", "POST"]);
  expect(s.errors).toEqual([]);
});
