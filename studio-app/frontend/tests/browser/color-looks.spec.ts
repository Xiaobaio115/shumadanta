import { test, expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import { blendColor, colorPresets } from "../../src/domain/color-tools";
import { clone, zeroColor } from "../../src/domain/recipe";
import { readFile } from "node:fs/promises";

async function ready(page: Page, mode = "studio") {
  await page.goto(`/#/${mode}/project?photoId=p1`);
  await expect(page.locator(".result-pane img")).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".result-pane img")
        .evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0);
}
async function openLooks(page: Page, mode = "studio") {
  await page
    .getByRole("button", {
      name: mode === "studio" ? "调色建议与滤镜" : "滤镜",
      exact: true,
    })
    .click();
  const panel = page.getByRole("region", {
    name: "滤镜与调色建议",
    exact: true,
  });
  await expect(panel).toBeVisible();
  return panel;
}

for (const mode of ["studio", "creative"]) {
  test(`${mode}: presets preview immediately, retain a fixed baseline, restore zero and require explicit save`, async ({
    page,
  }) => {
    const backend = await mockBackend(page);
    const initial = backend.photos.p1!.currentRevision!.recipe;
    initial.colorNodes[0]!.id = "preserve-this-node";
    initial.colorNodes[0]!.enabled = false;
    initial.colorNodes[0]!.params = {
      ...zeroColor(),
      exposureEv: 1.2,
      tint: 0.3,
    };
    initial.framing = {
      crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.6 },
      rotateQuarterTurns: 1,
      flipX: true,
      flipY: false,
    };
    initial.localAdjustments = [
      {
        id: "keep-mask",
        kind: "LOCAL_EXPOSURE",
        version: 1,
        enabled: true,
        exposureEv: 0.3,
        mask: {
          kind: "RADIAL",
          x1: 0.2,
          y1: 0.2,
          x2: 0.8,
          y2: 0.8,
          feather: 0.4,
          inverted: false,
        },
      },
    ];
    const before = clone(initial);
    const draftWrites = () =>
      backend.writes.filter((write) => write.path.endsWith("/draft-previews"));
    const expected = (id: string, amount: number) =>
      blendColor(
        before.colorNodes[0]!.params,
        colorPresets.find((preset) => preset.id === id)!.params,
        amount,
      );
    await ready(page, mode);
    const panel = await openLooks(page, mode);
    for (const preset of colorPresets)
      await expect(
        panel.getByRole("button", { name: preset.name, exact: true }),
      ).toBeVisible();
    await panel.getByRole("button", { name: "暖调日光", exact: true }).click();
    await expect(panel.locator(".looks-differences tbody tr")).toHaveCount(7);
    await expect(panel.locator(".looks-candidate")).toContainText("实时草稿");
    await expect(
      panel.getByRole("button", { name: "应用到草稿", exact: true }),
    ).toHaveCount(0);
    await expect(page.locator(".save-status")).toContainText("未保存");
    await expect
      .poll(() => draftWrites().at(-1)?.body.recipe.colorNodes[0].params)
      .toEqual(expected("warm", 1));

    await panel.getByLabel("滤镜强度数值", { exact: true }).fill("25");
    await expect
      .poll(() => draftWrites().at(-1)?.body.recipe.colorNodes[0].params)
      .toEqual(expected("warm", 0.25));
    await panel.getByRole("button", { name: "冷调静谧", exact: true }).click();
    await expect(panel.getByLabel("滤镜强度数值", { exact: true })).toHaveValue(
      "25",
    );
    await expect
      .poll(() => draftWrites().at(-1)?.body.recipe.colorNodes[0].params)
      .toEqual(expected("cool", 0.25));
    await panel.getByRole("button", { name: "暖调日光", exact: true }).click();
    await expect
      .poll(() => draftWrites().at(-1)?.body.recipe.colorNodes[0].params)
      .toEqual(expected("warm", 0.25));
    await panel.getByLabel("滤镜强度数值", { exact: true }).fill("0");
    await expect(panel).toContainText("已完整还原选择前的调色");
    await expect(panel.locator(".looks-candidate")).toBeVisible();
    await expect(page.locator(".save-status")).toHaveText("已保存");
    expect(
      backend.writes.filter((write) => write.path.endsWith("/revisions")),
    ).toHaveLength(0);
    expect(backend.histories.p1).toHaveLength(1);
    expect(initial).toEqual(before);

    await panel.getByLabel("滤镜强度数值", { exact: true }).fill("25");
    await expect
      .poll(() => draftWrites().at(-1)?.body.recipe.colorNodes[0].params)
      .toEqual(expected("warm", 0.25));
    const draft = draftWrites().at(-1)!.body.recipe;
    expect(draft.colorNodes[0]).toEqual({
      ...before.colorNodes[0],
      enabled: true,
      params: expected("warm", 0.25),
    });
    expect({ ...draft, colorNodes: [] }).toEqual({ ...before, colorNodes: [] });
    await panel
      .getByRole("button", { name: "撤销本次滤镜", exact: true })
      .click();
    await expect(panel.locator(".looks-candidate")).toHaveCount(0);
    await expect(page.locator(".save-status")).toHaveText("已保存");

    await panel.getByRole("button", { name: "暖调日光", exact: true }).click();
    await panel.getByLabel("滤镜强度数值", { exact: true }).fill("25");
    await panel.getByRole("button", { name: "完成滤镜", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator(".save-status")).toContainText("未保存");
    expect(backend.histories.p1).toHaveLength(1);
    await page.getByRole("button", { name: "保存版本", exact: true }).click();
    await expect(page.locator(".save-status")).toHaveText("已保存");
    expect(backend.histories.p1).toHaveLength(2);
    expect(backend.histories.p1![0]!.recipe).toEqual(before);
    expect(backend.histories.p1![1]!.recipe).toEqual(draft);
    await page.reload();
    await expect(page.locator(".save-status")).toHaveText("已保存");
    await expect(page.locator(".result-pane img")).toBeVisible();
    expect(backend.photos.p1!.currentRevision!.recipe).toEqual(draft);
  });
}

test("local rule analysis reads a real raster and remains a candidate until explicitly applied", async ({
  page,
}) => {
  const backend = await mockBackend(page);
  // The original can already be well exposed; seed a different draft baseline.
  backend.photos.p1!.currentRevision!.recipe.colorNodes[0]!.params.exposureEv = 0.8;
  const fetched: string[] = [];
  page.on("request", (request) => {
    if (
      request.resourceType() === "fetch" &&
      request.url().includes("/artifacts/")
    )
      fetched.push(request.url());
  });
  await ready(page);
  const panel = await openLooks(page);
  await panel.getByRole("button", { name: "分析原图", exact: true }).click();
  await expect(panel.locator(".looks-candidate")).toContainText("基础调色建议");
  await expect(panel.locator(".looks-reasons")).not.toBeEmpty();
  await expect(panel).toContainText("不识别人脸或场景");
  await expect(panel.locator(".looks-differences tbody tr")).toHaveCount(7);
  expect(
    fetched.some((url) => url.endsWith("/artifacts/proxy-p1/content")),
  ).toBe(true);
  expect(fetched.some((url) => url.includes("/edit-"))).toBe(false);
  expect(
    backend.writes.filter((write) => write.path.endsWith("/draft-previews")),
  ).toHaveLength(0);
  await panel.getByRole("button", { name: "取消候选", exact: true }).click();
  await expect(page.locator(".save-status")).toHaveText("已保存");
  await panel.getByRole("button", { name: "分析原图", exact: true }).click();
  await expect(panel.locator(".looks-candidate")).toBeVisible();
  await panel.getByLabel("滤镜强度数值", { exact: true }).fill("40");
  await panel.getByRole("button", { name: "应用到草稿", exact: true }).click();
  await expect
    .poll(
      () =>
        backend.writes.filter((write) => write.path.endsWith("/draft-previews"))
          .length,
    )
    .toBe(1);
  const params = backend.writes.find((write) =>
    write.path.endsWith("/draft-previews"),
  )!.body.recipe.colorNodes[0].params;
  expect(params.temperatureOffset).toBe(0);
  expect(params.tint).toBe(0);
  expect(params.contrast).toBe(0);
  expect(params.saturation).toBe(0);
  expect(Number.isFinite(params.exposureEv)).toBe(true);
});

test("cancelling and switching photos abort delayed analysis without leaking results", async ({
  page,
}) => {
  const backend = await mockBackend(page);
  const source = await readFile("tests/browser/fixtures/portrait.png");
  const releases: (() => void)[] = [];
  let requests = 0;
  await page.route("**/api/v1/artifacts/proxy-p1/content", async (route) => {
    if (route.request().resourceType() !== "fetch") return route.fallback();
    requests++;
    await new Promise<void>((resolve) => releases.push(resolve));
    await route
      .fulfill({ contentType: "image/png", body: source })
      .catch(() => {});
  });
  await ready(page);
  const panel = await openLooks(page);
  await panel.getByRole("button", { name: "分析原图", exact: true }).click();
  await expect.poll(() => requests).toBe(1);
  await panel.getByRole("button", { name: "取消分析", exact: true }).click();
  releases.shift()!();
  await expect(panel).toContainText("已取消分析");
  await expect(panel.locator(".looks-candidate")).toHaveCount(0);
  await panel.getByRole("button", { name: "分析原图", exact: true }).click();
  await expect.poll(() => requests).toBe(2);
  await page
    .getByRole("button", { name: "打开 光影练习.png", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/photoId=p2/);
  releases.shift()!();
  await expect(
    panel.getByRole("button", { name: "分析原图", exact: true }),
  ).toBeEnabled();
  await expect(panel.locator(".looks-candidate")).toHaveCount(0);
  await expect(page.locator(".save-status")).toHaveText("已保存");
  expect(
    backend.writes.filter((write) => write.path.endsWith("/draft-previews")),
  ).toHaveLength(0);
});

test("external edits and mode switches end controls; closing retains the shared draft", async ({
  page,
}) => {
  const backend = await mockBackend(page);
  const draftWrites = () =>
    backend.writes.filter((write) => write.path.endsWith("/draft-previews"));
  await ready(page);
  let panel = await openLooks(page);
  await panel.getByRole("button", { name: "冷调静谧", exact: true }).click();
  await page.getByLabel("曝光数值", { exact: true }).fill("0.65");
  await page.getByLabel("曝光数值", { exact: true }).press("Tab");
  await expect(panel.locator(".looks-candidate")).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "撤销本次滤镜", exact: true }),
  ).toHaveCount(0);
  await expect
    .poll(
      () => draftWrites().at(-1)?.body.recipe.colorNodes[0].params.exposureEv,
    )
    .toBe(0.65);
  const manual = clone(draftWrites().at(-1)!.body.recipe);
  await panel.getByRole("button", { name: "黑白光影", exact: true }).click();
  await panel.getByLabel("滤镜强度数值", { exact: true }).fill("50");
  await page
    .getByRole("navigation", { name: "工作模式" })
    .getByRole("button", { name: "轻松创作" })
    .click();
  panel = await openLooks(page, "creative");
  await expect(panel.locator(".looks-candidate")).toHaveCount(0);
  await expect(page.locator(".save-status")).toContainText("未保存");
  const mono = blendColor(
    manual.colorNodes[0].params,
    colorPresets.find((preset) => preset.id === "mono")!.params,
    0.5,
  );
  await expect
    .poll(() => draftWrites().at(-1)?.body.recipe.colorNodes[0].params)
    .toEqual(mono);
  await panel.getByRole("button", { name: "自然通透", exact: true }).click();
  await panel.getByLabel("滤镜强度数值", { exact: true }).fill("25");
  await panel
    .getByRole("button", { name: "收起调色建议与滤镜", exact: true })
    .click();
  await expect(panel).toHaveCount(0);
  panel = await openLooks(page, "creative");
  await expect(panel.locator(".looks-candidate")).toHaveCount(0);
  const natural = blendColor(
    mono,
    colorPresets.find((preset) => preset.id === "natural")!.params,
    0.25,
  );
  await expect
    .poll(() => draftWrites().at(-1)?.body.recipe.colorNodes[0].params)
    .toEqual(natural);
  await expect(page.locator(".save-status")).toContainText("未保存");
  expect(backend.histories.p1).toHaveLength(1);
});

test("undo restores an empty color-node baseline while keeping pre-existing unsaved framing", async ({
  page,
}) => {
  const backend = await mockBackend(page);
  backend.photos.p1!.currentRevision!.recipe.colorNodes = [];
  await ready(page);
  await page
    .getByRole("button", { name: "顺时针旋转照片90度", exact: true })
    .click();
  const panel = await openLooks(page);
  await panel.getByRole("button", { name: "暖调日光", exact: true }).click();
  await expect(page.locator(".save-status")).toContainText("未保存");
  await panel
    .getByRole("button", { name: "撤销本次滤镜", exact: true })
    .click();
  await expect(panel.locator(".looks-candidate")).toHaveCount(0);
  await expect(page.locator(".save-status")).toContainText("未保存");
  await expect
    .poll(
      () =>
        backend.writes
          .filter((write) => write.path.endsWith("/draft-previews"))
          .at(-1)?.body.recipe.colorNodes,
    )
    .toEqual([]);
  await page.getByRole("button", { name: "保存版本", exact: true }).click();
  await expect(page.locator(".save-status")).toHaveText("已保存");
  expect(backend.histories.p1![1]!.recipe.colorNodes).toEqual([]);
  expect(backend.histories.p1![1]!.recipe.framing.rotateQuarterTurns).toBe(1);
});

for (const mode of ["studio", "creative"]) {
  test(`${mode}: live preset controls remain reachable without page overflow at narrow desktop and phone widths`, async ({
    page,
  }, testInfo) => {
    await mockBackend(page);
    await ready(page, mode);
    await openLooks(page, mode);
    const panel = page.getByRole("region", {
      name: "滤镜与调色建议",
      exact: true,
    });
    await panel.getByRole("button", { name: "柔和人像", exact: true }).click();
    for (const [width, height] of [
      [1024, 768],
      [375, 812],
    ]) {
      await page.setViewportSize({ width: width!, height: height! });
      if (mode === "studio" && width! < 900) {
        await expect(
          page.getByRole("complementary", { name: "编辑面板", exact: true }),
        ).toHaveCount(0);
        await page
          .getByRole("button", { name: "显示编辑面板", exact: true })
          .click();
        // Crossing the drawer breakpoint unmounts controls while keeping the shared draft.
        await openLooks(page, mode);
        await expect(panel.locator(".looks-candidate")).toHaveCount(0);
        await expect(page.locator(".save-status")).toContainText("未保存");
        await panel
          .getByRole("button", { name: "柔和人像", exact: true })
          .click();
      }
      await panel
        .getByRole("button", { name: "撤销本次滤镜", exact: true })
        .scrollIntoViewIfNeeded();
      await expect(
        panel.getByRole("button", { name: "撤销本次滤镜", exact: true }),
      ).toBeInViewport();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      const overflow = await panel.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          width: element.clientWidth,
          scrollWidth: element.scrollWidth,
          children: Array.from(element.querySelectorAll("*")).flatMap(
            (child) => {
              const rect = child.getBoundingClientRect();
              return rect.right > bounds.right + 1
                ? [
                    {
                      tag: child.tagName,
                      class: child.className,
                      type: child.getAttribute("type"),
                      width: rect.width,
                      right: rect.right - bounds.right,
                    },
                  ]
                : [];
            },
          ),
        };
      });
      expect(
        overflow.scrollWidth,
        JSON.stringify(overflow),
      ).toBeLessThanOrEqual(overflow.width + 1);
      if (mode === "creative" && width! >= 900) {
        const photo = await page.locator(".result-pane img").boundingBox();
        const tray = await page.locator(".creative-tray").boundingBox();
        // Desktop controls leave the portrait center visible for judging the photograph.
        expect(tray!.x).toBeGreaterThan(photo!.x + photo!.width / 2);
      }
      await page.screenshot({
        path: testInfo.outputPath(`m2-${mode}-live-${width}.png`),
      });
    }
  });
}
