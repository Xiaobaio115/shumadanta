import { test, expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import type { Recipe } from "../../src/api/types";
import type { RepairLayer } from "../../src/domain/easy-repair";

// Keep the edited preview available, but explicitly release the original only
// after pointerdown. No timeout race and no edits to the Vue store from tests.
async function delayed(page: Page, tool: "repair" | "brush" = "repair", failOnce = false) {
  await page.context().route(url => url.pathname.startsWith("/api/"), r => r.abort());
  const backend = await mockBackend(page);
  const photo = backend.photos.p1!;
  const edited = { ...photo.currentRevision!, id: "saved-edit", parentId: photo.currentRevisionId, seq: 1 };
  backend.histories.p1!.push(edited);
  Object.assign(photo, { currentRevision: edited, currentRevisionId: edited.id, previewArtifactId: "edit-p1" });
  await page.route("**/api/v1/projects/project/{albums,background-sources}", r => r.fulfill({ json: { data: { items: [] } } }));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/artifacts/proxy-p1/content", async r => { await gate; if (failOnce) { failOnce = false; return r.abort(); } await r.fallback(); });
  await page.goto(`/#/${tool === "repair" ? "creative" : "studio"}/project?photoId=p1`);
  await expect.poll(() => page.locator(".result-pane img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: tool === "repair" ? "消除" : "蒙版与图层", exact: true }).click();
  if (tool === "repair") await page.getByTestId("repair-new").click();
  else await page.getByLabel("添加画笔蒙版", { exact: true }).click();
  await expect(page.locator(".original-pane img")).toBeAttached();
  await expect.poll(async () => (await recipe(page))?.localAdjustments.length).toBe(1);
  return release;
}
const recipe = (page: Page): Promise<Recipe> => page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1") || "null")?.recipe);
const frame = (page: Page) => page.getByTestId("mask-image-frame");
async function ready(page: Page) {
  await expect.poll(() => page.locator(".original-pane img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(342);
  await expect(frame(page)).toBeVisible();
  const box = (await frame(page).boundingBox())!;
  expect(box.width / box.height).toBeCloseTo(342 / 512, 3);
  return box;
}
for (const tool of ["repair", "brush"] as const) {
  test(`R73 ${tool} rejects a drag spanning the original image load`, async ({ page }) => {
    const release = await delayed(page, tool);
    const initial = await recipe(page);
    const stage = (await page.locator(".canvas-stage").boundingBox())!;
    const x = stage.x + stage.width / 2, y = stage.y + stage.height / 2;
    await page.mouse.move(x - 72, y - 40);
    await page.mouse.down();
    release();
    const box = await ready(page);
    await page.mouse.move(x + 32, y + 35, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator(".original-pane [role=status]")).toHaveCount(0);
    expect(await recipe(page)).toEqual(initial);
    expect(await frame(page).boundingBox()).toEqual(box);
    if (tool === "repair") await expect(page.getByTestId("repair-sample")).toHaveAttribute("aria-pressed", "false");
  });
}

test("R73 pending preview announces loading and hides editable handles", async ({ page }) => {
  const release = await delayed(page);
  try {
    await expect(page.locator(".original-pane [role=status]")).toContainText("正在加载原始预览");
    await expect(frame(page)).toHaveCount(0);
    await expect(page.locator(".original-pane .mask-handle:visible")).toHaveCount(0);
  } finally { release(); }
  await ready(page);
});

test("R73 after loading the first gesture uses one frame and the nearby sample lands under its handle", async ({ page }) => {
  const release = await delayed(page); release();
  const r = await ready(page);
  const at = (x: number, y: number) => ({ x: r.x + r.width * x, y: r.y + r.height * y });
  const a = at(.68, .43), b = at(.71, .46), s = at(.67, .45);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up();
  const handle = (await page.getByTestId("repair-source").boundingBox())!;
  expect(Math.abs(s.x - handle.x - handle.width / 2)).toBeLessThan(handle.width / 2);
  expect(Math.abs(s.y - handle.y - handle.height / 2)).toBeLessThan(handle.height / 2);
  await page.mouse.click(s.x, s.y);
  await expect(page.getByTestId("repair-sample")).toHaveAttribute("aria-pressed", "false");
  const { mask, params } = (await recipe(page)).localAdjustments[0] as RepairLayer;
  expect(Math.abs(mask.x1 - .68) * r.width).toBeLessThan(1);
  expect(Math.abs(mask.x2 - .71) * r.width).toBeLessThan(1);
  expect(Math.abs(mask.y1 - .43) * r.height).toBeLessThan(1);
  expect(Math.abs(mask.y2 - .46) * r.height).toBeLessThan(1);
  expect(Math.abs((mask.x1 + mask.x2) / 2 + params.sourceOffsetX - .67) * r.width).toBeLessThan(1);
  expect(Math.abs((mask.y1 + mask.y2) / 2 + params.sourceOffsetY - .45) * r.height).toBeLessThan(1);
});


test("R73 cancel while waiting and reopen without late changes", async ({ page }) => {
  const release = await delayed(page);
  const before = await recipe(page);
  await page.getByRole("button", { name: "完成范围编辑，查看结果", exact: true }).click();
  await expect(page.locator(".original-pane")).toHaveCount(0);
  release();
  await page.getByTestId("repair-draw").click();
  await ready(page);
  expect(await recipe(page)).toEqual(before);
  await expect(page.getByTestId("repair-result")).toBeDisabled();
});

test("R73 failed source load shows retry and keeps the initial range", async ({ page }) => {
  const release = await delayed(page, "repair", true);
  release();
  const retry = page.getByRole("button", { name: "重新生成原始预览" });
  await expect(retry).toBeVisible();
  await expect(frame(page)).toHaveCount(0);
  const initial = await recipe(page);
  await retry.click();
  await ready(page);
  expect(await recipe(page)).toEqual(initial);
});
