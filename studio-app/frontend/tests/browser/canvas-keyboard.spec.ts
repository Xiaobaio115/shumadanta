import { test, expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import type { Recipe } from "../../src/api/types";

const canvas = (page: Page) => page.locator(".canvas-stage");
const actions = (page: Page) => page.locator(".lasso-actions");
const contour = (page: Page) => page.locator(".polygon-line");
async function draft(page: Page): Promise<Recipe | undefined> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1") || "null")?.recipe);
}
async function open(page: Page) {
  const backend = await mockBackend(page);
  await page.route("**/api/v1/projects/project/{albums,background-sources}", route => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ data: { items: [] } }),
  }));
  await page.goto("/#/studio/project?photoId=p1");
  await expect.poll(() => page.locator(".result-pane img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.getByLabel("曝光数值").fill("0.4"); await page.getByLabel("曝光数值").press("Tab");
  await expect.poll(async () => (await draft(page))?.colorNodes[0]?.params.exposureEv).toBe(.4);
  return { backend, before: await draft(page) };
}
async function pending(page: Page) {
  const opened = await open(page);
  await page.getByRole("button", { name: "蒙版与图层", exact: true }).click();
  await page.getByTestId("add-lasso").click(); await page.getByLabel("套索吸附强度数值", { exact: true }).fill("0");
  const frame = page.getByTestId("mask-image-frame"); await expect(frame).toBeVisible();
  await expect.poll(() => page.locator(".original-pane img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const rect = (await frame.boundingBox())!;
  for (const [x, y] of [[.3, .3], [.65, .3], [.5, .65]]) await page.mouse.click(rect.x + rect.width * x!, rect.y + rect.height * y!);
  await expect(actions(page)).toBeVisible();
  expect(await draft(page)).toEqual(opened.before);
  return { ...opened, points: await contour(page).getAttribute("points") };
}
async function uncommitted(page: Page, before: Recipe | undefined, points: string | null) {
  expect(await draft(page)).toEqual(before); await expect(actions(page)).toBeVisible();
  await expect(contour(page)).toHaveAttribute("points", points!);
}

test("Space activates lasso Cancel without entering pan or changing draft/history", async ({ page }) => {
  const { before } = await pending(page);
  await actions(page).getByRole("button", { name: "取消", exact: true }).focus();
  await page.keyboard.down("Space"); await expect(canvas(page)).not.toHaveClass(/panning/); await page.keyboard.up("Space");
  await expect(actions(page)).toHaveCount(0); expect(await draft(page)).toEqual(before);
  await page.getByLabel("撤销草稿操作", { exact: true }).click();
  await page.getByRole("button", { name: "调色", exact: true }).click(); await expect(page.getByLabel("曝光数值")).toHaveValue("0");
  await page.getByLabel("重做草稿操作", { exact: true }).click(); await expect.poll(() => draft(page)).toEqual(before);
});
test("Space activates lasso confirmation once and preserves undo/redo", async ({ page }) => {
  const { before, backend } = await pending(page);
  await actions(page).locator("button.primary").focus(); await page.keyboard.press("Space");
  await expect.poll(async () => (await draft(page))?.localAdjustments.length).toBe(1);
  await expect(actions(page)).toHaveCount(0); const completed = await draft(page);
  await page.getByLabel("撤销草稿操作", { exact: true }).click(); await expect.poll(() => draft(page)).toEqual(before);
  await page.getByLabel("重做草稿操作", { exact: true }).click(); await expect.poll(() => draft(page)).toEqual(completed);
  expect(backend.writes.filter(write => write.path.endsWith("/revisions"))).toHaveLength(0);
});
test("Space activates Finish range editing without altering the completed mask", async ({ page }) => {
  await pending(page); await canvas(page).focus(); await page.keyboard.press("Enter");
  await expect.poll(async () => (await draft(page))?.localAdjustments.length).toBe(1); const completed = await draft(page);
  const finish = page.getByRole("button", { name: "完成范围编辑，查看结果", exact: true });
  await finish.focus(); await page.keyboard.press("Space"); await expect(finish).toHaveCount(0);
  expect(await draft(page)).toEqual(completed);
});
test("Tab from a held Space canvas to its button releases pan and keeps unfinished contour", async ({ page }) => {
  const { before, points } = await pending(page);
  await canvas(page).focus(); await page.keyboard.down("Space"); await expect(canvas(page)).toHaveClass(/panning/);
  await page.keyboard.press("Tab");
  expect(await canvas(page).evaluate(node => node !== document.activeElement && node.contains(document.activeElement))).toBe(true);
  await expect(canvas(page)).not.toHaveClass(/panning/); await page.keyboard.up("Space");
  await uncommitted(page, before, points);
});
test("leaving the canvas releases pan; held-key repeats after return cannot restart it", async ({ page }) => {
  const { before, points } = await pending(page);
  await canvas(page).focus(); await page.keyboard.down("Space"); await expect(canvas(page)).toHaveClass(/panning/);
  await page.getByRole("button", { name: "键盘操作", exact: true }).focus(); await expect(canvas(page)).not.toHaveClass(/panning/);
  await canvas(page).focus();
  // Simulate the repeat still arriving from the originally held key after focus returns.
  await canvas(page).evaluate(node => node.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", repeat: true, bubbles: true, cancelable: true })));
  await expect(canvas(page)).not.toHaveClass(/panning/); await page.keyboard.up("Space");
  await page.getByRole("button", { name: "键盘操作", exact: true }).click(); await page.getByRole("button", { name: "关闭对话框", exact: true }).focus();
  await page.keyboard.press("Space"); await expect(page.getByRole("dialog")).toHaveCount(0);
  await uncommitted(page, before, points);
});
for (const mode of ["专业工作室", "轻松创作"]) test(`${mode}: Space drag pans; release and blur recover; view navigation never edits shared draft`, async ({ page }) => {
  const { before, backend } = await open(page);
  await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: mode, exact: true }).click();
  await expect(page.locator(".inspector-panel")).toHaveCount(mode === "专业工作室" ? 1 : 0);
  await expect(page.locator(".creative-category-row")).toHaveCount(mode === "轻松创作" ? 1 : 0);
  const image = page.locator(".result-pane .image-transform"); const initial = (await image.boundingBox())!;
  await canvas(page).focus(); await page.keyboard.down("Space"); await expect(canvas(page)).toHaveClass(/panning/);
  const rect = (await canvas(page).boundingBox())!;
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2); await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2 + 31, rect.y + rect.height / 2 + 19, { steps: 4 }); await page.mouse.up();
  await expect.poll(async () => Math.round((await image.boundingBox())!.x - initial.x)).toBe(31);
  await expect.poll(async () => Math.round((await image.boundingBox())!.y - initial.y)).toBe(19);
  await page.keyboard.up("Space"); await expect(canvas(page)).not.toHaveClass(/panning/);
  await page.keyboard.down("Space"); await expect(canvas(page)).toHaveClass(/panning/);
  await page.evaluate(() => window.dispatchEvent(new Event("blur"))); await expect(canvas(page)).not.toHaveClass(/panning/); await page.keyboard.up("Space");
  expect(await draft(page)).toEqual(before); expect(backend.writes.filter(write => write.path.endsWith("/revisions"))).toHaveLength(0);
});