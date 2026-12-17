import { expect, test, type Page } from "@playwright/test";
import { mockCulling } from "./culling.fixture";
import { cullingRun } from "../culling.fixture";
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "辅助选片", exact: true });
const photo = (page: Page, id: string) =>
  page.getByTestId("culling-photo-" + id);
async function open(page: Page, mode = "studio") {
  await page.goto("/#/" + mode + "/project?photoId=p1");
  await expect(page.locator(".result-pane img")).toBeVisible();
  await page.getByRole("button", { name: "全选", exact: true }).click();
  await page.getByRole("button", { name: "辅助选片", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
}
async function start(page: Page) {
  await dialog(page)
    .getByRole("button", { name: "开始分析", exact: true })
    .click();
  await expect(dialog(page).locator(".culling-run-bar")).toContainText(
    "分析完成",
    { timeout: 15000 },
  );
}

test("shared entry preserves unsaved draft through grouping, original comparison, manual decisions, restore and explicit handoff", async ({
  page,
}) => {
  const backend = await mockCulling(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page);
  await dialog(page).getByRole("button", { name: "关闭对话框" }).click();
  await page.getByLabel("曝光数值").fill("0.75");
  await page.getByLabel("曝光数值").press("Tab");
  await expect(page.locator(".save-status")).toHaveText("未保存");
  await page.getByRole("button", { name: "辅助选片", exact: true }).click();
  await start(page);
  expect(
    backend.writes.find((write) => write.path.endsWith("/culling-runs"))?.body
      .photoIds,
  ).toEqual(["p1", "p2"]);
  expect(backend.writes[0]?.headers["idempotency-key"]).toBeTruthy();
  await photo(page, "p1")
    .getByRole("button", { name: "跳过", exact: true })
    .click();
  await expect(
    photo(page, "p1").getByRole("button", { name: "跳过", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    dialog(page).getByRole("button", { name: "保留每组推荐", exact: true }),
  ).toBeDisabled();
  await photo(page, "p2")
    .getByRole("button", { name: "保留", exact: true })
    .click();
  await photo(page, "p1")
    .getByRole("button", { name: /查看原始代理/ })
    .click();
  const compare = page.getByRole("dialog", {
    name: "原始代理比对",
    exact: true,
  });
  await expect(compare.locator("img")).toHaveCount(2);
  for (const image of await compare.locator("img").all()) {
    await expect(image).toHaveAttribute("src", /proxy-/);
    await expect
      .poll(() =>
        image.evaluate((element: HTMLImageElement) => element.naturalWidth),
      )
      .toBeGreaterThan(0);
  }
  await compare.getByRole("button", { name: "放大代理" }).click();
  await expect(compare.locator(".zoom")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(compare).toHaveCount(0);
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole("button", { name: "关闭对话框" }).click();
  await expect(page.getByLabel("曝光数值")).toHaveValue("0.75");
  await expect(page.locator(".filmstrip-info")).toContainText("已选 2 / 2");
  await page.getByRole("button", { name: "辅助选片", exact: true }).click();
  await expect(page.getByLabel("选片历史")).toHaveValue("cull-1");
  await expect(
    photo(page, "p1").getByRole("button", { name: "跳过", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await dialog(page)
    .getByRole("button", { name: "将保留照片选入编辑器", exact: true })
    .click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator(".filmstrip-info")).toContainText("已选 1 / 2");
  await expect(page.getByLabel("曝光数值")).toHaveValue("0.75");
  await expect(page.locator(".save-status")).toHaveText("未保存");
  expect(
    backend.editorWrites.filter((write) => write.path.endsWith("/revisions")),
  ).toHaveLength(0);
  expect(errors).toEqual([]);
});

test("PARTIAL retry retains the same item and SKIP, shows actionable input failure, then succeeds", async ({
  page,
}) => {
  const backend = await mockCulling(page);
  backend.controls.failIds.add("p2");
  await open(page);
  await dialog(page)
    .getByRole("button", { name: "开始分析", exact: true })
    .click();
  await expect(dialog(page).locator(".culling-run-bar")).toContainText(
    "部分完成",
    { timeout: 15000 },
  );
  await expect(photo(page, "p2")).toContainText("原图副本缺失");
  await expect(photo(page, "p2")).not.toContainText("INPUT_MISSING");
  await dialog(page).getByRole("button", { name: "关闭对话框" }).click();
  await page
    .locator(".status-right")
    .getByRole("button", { name: /任务/ })
    .click();
  const tasks = page.getByRole("dialog", { name: "任务中心" });
  await expect(tasks).toContainText("原图副本缺失");
  await expect(tasks).not.toContainText("INPUT_MISSING");
  await tasks.getByRole("button", { name: "关闭对话框" }).click();
  await page.getByRole("button", { name: "辅助选片", exact: true }).click();
  await photo(page, "p2")
    .getByRole("button", { name: "跳过", exact: true })
    .click();
  const id = backend.runs["cull-1"]!.items[1]!.jobId;
  await photo(page, "p2")
    .getByRole("button", { name: "重试", exact: true })
    .click();
  await expect(dialog(page).locator(".culling-run-bar")).toContainText(
    "分析完成",
    { timeout: 15000 },
  );
  expect(backend.runs["cull-1"]!.items[1]!.jobId).not.toBe(id);
  expect(backend.runs["cull-1"]!.items[1]!.decision).toBe("SKIP");
  await expect(
    photo(page, "p2").getByRole("button", { name: "跳过", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("409 requires explicit reload and page refresh recovers server decisions", async ({
  page,
}) => {
  const backend = await mockCulling(page);
  await open(page);
  await start(page);
  backend.controls.conflict = true;
  await photo(page, "p1")
    .getByRole("button", { name: "保留", exact: true })
    .click();
  await expect(dialog(page).getByRole("alert")).toContainText("另一处更新");
  await expect(
    photo(page, "p2").getByRole("button", { name: "保留", exact: true }),
  ).toBeDisabled();
  await dialog(page)
    .getByRole("button", { name: "重新载入最新结果", exact: true })
    .click();
  await expect(
    photo(page, "p1").getByRole("button", { name: "跳过", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await dialog(page).getByRole("button", { name: "关闭对话框" }).click();
  await page.reload();
  await page.getByRole("button", { name: "辅助选片", exact: true }).click();
  await expect(page.getByLabel("选片历史")).toHaveValue("cull-1");
  await expect(
    photo(page, "p1").getByRole("button", { name: "跳过", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("over 20 is explicit and blocked until the user narrows the exact scope", async ({
  page,
}) => {
  const backend = await mockCulling(page, 21);
  await open(page);
  await expect(dialog(page)).toContainText("当前选择 21 张");
  await expect(
    dialog(page).getByRole("button", { name: "开始分析", exact: true }),
  ).toBeDisabled();
  expect(backend.writes).toHaveLength(0);
  await page.getByLabel("纳入分析 练习 21.png", { exact: true }).uncheck();
  await dialog(page)
    .getByRole("button", { name: "开始分析", exact: true })
    .click();
  await expect.poll(() => backend.writes.length).toBeGreaterThan(0);
  expect(backend.writes[0]!.body.photoIds).toHaveLength(20);
  expect(backend.writes[0]!.body.photoIds).not.toContain("p21");
});

test("running analysis localizes stages, survives a lost connection, supports cancellation and task center labels", async ({
  page,
}) => {
  const backend = await mockCulling(page);
  backend.controls.hold = true;
  await open(page);
  await dialog(page)
    .getByRole("button", { name: "开始分析", exact: true })
    .click();
  await expect(photo(page, "p1")).toContainText("解码照片");
  await dialog(page).getByRole("button", { name: "关闭对话框" }).click();
  await page
    .locator(".status-right")
    .getByRole("button", { name: /任务/ })
    .click();
  await expect(page.getByRole("dialog", { name: "任务中心" })).toContainText(
    "解码照片",
  );
  await page
    .getByRole("dialog", { name: "任务中心" })
    .getByRole("button", { name: "关闭对话框" })
    .click();
  await page.getByRole("button", { name: "辅助选片", exact: true }).click();
  backend.controls.offline = true;
  await expect(dialog(page).getByRole("alert")).toContainText("暂时断开", {
    timeout: 10000,
  });
  backend.controls.offline = false;
  await dialog(page)
    .getByRole("button", { name: "重新读取结果", exact: true })
    .click();
  await expect(dialog(page).getByRole("alert")).toHaveCount(0);
  await dialog(page)
    .getByRole("button", { name: "取消剩余分析", exact: true })
    .click();
  await expect(dialog(page).locator(".culling-run-bar")).toContainText(
    "已取消",
  );
  await dialog(page).getByRole("button", { name: "关闭对话框" }).click();
  await page
    .locator(".status-right")
    .getByRole("button", { name: /任务/ })
    .click();
  const tasks = page.getByRole("dialog", { name: "任务中心" });
  await expect(tasks).toContainText("辅助选片");
});

test("capability error stays actionable and does not create a partial run", async ({
  page,
}) => {
  const backend = await mockCulling(page);
  backend.controls.unavailable = true;
  await open(page);
  await dialog(page)
    .getByRole("button", { name: "开始分析", exact: true })
    .click();
  await expect(dialog(page).getByRole("alert")).toContainText(
    "请更新并启动本机引擎",
  );
  expect(Object.keys(backend.runs)).toHaveLength(0);
  backend.controls.unavailable = false;
  await start(page);
});

for (const mode of ["studio", "creative"])
  test(
    mode +
      " theme supports keyboard, history, narrow layouts and comparison without overflow",
    async ({ page }) => {
      const backend = await mockCulling(page);
      const run = backend.register(cullingRun());
      const second = cullingRun();
      second.id = "cull-2";
      second.createdAt = "2026-11-25T09:00:00Z";
      backend.register(second);
      await open(page, mode);
      await expect(page.getByLabel("选片历史")).toHaveValue("cull-2");
      await page.getByLabel("选片历史").selectOption(run.id);
      await expect(photo(page, "p1")).toBeVisible();
      await photo(page, "p1").focus();
      await page.keyboard.press("p");
      await expect(
        photo(page, "p1").getByRole("button", { name: "保留", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("ArrowRight");
      await expect(photo(page, "p2")).toBeFocused();
      await page.keyboard.press("x");
      await expect(
        photo(page, "p2").getByRole("button", { name: "跳过", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("u");
      await expect(
        photo(page, "p2").getByRole("button", { name: "待定", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(
          dialog(page).getByRole("button", {
            name: "将保留照片选入编辑器",
            exact: true,
          }),
        ).toBeVisible();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        ).toBe(true);
        expect(
          await dialog(page).evaluate(
            (element) => element.scrollWidth <= element.clientWidth + 1,
          ),
        ).toBe(true);
        await page.screenshot({
          path: "verification/culling-" + mode + "-" + width + ".png",
        });
      }
      await page.setViewportSize({ width: 1024, height: 900 });
      await photo(page, "p2").focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("dialog", { name: "原始代理比对", exact: true }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toBeVisible();
      await expect(photo(page, "p2")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "辅助选片", exact: true }),
      ).toBeFocused();
    },
  );
