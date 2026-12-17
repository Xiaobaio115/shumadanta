import { test, expect, type Page } from "@playwright/test";
import { trackedExports } from "./exports.fixture";
async function openTasks(page: Page, mode = "studio") {
  await page.goto("/#/" + mode + "/project?photoId=p1");
  await page
    .locator(".status-bar")
    .getByRole("button", { name: /^任务/ })
    .click();
  const panel = page.locator('[data-batch-id="r1-batch"]');
  await expect(panel).toBeVisible();
  return panel;
}

// Native Edge downloads bypass route mocks. Capture only initiation here;
// actual response streaming, ZIP bytes and hashes belong to real-service tests.
async function captureNativeDownloads(page: Page) {
  await page.evaluate(() => {
    const records: { href: string; filename: string }[] = [];
    (window as unknown as { nativeDownloads: typeof records }).nativeDownloads =
      records;
    document.addEventListener(
      "click",
      (event) => {
        const anchor = (event.target as Element).closest?.("a[download]");
        if (
          !(anchor instanceof HTMLAnchorElement) ||
          !anchor.pathname.endsWith("/download")
        )
          return;
        event.preventDefault();
        records.push({
          href: anchor.getAttribute("href")!,
          filename: anchor.download,
        });
      },
      true,
    );
  });
}
async function nativeDownloads(page: Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          nativeDownloads: { href: string; filename: string }[];
        }
      ).nativeDownloads,
  );
}

test("restores a tracked batch without job IDs, shows exact counts, names/reasons, and retains single downloads", async ({
  page,
}) => {
  await trackedExports(page);
  const panel = await openTasks(page);
  await expect(panel).toContainText("人像练习.png");
  await expect(panel).toContainText("光影练习.png");
  await expect(panel).toContainText("窗边人像.png");
  await expect(panel).toContainText("城市夜景.png");
  await expect(panel.getByLabel("批次结果计数")).toHaveText(
    /成功1失败1取消1处理中1/,
  );
  await expect(
    panel.getByRole("progressbar", { name: "导出批次进度" }),
  ).toHaveAttribute("value", "88");
  await expect(panel).toContainText("处理超时，请重试。");
  await expect(
    panel.getByRole("button", { name: "一键下载 ZIP" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("link", { name: "下载 PNG", exact: true }),
  ).toHaveCount(1);
  await expect(
    panel.getByRole("link", { name: "下载 PNG", exact: true }),
  ).toHaveAttribute("download", "");
  await page.reload();
  await page
    .locator(".status-bar")
    .getByRole("button", { name: /^任务/ })
    .click();
  await expect(panel).toContainText("处理超时，请重试。");
  await expect(panel.getByLabel("批次结果计数")).toHaveText(
    /成功1失败1取消1处理中1/,
  );
});

test("partial completion can download a ZIP; retry relinks the item and disables ZIP until it ends", async ({
  page,
}) => {
  const backend = await trackedExports(page, [
    "SUCCEEDED",
    "FAILED",
    "CANCELLED",
  ]);
  const panel = await openTasks(page);
  await expect(
    panel.getByRole("button", { name: "一键下载 ZIP" }),
  ).toBeEnabled();
  await expect(panel).toContainText("仅打包 1 张成功照片");
  await captureNativeDownloads(page);
  const readsBefore = backend.control.batchRequests;
  await panel.getByRole("button", { name: "一键下载 ZIP" }).click();
  await expect(panel.getByRole("status")).toContainText("请在下载列表确认结果");
  expect(await nativeDownloads(page)).toEqual([
    {
      href: "/api/v1/export-batches/r1-batch/download",
      filename: "digitaltart-export-r1-batch.zip",
    },
  ]);
  expect(backend.control.batchRequests).toBeGreaterThan(readsBefore);
  expect(backend.control.zipRequests).toBe(0);
  await panel
    .getByRole("listitem", { name: "照片 光影练习.png" })
    .getByRole("button", { name: "重试", exact: true })
    .click();
  await expect(
    panel.getByRole("button", { name: "一键下载 ZIP" }),
  ).toBeDisabled();
  await expect(
    panel.getByRole("listitem", { name: "照片 光影练习.png" }),
  ).toContainText("排队中");
  expect(backend.control.retryRequests).toBe(1);
  backend.complete(1);
  await expect(
    panel.getByRole("button", { name: "一键下载 ZIP" }),
  ).toBeEnabled();
  await expect(panel.getByLabel("批次结果计数")).toHaveText(
    /成功2失败0取消1处理中0/,
  );
  await expect(
    page.getByRole("link", { name: "下载 PNG", exact: true }),
  ).toHaveCount(2);
  await page.reload();
  await page
    .locator(".status-bar")
    .getByRole("button", { name: /^任务/ })
    .click();
  await expect(panel.getByLabel("批次结果计数")).toHaveText(
    /成功2失败0取消1处理中0/,
  );
  await expect(
    page.getByRole("link", { name: "下载 PNG", exact: true }),
  ).toHaveCount(2);
});

test("cancelling the remaining job enables partial ZIP, while an all-failed batch cannot download", async ({
  page,
}) => {
  const backend = await trackedExports(page, ["SUCCEEDED", "RUNNING"]);
  const panel = await openTasks(page);
  await panel.getByRole("button", { name: "取消任务", exact: true }).click();
  await expect(panel.getByLabel("批次结果计数")).toHaveText(
    /成功1失败0取消1处理中0/,
  );
  await expect(
    panel.getByRole("button", { name: "一键下载 ZIP" }),
  ).toBeEnabled();
  expect(backend.control.cancelRequests).toBe(1);
  backend.jobs[backend.batch.items[0]!.jobId]!.state = "FAILED";
  backend.jobs[backend.batch.items[0]!.jobId]!.artifacts = [];
  await page.getByRole("button", { name: "刷新状态", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "一键下载 ZIP" }),
  ).toBeDisabled();
  await expect(panel).toContainText("暂无成功导出文件");
});

for (const [state, message] of [
  ["RUNNING", "还有照片在处理中"],
  ["FAILED", "没有可下载的成功照片"],
] as const) {
  test(
    "fresh preflight blocks a batch changed to " +
      state +
      " before initiating native download",
    async ({ page }) => {
      const backend = await trackedExports(page, ["SUCCEEDED"]);
      const panel = await openTasks(page);
      await captureNativeDownloads(page);
      backend.jobs[backend.batch.items[0]!.jobId]!.state = state;
      backend.jobs[backend.batch.items[0]!.jobId]!.artifacts = [];
      await panel.getByRole("button", { name: "一键下载 ZIP" }).click();
      await expect(panel.getByRole("alert")).toContainText(message);
      expect(await nativeDownloads(page)).toEqual([]);
      expect(backend.control.zipRequests).toBe(0);
      await expect(page).toHaveURL(/studio\/project/);
      backend.complete(0);
      await page.getByRole("button", { name: "刷新状态", exact: true }).click();
      await panel.getByRole("button", { name: "一键下载 ZIP" }).click();
      await expect
        .poll(async () => (await nativeDownloads(page)).length)
        .toBe(1);
    },
  );
}

test("closing task center during preflight never initiates a late download", async ({
  page,
}) => {
  const backend = await trackedExports(page, ["SUCCEEDED"]);
  const panel = await openTasks(page);
  await captureNativeDownloads(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  backend.control.beforeBatchRead = () => pending;
  try {
    await panel.getByRole("button", { name: "一键下载 ZIP" }).click();
    await expect(
      panel.getByRole("button", { name: "一键下载 ZIP" }),
    ).toBeDisabled();
    await page
      .getByRole("dialog", { name: "任务中心", exact: true })
      .getByRole("button", { name: "关闭对话框", exact: true })
      .click();
    const response = page.waitForResponse((response) =>
      response.url().endsWith("/export-batches/r1-batch"),
    );
    release();
    await response;
  } finally {
    release();
    backend.control.beforeBatchRead = undefined;
  }
  await page
    .locator(".status-bar")
    .getByRole("button", { name: /^任务/ })
    .click();
  await expect(panel).toBeVisible();
  expect(await nativeDownloads(page)).toEqual([]);
  await panel.getByRole("button", { name: "一键下载 ZIP" }).click();
  await expect.poll(async () => (await nativeDownloads(page)).length).toBe(1);
});

test("failed preflight retains the workspace and never requests archive bytes", async ({
  page,
}) => {
  const backend = await trackedExports(page, ["SUCCEEDED"]);
  const panel = await openTasks(page);
  await captureNativeDownloads(page);
  backend.control.batchOffline = true;
  await panel.getByRole("button", { name: "一键下载 ZIP" }).click();
  await expect(
    panel.getByRole("alert").filter({ hasText: "批次状态暂时无法更新" }),
  ).toBeVisible();
  expect(await nativeDownloads(page)).toEqual([]);
  expect(backend.control.zipRequests).toBe(0);
  await expect(page).toHaveURL(/studio\/project/);
});

test("batch refresh failure is visible and recoverable while the last results stay available", async ({
  page,
}) => {
  const backend = await trackedExports(page, ["SUCCEEDED"]);
  const panel = await openTasks(page);
  backend.control.batchOffline = true;
  await page.getByRole("button", { name: "刷新状态", exact: true }).click();
  await expect(panel).toContainText("批次状态暂时无法更新");
  await expect(
    panel.getByRole("button", { name: "一键下载 ZIP" }),
  ).toBeDisabled();
  await expect(
    panel.getByRole("link", { name: "下载 PNG", exact: true }),
  ).toHaveCount(1);
  backend.control.batchOffline = false;
  await page.getByRole("button", { name: "刷新状态", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "一键下载 ZIP" }),
  ).toBeEnabled();
});

for (const mode of ["studio", "creative"]) {
  test(
    mode + ": batch controls fit desktop and narrow windows",
    async ({ page }, testInfo) => {
      await trackedExports(page, ["SUCCEEDED", "FAILED", "CANCELLED"]);
      const panel = await openTasks(page, mode);
      for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: 900 });
        await panel
          .getByRole("button", { name: "一键下载 ZIP" })
          .scrollIntoViewIfNeeded();
        await expect(
          panel.getByRole("button", { name: "一键下载 ZIP" }),
        ).toBeInViewport();
        expect(
          await page
            .getByRole("dialog", { name: "任务中心", exact: true })
            .evaluate(
              (element) => element.scrollWidth <= element.clientWidth + 1,
            ),
        ).toBe(true);
        await page.screenshot({
          path: testInfo.outputPath(mode + "-exports-" + width + ".png"),
        });
      }
    },
  );
}
