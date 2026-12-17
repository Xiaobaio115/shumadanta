import { test, expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import type { BrushMask, Recipe } from "../../src/api/types";

// Real packaged Vue UI and native input; image processing/HTTP use explicit fixtures.
async function open(page: Page, mode = "studio") {
  const backend = await mockBackend(page);
  await page.route("**/api/v1/projects/project/{albums,background-sources}", route => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ data: { items: [] } }),
  }));
  await page.goto(`/#/${mode}/project?photoId=p1`);
  await expect.poll(() => page.locator(".result-pane img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  return backend;
}
async function scale(page: Page, original = false) {
  return page.locator(original ? ".original-pane img" : ".result-pane img").evaluate((image: HTMLImageElement) => ({
    ratio: image.getBoundingClientRect().width * window.devicePixelRatio / image.naturalWidth,
    aspectError: Math.abs(image.getBoundingClientRect().width - image.getBoundingClientRect().height * image.naturalWidth / image.naturalHeight),
    dpr: window.devicePixelRatio,
  }));
}
async function expectScale(page: Page, ratio: number, original = false) {
  await expect.poll(async () => Math.abs((await scale(page, original)).ratio - ratio)).toBeLessThan(.005);
  await expect(page.getByLabel("预览缩放百分比")).toHaveValue(String(Math.round(ratio * 100)));
  const s = await scale(page, original); expect(s.aspectError).toBeLessThan(1 / 32); // Chromium layout rounds each edge to 1/64 CSS px.
}
async function density(page: Page, value: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", { ...page.viewportSize()!, deviceScaleFactor: value, mobile: false });
  await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBe(value);
  // CDP changes resolution queries but does not emit their change event in this Edge build.
  // Explicitly inject the display notification; this is not a physical monitor-move test.
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  return cdp;
}
async function draft(page: Page): Promise<Recipe | undefined> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1") || "null")?.recipe);
}
for (const mode of ["studio", "creative"]) {
  test(`${mode}: 100 percent stays fixed across resizing, comparison and focus view`, async ({ page }) => {
    await open(page, mode); await page.getByRole("button", { name: "预览100%", exact: true }).click();
    await expectScale(page, 1); await page.setViewportSize({ width: 1100, height: 680 });
    await expectScale(page, 1);
    for (const comparison of ["side", "original", "split", "result"]) {
      await page.getByLabel("对比布局").selectOption(comparison); await expectScale(page, 1, comparison === "original");
    }
    await page.getByRole("button", { name: "全屏专注预览", exact: true }).click(); await expectScale(page, 1);
    await page.getByRole("button", { name: "退出专注预览", exact: true }).click(); await expectScale(page, 1);
  });
  test(`${mode}: changing display density preserves fixed scale without another zoom action`, async ({ page }) => {
    await open(page, mode); await page.getByRole("button", { name: "预览100%", exact: true }).click();
    for (const dpr of [2, 1.25, 1]) { await density(page, dpr); await expectScale(page, 1); }
    await page.getByLabel("预览缩放百分比").fill("175"); await page.getByLabel("预览缩放百分比").press("Tab");
    await density(page, 1.5); await expectScale(page, 1.75);
  });
}
test("fit tracks available space and display density in both modes", async ({ page }) => {
  await open(page);
  for (const mode of ["专业工作室", "轻松创作"]) {
    await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: mode, exact: true }).click();
    await density(page, 1); await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "适应", exact: true }).click(); const before = (await scale(page)).ratio;
    await page.setViewportSize({ width: 1100, height: 680 });
    await expect.poll(async () => (await scale(page)).ratio).toBeLessThan(before - .05);
    const fitted = (await scale(page)).ratio; await density(page, 2); await expectScale(page, fitted * 2);
  }
});
test("typed percentages use exact scale and input limits instead of rounded feedback", async ({ page }) => {
  await open(page); await page.getByRole("button", { name: "适应", exact: true }).click();
  for (const value of [175, 123, 50, 100]) {
    await page.getByLabel("预览缩放百分比").fill(String(value)); await page.getByLabel("预览缩放百分比").press("Tab");
    await expectScale(page, value / 100);
  }
  await page.getByLabel("预览缩放百分比").fill("99999"); await page.getByLabel("预览缩放百分比").press("Tab");
  await expectScale(page, 30);
  await page.getByLabel("预览缩放百分比").fill("0.1"); await page.getByLabel("预览缩放百分比").press("Tab");
  await expectScale(page, .01);
});
test("a density change cancels an unfinished brush stroke and the next stroke remains editable", async ({ page }) => {
  await open(page); await page.getByRole("button", { name: "蒙版与图层", exact: true }).click();
  await page.getByLabel("添加画笔蒙版", { exact: true }).click();
  const frame = page.getByTestId("mask-image-frame"); await expect(frame).toBeVisible();
  const count = async () => ((await draft(page))?.localAdjustments[0]?.mask as BrushMask)?.strokes?.length ?? 0;
  await expect.poll(async () => (await draft(page))?.localAdjustments.length).toBe(1);
  const r = (await frame.boundingBox())!;
  await page.mouse.move(r.x + r.width * .35, r.y + r.height * .45); await page.mouse.down();
  await page.mouse.move(r.x + r.width * .5, r.y + r.height * .5, { steps: 5 });
  await density(page, 2); await page.mouse.up(); expect(await count()).toBe(0);
  const next = (await frame.boundingBox())!;
  await page.mouse.move(next.x + next.width * .35, next.y + next.height * .45); await page.mouse.down();
  await page.mouse.move(next.x + next.width * .5, next.y + next.height * .5, { steps: 5 }); await page.mouse.up();
  await expect.poll(count).toBe(1);
  await page.getByLabel("撤销草稿操作", { exact: true }).click(); await expect.poll(count).toBe(0);
  await page.getByLabel("重做草稿操作", { exact: true }).click(); await expect.poll(count).toBe(1);
});
test("view changes preserve shared draft, history and separate professional and simple layouts", async ({ page }) => {
  const backend = await open(page);
  await page.getByLabel("曝光数值").fill("0.4"); await page.getByLabel("曝光数值").press("Tab");
  await expect.poll(async () => (await draft(page))?.colorNodes[0]?.params.exposureEv).toBe(.4);
  const before = await draft(page), history = JSON.stringify(backend.histories);
  await page.getByRole("button", { name: "预览100%", exact: true }).click(); await density(page, 2);
  await page.setViewportSize({ width: 1100, height: 680 });
  await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "轻松创作", exact: true }).click();
  await expect(page.locator(".inspector-panel")).toHaveCount(0); await expect(page.locator(".creative-category-row")).toBeVisible();
  await page.getByRole("button", { name: "调色", exact: true }).click(); await expect(page.getByLabel("曝光数值")).toHaveValue("0.4");
  expect(await draft(page)).toEqual(before); expect(JSON.stringify(backend.histories)).toBe(history);
  await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "专业工作室", exact: true }).click();
  await expect(page.locator(".inspector-panel")).toBeVisible(); await expect(page.locator(".creative-category-row")).toHaveCount(0);
  await page.getByLabel("撤销草稿操作", { exact: true }).click(); await expect(page.getByLabel("曝光数值")).toHaveValue("0");
  await page.getByLabel("重做草稿操作", { exact: true }).click(); await expect(page.getByLabel("曝光数值")).toHaveValue("0.4");
  expect(backend.writes.filter(write => write.path.endsWith("/revisions"))).toHaveLength(0);
});
