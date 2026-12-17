import { test, expect, type Page } from "@playwright/test";
import { openPortrait } from "./r73-portrait.fixture";
import type { BrushMask, LocalRetouch, Recipe } from "../../src/api/types";

// MOCK HTTP integration only: real Vue controls and Edge pointer events.
// Static preview/export fixtures do not validate the worker or image quality.
async function draft(page: Page): Promise<Recipe | undefined> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1") || "null")?.recipe);
}
async function first(page: Page) { return (await draft(page))?.localAdjustments[0] as LocalRetouch | undefined; }
async function strokes(page: Page) { return ((await first(page))?.mask as BrushMask | undefined)?.strokes ?? []; }
async function manual(page: Page) { const summary = page.getByText("手动液化与局部柔肤", { exact: true }); if (await summary.isVisible() && !(await summary.evaluate(el => (el.parentElement as HTMLDetailsElement).open))) await summary.click(); }
async function setup(page: Page, mode: "studio" | "creative" = "studio") {
  const backend = await openPortrait(page, mode);
  await manual(page);
  return backend;
}
async function gesture(page: Page, from = [.3, .4], to = [.6, .55], release = true) {
  const r = await page.getByTestId("mask-image-frame").boundingBox(); expect(r).toBeTruthy();
  await page.mouse.move(r!.x + r!.width * from[0]!, r!.y + r!.height * from[1]!);
  await page.mouse.down(); await page.mouse.move(r!.x + r!.width * to[0]!, r!.y + r!.height * to[1]!, { steps: 5 });
  if (release) await page.mouse.up();
}
async function switchMode(page: Page, name: string) {
  await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name, exact: true }).click();
}

test("R4 shared live retouch: real pointers, folded beauty, draft recovery, formal restore and export payload", async ({ page }) => {
  test.setTimeout(60000);
  const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
  const backend = await setup(page);
  await expect(page.getByRole("region", { name: "局部柔肤", exact: true })).toContainText("手动涂抹皮肤区域，避开眼睛、眉毛和嘴唇；不自动识别皮肤");
  await page.getByRole("button", { name: "添加柔肤画笔", exact: true }).click();
  await expect(page.getByLabel("柔肤强度数值", { exact: true })).toHaveValue("35");
  await expect(page.getByLabel("柔肤半径数值", { exact: true })).toHaveValue("0.6");
  await expect(page.getByLabel("细节保护数值", { exact: true })).toHaveValue("65");
  await expect(page.getByLabel("蒙版曝光数值", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "启用局部色彩", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "选择柔肤画笔蒙版 1", exact: true })).toContainText("柔肤 35%");
  await gesture(page);
  await expect.poll(async () => (await strokes(page)).length).toBe(1);
  const firstStroke = (await strokes(page))[0]!;
  expect(firstStroke.mode).toBe("ADD"); expect(firstStroke.points[0]![0]).toBeCloseTo(.3, 2);
  const alpha = await page.getByTestId("mask-image-frame").getByTestId("brush-overlay").evaluate((el: HTMLCanvasElement) => el.getContext("2d")!.getImageData(Math.floor(el.width * .45), Math.floor(el.height * .475), 1, 1).data[3]);
  expect(alpha).toBeGreaterThan(0);
  await page.getByLabel("橡皮擦", { exact: true }).click(); await gesture(page);
  await expect.poll(async () => (await strokes(page))[1]?.mode).toBe("ERASE");
  await page.getByLabel("撤销草稿操作", { exact: true }).click(); await expect.poll(async () => (await strokes(page)).length).toBe(1);
  await page.getByLabel("重做草稿操作", { exact: true }).click(); await expect.poll(async () => (await strokes(page)).length).toBe(2);
  await page.getByLabel("撤回最后一笔", { exact: true }).click();
  await page.getByLabel("移动画笔蒙版", { exact: true }).click(); await gesture(page, [.4,.5], [.5,.6]);
  await expect.poll(async () => (await strokes(page))[0]!.points[0]![0]).toBeCloseTo(.4, 2);
  for (const [label, value] of [["柔肤强度数值", "72"], ["柔肤半径数值", "1.2"], ["细节保护数值", "48"]])
    await page.getByLabel(label!, { exact: true }).fill(value!); // input event, no blur/apply button
  const params = { amount: .72, radius: .012, detailProtection: .48 };
  await expect.poll(async () => (await first(page))?.params).toEqual(params);
  await expect.poll(() => backend.writes.filter(w => w.path.endsWith("/draft-previews")).at(-1)?.body.recipe.localAdjustments[0]?.params).toEqual(params);
  const before = await draft(page);
  await switchMode(page, "轻松创作"); await page.getByRole("button", { name: "美颜", exact: true }).click(); await manual(page);
  await expect(page.getByLabel("柔肤强度数值", { exact: true })).toHaveValue("72"); expect(await draft(page)).toEqual(before);
  await resumeBrush(page);
  await page.getByRole("button", { name: "收起工具参数", exact: true }).click();
  await expect(page.locator(".creative-tray")).toBeHidden();
  await expect(page.getByTestId("mask-image-frame").getByTestId("brush-overlay")).toBeVisible();
  await page.getByLabel("画布画笔添加", { exact: true }).click(); await gesture(page, [.51,.2], [.53,.25]);
  await expect.poll(async () => (await strokes(page)).length).toBe(2);
  await page.getByRole("button", { name: "美颜", exact: true }).click();
  await expect(page.getByLabel("细节保护数值", { exact: true })).toHaveValue("48");
  await page.getByRole("button", { name: "完成范围编辑，查看结果", exact: true }).click();
  const snapshot = await draft(page);
  await page.reload(); await page.getByRole("button", { name: "恢复草稿", exact: true }).click();
  await page.getByRole("button", { name: "美颜", exact: true }).click();
  await manual(page);
  await expect(page.getByLabel("柔肤半径数值", { exact: true })).toHaveValue("1.2"); expect(await draft(page)).toEqual(snapshot);
  await page.getByRole("button", { name: "保存版本", exact: true }).click(); await expect(page.locator(".save-status")).toHaveText("已保存");
  const savedId = backend.photos.p1!.currentRevisionId; expect(backend.photos.p1!.currentRevision!.recipe).toEqual(snapshot);
  await page.getByRole("button", { name: "历史", exact: true }).click();
  await page.getByRole("button", { name: /版本 0 · 原始照片/ }).click();
  await expect.poll(() => backend.photos.p1!.currentRevisionId).toBe("p1-r0");
  await page.getByRole("button", { name: /版本 1 ·/ }).click();
  await expect.poll(() => backend.photos.p1!.currentRevisionId).toBe(savedId);
  await page.getByRole("button", { name: "美颜", exact: true }).click();
  await expect(page.getByLabel("柔肤强度数值", { exact: true })).toHaveValue("72");
  await page.reload(); await page.getByRole("button", { name: "美颜", exact: true }).click(); await manual(page);
  await expect(page.getByLabel("细节保护数值", { exact: true })).toHaveValue("48");
  await page.locator(".export-button").click(); await page.getByLabel("文件格式").selectOption("PNG");
  await page.getByRole("button", { name: "开始导出", exact: true }).click();
  await expect(page.getByRole("link", { name: "下载 PNG", exact: true }).first()).toBeVisible();
  expect(backend.writes.find(w => w.path === "/export-batches")?.body.items).toEqual([{ photoId: "p1", revisionId: savedId }]);
  expect(backend.photos.p1!.currentRevision!.recipe).toEqual(snapshot); expect(errors).toEqual([]);
});

test("R4 retouch geometry, generic mask controls and copy/order/background deletion undo", async ({ page }) => {
  await setup(page); await page.getByRole("button", { name: "添加柔肤椭圆", exact: true }).click();
  await page.locator(".mask-handle-move").focus(); await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await first(page))?.mask).toMatchObject({ kind: "RADIAL", x1: .251 });
  const source = (await first(page))!.id;
  await page.getByLabel("柔肤强度数值", { exact: true }).fill("61");
  await page.getByLabel("柔肤半径数值", { exact: true }).fill("3.1");
  await expect(page.getByRole("status").filter({ hasText: "柔肤参数无效" }).first()).toBeVisible();
  expect((await first(page))!.params.radius).toBe(.006);
  await page.getByLabel("柔肤半径数值", { exact: true }).fill("0.9");
  await page.getByLabel("反选当前蒙版", { exact: true }).check();
  await page.getByLabel("启用当前蒙版", { exact: true }).uncheck();
  await page.getByLabel("背景模式", { exact: true }).selectOption("TRANSPARENT");
  await page.getByLabel("复制蒙版", { exact: true }).click();
  await expect.poll(async () => (await draft(page))?.localAdjustments.length).toBe(2);
  const copy = (await draft(page))!.localAdjustments[1]!.id;
  await page.getByLabel("上移蒙版", { exact: true }).click();
  await expect.poll(async () => (await first(page))?.id).toBe(copy);
  await page.getByLabel("撤销草稿操作", { exact: true }).click();
  await expect.poll(async () => (await first(page))?.id).toBe(source);
  await page.getByRole("button", { name: "添加柔肤渐变", exact: true }).click();
  await expect.poll(async () => (await draft(page))?.localAdjustments[2]?.mask.kind).toBe("LINEAR");
  await page.getByRole("button", { name: "蒙版与图层", exact: true }).click();
  await page.getByRole("button", { name: "选择柔肤椭圆蒙版 1", exact: true }).click();
  await expect(page.getByLabel("柔肤强度数值", { exact: true })).toHaveValue("61");
  await expect(page.getByLabel("蒙版曝光数值", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "启用局部色彩", exact: true })).toHaveCount(0);
  const snapshot = await draft(page);
  await page.getByLabel("删除蒙版", { exact: true }).click();
  await expect.poll(async () => (await draft(page))?.background.mode).toBe("KEEP");
  await page.getByLabel("撤销草稿操作", { exact: true }).click(); await expect.poll(() => draft(page)).toEqual(snapshot);
  await page.getByLabel("重做草稿操作", { exact: true }).click(); await expect.poll(async () => (await draft(page))?.background.mode).toBe("KEEP");
  await page.getByLabel("撤销草稿操作", { exact: true }).click();
  await page.getByRole("button", { name: "选择柔肤椭圆蒙版 1", exact: true }).click();
  await page.getByRole("button", { name: "人像精修", exact: true }).click();
  await expect(page.getByLabel("柔肤半径数值", { exact: true })).toHaveValue("0.9");
  await expect(page.getByRole("region", { name: "局部柔肤", exact: true })).toContainText("身体参数需手动对齐锚点");
});

test("R4 beauty folds, draws and finishes at narrow widths; switching tools cancels unfinished strokes", async ({ page }) => {
  await setup(page, "creative"); await page.getByRole("button", { name: "添加柔肤画笔", exact: true }).click();
  let committed = 0;
  for (const [width, height] of [[1024,768], [390,844]]) {
    await page.setViewportSize({ width: width!, height: height! });
    await page.getByLabel("柔肤强度数值", { exact: true }).fill("52");
    await page.getByLabel("柔肤半径数值", { exact: true }).fill("0.8");
    await page.getByLabel("细节保护数值", { exact: true }).fill("78");
    await expect(page.getByLabel("细节保护数值", { exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("beauty-" + width + ".png") });
    await page.getByRole("button", { name: "收起工具参数", exact: true }).click();
    await gesture(page, [.35,.4], [.55,.5]);
    await expect.poll(async () => (await strokes(page)).length).toBe(++committed);
    const finish = page.getByRole("button", { name: "完成范围编辑，查看结果", exact: true });
    await expect(finish).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath("beauty-folded-" + width + ".png") });
    await finish.click(); // Actual hit testing: no forced click or synthetic dispatch.
    await expect(page.getByLabel("画布蒙版工具", { exact: true })).toBeHidden();
    await page.getByRole("button", { name: "美颜", exact: true }).click();
    await expect(page.getByLabel("柔肤强度数值", { exact: true })).toHaveValue("52");
    await expect(page.getByLabel("柔肤半径数值", { exact: true })).toHaveValue("0.8");
    await expect(page.getByLabel("细节保护数值", { exact: true })).toHaveValue("78");
    await page.getByRole("button", { name: "定位并编辑蒙版", exact: true }).click();
  }
  await expect.poll(async () => (await strokes(page)).length).toBe(2);
  await page.getByRole("button", { name: "收起工具参数", exact: true }).click();
  await gesture(page, [.3,.3], [.4,.4], false);
  await page.getByRole("button", { name: "调色", exact: true }).dispatchEvent("click"); await page.mouse.up();
  expect((await strokes(page)).length).toBe(2); await expect(page.getByLabel("画布蒙版工具", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: "美颜", exact: true }).click();
  await expect(page.getByLabel("柔肤强度数值", { exact: true })).toHaveValue("52");
  await resumeBrush(page);
  expect(await strokes(page)).toHaveLength(2);
});

// Returning to Beauty restores the layer, but range editing needs an explicit action.
async function resumeBrush(page: Page) {
  const overlay = page.getByTestId("mask-image-frame").getByTestId("brush-overlay");
  await expect(overlay).toBeHidden();
  await page.getByRole("button", { name: "定位并编辑蒙版", exact: true }).click();
  await expect(overlay).toBeVisible();
}

for (const [detail, kind, field, initial] of [
  ["teeth", "LOCAL_COLOR", "exposureEv", .2],
  ["eyes", "LOCAL_COLOR", "contrast", .08],
  ["blush", "LOCAL_TINT", "amount", .18],
] as const) {
  test(`R73 F04 ${detail} starts empty, preserves manual coverage and undoes only the parameter`, async ({ page }) => {
    const backend = await openPortrait(page);
    await page.getByTestId("portrait-detail-add-" + detail).click();
    await expect(page.getByTestId("portrait-detail-empty")).toBeVisible();
    const layer = async () => (await draft(page))?.localAdjustments[0];
    await expect.poll(layer).toMatchObject({ kind, params: { [field]: initial }, mask: { kind: "BRUSH", strokes: [] } });
    const slider = page.getByTestId("portrait-detail-" + field);
    await slider.press("Home");
    await expect.poll(layer).toMatchObject({ params: { [field]: 0 }, mask: { strokes: [] } });
    await gesture(page, [.42, .35], [.46, .37]);
    await expect.poll(async () => (await strokes(page)).length).toBe(1);
    await expect(page.getByTestId("portrait-detail-empty")).toHaveCount(0);
    const before = await layer();
    if (!before || before.kind !== kind) throw new Error('Expected portrait detail layer ' + kind);
    await slider.press("ArrowRight");
    const changed = { ...before, params: { ...before.params, [field]: .01 } };
    await expect.poll(layer).toEqual(changed);
    await expect.poll(() => backend.writes.filter(w => w.path.endsWith("/draft-previews")).at(-1)?.body.recipe.localAdjustments).toEqual([changed]);
    await page.getByRole("button", { name: "撤销草稿操作", exact: true }).click();
    await expect.poll(layer).toEqual(before);
  });
}
