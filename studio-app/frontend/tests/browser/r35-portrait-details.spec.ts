import { test, expect, type Locator, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import type { Recipe } from "../../src/api/types";

// HTTP fixtures exercise real Vue controls and persisted draft recipes only.
// Static preview fixtures cannot prove image coverage or worker/export quality.
// Drawing, save/export/restart and independent pixel checks belong to the main-agent acceptance run.
const panel = (page: Page) => page.getByTestId("portrait-details");
const kinds = ["teeth", "eyes", "blush"] as const;
type DetailKind = typeof kinds[number];
const emptyBrush = { kind: "BRUSH", version: 1, inverted: false, strokes: [] };
const cases = [
  { kind: "teeth", fields: [{ key: "exposureEv", value: .43 }, { key: "saturation", value: -.61 }] },
  { kind: "eyes", fields: [{ key: "exposureEv", value: .36 }, { key: "contrast", value: .27 }] },
  { kind: "blush", fields: [{ key: "amount", value: .32 }, { key: "color", value: "#b94f73" }] },
] as const;

async function draft(page: Page): Promise<Recipe | undefined> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1") || "null")?.recipe);
}
async function snapshot(page: Page): Promise<Recipe> {
  const recipe = await draft(page);
  expect(recipe, "Expected a persisted p1 draft").toBeDefined();
  return recipe!;
}
async function input(control: Locator, value: number | string) {
  await expect(control).toBeEnabled();
  // A single input event; no blur, change, Apply or preview-confirm action.
  await control.evaluate((element: HTMLInputElement, next) => {
    element.value = String(next);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}
function changed(recipe: Recipe, id: string, key: string, value: number | string): Recipe {
  const next = structuredClone(recipe);
  const layer = next.localAdjustments.find(item => item.id === id);
  if (!layer || (layer.kind !== "LOCAL_COLOR" && layer.kind !== "LOCAL_TINT"))
    throw new Error("Expected a color or tint layer");
  // Recipe canonicalization stores tint hex in uppercase.
  Object.assign(layer.params, { [key]: key === "color" && typeof value === "string" ? value.toUpperCase() : value });
  return next;
}
async function openPortrait(page: Page) {
  const heading = page.getByRole("button", { name: "人像精修", exact: true });
  if (await heading.getAttribute("aria-expanded") !== "true") await heading.click();
  await expect(panel(page)).toBeVisible();
}
async function setup(page: Page, portrait = true) {
  await page.context().route("**/api/**", route =>
    new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback());
  await mockBackend(page);
  // The background picker loads this list on mount, including while editing portraits.
  // Register after the shared fixture so this exact GET is handled before its strict fallback.
  await page.context().route(url => url.pathname === "/api/v1/projects/project/background-sources", route => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({ status: 200, json: { data: { items: [] }, requestId: "r35-background-sources" } });
  });
  await page.goto("/#/studio/project?photoId=p1");
  await expect(page.locator(".result-pane img")).toBeVisible();
  await expect.poll(() => page.locator(".result-pane img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  if (portrait) await openPortrait(page);
}
async function add(page: Page, kind: DetailKind) {
  const count = (await draft(page))?.localAdjustments.length ?? 0;
  await panel(page).getByTestId("portrait-detail-add-" + kind).click();
  await expect.poll(async () => (await draft(page))?.localAdjustments.length).toBe(count + 1);
  const layer = (await snapshot(page)).localAdjustments.at(-1)!;
  expect(layer.id).toMatch(new RegExp("^manual-portrait-" + kind + "-.+"));
  await expect(panel(page).getByTestId("portrait-detail-layer")).toHaveValue(layer.id);
  return layer;
}
async function ordinaryBrush(page: Page) {
  await page.getByRole("button", { name: "蒙版与图层", exact: true }).click();
  await page.getByRole("button", { name: "添加画笔蒙版", exact: true }).click();
  await expect.poll(async () => (await draft(page))?.localAdjustments.length).toBe(1);
  const layer = (await snapshot(page)).localAdjustments[0]!;
  expect(layer.kind).toBe("LOCAL_COLOR");
  expect(layer.id).not.toMatch(/^manual-portrait-/);
  return layer;
}
async function history(page: Page, action: "撤销" | "重做") {
  // Shared MaskControls history is outside PortraitDetails; keep the selector scoped.
  await page.getByRole("region", { name: "局部柔肤", exact: true })
    .getByRole("button", { name: action + "草稿操作", exact: true }).click();
}

test("R35 all three entries create empty non-inverted BRUSH masks without implicit coverage", async ({ page }) => {
  await setup(page);
  expect(await draft(page)).toBeUndefined();
  await expect(panel(page)).toContainText("不会自动识别牙齿、眼睛或脸颊");
  for (const kind of kinds) {
    const before = await draft(page);
    const layer = await add(page, kind);
    expect(layer.kind).toBe(kind === "blush" ? "LOCAL_TINT" : "LOCAL_COLOR");
    expect(layer.mask).toEqual(emptyBrush);
    const after = await snapshot(page);
    expect(after.localAdjustments.slice(0, -1)).toEqual(before?.localAdjustments ?? []);
    if (before) expect({ ...after, localAdjustments: before.localAdjustments }).toEqual(before);
    await expect(panel(page).getByTestId("portrait-detail-empty")).toBeVisible();
    await expect(panel(page).getByTestId("portrait-detail-empty")).toContainText("调整参数不会自动生成范围");
    // Accordion unmount/remount must retain the same detail selection without a recipe edit.
    const heading = page.getByRole("button", { name: "人像精修", exact: true });
    await heading.click();
    await expect(heading).toHaveAttribute("aria-expanded", "false");
    await expect(panel(page)).toHaveCount(0);
    await expect.poll(() => draft(page)).toEqual(after);
    await openPortrait(page);
    await expect(panel(page).getByTestId("portrait-detail-layer")).toHaveValue(layer.id);
    await expect(panel(page).locator("fieldset")).toBeVisible();
    await expect(panel(page).getByTestId("portrait-detail-empty")).toBeVisible();
    await expect(page.getByLabel("蒙版列表", { exact: true }).getByRole("button").nth(after.localAdjustments.length - 1))
      .toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => draft(page)).toEqual(after);
    await panel(page).getByTestId("portrait-detail-view").click();
    await expect.poll(() => draft(page)).toEqual(after);
    await panel(page).getByTestId("portrait-detail-edit-range").click();
    await expect.poll(() => draft(page)).toEqual(after);
    await expect(panel(page).getByTestId("portrait-detail-empty")).toBeVisible();
  }
});

for (const scenario of cases) {
  test("R35 " + scenario.kind + " input persists immediately and undo/redo restores the exact recipe", async ({ page }) => {
    await setup(page);
    const layer = await add(page, scenario.kind);
    for (const field of scenario.fields) {
      const before = await snapshot(page);
      const expected = changed(before, layer.id, field.key, field.value);
      await input(panel(page).getByTestId("portrait-detail-" + field.key), field.value);
      await expect.poll(() => draft(page)).toEqual(expected);
      expect(expected.localAdjustments[0]!.mask).toEqual(emptyBrush);
      await expect(panel(page).getByTestId("portrait-detail-empty")).toBeVisible();
      await history(page, "撤销");
      await expect.poll(() => draft(page)).toEqual(before);
      await history(page, "重做");
      await expect.poll(() => draft(page)).toEqual(expected);
    }
  });
}

test("R35 the eight-layer limit includes ordinary masks and deletion frees one slot", async ({ page }) => {
  await setup(page, false);
  const ordinary = await ordinaryBrush(page);
  await openPortrait(page);
  for (let i = 0; i < 7; i++) await add(page, kinds[i % kinds.length]!);
  const full = await snapshot(page);
  expect(full.localAdjustments).toHaveLength(8);
  expect(full.localAdjustments[0]).toEqual(ordinary);
  await expect(panel(page)).toContainText("已达8个局部调整上限");
  for (const kind of kinds) await expect(panel(page).getByTestId("portrait-detail-add-" + kind)).toBeDisabled();
  await expect.poll(() => draft(page)).toEqual(full);
  await panel(page).getByTestId("portrait-detail-remove").click();
  await expect.poll(async () => (await draft(page))?.localAdjustments).toEqual(full.localAdjustments.slice(0, -1));
  for (const kind of kinds) await expect(panel(page).getByTestId("portrait-detail-add-" + kind)).toBeEnabled();
  await add(page, "eyes");
  const refilled = await snapshot(page);
  expect(refilled.localAdjustments).toHaveLength(8);
  expect(refilled.localAdjustments.slice(0, -1)).toEqual(full.localAdjustments.slice(0, -1));
  for (const kind of kinds) await expect(panel(page).getByTestId("portrait-detail-add-" + kind)).toBeDisabled();
});

test("R35 editing any disabled detail preserves disabled state, mask and unrelated layers", async ({ page }) => {
  await setup(page);
  for (const scenario of cases) {
    const layer = await add(page, scenario.kind);
    const enabled = page.getByRole("region", { name: "局部柔肤", exact: true }).getByLabel("启用当前蒙版", { exact: true });
    await enabled.uncheck();
    await expect.poll(async () => (await draft(page))?.localAdjustments.find(item => item.id === layer.id)?.enabled).toBe(false);
    await expect(panel(page)).toContainText("调整参数不会重新启用");
    for (const field of scenario.fields) {
      const before = await snapshot(page);
      const expected = changed(before, layer.id, field.key, field.value);
      await input(panel(page).getByTestId("portrait-detail-" + field.key), field.value);
      await expect.poll(() => draft(page)).toEqual(expected);
      await expect(enabled).not.toBeChecked();
      await history(page, "撤销");
      await expect.poll(() => draft(page)).toEqual(before);
      await expect(enabled).not.toBeChecked();
      await history(page, "重做");
      await expect.poll(() => draft(page)).toEqual(expected);
      await expect(enabled).not.toBeChecked();
    }
  }
});

test("R35 switching to an ordinary LOCAL_COLOR mask hides detail controls and isolates subsequent edits", async ({ page }) => {
  await setup(page, false);
  const ordinary = await ordinaryBrush(page);
  await openPortrait(page);
  const detail = await add(page, "teeth");
  await input(panel(page).getByTestId("portrait-detail-saturation"), -.57);
  await expect.poll(async () => (await draft(page))?.localAdjustments.at(-1)).toEqual({
    ...detail, params: { ...(detail.kind === "LOCAL_COLOR" ? detail.params : {}), saturation: -.57 },
  });
  const before = await snapshot(page);
  const list = page.getByLabel("蒙版列表", { exact: true });
  await list.getByRole("button").first().click();
  await expect(list.getByRole("button").first()).toHaveAttribute("aria-pressed", "true");
  await expect(panel(page).locator("fieldset")).toHaveCount(0);
  await expect(panel(page).getByTestId("portrait-detail-exposureEv")).toHaveCount(0);
  await expect(panel(page).getByTestId("portrait-detail-remove")).toHaveCount(0);
  await expect.poll(() => draft(page)).toEqual(before);
  await page.getByRole("region", { name: "局部柔肤", exact: true }).getByLabel("蒙版曝光数值", { exact: true }).fill("0.44");
  const editedOrdinary = changed(before, ordinary.id, "exposureEv", .44);
  await expect.poll(() => draft(page)).toEqual(editedOrdinary);
  await panel(page).getByTestId("portrait-detail-layer").selectOption(detail.id);
  await expect(panel(page).getByTestId("portrait-detail-saturation")).toHaveValue("-0.57");
  await expect.poll(() => draft(page)).toEqual(editedOrdinary);
  await input(panel(page).getByTestId("portrait-detail-exposureEv"), .38);
  await expect.poll(() => draft(page)).toEqual(changed(editedOrdinary, detail.id, "exposureEv", .38));
});

test("R35 easy mode omits professional details even after expanding manual beauty, retaining the shared draft", async ({ page }) => {
  await setup(page);
  const detail = await add(page, "blush");
  const before = await snapshot(page);
  const navigation = page.getByRole("navigation", { name: "工作模式" });
  await navigation.getByRole("button", { name: "轻松创作", exact: true }).click();
  await expect(page).toHaveURL(/#\/creative\/project/);
  await page.getByRole("button", { name: "美颜", exact: true }).click();
  await expect(panel(page)).toHaveCount(0);
  for (const kind of kinds) await expect(page.getByTestId("portrait-detail-add-" + kind)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "人像精修", exact: true })).toHaveCount(0);
  const manual = page.getByText("手动液化与局部柔肤", { exact: true });
  await expect(manual).toBeVisible();
  if (!await manual.evaluate(el => (el.parentElement as HTMLDetailsElement).open)) await manual.click();
  await expect(page.getByRole("button", { name: "添加柔肤画笔", exact: true })).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  for (const kind of kinds) await expect(page.getByTestId("portrait-detail-add-" + kind)).toHaveCount(0);
  await expect.poll(() => draft(page)).toEqual(before);
  await navigation.getByRole("button", { name: "专业工作室", exact: true }).click();
  await expect(page).toHaveURL(/#\/studio\/project/);
  await openPortrait(page);
  await panel(page).getByTestId("portrait-detail-layer").selectOption(detail.id);
  await expect(panel(page).getByTestId("portrait-detail-amount")).toHaveValue("0.18");
  await expect.poll(() => draft(page)).toEqual(before);
});
