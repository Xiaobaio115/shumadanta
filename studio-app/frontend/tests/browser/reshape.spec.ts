import { test, expect, type Page } from "@playwright/test";
import { openPortrait } from "./r73-portrait.fixture";
import type { Recipe } from "../../src/api/types";
// Real Edge UI/pointer tests with isolated HTTP fixtures, not worker pixel evidence.
async function draft(page: Page): Promise<Recipe | undefined> { return page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1") || "null")?.recipe); }
async function points(page: Page) { return (await draft(page))?.geometry.manualControlPoints ?? []; }
async function manual(page: Page) { const summary = page.getByText("手动液化与局部柔肤", { exact: true }); if (await summary.isVisible() && !(await summary.evaluate(el => (el.parentElement as HTMLDetailsElement).open))) await summary.click(); }
async function start(page: Page) { await manual(page); await page.getByRole("button", { name: "开始手动液化", exact: true }).click(); await expect(page.getByTestId("reshape-overlay")).toBeVisible(); }
async function gesture(page: Page, from = [.43, .3], to = [.47, .3], release = true) {
  const r = await page.getByTestId("mask-image-frame").boundingBox(); expect(r).toBeTruthy();
  await page.mouse.move(r!.x + r!.width * from[0]!, r!.y + r!.height * from[1]!); await page.mouse.down();
  await page.mouse.move(r!.x + r!.width * to[0]!, r!.y + r!.height * to[1]!, { steps: 9 }); if (release) await page.mouse.up();
}
async function mode(page: Page, name: string) { await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name, exact: true }).click(); }
async function set(page: Page, label: string, value: number) { const input = page.getByLabel(label, { exact: true }); await input.fill(String(value)); await input.press("Tab"); }
const previews = (backend: Awaited<ReturnType<typeof openPortrait>>) => backend.writes.filter(w => w.path.endsWith("draft-previews"));

test("R5 starts unchanged, visible zero-strength endpoints, one pointer commit/preview, real endpoint edit and atomic radius undo", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
  const backend = await openPortrait(page); await start(page);
  await expect(page.getByLabel("液化范围数值", { exact: true })).toHaveValue("20"); await expect(page.getByLabel("液化强度数值", { exact: true })).toHaveValue("0"); expect(await draft(page)).toBeUndefined(); expect(previews(backend)).toHaveLength(0);
  await gesture(page, [.43,.3], [.47,.3], false); await expect(page.getByTestId("reshape-end")).toBeVisible();
  expect(await points(page)).toHaveLength(0); await page.waitForTimeout(550); expect(previews(backend)).toHaveLength(0);
  await page.mouse.up(); await expect.poll(async () => (await points(page)).length).toBe(1); await expect.poll(() => previews(backend).length).toBe(1);
  const zero = (await points(page))[0]!; expect(zero.strength).toBe(0); expect(zero.dx).toBeCloseTo(.04 * 341 / 342, 3); expect(zero.dy).toBeCloseTo(0, 3);
  const startX = Number(await page.getByTestId("reshape-start").getAttribute("cx")), endX = Number(await page.getByTestId("reshape-end").getAttribute("cx")); expect(endX).toBeGreaterThan(startX); expect(Number(await page.getByTestId("reshape-radius").getAttribute("cx"))).toBeCloseTo(startX, 8);
  await expect(page.getByTestId("reshape-zero-hint")).toBeVisible();
  await set(page, "液化强度数值", 70); await expect.poll(async () => (await points(page))[0]?.strength).toBe(.7); const before = (await points(page))[0]!;
  await set(page, "液化范围数值", 4); await expect.poll(async () => (await points(page))[0]?.radius).toBe(.04); expect(Math.hypot((await points(page))[0]!.dx, (await points(page))[0]!.dy)).toBeCloseTo(.02, 8);
  await page.getByRole("button", { name: "撤销草稿操作", exact: true }).click(); await expect.poll(async () => (await points(page))[0]).toEqual(before);
  await page.getByRole("button", { name: "重做草稿操作", exact: true }).click(); await expect.poll(async () => (await points(page))[0]?.radius).toBe(.04); await set(page, "液化范围数值", 20);
  const old = (await points(page))[0]!, end = await page.getByTestId("reshape-end").boundingBox(); expect(end).toBeTruthy();
  await page.mouse.move(end!.x + end!.width / 2, end!.y + end!.height / 2); await page.mouse.down(); await page.mouse.move(end!.x + end!.width / 2 + 8, end!.y + end!.height / 2 + 12, { steps: 5 }); await page.mouse.up();
  await expect.poll(async () => (await points(page))[0]?.dy).not.toBe(old.dy); expect((await points(page))[0]).toMatchObject({ id: old.id, x: old.x, y: old.y }); expect(await points(page)).toHaveLength(1);
  await page.screenshot({ path: test.info().outputPath("professional-points.png") }); expect(errors).toEqual([]);
});

test("R5 pointer cancellation, Escape, mode/photo/tool changes and mask/crop exclusivity prevent partial edits", async ({ page }) => {
  await openPortrait(page); await start(page);
  await gesture(page, [.35,.3], [.4,.32], false); await page.keyboard.press("Escape"); await page.mouse.up(); expect(await points(page)).toHaveLength(0);
  await gesture(page, [.35,.3], [.4,.32], false); await page.locator(".canvas-stage").dispatchEvent("pointercancel", { pointerId: 1 }); await page.mouse.up(); expect(await points(page)).toHaveLength(0);
  await gesture(page, [.35,.3], [.4,.32]); await expect.poll(async () => (await points(page)).length).toBe(1); const snapshot = await draft(page);
  await gesture(page, [.55,.3], [.6,.32], false); await page.getByRole("button", { name: "裁剪", exact: true }).dispatchEvent("click"); await page.mouse.up(); await expect(page.getByTestId("reshape-overlay")).toHaveCount(0); expect(await draft(page)).toEqual(snapshot); await page.getByRole("button", { name: "完成裁剪", exact: true }).click(); await start(page);
  await gesture(page, [.55,.3], [.6,.32], false); await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "轻松创作", exact: true }).dispatchEvent("click"); await page.mouse.up(); expect(await draft(page)).toEqual(snapshot); await expect(page.getByTestId("reshape-overlay")).toHaveCount(0);
  await page.getByRole("button", { name: "美颜", exact: true }).click(); await start(page); await page.getByRole("button", { name: "添加柔肤椭圆", exact: true }).click(); await expect(page.getByTestId("reshape-overlay")).toHaveCount(0); await expect(page.getByLabel("画布蒙版工具", { exact: true })).toBeVisible();
  await start(page); await expect(page.getByLabel("画布蒙版工具", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "收起工具参数", exact: true }).click(); const beforeTool = await draft(page);
  await gesture(page, [.55,.3], [.6,.32], false); await page.getByRole("button", { name: "调色", exact: true }).dispatchEvent("click"); await page.mouse.up(); await expect(page.getByTestId("reshape-overlay")).toHaveCount(0); expect(await draft(page)).toEqual(beforeTool);
  await page.getByRole("button", { name: "美颜", exact: true }).click(); await start(page); await page.getByRole("button", { name: "收起工具参数", exact: true }).click();
  await gesture(page, [.55,.3], [.6,.32], false); await page.getByRole("button", { name: "打开 光影练习.png", exact: true }).first().dispatchEvent("click"); await page.mouse.up(); await expect(page.getByTestId("reshape-overlay")).toHaveCount(0); expect(await draft(page)).toEqual(beforeTool);
});

test("R5 Space pans, wheel zooms and 0 fits without recording points or changing source coordinates", async ({ page }) => {
  await openPortrait(page); await start(page); const frame = page.getByTestId("mask-image-frame"); const original = await frame.boundingBox();
  await page.locator(".canvas-stage").focus(); await page.keyboard.down("Space"); await gesture(page, [.4,.3], [.5,.35]); await page.keyboard.up("Space"); expect(await points(page)).toHaveLength(0); expect((await frame.boundingBox())!.x).toBeGreaterThan(original!.x);
  await page.mouse.wheel(0, -200); await expect.poll(async () => (await frame.boundingBox())!.width).toBeGreaterThan(original!.width);
  await page.keyboard.press("0"); await expect.poll(async () => (await frame.boundingBox())!.width).toBeCloseTo(original!.width, 3);
  await gesture(page); await expect.poll(async () => (await points(page)).length).toBe(1); const first = (await points(page))[0]!;
  await page.mouse.wheel(0, -200); await gesture(page); await expect.poll(async () => (await points(page))[0]?.x).toBeCloseTo(first.x, 3); expect((await points(page))[0]!.dx).toBeCloseTo(first.dx, 3);
});

test("R5 shared draft refresh/save/formal history/export preserves geometry and R4 retouch", async ({ page }) => {
  test.setTimeout(60000); const backend = await openPortrait(page);
  await page.getByRole("button", { name: "添加柔肤椭圆", exact: true }).click(); await set(page, "柔肤强度数值", 61);
  await start(page); await gesture(page); await expect.poll(async () => (await points(page)).length).toBe(1); await set(page, "液化强度数值", 70);
  const snapshot = await draft(page); await mode(page, "轻松创作"); await page.getByRole("button", { name: "美颜", exact: true }).click(); await manual(page); await expect(page.getByLabel("液化强度数值", { exact: true })).toHaveValue("70"); expect(await draft(page)).toEqual(snapshot);
  await start(page); await page.getByRole("button", { name: "收起工具参数", exact: true }).click(); await expect(page.getByTestId("reshape-overlay")).toBeVisible(); await page.getByRole("button", { name: "完成液化，查看结果", exact: true }).click(); await expect(page.locator(".result-pane img")).toBeVisible();
  await page.reload(); await page.getByRole("button", { name: "恢复草稿", exact: true }).click(); await expect.poll(() => draft(page)).toEqual(snapshot); await page.getByRole("button", { name: "保存版本", exact: true }).click(); await expect(page.locator(".save-status")).toHaveText("已保存"); expect(backend.photos.p1!.currentRevision!.recipe).toEqual(snapshot);
  await page.locator(".export-button").click(); await page.getByLabel("文件格式").selectOption("PNG"); await page.getByRole("button", { name: "开始导出", exact: true }).click(); await expect.poll(() => backend.writes.filter(w => w.path.endsWith("export-batches")).length).toBe(1);
  const batch = backend.writes.find(w => w.path.endsWith("export-batches"))!; expect(batch.body.items[0].revisionId).toBe(backend.photos.p1!.currentRevisionId);
  await page.getByRole("button", { name: "关闭对话框", exact: true }).click(); await mode(page, "专业工作室"); await page.getByRole("button", { name: "编辑历史", exact: true }).click();
  await page.locator(".history-tree button").filter({ hasText: "版本 0 · 原始照片" }).click(); await expect.poll(() => backend.photos.p1!.currentRevision!.recipe.geometry.manualControlPoints.length).toBe(0);
  await page.locator(".history-tree button").filter({ hasText: "版本 1 ·" }).click(); await expect.poll(() => backend.photos.p1!.currentRevision!.recipe).toEqual(snapshot);
});

test("R5 point selection, disabled state, addition, deletion, clear and draft undo remain lossless", async ({ page }) => {
  await openPortrait(page); await start(page); await gesture(page); await expect.poll(async () => (await points(page)).length).toBe(1);
  await page.getByRole("button", { name: "添加液化点", exact: true }).click(); await gesture(page, [.6,.4], [.64,.43]); await expect.poll(async () => (await points(page)).length).toBe(2);
  await page.getByRole("button", { name: "选择液化点 1", exact: true }).click(); await page.getByLabel("启用当前液化点", { exact: true }).uncheck(); await expect.poll(async () => (await points(page))[0]?.enabled).toBe(false); const snapshot = await draft(page);
  await page.getByRole("button", { name: "删除液化点", exact: true }).click(); await expect.poll(async () => (await points(page)).length).toBe(1);
  await page.getByRole("button", { name: "撤销草稿操作", exact: true }).click(); await expect.poll(() => draft(page)).toEqual(snapshot);
  await page.getByRole("button", { name: "清空液化点", exact: true }).click(); await expect.poll(async () => (await points(page)).length).toBe(0); await page.getByRole("button", { name: "撤销草稿操作", exact: true }).click(); await expect.poll(() => draft(page)).toEqual(snapshot);
});

test("R5 beauty controls and folded canvas fit 1024 and 390 widths", async ({ page }) => {
  await openPortrait(page, "creative");
  for (const [width, height] of [[1024,768], [390,844]]) {
    await page.setViewportSize({ width: width!, height: height! });
    await start(page); await set(page, "液化强度数值", 70); await expect(page.getByLabel("液化强度数值", { exact: true })).toBeInViewport(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("beauty-" + width + ".png") }); await page.getByRole("button", { name: "收起工具参数", exact: true }).click(); await gesture(page, [.4,.4], [.44,.42]); await expect.poll(async () => (await points(page)).length).toBe(1);
    await page.screenshot({ path: test.info().outputPath("beauty-folded-" + width + ".png") }); await page.getByRole("button", { name: "完成液化，查看结果", exact: true }).click(); await expect(page.getByTestId("reshape-overlay")).toHaveCount(0); await page.getByRole("button", { name: "美颜", exact: true }).click();
  }
});

test("R73 F03 manual waist starts neutral, preserves anchors on reset and restores the previewed target", async ({ page }) => {
  const backend = await openPortrait(page);
  const targets = async () => (await draft(page))?.geometry.targets;
  await page.getByLabel("身体调整部位", { exact: true }).selectOption("WAIST");
  await page.getByRole("button", { name: "添加手动身体目标" }).click();
  await expect.poll(targets).toMatchObject([{ feature: "WAIST", enabled: true, amount: 0, anchors: [[.4, .5], [.6, .5]] }]);
  const neutral = (await targets())![0]!;
  await set(page, "腰宽数值", -15);
  const adjusted = { ...neutral, amount: -.15 };
  await expect.poll(targets).toEqual([adjusted]);
  await expect.poll(() => previews(backend).at(-1)?.body.recipe.geometry.targets).toEqual([adjusted]);
  await page.getByRole("button", { name: "当前参数归零" }).click();
  await expect.poll(targets).toEqual([neutral]);
  await page.getByRole("button", { name: "撤销草稿操作", exact: true }).click();
  await expect.poll(targets).toEqual([adjusted]);
  expect(await points(page)).toHaveLength(0);
});
