import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import type { Job, Recipe } from "../../src/api/types";
import { recipeHash } from "../../src/domain/recipe";
import { mockBackend } from "./backend.fixture";
import { deferred, readDraft } from "./face-detection.fixture";

// Real browser, fixture HTTP only. Distinct solid PNGs identify which job the
// browser actually decoded. No worker execution or denoising-quality assertion.
test.use({ channel: "msedge", headless: true, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const pixels = (page: Page) => page.getByTestId("skin-pixels");
const toggle = (page: Page) => page.getByTestId("skin-loupe");
const loupe = (page: Page) => page.getByRole("region", { name: "柔肤局部检查" });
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
  backend.photos.p1!.currentRevision!.recipe.localAdjustments = [.3,.8].map((sampleX,i)=>({
    id:'face-'+i, kind:'LOCAL_RETOUCH', version:1, enabled:true,
    mask:{kind:'RADIAL',x1:.1,x2:.9,y1:.1,y2:.85,inverted:false,feather:.2},
    params:{amount:.45,radius:.008,detailProtection:.7,
      skinRange:{version:1,enabled:true,sampleX,sampleY:i ? .75 : .3,tolerance:.08,softness:.45}}
  }));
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
  await page.getByRole("button", { name: "人像精修", exact: true }).click();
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
  await expect(page.locator(".canvas-stage img[data-photo-id]").first()).not.toHaveAttribute("src", /loupe-/);
  await expect(loupe(page).getByRole("alert")).toHaveCount(0);
}


test('isolates one person and keeps the exact draft and main preview', async ({ page }) => {
  const s = await setup(page);
  await expectImage(page,1);
  expect(s.calls[0]!.detailRegion).toEqual({ x:102.5/342,y:153.5/512 });
  const main = await page.locator('.canvas-stage img[data-photo-id]').first().getAttribute('src');
  await page.getByTestId('skin-bypass').click(); await expectImage(page,2);
  const d = structuredClone(s.calls[0]!.recipe); d.localAdjustments[0]!.enabled=false;
  expect(s.calls[1]!.recipe).toEqual(d);
  expect(s.calls[1]!.detailRegion).toEqual(s.calls[0]!.detailRegion);
  await page.getByTestId('skin-current').click(); await expectImage(page,1);
  expect(s.calls).toHaveLength(2); expect(await readDraft(page)).toBeNull();
  expect(await page.locator('.canvas-stage img[data-photo-id]').first().getAttribute('src')).toBe(main);
  expect(s.errors).toEqual([]);
});

test('switching people cancels the pending crop and changes focus', async ({ page }) => {
  const s=await setup(page,'late');
  try {
    await expect.poll(()=>!!s.backend.jobs['region-1']).toBe(true);
    await page.getByRole('button',{name:'选择柔肤椭圆蒙版 2'}).click();
    await expect(toggle(page)).toHaveAttribute('aria-expanded','false');
    await toggle(page).click();await expectImage(page,2);
  } finally { s.release.resolve(); }
  await expect.poll(s.cancellations).toEqual(['/jobs/region-1/cancel']);
  expect(s.calls[1]!.detailRegion).toEqual({x:273.5/342,y:384.5/512});
  await page.getByTestId('skin-bypass').click();await expectImage(page,3);
  expect(s.calls[2]!.recipe.localAdjustments.map(l=>l.enabled)).toEqual([true,false]);
  expect(s.reads).toEqual(['loupe-2','loupe-3']);expect(s.errors).toEqual([]);
});

test('moving the loupe and returning with Enter never edits a layer', async ({ page })=>{
  const s=await setup(page);await expectImage(page,1);
  const map=page.getByTestId('skin-map');await map.press('Shift+ArrowDown');await expectImage(page,2);
  await expect(loupe(page)).toContainText(/Y 89/);
  await map.press('Enter'); await expectImage(page,1);
  expect(s.calls).toHaveLength(2);expect(await readDraft(page)).toBeNull();
});

test('an edit ends comparison and zero strength removes the off action', async ({ page })=>{
  const s=await setup(page);await expectImage(page,1);
  await page.getByTestId('skin-bypass').click();await expectImage(page,2);
  const amount=page.getByRole('spinbutton',{name:'柔肤强度数值'});
  await amount.fill('36');await expectImage(page,3);
  await expect(page.getByTestId('skin-current')).toHaveAttribute('aria-pressed','true');
  await amount.fill('0'); await expectImage(page,4);
  await expect(page.getByTestId('skin-bypass')).toHaveCount(0);
  expect(s.calls[3]!.recipe.localAdjustments[0]).toMatchObject({enabled:true,params:{amount:0}});
  expect(s.errors).toEqual([]);
});

test('creative manual retouch keeps the professional loupe hidden', async ({ page })=>{
  const s=await setup(page,'running');await expect(loupe(page).getByRole('status')).toContainText('正在计算');
  await mode(page,'轻松创作'); await page.getByRole('button',{name:'美颜',exact:true}).click();
  const summary=page.getByText('手动液化与局部柔肤',{exact:true});
  if (!(await page.getByRole('button',{name:'添加柔肤椭圆'}).isVisible())) await summary.click();
  await expect(page.getByRole('button',{name:'添加柔肤椭圆'})).toBeVisible();
  await expect(toggle(page)).toHaveCount(0);await expect.poll(s.cancellations).toEqual(['/jobs/region-1/cancel']);
  expect(s.calls).toHaveLength(1);expect(s.errors).toEqual([]);
});

