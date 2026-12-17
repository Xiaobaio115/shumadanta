import { test, expect } from "@playwright/test";
import { mockBackend } from "./backend.fixture";

async function waitImage(page: import("@playwright/test").Page) {
  const image = page.locator(".result-pane img");
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
}

test("home imports explicitly, retains results, then opens a real resource", async ({
  page,
}) => {
  const backend = await mockBackend(page, true);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "开始一段新的创作" }),
  ).toBeVisible();
  await page.screenshot({ path: "verification/home-1440.png" });
  expect(backend.projects).toHaveLength(0);
  await page.getByRole("button", { name: "新建项目并导入" }).click();
  await page.getByLabel("项目名称").fill("浏览器导入验证");
  await page
    .locator("input[type=file]")
    .setInputFiles("public/samples/astronaut.png");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "导入照片", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText(/已接收|解码完成/);
  expect(backend.projects).toHaveLength(1);
  expect(
    backend.writes.find((w) => w.path.endsWith("/imports"))?.headers[
      "idempotency-key"
    ],
  ).toBeTruthy();
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await expect(page).toHaveURL(/photoId=p1/);
  await waitImage(page);
});

test("draft survives mode switches, compares actual resources, saves and exposes the fixed-revision export artifact", async ({
  page,
}) => {
  const backend = await mockBackend(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/#/studio/project?photoId=p1");
  await waitImage(page);
  await page.getByLabel("曝光数值").fill("1.35");
  await page.getByLabel("曝光数值").press("Tab");
  await expect(page.locator(".save-status")).toContainText("未保存");
  await expect(page.locator(".result-pane img")).toHaveAttribute(
    "src",
    /edit-/,
  );
  await page.getByRole("button", { name: "全选", exact: true }).click();
  await page.getByLabel("对比布局").selectOption("split");
  expect(await page.locator(".result-pane img").getAttribute("src")).not.toBe(
    await page.locator(".original-pane img").getAttribute("src"),
  );
  await page
    .getByRole("navigation", { name: "工作模式" })
    .getByRole("button", { name: "轻松创作" })
    .click();
  await page.getByRole("button", { name: "调色", exact: true }).click();
  await expect(page.getByLabel("曝光数值")).toHaveValue("1.35");
  await expect(page.locator(".filmstrip-info")).toContainText("已选 2 / 2");
  expect(
    backend.writes.filter((w) => w.path.endsWith("/revisions")),
  ).toHaveLength(0);
  await page
    .getByRole("navigation", { name: "工作模式" })
    .getByRole("button", { name: "专业工作室" })
    .click();
  await expect(page.getByLabel("曝光数值")).toHaveValue("1.35");
  await page.getByRole("button", { name: "保存版本", exact: true }).click();
  await expect(page.locator(".save-status")).toHaveText("已保存");
  const saved = backend.photos.p1!.currentRevisionId;
  await page.locator(".export-button").click();
  await page.getByLabel("文件格式").selectOption("PNG");
  await page.getByRole("button", { name: "开始导出" }).click();
  const downloadLink = page.getByRole("link", { name: "下载 PNG" }).first();
  await expect(downloadLink).toBeVisible();
  const href = await downloadLink.getAttribute("href");
  expect(href).toMatch(/^\/api\/v1\/artifacts\/export-job-\d+\/content$/);
  await expect(downloadLink).toHaveAttribute("download", "");
  const bytes = await page.evaluate(async (url) => {
    const response = await fetch(url!);
    return Array.from(new Uint8Array(await response.arrayBuffer()).slice(0, 8));
  }, href);
  expect(bytes).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  // Native download requests bypass browser route mocks in this Edge build.
  // Full native downloading must be accepted against the real backend separately.
  expect(
    backend.writes.find((w) => w.path === "/export-batches")?.body.items,
  ).toEqual([
    { photoId: "p1", revisionId: saved },
    { photoId: "p2", revisionId: "p2-r0" },
  ]);
  expect(errors).toEqual([]);
});

test("conflicting save preserves draft and requires an explicit resolution", async ({
  page,
}) => {
  const backend = await mockBackend(page);
  await page.goto("/#/studio/project?photoId=p1");
  await waitImage(page);
  await page.getByLabel("曝光数值").fill("0.75");
  await page.getByLabel("曝光数值").press("Tab");
  backend.conflictOnNextSave();
  await page.getByRole("button", { name: "保存版本", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "处理版本冲突" }),
  ).toBeVisible();
  await expect(page.getByLabel("曝光数值")).toHaveValue("0.75");
  await expect(page.getByLabel("曝光数值")).toBeDisabled();
  expect(
    await page.evaluate(() => localStorage.getItem("tart:draft:p1")),
  ).toContain("0.75");
  await page.getByRole("button", { name: "处理版本冲突" }).click();
  await page.getByRole("button", { name: "保留草稿并更新基线" }).click();
  await expect(page.getByLabel("曝光数值")).toBeEnabled();
  await expect(page.getByLabel("曝光数值")).toHaveValue("0.75");
});

for (const mode of ["studio", "creative"]) {
  test(`${mode} contains portrait without cropping or page overflow across window sizes`, async ({
    page,
  }) => {
    await mockBackend(page);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`/#/${mode}/project?photoId=p1`);
    await waitImage(page);
    for (const [width, height] of [
      [1920, 1080],
      [1440, 900],
      [1366, 768],
      [1280, 720],
      [1024, 768],
      [375, 812],
    ]) {
      await page.setViewportSize({ width: width!, height: height! });
      await page.getByRole("button", { name: "适应", exact: true }).click();
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        )
        .toBe(true);
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollHeight <= window.innerHeight,
          ),
        )
        .toBe(true);
      const frame = await page.locator(".canvas-stage").boundingBox(),
        image = await page.locator(".result-pane img").boundingBox();
      expect(frame).toBeTruthy();
      expect(image).toBeTruthy();
      expect(image!.width / image!.height).toBeCloseTo(342 / 512, 2);
      expect(image!.width).toBeLessThanOrEqual(frame!.width + 1);
      expect(image!.height).toBeLessThanOrEqual(frame!.height + 1);
      expect(image!.x).toBeGreaterThanOrEqual(frame!.x - 1);
      expect(image!.y).toBeGreaterThanOrEqual(frame!.y - 1);
      expect(frame!.height).toBeGreaterThan(250);
      await page.screenshot({ path: `verification/${mode}-${width}.png` });
      if (width === 375) {
        await page
          .getByRole("button", { name: "显示图库", exact: true })
          .click();
        await expect(page.locator(".library-panel")).toBeVisible();
        await page
          .getByRole("button", { name: "收起图库", exact: true })
          .click();
        if (mode === "studio") {
          await page
            .getByRole("button", { name: "显示编辑面板", exact: true })
            .click();
          await expect(page.getByLabel("曝光数值")).toBeVisible();
          await page
            .getByRole("button", { name: "收起编辑面板", exact: true })
            .click();
        }
      }
    }
    await page.getByRole("button", { name: "全屏专注预览" }).click();
    await expect(
      page.getByRole("button", { name: "退出专注预览" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "全屏专注预览" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("canvas crop, rotation and flip submit normalized framing and force aligned comparison", async ({
  page,
}) => {
  const backend = await mockBackend(page);
  await page.goto("/#/studio/project?photoId=p1");
  await waitImage(page);
  await page.getByRole("button", { name: "裁剪", exact: true }).click();
  const image = await page.locator(".original-pane img").boundingBox();
  await page.mouse.move(
    image!.x + image!.width * 0.1,
    image!.y + image!.height * 0.15,
  );
  await page.mouse.down();
  await page.mouse.move(
    image!.x + image!.width * 0.8,
    image!.y + image!.height * 0.9,
    { steps: 5 },
  );
  await page.mouse.up();
  await page.getByRole("button", { name: "完成裁剪", exact: true }).click();
  await page
    .getByRole("button", { name: "顺时针旋转90度", exact: true })
    .click();
  await page.getByRole("button", { name: "水平翻转", exact: true }).click();
  await expect
    .poll(
      () =>
        backend.writes.filter((w) => w.path.endsWith("/draft-previews")).at(-1)
          ?.body.recipe.framing.flipX,
    )
    .toBe(true);
  const framing = backend.writes
    .filter((w) => w.path.endsWith("/draft-previews"))
    .at(-1)!.body.recipe.framing;
  expect(framing.rotateQuarterTurns).toBe(1);
  expect(framing.crop.x).toBeCloseTo(0.1, 1);
  expect(framing.crop.y).toBeCloseTo(0.15, 1);
  expect(framing.crop.width).toBeCloseTo(0.7, 1);
  expect(framing.crop.height).toBeCloseTo(0.75, 1);
  await page.getByLabel("对比布局").selectOption("split");
  await expect(page.locator(".canvas-stage")).toHaveClass(/side-by-side/);
  await expect(page.locator(".canvas-badges")).toContainText("构图已变化");
  await page.getByRole("button", { name: "放大", exact: true }).click();
  await page.getByRole("button", { name: "适应", exact: true }).click();
});

test("history preserves branches and asks which branch to redo", async ({
  page,
}) => {
  const backend = await mockBackend(page);
  await page.goto("/#/studio/project?photoId=p1");
  await waitImage(page);
  await page.getByLabel("曝光数值").fill("0.5");
  await page.getByLabel("曝光数值").press("Tab");
  await page.getByRole("button", { name: "保存版本", exact: true }).click();
  await expect(page.locator(".save-status")).toHaveText("已保存");
  const first = backend.photos.p1!.currentRevisionId;
  await page.getByRole("button", { name: "编辑历史", exact: true }).click();
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect.poll(() => backend.photos.p1!.currentRevisionId).toBe("p1-r0");
  await page.getByRole("button", { name: "基础调色", exact: true }).click();
  await page.getByLabel("曝光数值").fill("1.5");
  await page.getByLabel("曝光数值").press("Tab");
  await page.getByRole("button", { name: "保存版本", exact: true }).click();
  await expect(page.locator(".save-status")).toHaveText("已保存");
  expect(backend.histories.p1).toHaveLength(3);
  expect(backend.histories.p1!.slice(1).map((r) => r.parentId)).toEqual([
    "p1-r0",
    "p1-r0",
  ]);
  await page.getByRole("button", { name: "编辑历史", exact: true }).click();
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect.poll(() => backend.photos.p1!.currentRevisionId).toBe("p1-r0");
  await page.getByRole("button", { name: "重做", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("选择历史分支");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "版本 1 · 调色、蒙版与构图", exact: true })
    .click();
  await expect.poll(() => backend.photos.p1!.currentRevisionId).toBe(first);
});

test.describe("high density preview", () => {
  test.use({ deviceScaleFactor: 2 });
  test("100 percent maps preview pixels to display pixels at DPR 2", async ({
    page,
  }) => {
    await mockBackend(page);
    await page.goto("/#/studio/project?photoId=p1");
    await waitImage(page);
    await page.getByRole("button", { name: "预览100%", exact: true }).click();
    await expect(page.getByLabel("预览缩放百分比")).toHaveValue("100");
    const ratio = await page
      .locator(".result-pane img")
      .evaluate(
        (image: HTMLImageElement) =>
          (image.getBoundingClientRect().width * window.devicePixelRatio) /
          image.naturalWidth,
      );
    expect(ratio).toBeCloseTo(1, 2);
    await page.getByLabel("预览缩放百分比").fill("200");
    await page.getByLabel("预览缩放百分比").press("Tab");
    await expect(page.getByLabel("预览缩放百分比")).toHaveValue("200");
    const doubled = await page
      .locator(".result-pane img")
      .evaluate(
        (image: HTMLImageElement) =>
          (image.getBoundingClientRect().width * window.devicePixelRatio) /
          image.naturalWidth,
      );
    expect(doubled).toBeCloseTo(2, 2);
  });
});
