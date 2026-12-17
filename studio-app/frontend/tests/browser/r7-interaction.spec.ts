import { test, expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import type { Recipe } from "../../src/api/types";
// Native Edge pointer/keyboard tests, with isolated HTTP/image fixtures only.
async function recipe(page: Page): Promise<Recipe> { return page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1")!).recipe); }
async function loaded(page: Page) { await expect.poll(() => page.locator(".result-pane img").evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true); }
async function setup(page: Page, raw = false) {
  await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback());
  const backend = await mockBackend(page); backend.photos.p1!.isRaw = raw;
  await page.goto("/#/studio/project?photoId=p1"); await loaded(page);
  await page.getByRole("button", { name: "文字与贴纸", exact: true }).click(); await page.getByTestId("overlay-add-STAR").click();
  await expect(page.getByTestId("preview-quality-current")).toContainText("快速"); return backend;
}
async function start(page: Page) { await page.getByTestId("overlay-canvas-start").click(); await expect(page.getByTestId("overlay-transform-box")).toBeVisible(); }
async function drag(page: Page, handle: string, dx: number, dy: number, release = true, button: "left" | "middle" = "left") {
  const b = await page.getByTestId(handle).boundingBox(); expect(b).toBeTruthy(); const p = { x: b!.x + b!.width / 2, y: b!.y + b!.height / 2 };
  await page.mouse.move(p.x, p.y); await page.mouse.down({ button }); await page.mouse.move(p.x + dx, p.y + dy, { steps: 8 }); if (release) await page.mouse.up({ button });
}
const previews = (b: Awaited<ReturnType<typeof mockBackend>>) => b.writes.filter(w => w.path.endsWith("draft-previews"));

test("R7 native move defers persistence, commits once and undoes once; scale and rotation use actual frame", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
  const backend = await setup(page); await start(page); const before = await recipe(page), count = previews(backend).length, frame = await page.getByTestId("result-image-frame").boundingBox();
  await drag(page, "overlay-move-handle", frame!.width * .1, frame!.height * .07, false); expect(await recipe(page)).toEqual(before); await page.waitForTimeout(500); expect(previews(backend)).toHaveLength(count);
  await page.mouse.up(); await expect.poll(async () => (await recipe(page)).overlays[0]!.x).toBeCloseTo(.6, 2); await expect.poll(() => previews(backend).length).toBe(count + 1); expect((await recipe(page)).overlays[0]!.y).toBeCloseTo(.57, 2);
  const moved = await recipe(page); await page.getByRole("button", { name: "撤销草稿操作", exact: true }).click(); await expect.poll(() => recipe(page)).toEqual(before);
  await page.getByRole("button", { name: "重做草稿操作", exact: true }).click(); await expect.poll(() => recipe(page)).toEqual(moved); await expect(page.getByTestId("overlay-transform-box")).toBeVisible();
  await drag(page, "overlay-scale-se", 16, 16); await expect.poll(async () => (await recipe(page)).overlays[0]!.size).toBeGreaterThan(.3); await expect(page.getByTestId("overlay-transform-box")).toBeVisible();
  const center = await page.getByTestId("overlay-move-handle").boundingBox(), rotate = await page.getByTestId("overlay-rotate-handle").boundingBox();
  const cx = center!.x + center!.width / 2, cy = center!.y + center!.height / 2, rx = rotate!.x + rotate!.width / 2, ry = rotate!.y + rotate!.height / 2;
  await page.mouse.move(rx, ry); await page.mouse.down(); await page.mouse.move(cx + cy - ry, cy + rx - cx, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => (await recipe(page)).overlays[0]!.rotation).toBeCloseTo(90, 0); await page.screenshot({ path: "verification/r7/overlay-studio.png" }); expect(errors).toEqual([]);
});


for (const reason of ["Escape", "pointercancel", "resize", "mode", "photo"] as const) test("R7 cancels native gesture on " + reason, async ({ page }) => {
  await setup(page); await start(page); const before = await recipe(page); await drag(page, "overlay-move-handle", 30, 20, false);
  if (reason === "Escape") await page.keyboard.press("Escape");
  if (reason === "pointercancel") await page.locator(".canvas-stage").dispatchEvent("pointercancel", { pointerId: 1 });
  if (reason === "resize") await page.setViewportSize({ width: 1250, height: 850 });
  if (reason === "mode") await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "轻松创作", exact: true }).evaluate((el: HTMLButtonElement) => el.click());
  if (reason === "photo") await page.getByRole("button", { name: "打开 光影练习.png", exact: true }).first().evaluate((el: HTMLButtonElement) => el.click());
  await page.mouse.up(); expect(await recipe(page)).toEqual(before);
});

test("R7 Space and middle pan, disabled layers and input focus do not mutate transforms", async ({ page }) => {
  await setup(page); await start(page); const before = await recipe(page), frame = page.getByTestId("result-image-frame"), old = await frame.boundingBox();
  await page.keyboard.down("Space"); await drag(page, "overlay-move-handle", 30, 18); await page.keyboard.up("Space"); expect(await recipe(page)).toEqual(before); expect((await frame.boundingBox())!.x).toBeCloseTo(old!.x + 30, 0);
  await drag(page, "overlay-scale-se", 22, 10, true, "middle"); expect(await recipe(page)).toEqual(before);
  await page.getByRole("button", { name: "适应", exact: true }).click(); await page.getByTestId("overlay-enabled").uncheck(); await expect(page.getByTestId("overlay-transform-box")).toHaveCount(0); await expect(page.getByTestId("overlay-canvas-start")).toBeDisabled();
  await page.getByTestId("overlay-add-text").click(); await page.getByTestId("overlay-text").fill("typing"); const input = page.getByTestId("overlay-text"); await input.press("Space"); await expect(input).toHaveValue("typing ");
  await expect.poll(async () => (await recipe(page)).overlays[1]!.x).toBe(.5);
});

test("R7 quality describes loaded pixels during EXACT image loading and RAW explains fallback", async ({ page }) => {
  await setup(page, true); const before = await recipe(page); await expect(page.getByTestId("preview-quality-note")).toContainText("RAW 保留精确计算");
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let waiting = false;
  await page.context().route("**/artifacts/edit-*/content", async route => { waiting = true; await gate; await route.fallback(); });
  await page.getByTestId("preview-quality").selectOption("EXACT"); await expect.poll(() => waiting).toBe(true);
  await expect(page.getByTestId("preview-quality-current")).toContainText("快速"); expect(await recipe(page)).toEqual(before);
  release(); await expect(page.getByTestId("preview-quality-current")).toContainText("精确"); expect(await recipe(page)).toEqual(before);
});

test("R7 blocks transform on an old framing and until the replacement image actually loads", async ({ page }) => {
  await setup(page); await start(page); let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let waiting = false;
  await page.context().route("**/artifacts/edit-*/content", async route => { waiting = true; await gate; await route.fallback(); });
  await page.getByRole("button", { name: "顺时针旋转照片90度", exact: true }).click(); await expect(page.getByTestId("overlay-transform-box")).toHaveCount(0);
  await expect.poll(() => waiting).toBe(true); await expect(page.getByTestId("overlay-transform-box")).toHaveCount(0); await expect(page.getByTestId("overlay-canvas-status")).toContainText("等待当前构图");
  release(); await expect(page.getByTestId("overlay-transform-box")).toBeVisible();
});

test("R7 shared creative mode keeps final-image coordinates after zoom", async ({ page }) => {
  await setup(page); const before = await recipe(page); await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "轻松创作", exact: true }).click(); await page.getByRole("button", { name: "贴纸", exact: true }).click(); await start(page); expect(await recipe(page)).toEqual(before);
  await page.getByRole("button", { name: "放大", exact: true }).click(); const frame = await page.getByTestId("result-image-frame").boundingBox(); await drag(page, "overlay-move-handle", frame!.width * .025, 0);
  await expect.poll(async () => (await recipe(page)).overlays[0]!.x).toBeCloseTo(.525, 2); await page.screenshot({ path: "verification/r7/overlay-creative.png" });
});

for (const gesture of ["move", "draw"] as const) test("R7 preserves original-space brush " + gesture + " when a preview arrives", async ({ page }) => {
  await setup(page);
  await page.getByRole("button", { name: "蒙版与图层", exact: true }).click();
  const panel = page.getByRole("region", { name: "手动蒙版" });
  const ready = async () => {
    await page.getByRole("button", { name: "完成范围编辑，查看结果", exact: true }).click();
    await expect(page.locator(".canvas-badges .spin")).toHaveCount(0); await loaded(page);
    await panel.getByRole("button", { name: "定位并编辑蒙版", exact: true }).click();
    await expect.poll(() => page.locator(".original-pane img").evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  };
  await panel.getByRole("button", { name: "添加画笔蒙版", exact: true }).click(); await ready();
  const frame = page.locator(".original-pane .image-transform");
  const at = async (x: number, y: number) => { const b = await frame.boundingBox(); return { x: b!.x + b!.width * x, y: b!.y + b!.height * y }; };
  const a = await at(.3, .4), b = await at(.4, .45);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
  const strokes = (r: Recipe) => (r.localAdjustments[0]!.mask as any).strokes;
  await expect.poll(async () => strokes(await recipe(page)).length).toBe(1); await ready();
  const before = await recipe(page);
  let release!: () => void, waiting = false; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.context().route("**/photos/p1/draft-previews", async route => { waiting = true; await gate; await route.fallback(); });
  await page.getByTestId("preview-quality").selectOption("EXACT"); await expect.poll(() => waiting).toBe(true);
  await panel.getByRole("button", { name: gesture === "move" ? "移动画笔蒙版" : "画笔添加", exact: true }).click();
  const start = await at(.4, .4), end = await at(.45, .46);
  await page.mouse.move(start.x, start.y); await page.mouse.down(); await page.mouse.move(end.x, end.y, { steps: 5 });
  expect(await recipe(page)).toEqual(before);
  const applied = page.waitForResponse(r => /\/jobs\/[^/?]+$/.test(r.url()) && r.request().method() === "GET");
  release(); const response = await applied; await response.finished();
  // Let the completed job's response handler and Vue watch flush while pointer capture is held.
  await page.waitForTimeout(150); await page.mouse.up();
  if (gesture === "move") {
    await expect.poll(async () => strokes(await recipe(page))[0].points[0][0]).toBeCloseTo(strokes(before)[0].points[0][0] + .05, 2);
    expect(strokes(await recipe(page))[0].points[0][1]).toBeCloseTo(strokes(before)[0].points[0][1] + .06, 2);
    expect(strokes(await recipe(page))[0].radius).toEqual(strokes(before)[0].radius);
  } else {
    await expect.poll(async () => strokes(await recipe(page)).length).toBe(2);
    expect(strokes(await recipe(page))[1].points.at(-1)[0]).toBeCloseTo(.45, 2);
  }
  await page.getByRole("button", { name: "撤销草稿操作", exact: true }).click(); await expect.poll(() => recipe(page)).toEqual(before);
});
