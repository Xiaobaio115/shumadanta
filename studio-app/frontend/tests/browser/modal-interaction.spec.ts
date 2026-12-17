import { test, expect, type Locator, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";

async function fixture(page: Page, empty = false) {
  const backend = await mockBackend(page, empty);
  // This old fixture predates albums; this test needs an empty read-only collection.
  await page.route("**/api/v1/projects/project/albums", route => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ data: { items: [] } }),
  }));
  return backend;
}

async function dragOutside(page: Page, from: Locator) {
  const b = await from.boundingBox(); expect(b).toBeTruthy();
  await page.mouse.move(b!.x + b!.width / 2, b!.y + b!.height / 2);
  await page.mouse.down(); await page.mouse.move(8, 8, { steps: 8 }); await page.mouse.up();
}
async function studio(page: Page) {
  await fixture(page); await page.goto("/#/studio/project?photoId=p1");
  await expect(page.locator(".result-pane img")).toBeVisible();
}

test("import settings survive dragging outside and clicking the dialog border", async ({ page }) => {
  const backend = await fixture(page, true); await page.goto("/");
  const trigger = page.getByRole("button", { name: "新建项目并导入" });
  await trigger.click(); const dialog = page.getByRole("dialog");
  const name = page.getByLabel("项目名称"); await name.fill("保留导入设置");
  await dragOutside(page, name); await expect(dialog).toBeVisible(); await expect(name).toHaveValue("保留导入设置");
  const box = await dialog.boundingBox(); expect(box).toBeTruthy();
  await page.mouse.click(box!.x + .25, box!.y + box!.height / 2);
  await expect(dialog).toBeVisible(); await expect(name).toHaveValue("保留导入设置");
  expect(backend.writes).toHaveLength(0);
  await page.mouse.click(8, 8); await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused();
});

test("backdrop-to-dialog drag keeps export options and native keyboard dismissal", async ({ page }) => {
  await studio(page); const trigger = page.locator(".export-button"); await trigger.click();
  const dialog = page.getByRole("dialog"); const quality = page.getByLabel("JPEG 质量"); await quality.fill("83");
  const box = await dialog.boundingBox(); expect(box).toBeTruthy();
  await page.mouse.move(8, 8); await page.mouse.down();
  await page.mouse.move(box!.x + .25, box!.y + box!.height / 2, { steps: 8 }); await page.mouse.up();
  await expect(dialog).toBeVisible(); await expect(quality).toHaveValue("83");
  await dragOutside(page, quality); await expect(dialog).toBeVisible(); await expect(quality).toHaveValue("83");
  const first = dialog.getByRole("button", { name: "关闭对话框" });
  const last = dialog.getByRole("button", { name: "开始导出" });
  await last.focus(); await page.keyboard.press("Tab"); await expect(first).toBeFocused();
  await page.keyboard.press("Shift+Tab"); await expect(last).toBeFocused();
  await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused();
});

test("a locked import cannot be dismissed and accepts only one submission", async ({ page }) => {
  const backend = await fixture(page, true);
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  await page.route("**/api/v1/projects/project/imports", async route => {
    requests++; await gate; await route.fallback();
  });
  await page.goto("/"); await page.getByRole("button", { name: "新建项目并导入" }).click();
  await page.getByLabel("项目名称").fill("锁定提交");
  await page.locator("input[type=file]").setInputFiles("public/samples/astronaut.png");
  const dialog = page.getByRole("dialog");
  try {
    await dialog.getByRole("button", { name: "导入照片", exact: true }).click();
    await expect.poll(() => requests).toBe(1);
    await page.mouse.click(8, 8); await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible(); await expect(dialog.getByRole("button", { name: "关闭对话框" })).toBeDisabled();
    await page.mouse.move(8, 8); await page.mouse.down();
    release(); await expect(dialog.getByRole("button", { name: "完成", exact: true })).toBeEnabled();
    await page.mouse.up(); await expect(dialog).toBeVisible();
    expect(requests).toBe(1); expect(backend.writes.filter(w => w.path.endsWith("/imports"))).toHaveLength(1);
    await dialog.getByRole("button", { name: "关闭对话框" }).click(); await expect(dialog).toHaveCount(0);
  } finally { release(); }
});

test("both modes retain shared draft and distinct layout after opening export", async ({ page }) => {
  await studio(page); await page.getByLabel("曝光数值").fill("0.4"); await page.getByLabel("曝光数值").press("Tab");
  await page.locator(".export-button").click(); await dragOutside(page, page.getByLabel("JPEG 质量"));
  await expect(page.getByRole("dialog")).toBeVisible(); await page.keyboard.press("Escape");
  await expect(page.getByLabel("曝光数值")).toHaveValue("0.4");
  await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "轻松创作" }).click();
  await expect(page.locator(".inspector-panel")).toHaveCount(0); await expect(page.locator(".creative-category-row")).toBeVisible();
  await page.getByRole("button", { name: "调色", exact: true }).click(); await expect(page.getByLabel("曝光数值")).toHaveValue("0.4");
  await page.locator(".export-button").click(); await dragOutside(page, page.getByLabel("JPEG 质量"));
  await expect(page.getByRole("dialog")).toBeVisible(); await page.keyboard.press("Escape");
  await expect(page.getByLabel("曝光数值")).toHaveValue("0.4");
});

test("touch backdrop tap dismisses only after a completed gesture", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 1024, height: 768 },
    baseURL: test.info().project.use.baseURL, reducedMotion: "reduce" });
  try {
    const page = await context.newPage(); await fixture(page, true); await page.goto("/");
    const trigger = page.getByRole("button", { name: "新建项目并导入" }); await trigger.tap();
    await expect(page.getByRole("dialog")).toBeVisible(); await page.touchscreen.tap(8, 8);
    await expect(page.getByRole("dialog")).toHaveCount(0); await expect(trigger).toBeFocused();
  } finally { await context.close(); }
});
