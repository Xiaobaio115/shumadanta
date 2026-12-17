import { expect, test, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";

async function openCanvas(page: Page, mode = "studio") {
  const backend = await mockBackend(page);
  await page.route("**/api/v1/projects/project/{albums,background-sources}", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { data: { items: [] } } })
      : route.fallback(),
  );
  await page.goto(`/#/${mode}/project?photoId=p1`);
  const image = page.locator(".result-pane img");
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty("complete", true);
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  return { backend, image, stage: page.locator(".canvas-stage") };
}

async function failPreviews(page: Page, ...failures: (500 | 409)[]) {
  const { backend, image, stage } = await openCanvas(page);
  const original = await image.getAttribute("src");
  const exposure = page.getByLabel("曝光数值");
  const strip = page.getByTestId("canvas-status-strip");
  const retry = strip.getByRole("button", { name: "重试预览", exact: true });
  const result = page.locator(".result-pane");
  const regenerate = result.getByRole("button", { name: "重新生成当前结果", exact: true });
  // Only intercept the failing requests. The fixture handles the real recovery flow.
  await page.route("**/api/v1/photos/p1/draft-previews", async (route) => {
    const status = failures.shift();
    if (!status) return route.fallback();
    const conflict = status === 409;
    await route.fulfill({
      status,
      json: {
        error: {
          code: conflict ? "VERSION_CONFLICT" : "PREVIEW_FAILED",
          message: conflict ? "草稿基线已改变" : "草稿预览生成失败",
          retryable: !conflict,
        },
        requestId: "fixture",
      },
    });
  });
  await exposure.fill("0.75");
  await exposure.press("Tab");

  async function expectRecovered() {
    await expect(image).toHaveAttribute("src", /\/artifacts\/edit-job-\d+\/content/);
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(strip.getByRole("alert")).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await expect(page.getByRole("button", { name: "解决预览冲突", exact: true })).toHaveCount(0);
    await expect(exposure).toBeEnabled();
    await expect(exposure).toHaveValue("0.75");
    expect(backend.writes.filter((w) => w.path === "/photos/p1/draft-previews")).toHaveLength(1);
    expect(backend.writes.filter((w) => w.path === "/photos/p1/revisions")).toHaveLength(0);
  }
  return { image, original, stage, exposure, strip, result, retry, regenerate, expectRecovered };
}

test("预览失败保留上一张图，键盘重试后焦点回到画布", async ({ page }) => {
  const view = await failPreviews(page, 500);
  const alert = view.strip.getByRole("alert");
  await expect(alert).toContainText("上一次成功的预览");
  await expect(view.image).toBeVisible();
  await expect(view.image).toHaveAttribute("src", view.original!);
  await expect(view.retry).toBeVisible();
  await view.retry.press("Enter");
  await expect(view.stage).toBeFocused();
  await view.expectRecovered();
  await expect(view.stage).toBeFocused();
});

test("无图时普通错误仍可重新生成当前结果", async ({ page }) => {
  const view = await failPreviews(page, 500, 500);
  await view.retry.press("Space");
  // Wait for the second failure, not the temporary loading placeholder.
  await expect(view.result).toContainText("草稿预览生成失败");
  await expect(view.image).toHaveCount(0);
  await expect(view.stage).toBeFocused();
  await expect(view.regenerate).toBeVisible();
  await view.regenerate.press("Enter");
  await view.expectRecovered();
});

for (const hasImage of [true, false]) {
  test(`${hasImage ? "有图" : "无图"}冲突从画布打开解决对话框，取消后可保留草稿恢复`, async ({ page }) => {
    const view = hasImage ? await failPreviews(page, 409) : await failPreviews(page, 500, 409);
    if (!hasImage) await view.retry.press("Enter");
    const resolve = (hasImage ? view.strip : view.result).getByRole("button", {
      name: "解决预览冲突", exact: true,
    });
    await expect(resolve).toBeVisible();
    await expect(view.retry).toHaveCount(0);
    await expect(view.regenerate).toHaveCount(0);
    if (hasImage) await expect(view.image).toHaveAttribute("src", view.original!);
    else await expect(view.image).toHaveCount(0);
    const dialog = page.getByRole("dialog", { name: "正式版本已在其他窗口修改" });
    await resolve.press("Enter");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(view.exposure).toBeDisabled();
    await expect(view.exposure).toHaveValue("0.75");
    await resolve.click();
    await dialog.getByRole("button", { name: "保留草稿并更新基线" }).click();
    await view.expectRecovered();
  });
}

for (const mode of ["studio", "creative"]) {
  test(`${mode} 画布只拦截普通滚轮，Ctrl 和 Meta 滚轮不改变照片缩放`, async ({ page }) => {
    const { stage } = await openCanvas(page, mode);
    const frame = page.getByTestId("result-image-frame");
    const width = () => frame.evaluate((el) => el.getBoundingClientRect().width);
    const before = await width();
    expect(before).toBeGreaterThan(0);
    const wheel = (key: "Ctrl" | "Meta" | "none") => stage.evaluate(async (el, modifier) => {
      const box = el.getBoundingClientRect();
      const event = new WheelEvent("wheel", {
        bubbles: true, cancelable: true, deltaY: -200,
        clientX: box.left + box.width / 2, clientY: box.top + box.height / 2,
        ctrlKey: modifier === "Ctrl", metaKey: modifier === "Meta",
      });
      el.dispatchEvent(event);
      await new Promise(requestAnimationFrame);
      return event.defaultPrevented;
    }, key);
    for (const key of ["Ctrl", "Meta"] as const) {
      expect(await wheel(key), key).toBe(false);
      expect(await width(), key).toBe(before);
    }
    expect(await wheel("none")).toBe(true);
    await expect.poll(width).toBeGreaterThan(before);
  });
}
