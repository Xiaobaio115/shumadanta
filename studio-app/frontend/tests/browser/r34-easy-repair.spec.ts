import { test, expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import type { Recipe } from "../../src/api/types";
import type { RepairLayer } from "../../src/domain/easy-repair";
// HTTP fixtures exercise the real Vue components and pointer lifecycle only.
// Static preview fixtures do NOT demonstrate actual repair pixels or export quality.
const panel = (page: Page) => page.getByTestId("easy-repair");
async function draft(page: Page, id = "p1"): Promise<Recipe | undefined> {
  return page.evaluate(id => JSON.parse(localStorage.getItem("tart:draft:" + id) || "null")?.recipe, id);
}
async function layer(page: Page) { return (await draft(page))!.localAdjustments[0] as RepairLayer; }
const source = (l: RepairLayer) => ({ x: (l.mask.x1 + l.mask.x2) / 2 + l.params.sourceOffsetX, y: (l.mask.y1 + l.mask.y2) / 2 + l.params.sourceOffsetY });
async function setup(page: Page) {
  await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback());
  await mockBackend(page);
  await page.route("**/api/v1/projects/project/{albums,background-sources}", route => route.fulfill({ json: { data: { items: [] } } }));
  await page.goto("/#/creative/project?photoId=p1");
  await expect(page.locator(".result-pane img")).toBeVisible();
  await page.getByRole("button", { name: "消除", exact: true }).click();
  await expect(panel(page)).toBeVisible();
}
async function point(page: Page, x: number, y: number) {
  const rect = await page.getByTestId("mask-image-frame").boundingBox();
  expect(rect).toBeTruthy();
  return { x: rect!.x + rect!.width * x, y: rect!.y + rect!.height * y };
}
async function range(page: Page) {
  const a = await point(page, .3, .4), b = await point(page, .36, .46);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
  await expect(panel(page).getByTestId("repair-sample")).toHaveAttribute("aria-pressed", "true");
}
async function create(page: Page) {
  await panel(page).getByTestId("repair-new").click();
  await expect(page.getByTestId("mask-image-frame")).toBeVisible();
  await expect.poll(async () => (await draft(page))?.localAdjustments.length).toBe(1);
  await expect.poll(() => page.locator(".original-pane img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
}
async function sampled(page: Page) {
  await setup(page); await create(page); await range(page);
  const p = await point(page, .65, .55); await page.mouse.click(p.x, p.y);
  await expect(panel(page).getByTestId("repair-sample")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => source(await layer(page)).x).toBeCloseTo(.65, 2);
}
async function sourceDrag(page: Page, release = true) {
  await expect(page.getByTestId("repair-source")).toBeVisible();
  const handle = await page.getByTestId("repair-source").boundingBox();
  expect(handle).toBeTruthy();
  await page.mouse.move(handle!.x + handle!.width / 2 + 4, handle!.y + handle!.height / 2);
  await page.mouse.down(); await page.mouse.move(handle!.x + handle!.width / 2 - 26, handle!.y + handle!.height / 2 + 20, { steps: 5 });
  if (release) await page.mouse.up();
}

test("R34 one simple entry, neutral small target, source click, immediate amount and reversible deletion", async ({ page }) => {
  await setup(page);
  await expect(page.getByRole("button", { name: "消除", exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "仿制修补", exact: true })).toHaveCount(0);
  expect(await draft(page)).toBeUndefined();
  await create(page);
  const initial = await layer(page);
  expect(initial.mask.x2 - initial.mask.x1).toBeCloseTo(.04);
  expect(initial.params).toEqual({ amount: 1, sourceOffsetX: 0, sourceOffsetY: 0, method: "BOUNDARY_V2" });
  await expect(panel(page).getByTestId("repair-result")).toBeDisabled();
  await range(page);
  const p = await point(page, .65, .55); await page.mouse.click(p.x, p.y);
  await expect(page.getByTestId("repair-source-guide")).toBeVisible();
  await expect.poll(async () => source(await layer(page)).x).toBeCloseTo(.65, 2);
  const sampled = await layer(page);
  expect(source(sampled).x).toBeCloseTo(.65, 2); expect(source(sampled).y).toBeCloseTo(.55, 2);
  await panel(page).getByLabel("修补强度", { exact: true }).evaluate((el: HTMLInputElement) => { el.value = "37"; el.dispatchEvent(new Event("input", { bubbles: true })); });
  await expect.poll(async () => (await layer(page)).params.amount).toBe(.37);
  await panel(page).getByLabel("撤销草稿操作", { exact: true }).click();
  await expect.poll(() => layer(page)).toEqual(sampled);
  await panel(page).getByLabel("重做草稿操作", { exact: true }).click();
  await expect.poll(async () => (await layer(page)).params.amount).toBe(.37);
  const beforeDelete = await draft(page);
  await panel(page).getByTestId("repair-remove").click();
  await expect.poll(async () => ((await draft(page))?.localAdjustments.length ?? 0)).toBe(0);
  await panel(page).getByLabel("撤销草稿操作", { exact: true }).click();
  await expect.poll(() => draft(page)).toEqual(beforeDelete);
});

test("R34 source dragging commits on release, one-pixel keyboard nudge and fixed source when target moves", async ({ page }) => {
  await sampled(page); const before = await layer(page);
  await sourceDrag(page, false); expect(await layer(page)).toEqual(before);
  await page.mouse.up(); await expect.poll(() => layer(page)).not.toEqual(before);
  const moved = await layer(page), frame = await page.getByTestId("mask-image-frame").boundingBox();
  expect(source(moved).x).toBeCloseTo(source(before).x - 30 / frame!.width, 3);
  await panel(page).getByLabel("撤销草稿操作", { exact: true }).click();
  await expect.poll(() => layer(page)).toEqual(before);
  await panel(page).getByLabel("重做草稿操作", { exact: true }).click();
  await expect.poll(() => layer(page)).toEqual(moved);
  await page.getByTestId("repair-source").focus(); await page.keyboard.press("ArrowRight");
  await expect.poll(async () => source(await layer(page)).x).toBeCloseTo(source(moved).x + 1 / 342, 7);
  await page.keyboard.press("Shift+ArrowDown");
  await expect.poll(async () => source(await layer(page)).y).toBeCloseTo(source(moved).y + 10 / 512, 7);
  const clean = source(await layer(page));
  await page.getByTestId("mask-image-frame").getByLabel("移动蒙版", { exact: true }).focus();
  const maskBefore = (await layer(page)).mask;
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => (await layer(page)).mask.x1).toBeCloseTo(maskBefore.x1 + .01, 7);
  expect(source(await layer(page)).x).toBeCloseTo(clean.x, 10);
  expect(source(await layer(page)).y).toBeCloseTo(clean.y, 10);
  await panel(page).getByTestId("repair-sample").click();
  const edge = await point(page, .001, .999); await page.mouse.click(edge.x, edge.y);
  await expect.poll(async () => source(await layer(page)).x).toBeCloseTo(.03, 2);
  const bounded = await layer(page);
  expect(source(bounded).x).toBeCloseTo((bounded.mask.x2 - bounded.mask.x1) / 2, 6);
  expect(source(bounded).y).toBeCloseTo(1 - (bounded.mask.y2 - bounded.mask.y1) / 2, 6);
});

test("R34 Escape, capture loss, pointercancel, blur and undo cancel in-flight source changes", async ({ page }) => {
  await sampled(page);
  for (const action of ["escape", "pointercancel", "lostpointercapture", "blur"]) {
    const before = await draft(page); await sourceDrag(page, false);
    if (action === "escape") await page.keyboard.press("Escape");
    else if (action === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    else await page.locator(".canvas-stage").dispatchEvent(action, { pointerId: 1 });
    await page.mouse.up(); expect(await draft(page)).toEqual(before);
  }
  await sourceDrag(page, false);
  await panel(page).getByLabel("撤销草稿操作", { exact: true }).dispatchEvent("click");
  await expect.poll(async () => (await layer(page)).params.sourceOffsetX).toBe(0);
  const undone = await draft(page); await page.mouse.up(); expect(await draft(page)).toEqual(undone);
  expect((await layer(page)).params.sourceOffsetX).toBe(0);
});

test("R34 collapse keeps editing, leaving tool or mode cancels source without changing either photo", async ({ page }) => {
  await sampled(page);
  await page.getByRole("button", { name: "收起工具参数", exact: true }).click();
  await expect(panel(page)).toBeHidden();
  await expect(page.getByLabel("点状修补画布工具", { exact: true })).toBeVisible();
  const before = await draft(page); await sourceDrag(page, false);
  await page.getByRole("button", { name: "调色", exact: true }).dispatchEvent("click");
  await page.mouse.up(); expect(await draft(page)).toEqual(before);
  await page.getByRole("button", { name: "消除", exact: true }).click();
  await panel(page).getByTestId("repair-sample").click(); await sourceDrag(page, false);
  await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "专业工作室", exact: true }).dispatchEvent("click");
  await page.mouse.up(); expect(await draft(page)).toEqual(before);
  await expect(panel(page)).toHaveCount(0);
  await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "轻松创作", exact: true }).click();
  await page.getByRole("button", { name: "消除", exact: true }).click();
  await panel(page).getByTestId("repair-sample").click(); await sourceDrag(page, false);
  await page.evaluate(() => { window.location.hash = "/creative/project?photoId=p2"; });
  await expect(page.getByTestId("repair-source")).toHaveCount(0);
  await page.mouse.up(); expect(await draft(page)).toEqual(before);
  expect((await draft(page, "p2"))?.localAdjustments ?? []).toEqual([]);
});
