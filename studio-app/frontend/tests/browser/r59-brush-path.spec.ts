import { test, expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import type { Recipe, BrushMask } from "../../src/api/types";
// Actual Vue/pointer interaction; HTTP is mocked. No claim of real AI rendering.
const draft = (page: Page): Promise<Recipe> => page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1") || "null")?.recipe);
const strokes = async (page: Page) => ((await draft(page)).localAdjustments[0]!.mask as BrushMask).strokes;
for (const mode of ["studio", "creative"]) test(`R59 ${mode}: long straight paint and erasure commit once and undo exactly`, async ({page}) => {
  test.setTimeout(180000);
  await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback());
  await mockBackend(page);
  await page.context().route(url => ["/api/v1/projects/project/albums", "/api/v1/projects/project/background-sources"].includes(url.pathname), route => route.request().method() === "GET" ? route.fulfill({status:200,json:{data:{items:[]}}}) : route.fallback());
  await page.goto("/#/" + mode + "/project?photoId=p1");
  await expect(page.locator(".result-pane img")).toBeVisible();
  await page.getByRole("button", {name: mode === "studio" ? "蒙版与图层" : "局部光线", exact:true}).click();
  await page.getByLabel("添加画笔蒙版",{exact:true}).click();
  const frame = page.getByTestId("mask-image-frame");
  await expect(frame).toBeVisible();
  await expect.poll(() => frame.locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  let r = (await frame.boundingBox())!;
  for (const tool of ["画笔添加", "橡皮擦"]) {
    await page.getByLabel(tool,{exact:true}).click();
    r = (await frame.boundingBox())!;
    const before = await draft(page), count = (await strokes(page)).length;
    await page.mouse.move(r.x+r.width*.2,r.y+r.height*.5);
    await page.mouse.down();
    await page.mouse.move(r.x+r.width*.8,r.y+r.height*.5,{steps:320});
    expect((await strokes(page)).length).toBe(count);
    expect(await frame.boundingBox()).toEqual(r);
    await page.mouse.up();
    await expect.poll(async () => (await strokes(page)).length).toBe(count+1);
    const after = await draft(page), stroke = (await strokes(page)).at(-1)!;
    expect(stroke.points.length).toBeLessThanOrEqual(4);
    expect(stroke.points[0]![0]).toBeCloseTo(.2,2);
    expect(stroke.points.at(-1)![0]).toBeCloseTo(.8,2);
    expect(stroke.mode).toBe(tool === "橡皮擦" ? "ERASE" : "ADD");
    await page.getByLabel("撤销草稿操作",{exact:true}).click();
    await expect.poll(() => draft(page)).toEqual(before);
    await page.getByLabel("重做草稿操作",{exact:true}).click();
    await expect.poll(() => draft(page)).toEqual(after);
  }
  const beforeCancel = await draft(page);
  r = (await frame.boundingBox())!;
  await page.mouse.move(r.x+r.width*.2,r.y+r.height*.6); await page.mouse.down();
  await page.mouse.move(r.x+r.width*.8,r.y+r.height*.6,{steps:280});
  await page.keyboard.press("Escape"); await page.mouse.up();
  expect(await draft(page)).toEqual(beforeCancel);
});
