import { test, expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import type { Recipe, BrushMask } from "../../src/api/types";
// MOCK HTTP integration: the actual Vue app/canvas and browser pointer events run.
// Worker previews/exports are static fixtures, never evidence of real R3 rendering.
async function draft(page: Page): Promise<Recipe | undefined> { return page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1") || "null")?.recipe); }
async function count(page: Page) { return ((await draft(page))?.localAdjustments[0]?.mask as BrushMask | undefined)?.strokes?.length ?? 0; }
async function setup(page: Page, mode = "studio") {
  await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback()); // Block any unmatched API; no proxy to 8080.
  const backend = await mockBackend(page);
  await page.context().route(url => ["/api/v1/projects/project/albums", "/api/v1/projects/project/background-sources"].includes(url.pathname), route => route.request().method() === "GET" ? route.fulfill({status:200,json:{data:{items:[]}}}) : route.fallback());
  await page.goto("/#/" + mode + "/project?photoId=p1");
  await expect(page.locator(".result-pane img")).toBeVisible();
  await expect.poll(() => page.locator(".result-pane img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: mode === "studio" ? "蒙版与图层" : "局部光线", exact: true }).click();
  return backend;
}
async function add(page: Page) { await page.getByLabel("添加画笔蒙版", { exact: true }).click(); await expect.poll(async () => (await draft(page))?.localAdjustments.length).toBe(1); await expect(page.getByTestId("mask-image-frame")).toBeVisible(); }
async function rect(page: Page) { const r = await page.getByTestId("mask-image-frame").boundingBox(); expect(r).toBeTruthy(); return r!; }
async function gesture(page: Page, from = [.3,.4], to = [.6,.55], release = true) {
  const r = await rect(page); await page.mouse.move(r.x+r.width*from[0]!,r.y+r.height*from[1]!); await page.mouse.down(); await page.mouse.move(r.x+r.width*to[0]!,r.y+r.height*to[1]!,{ steps: 5 }); if (release) await page.mouse.up();
}
async function overlayAlpha(page: Page, x: number, y: number) { return page.getByTestId("mask-image-frame").getByTestId("brush-overlay").evaluate((el: HTMLCanvasElement, p) => el.getContext("2d")!.getImageData(Math.floor(el.width*p.x),Math.floor(el.height*p.y),1,1).data[3], { x,y }); }

for (const mode of ["studio", "creative"]) test(`R71 inverted brush follows the visible mask in ${mode}`, async ({page})=>{
  await setup(page,mode); await add(page);
  await page.getByLabel("反选当前蒙版",{exact:true}).check();
  await page.getByLabel("画笔不透明度数值",{exact:true}).fill("50");
  const reading = page.getByTestId("brush-coverage");
  const mask = async ()=>(await draft(page))!.localAdjustments[0]!.mask as BrushMask;
  const before=await mask();
  await page.getByLabel("橡皮擦",{exact:true}).click();
  await gesture(page,[.3,.4],[.6,.55],false);
  if (mode==="studio") await expect(reading).toHaveText("覆盖 50.0%");
  else await expect(reading).toHaveCount(0);
  await expect.poll(()=>overlayAlpha(page,.45,.475)).toBe(56);
  expect(await mask()).toEqual(before);
  await page.mouse.up(); await expect.poll(()=>count(page)).toBe(1);
  const first=await mask();expect(first.strokes[0]!.mode).toBe("ADD");
  await page.getByLabel("画笔添加",{exact:true}).click();await gesture(page);
  await expect.poll(()=>count(page)).toBe(2);
  expect((await mask()).strokes[1]!.mode).toBe("ERASE");
  await expect.poll(()=>overlayAlpha(page,.45,.475)).toBe(84);
  await page.getByLabel("撤销草稿操作",{exact:true}).click();await expect.poll(mask).toEqual(first);
  await page.getByLabel("撤销草稿操作",{exact:true}).click();await expect.poll(mask).toEqual(before);
});
