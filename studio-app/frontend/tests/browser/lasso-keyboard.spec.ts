import { test, expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import type { Recipe } from "../../src/api/types";

// Packaged UI with explicit HTTP/image fixtures; no image quality claim.
async function draft(page: Page): Promise<Recipe> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1") || "null")?.recipe);
}
async function pending(page: Page) {
  const backend = await mockBackend(page);
  await page.route("**/api/v1/projects/project/{albums,background-sources}", route => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ data: { items: [] } }),
  }));
  await page.goto("/#/studio/project?photoId=p1");
  await expect.poll(() => page.locator(".result-pane img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.getByLabel("曝光数值").fill("0.4"); await page.getByLabel("曝光数值").press("Tab");
  await expect.poll(async () => (await draft(page))?.colorNodes[0]?.params.exposureEv).toBe(.4);
  const before = await draft(page);
  await page.getByRole("button", { name: "蒙版与图层", exact: true }).click();
  await page.getByTestId("add-lasso").click();
  await page.getByLabel("套索吸附强度数值", { exact: true }).fill("0");
  const frame = page.getByTestId("mask-image-frame"); await expect(frame).toBeVisible();
  await expect.poll(() => page.locator(".original-pane img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const rect = (await frame.boundingBox())!;
  for (const [x, y] of [[.3, .3], [.65, .3], [.5, .65]])
    await page.mouse.click(rect.x + rect.width * x!, rect.y + rect.height * y!);
  await expect(page.locator(".lasso-actions")).toBeVisible();
  expect(await draft(page)).toEqual(before);
  return { backend, before };
}
const contour = (page: Page) => page.locator(".polygon-line");
const canvas = (page: Page) => page.locator(".canvas-stage");
async function unchanged(page: Page, before: Recipe, points: string | null) {
  expect(await draft(page)).toEqual(before);
  await expect(page.locator(".lasso-actions")).toBeVisible();
  await expect(contour(page)).toHaveAttribute("points", points!);
}

test("Escape closes the dialog and preserves the unfinished lasso", async ({ page }) => {
  const { before } = await pending(page), points = await contour(page).getAttribute("points");
  await page.getByRole("button", { name: "键盘操作", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible(); await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0); await unchanged(page, before, points);
  await canvas(page).focus(); await page.keyboard.press("Enter");
  await expect.poll(async () => (await draft(page)).localAdjustments.length).toBe(1);
});
test("Enter activates the dialog close button without committing a mask behind it", async ({ page }) => {
  const { before } = await pending(page), points = await contour(page).getAttribute("points");
  await page.getByRole("button", { name: "键盘操作", exact: true }).click();
  await page.getByRole("button", { name: "关闭对话框", exact: true }).focus(); await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0); await unchanged(page, before, points);
});
test("Enter on the lasso cancel button cancels without adding history or dropping redo", async ({ page }) => {
  await pending(page);
  await page.locator(".lasso-actions").getByRole("button", { name: "取消", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".lasso-actions")).toHaveCount(0);
  expect((await draft(page)).localAdjustments).toHaveLength(0);
  await page.getByLabel("撤销草稿操作", { exact: true }).click();
  // Returning to the saved baseline legitimately removes the local draft record.
  await page.getByRole("button", { name: "调色", exact: true }).click();
  await expect(page.getByLabel("曝光数值")).toHaveValue("0");
  await page.getByLabel("重做草稿操作", { exact: true }).click();
  await expect.poll(async () => (await draft(page)).colorNodes[0]?.params.exposureEv).toBe(.4);
});
test("Enter on another canvas control keeps its native button action", async ({ page }) => {
  const { before } = await pending(page), points = await contour(page).getAttribute("points");
  await page.getByRole("button", { name: "预览100%", exact: true }).focus(); await page.keyboard.press("Enter");
  await expect(page.getByLabel("预览缩放百分比")).toHaveValue("100"); await unchanged(page, before, points);
});
test("modified, composing, repeated and already handled Enter do not close the contour", async ({ page }) => {
  const { before } = await pending(page), points = await contour(page).getAttribute("points");
  for (const flags of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }, { repeat: true }, { prevented: true }]) {
    await canvas(page).evaluate((element, flags) => {
      element.focus(); const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true, ...flags });
      if ("prevented" in flags) event.preventDefault(); element.dispatchEvent(event);
    }, flags);
    await unchanged(page, before, points);
  }
  await canvas(page).focus(); await page.keyboard.press("Enter");
  await expect.poll(async () => (await draft(page)).localAdjustments.length).toBe(1);
});
test("canvas Enter closes once, undo/redo and cross-mode draft stay intact; canvas Escape cancels redraw", async ({ page }) => {
  const { backend, before } = await pending(page);
  await canvas(page).focus(); await page.keyboard.press("Enter");
  await expect.poll(async () => (await draft(page)).localAdjustments.length).toBe(1);
  const completed = await draft(page);
  await page.getByLabel("撤销草稿操作", { exact: true }).click(); await expect.poll(() => draft(page)).toEqual(before);
  await page.getByLabel("重做草稿操作", { exact: true }).click(); await expect.poll(() => draft(page)).toEqual(completed);
  await page.getByTestId("relasso").click(); await canvas(page).focus(); await page.keyboard.press("Escape");
  expect(await draft(page)).toEqual(completed);
  await expect(page.getByTestId("relasso")).toBeVisible();
  await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "轻松创作", exact: true }).click();
  await expect(page.locator(".inspector-panel")).toHaveCount(0); await expect(page.locator(".creative-category-row")).toBeVisible();
  expect(await draft(page)).toEqual(completed);
  await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "专业工作室", exact: true }).click();
  await expect(page.locator(".inspector-panel")).toBeVisible(); await expect(page.locator(".creative-category-row")).toHaveCount(0);
  expect(await draft(page)).toEqual(completed);
  expect(backend.writes.filter(write => write.path.endsWith("/revisions"))).toHaveLength(0);
});

// Mouse activation must stay with the button instead of canvas pointer capture.
test("mouse confirmation closes once and can be undone without panning", async ({ page }) => {
  const { before } = await pending(page);
  await page.locator(".lasso-actions").getByRole("button", { name: "闭合选区", exact: true }).click();
  await expect(page.locator(".lasso-actions")).toHaveCount(0);
  await expect.poll(async () => (await draft(page)).localAdjustments.length).toBe(1);
  const completed = await draft(page);
  await page.getByLabel("撤销草稿操作", { exact: true }).click();
  await expect.poll(() => draft(page)).toEqual(before);
  await page.getByLabel("重做草稿操作", { exact: true }).click();
  await expect.poll(() => draft(page)).toEqual(completed);
});
test("mouse cancel discards only the unfinished lasso", async ({ page }) => {
  const { before, backend } = await pending(page);
  await page.locator(".lasso-actions").getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator(".lasso-actions")).toHaveCount(0);
  expect(await draft(page)).toEqual(before);
  expect(backend.writes.filter(write => write.path.endsWith("/revisions"))).toHaveLength(0);
});
