import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import { zeroColor } from "../../src/domain/recipe";
import type { BrushMask, LocalAdjustment, LocalColor, LocalTint, Recipe } from "../../src/api/types";
import type { useEditor } from "../../src/stores/editor";
import type { useMasks } from "../../src/stores/masks";
import type { useWorkspace } from "../../src/stores/workspace";

// Real Vue controls, isolated HTTP fixtures and read-only state observations.
// Fixture PNGs never establish actual coverage, rendered pixels or export quality.
// No product-store action is invoked through evaluate; edits use the UI only.
type Backend = Awaited<ReturnType<typeof mockBackend>>;
const test = base.extend<{ backend: Backend }>({
  backend: async ({ page, baseURL }, use) => {
    const errors: string[] = [];
    const blocked: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.context().route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== baseURL || url.pathname.startsWith("/api/")) {
        blocked.push(`${route.request().method()} ${url.href}`);
        await route.abort();
      } else await route.fallback();
    });
    const backend = await mockBackend(page);
    await page.context().route(url => url.pathname === "/api/v1/projects/project/background-sources", route => {
      if (route.request().method() !== "GET") return route.fallback();
      return route.fulfill({ status: 200, json: { data: { items: [] }, requestId: "r38-background-sources" } });
    });
    await use(backend);
    expect(blocked, "No unmocked API or external HTTP request may escape").toEqual([]);
    expect(errors, "No uncaught Vue/browser errors").toEqual([]);
  },
});

test.beforeAll(async ({}, info) => {
  expect(info.config.workers).toBe(1);
  expect(info.project.use.headless).toBe(true);
  expect(info.project.use.channel).toBe("msedge");
  expect(info.project.use.screenshot).toBe("off");
  expect(info.project.use.trace).toBe("off");
  expect(info.project.use.video).toBe("off");
});

const summary = (page: Page) => page.getByTestId("creative-portrait-summary");
const picker = (page: Page) => summary(page).getByRole("combobox", { name: "待调整的专业人像细节", exact: true });
const portrait = (page: Page) => page.getByTestId("portrait-details");
const detailPicker = (page: Page) => portrait(page).getByTestId("portrait-detail-layer");
const tools = (page: Page) => page.getByRole("region", { name: "轻松创作工具", exact: true });
const noEffectClaim = /已生效|生效中|已应用到(?:照片|画面)|效果已应用/;
const emptyStatus = /未.*(?:涂选|涂抹)|(?:范围|涂选).*为空/;
const brush = (painted = true): BrushMask => ({
  kind: "BRUSH", version: 1, inverted: false,
  strokes: painted ? [{ mode: "ADD", radius: .018, hardness: .4, opacity: .8, points: [[.48, .42], [.52, .42]] }] : [],
});
function colorDetail(kind: "teeth" | "eyes", suffix: string, enabled = true, painted = true): LocalColor {
  return { id: `manual-portrait-${kind}-${suffix}`, kind: "LOCAL_COLOR", version: 1, enabled,
    params: { ...zeroColor(), exposureEv: .28, ...(kind === "teeth" ? { saturation: -.46 } : { contrast: .19 }) }, mask: brush(painted) };
}
function blush(suffix = "p1"): LocalTint {
  return { id: `manual-portrait-blush-${suffix}`, kind: "LOCAL_TINT", version: 1, enabled: true,
    params: { color: "#B94F73", amount: .32, preserveLuminance: true }, mask: brush() };
}
const ordinary = (): LocalColor => ({ ...colorDetail("teeth", "ordinary"), id: "ordinary-color" });
function mixedLayers(): LocalAdjustment[] {
  return [ordinary(), colorDetail("teeth", "empty", true, false), colorDetail("teeth", "disabled", false), colorDetail("eyes", "p1"), blush()];
}
function seed(backend: Backend, layers: LocalAdjustment[], id = "p1") {
  backend.photos[id]!.currentRevision!.recipe.localAdjustments = structuredClone(layers);
}
async function state(page: Page) {
  return page.evaluate(() => {
    // Pinia's installed app reference is read only. In particular, never call
    // update/select/finishEditing here: those are behavior under test.
    type Stores = { _s: Map<string, unknown> };
    const app = document.querySelector("#app") as Element & {
      __vue_app__?: { config: { globalProperties: { $pinia?: Stores } } };
    };
    const stores = app.__vue_app__?.config.globalProperties.$pinia?._s;
    const editor = stores?.get("editor") as ReturnType<typeof useEditor> | undefined;
    const masks = stores?.get("masks") as ReturnType<typeof useMasks> | undefined;
    const workspace = stores?.get("workspace") as ReturnType<typeof useWorkspace> | undefined;
    if (!editor?.active || !masks || !workspace) throw new Error("Expected mounted editor, masks and workspace stores");
    const doc = editor.active;
    return JSON.parse(JSON.stringify({
      document: {
        photoId: doc.photo.id, recipe: doc.draft, base: doc.base, history: doc.history,
        basisId: doc.basisId, dirty: doc.dirty, generation: doc.generation,
        previewGeneration: doc.previewGeneration, cropEditing: doc.cropEditing, canUndo: editor.canUndoDraft, canRedo: editor.canRedoDraft,
        recovery: localStorage.getItem(`tart:draft:${doc.photo.id}`),
      },
      previewState: doc.previewState, previewError: doc.previewError, busy: doc.busy,
      projectId: workspace.projectId, photoId: workspace.photoId, mode: workspace.mode,
      selectedId: masks.selectedId, editing: masks.editing, pendingLassoId: masks.pendingLassoId,
      tool: masks.tool, showOverlay: masks.showOverlay,
    })) as {
      document: { photoId: string; recipe: Recipe; base: Recipe; history: unknown[]; basisId: string;
        dirty: boolean; generation: number; previewGeneration: number; cropEditing: boolean; canUndo: boolean; canRedo: boolean; recovery: string | null };
      previewState: string; previewError: string; busy: boolean; projectId: string; photoId: string;
      mode: string; selectedId: string; editing: boolean; pendingLassoId: string; tool: string; showOverlay: boolean;
    };
  });
}
async function ready(page: Page, mode: "creative" | "studio" = "creative", query = "photoId=p1") {
  await page.goto(`/#/${mode}/project?${query}`);
  await expect(page.locator(".result-pane img")).toBeVisible();
  await expect.poll(() => page.locator(".result-pane img").evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  await settled(page);
}
async function settled(page: Page) {
  await expect.poll(async () => {
    const value = await state(page);
    return { preview: value.previewState, error: value.previewError, busy: value.busy };
  }).toEqual({ preview: "", error: "", busy: false });
}
async function input(control: Locator, value: number | string) {
  await expect(control).toBeEnabled();
  await control.evaluate((element: HTMLInputElement, next) => {
    element.value = String(next);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}
async function chooseTool(page: Page, name: string) {
  const button = tools(page).getByRole("button", { name, exact: true });
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
}
async function switchMode(page: Page, mode: "creative" | "studio", photoId = "p1") {
  await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", {
    name: mode === "creative" ? "轻松创作" : "专业工作室", exact: true,
  }).click();
  await expect(page).toHaveURL(url => url.hash.startsWith(`#/${mode}/project?`) && new URLSearchParams(url.hash.split("?")[1]).get("photoId") === photoId);
}
async function checkpoint(page: Page, backend: Backend) {
  await settled(page);
  return { document: (await state(page)).document, writes: structuredClone(backend.writes) };
}
async function unchanged(page: Page, backend: Backend, before: Awaited<ReturnType<typeof checkpoint>>) {
  expect((await state(page)).document).toEqual(before.document);
  expect(backend.writes).toEqual(before.writes);
  // Negative assertion window deliberately exceeds the editor's 450ms debounce.
  // A UI-only handoff must not enqueue a delayed preview, revision or export.
  await page.waitForTimeout(700);
  expect((await state(page)).document).toEqual(before.document);
  expect(backend.writes).toEqual(before.writes);
}
async function handoff(page: Page, id: string, assistantOpen = false) {
  await expect(summary(page)).toBeVisible();
  await picker(page).selectOption(id);
  const beforeInteraction = await state(page);
  const beforeUrl = new URL(page.url());
  const [beforePath, beforeQuery = ""] = beforeUrl.hash.slice(1).split("?");
  const activate = summary(page).getByRole("button", { name: "到专业模式调整", exact: true });
  if (assistantOpen) {
    await expect(page.getByRole("dialog", { name: "AI 助手", exact: true })).toBeVisible();
    // Easy-mode AI is a modal and correctly blocks pointer clicks behind it.
    // Dispatch the real button's DOM event only in this case to test the
    // assistant-open handoff branch, not click-through of an inert background.
    // All other handoff scenarios use ordinary actionable pointer clicks.
    await activate.dispatchEvent("click");
  } else await activate.click();
  await expect(page).toHaveURL(url => {
    const [path, query = ""] = url.hash.slice(1).split("?");
    return url.origin === beforeUrl.origin && path === beforePath!.replace("/creative/", "/studio/") &&
      JSON.stringify([...new URLSearchParams(query)].sort()) === JSON.stringify([...new URLSearchParams(beforeQuery)].sort());
  });
  await expect(page.getByRole("complementary", { name: "编辑面板", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "显示编辑面板", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "人像精修", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(detailPicker(page)).toHaveValue(id);
  await expect(detailPicker(page)).toBeFocused();
  await expect(page.getByTestId("assistant-generate")).toHaveCount(0);
  await expect.poll(async () => (await state(page)).editing).toBe(false);
  await expect(page.getByRole("region", { name: "照片画布", exact: true }).getByTestId("brush-overlay")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "完成范围编辑，查看结果", exact: true })).toHaveCount(0);
  const current = await state(page);
  expect(current.selectedId).toBe(id);
  expect(current.editing).toBe(false);
  expect(current.mode).toBe("studio");
  expect(current.document.cropEditing).toBe(beforeInteraction.document.cropEditing);
  expect(current.tool).toBe(beforeInteraction.tool);
  expect(current.showOverlay).toBe(beforeInteraction.showOverlay);
  await expect(page.getByRole("dialog", { name: "AI 助手", exact: true })).toHaveCount(0);
}
async function undoRedo(page: Page, controls: Locator, before: Recipe, after: Recipe) {
  await controls.getByRole("button", { name: "撤销草稿操作", exact: true }).click();
  await expect.poll(async () => (await state(page)).document.recipe).toEqual(before);
  await controls.getByRole("button", { name: "重做草稿操作", exact: true }).click();
  await expect.poll(async () => (await state(page)).document.recipe).toEqual(after);
}

for (const ordinaryOnly of [false, true]) {
  test(`R38 summary is absent for ${ordinaryOnly ? "ordinary layers only" : "no layers"}, in every easy tool`, async ({ page, backend }) => {
    seed(backend, ordinaryOnly ? [ordinary()] : []);
    await ready(page);
    const before = await checkpoint(page, backend);
    for (const name of ["美颜", "滤镜", "消除", "文字"]) {
      await chooseTool(page, name);
      await expect(summary(page)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "到专业模式调整", exact: true })).toHaveCount(0);
      await expect(portrait(page)).toHaveCount(0);
    }
    await unchanged(page, backend, before);
    expect(backend.histories.p1).toHaveLength(1);
  });
}

for (const status of ["empty", "disabled", "zero"] as const) {
  test(`R38 ${status} retained layer is visible without an applied-effect claim`, async ({ page, backend }) => {
    const layer = colorDetail("teeth", status, status !== "disabled", status !== "empty");
    if (status === "zero") layer.params = zeroColor();
    seed(backend, [layer]);
    await ready(page);
    const before = await checkpoint(page, backend);
    await expect(summary(page)).toHaveAttribute("aria-label", "已保留的专业人像细节");
    await expect(summary(page)).toBeVisible();
    await expect(picker(page).locator("option")).toHaveCount(1);
    await expect(picker(page).locator("option")).toHaveText(status === "empty" ? emptyStatus : status === "disabled" ? /停用|禁用/ : /(?:强度.*(?:零|0)|(?:零|0).*强度)/);
    await expect(summary(page)).not.toContainText(noEffectClaim);
    await handoff(page, layer.id);
    await unchanged(page, backend, before);
    if (status === "empty") await expect(portrait(page).getByTestId("portrait-detail-empty")).toBeVisible();
    if (status === "disabled") {
      await expect(page.getByRole("region", { name: "局部柔肤", exact: true }).getByLabel("启用当前蒙版", { exact: true })).not.toBeChecked();
    }
  });
}

test("R38 every retained layer, including duplicates, stays available across other easy tools", async ({ page, backend }) => {
  const layers = mixedLayers();
  seed(backend, layers);
  await ready(page);
  const before = await checkpoint(page, backend);
  const details = layers.slice(1);
  await expect(picker(page).locator("option")).toHaveCount(details.length);
  expect(await picker(page).locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value))).toEqual(details.map(layer => layer.id));
  for (const [index, label] of ["牙齿净白", "牙齿净白", "眼睛提亮", "腮红上色"].entries())
    await expect(picker(page).locator("option").nth(index)).toContainText(`${label} ${index + 1}`);
  await expect(picker(page).locator("option").nth(0)).toHaveText(emptyStatus);
  await expect(picker(page).locator("option").nth(1)).toHaveText(/停用/);
  await expect(picker(page).locator("option").nth(2)).toHaveText(/保留.*参数/);
  await expect(summary(page)).toContainText(/4\s*个/);
  for (const name of ["滤镜", "消除", "文字", "美颜"]) {
    await chooseTool(page, name);
    await expect(summary(page)).toBeVisible();
    await expect(picker(page).locator("option")).toHaveCount(4);
    await expect(summary(page)).not.toContainText(noEffectClaim);
    await expect(portrait(page)).toHaveCount(0);
  }
  await unchanged(page, backend, before);
  // Target a non-first duplicate before checking another kind: selection must
  // resolve the actual layer ID, not merely the portrait kind or ordinal.
  for (const id of [details[1]!.id, details[3]!.id]) {
    const retained = await checkpoint(page, backend);
    await handoff(page, id);
    await unchanged(page, backend, retained);
    await switchMode(page, "creative");
  }
});

for (const condition of ["collapsed inspector", "open AI assistant"] as const) {
  test(`R38 handoff reopens ${condition}, preserves query and non-empty undo/redo history, and focuses the layer`, async ({ page, backend }) => {
    const layer = colorDetail("eyes", "handoff");
    seed(backend, [ordinary(), layer]);
    await ready(page, "studio");
    await page.getByRole("button", { name: "人像精修", exact: true }).click();
    await detailPicker(page).selectOption(layer.id);
    await portrait(page).getByTestId("portrait-detail-view").click();
    const original = (await state(page)).document.recipe;
    await input(portrait(page).getByTestId("portrait-detail-exposureEv"), .46);
    const changedOnce = (await state(page)).document.recipe;
    await input(portrait(page).getByTestId("portrait-detail-contrast"), .31);
    const changedTwice = (await state(page)).document.recipe;
    const controls = page.getByRole("region", { name: "局部柔肤", exact: true });
    await controls.getByRole("button", { name: "撤销草稿操作", exact: true }).click();
    await expect.poll(async () => (await state(page)).document.recipe).toEqual(changedOnce);
    if (condition === "collapsed inspector") {
      await page.getByRole("button", { name: "收起编辑面板", exact: true }).click();
      await expect(page.getByRole("complementary", { name: "编辑面板", exact: true })).toHaveCount(0);
    } else {
      await page.locator(".app-header").getByRole("button", { name: "AI 助手", exact: true }).click();
      await expect(page.getByTestId("assistant-generate")).toBeVisible();
    }
    await switchMode(page, "creative");
    // Hash navigation is a real router transition and retains the mounted editor.
    await page.goto("/#/creative/project?photoId=p1&r38=keep&tag=first&tag=second");
    await expect(summary(page)).toBeVisible();
    const before = await checkpoint(page, backend);
    expect(before.document.canUndo).toBe(true);
    expect(before.document.canRedo).toBe(true);
    await handoff(page, layer.id, condition === "open AI assistant");
    await unchanged(page, backend, before);
    await controls.getByRole("button", { name: "重做草稿操作", exact: true }).click();
    await expect.poll(async () => (await state(page)).document.recipe).toEqual(changedTwice);
    await controls.getByRole("button", { name: "撤销草稿操作", exact: true }).click();
    await expect.poll(async () => (await state(page)).document.recipe).toEqual(changedOnce);
    await controls.getByRole("button", { name: "撤销草稿操作", exact: true }).click();
    await expect.poll(async () => (await state(page)).document.recipe).toEqual(original);
    await controls.getByRole("button", { name: "重做草稿操作", exact: true }).click();
    await expect.poll(async () => (await state(page)).document.recipe).toEqual(changedOnce);
    await controls.getByRole("button", { name: "重做草稿操作", exact: true }).click();
    await expect.poll(async () => (await state(page)).document.recipe).toEqual(changedTwice);
    const edited = await checkpoint(page, backend);
    await switchMode(page, "creative");
    await unchanged(page, backend, edited);
    await expect(summary(page)).toBeVisible();
    expect(backend.histories.p1).toHaveLength(1);
    expect(backend.writes.filter(write => write.path.endsWith("/revisions"))).toHaveLength(0);
  });
}

test("R38 handoff preserves active crop, eraser tool and hidden mask overlay", async ({ page, backend }) => {
  const layer = blush();
  seed(backend, [layer]);
  await ready(page, "studio");
  await page.getByRole("button", { name: "人像精修", exact: true }).click();
  await detailPicker(page).selectOption(layer.id);
  await page.getByRole("region", { name: "局部柔肤", exact: true }).getByRole("button", { name: "橡皮擦", exact: true }).click();
  await page.getByRole("region", { name: "照片画布", exact: true }).getByLabel("显示橙色叠加", { exact: true }).uncheck();
  await portrait(page).getByTestId("portrait-detail-view").click();
  await switchMode(page, "creative");
  await chooseTool(page, "裁剪");
  await tools(page).locator(".geometry-controls").getByRole("button", { name: "裁剪", exact: true }).click();
  const before = await checkpoint(page, backend);
  expect(before.document.cropEditing).toBe(true);
  expect(await state(page)).toMatchObject({ tool: "erase", showOverlay: false });
  await handoff(page, layer.id);
  await unchanged(page, backend, before);
  await expect(page.getByRole("button", { name: "完成裁剪", exact: true })).toBeVisible();
});

test("R38 normal accordion and explicit manual entries still enter editing after a handoff", async ({ page, backend }) => {
  const layer = blush();
  seed(backend, [layer]);
  await ready(page);
  const before = await checkpoint(page, backend);
  await handoff(page, layer.id);
  await unchanged(page, backend, before);
  const heading = page.getByRole("button", { name: "人像精修", exact: true });
  await heading.click();
  await heading.click();
  await expect.poll(async () => (await state(page)).editing).toBe(true);
  await expect(page.getByRole("region", { name: "照片画布", exact: true }).getByTestId("brush-overlay")).toBeVisible();
  await portrait(page).getByTestId("portrait-detail-view").click();
  await expect.poll(async () => (await state(page)).editing).toBe(false);
  await portrait(page).getByTestId("portrait-detail-edit-range").click();
  await expect.poll(async () => (await state(page)).editing).toBe(true);
  await input(portrait(page).getByTestId("portrait-detail-amount"), .55);
  const edited = (await state(page)).document.recipe;
  expect(edited.localAdjustments[0]).toEqual({ ...layer, params: { ...layer.params, amount: .55 } });
  await undoRedo(page, page.getByRole("region", { name: "局部柔肤", exact: true }), before.document.recipe, edited);
  await portrait(page).getByTestId("portrait-detail-view").click();
  await portrait(page).getByTestId("portrait-detail-add-teeth").click();
  await expect.poll(async () => (await state(page)).document.recipe.localAdjustments.length).toBe(2);
  expect((await state(page)).selectedId).toMatch(/^manual-portrait-teeth-/);
  await expect.poll(async () => (await state(page)).editing).toBe(true);
  await expect(page.getByRole("region", { name: "照片画布", exact: true }).getByTestId("brush-overlay")).toBeVisible();
  await expect(portrait(page).getByTestId("portrait-detail-empty")).toBeVisible();
  expect(backend.writes.filter(write => write.path.endsWith("/revisions"))).toHaveLength(0);
});

test("R38 handoff drops an unfinished UI-only lasso without changing the saved draft", async ({ page, backend }) => {
  const layer = blush();
  seed(backend, [layer]);
  await ready(page);
  await chooseTool(page, "圈选");
  await page.getByRole("button", { name: /圈出要调整的地方/ }).click();
  await expect.poll(async () => (await state(page)).pendingLassoId).not.toBe("");
  const pending = (await state(page)).pendingLassoId;
  expect(pending).not.toBe("");
  const before = await checkpoint(page, backend);
  expect(before.document.recipe.localAdjustments.some(item => item.id === pending)).toBe(false);
  await handoff(page, layer.id);
  await unchanged(page, backend, before);
  expect((await state(page)).pendingLassoId).toBe("");
});

test("R38 returned easy mode can edit filters, point repair and text, undo/redo, explicitly save and export (HTTP only)", async ({ page, backend }) => {
  const detail = blush();
  seed(backend, [colorDetail("teeth", "keep-empty", true, false), detail]);
  await ready(page);
  await handoff(page, detail.id);
  await input(portrait(page).getByTestId("portrait-detail-amount"), .47);
  await input(portrait(page).getByTestId("portrait-detail-color"), "#a85c72");
  const professional = await checkpoint(page, backend);
  await switchMode(page, "creative");
  await unchanged(page, backend, professional);
  const retainedDetails = professional.document.recipe.localAdjustments;

  await chooseTool(page, "滤镜");
  const looks = page.getByRole("region", { name: "滤镜与调色建议", exact: true });
  await looks.getByRole("button", { name: "暖调日光", exact: true }).click();
  await looks.getByLabel("滤镜强度数值", { exact: true }).fill("35");
  await expect.poll(async () => (await state(page)).document.recipe.colorNodes).not.toEqual(professional.document.recipe.colorNodes);
  const filtered = (await state(page)).document.recipe;
  expect({ ...filtered, colorNodes: [] }).toEqual({ ...professional.document.recipe, colorNodes: [] });
  await expect(summary(page)).toBeVisible();
  await looks.getByRole("button", { name: "撤销本次滤镜", exact: true }).click();
  await expect.poll(async () => (await state(page)).document.recipe).toEqual(professional.document.recipe);
  await looks.getByRole("button", { name: "暖调日光", exact: true }).click();
  await looks.getByLabel("滤镜强度数值", { exact: true }).fill("35");
  await expect.poll(async () => (await state(page)).document.recipe).toEqual(filtered);
  await looks.getByRole("button", { name: "完成滤镜", exact: true }).click();

  await chooseTool(page, "消除");
  const repair = page.getByTestId("easy-repair");
  await repair.getByTestId("repair-new").click();
  await expect.poll(async () => (await state(page)).document.recipe.localAdjustments.length).toBe(3);
  await repair.getByTestId("repair-sample").click();
  const frame = page.getByTestId("mask-image-frame");
  await expect(frame).toBeVisible();
  await expect.poll(() => page.locator(".original-pane img").evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  const bounds = await frame.boundingBox();
  expect(bounds).toBeTruthy();
  // Left of the right-side tool tray, inside the original image.
  await page.mouse.click(bounds!.x + bounds!.width * .3, bounds!.y + bounds!.height * .35);
  await expect(repair.getByTestId("repair-sample")).toHaveAttribute("aria-pressed", "false");
  await expect(repair.getByTestId("repair-result")).toBeEnabled();
  const sampled = (await state(page)).document.recipe;
  const repairLayer = sampled.localAdjustments.at(-1)!;
  expect(repairLayer.kind).toBe("LOCAL_HEAL");
  if (repairLayer.kind !== "LOCAL_HEAL") throw new Error("Expected point-repair layer");
  expect(Math.abs(repairLayer.params.sourceOffsetX) + Math.abs(repairLayer.params.sourceOffsetY)).toBeGreaterThan(.01);
  await input(repair.getByLabel("修补强度", { exact: true }), 37);
  const repaired = (await state(page)).document.recipe;
  expect(repaired.localAdjustments.at(-1)).toEqual({ ...repairLayer, params: { ...repairLayer.params, amount: .37 } });
  expect(repaired.localAdjustments.slice(0, 2)).toEqual(retainedDetails);
  await undoRedo(page, repair, sampled, repaired);
  await repair.getByTestId("repair-result").click();
  await expect(summary(page)).toBeVisible();

  await chooseTool(page, "文字");
  const overlays = page.getByRole("region", { name: "文字与内置贴纸", exact: true });
  await overlays.getByTestId("overlay-add-text").click();
  const withText = (await state(page)).document.recipe;
  await overlays.getByTestId("overlay-text").fill("R38 人像细节保留");
  const finalRecipe = (await state(page)).document.recipe;
  expect(finalRecipe.overlays.at(-1)).toMatchObject({ kind: "TEXT", text: "R38 人像细节保留" });
  await undoRedo(page, overlays, withText, finalRecipe);
  // Continue the existing filter session's history through the shared undo UI.
  expect(finalRecipe.localAdjustments).toEqual(repaired.localAdjustments);
  expect(finalRecipe.colorNodes).toEqual(filtered.colorNodes);
  await expect(summary(page)).toBeVisible();
  await settled(page);
  expect(backend.histories.p1).toHaveLength(1);
  expect(backend.writes.filter(write => write.path.endsWith("/revisions"))).toHaveLength(0);
  expect(backend.writes.filter(write => write.path === "/export-batches")).toHaveLength(0);
  const beforeRoundTrip = await checkpoint(page, backend);
  await handoff(page, detail.id);
  await expect(portrait(page).getByTestId("portrait-detail-amount")).toHaveValue("0.47");
  await expect(portrait(page).getByTestId("portrait-detail-color")).toHaveValue("#a85c72");
  await unchanged(page, backend, beforeRoundTrip);
  await switchMode(page, "creative");
  await page.getByRole("button", { name: "保存版本", exact: true }).click();
  await expect(page.locator(".save-status")).toHaveText("已保存");
  expect(backend.histories.p1).toHaveLength(2);
  expect(backend.writes.filter(write => write.path === "/photos/p1/revisions")).toHaveLength(1);
  expect(backend.photos.p1!.currentRevision!.recipe).toEqual(finalRecipe);
  const revisionId = backend.photos.p1!.currentRevisionId;
  await page.reload();
  await expect(summary(page)).toBeVisible();
  await settled(page);
  expect((await state(page)).document.recipe).toEqual(finalRecipe);
  await page.locator(".export-button").click();
  await page.getByLabel("文件格式").selectOption("PNG");
  await page.getByRole("button", { name: "开始导出", exact: true }).click();
  await expect.poll(() => backend.writes.filter(write => write.path === "/export-batches").length).toBe(1);
  expect(backend.writes.find(write => write.path === "/export-batches")!.body.items).toEqual([{ photoId: "p1", revisionId }]);
  expect(backend.writes.find(write => write.path === "/export-batches")!.body.options.format).toBe("PNG");
  await expect(page.getByRole("link", { name: "下载 PNG", exact: true }).first()).toBeVisible();
  expect(backend.photos.p1!.currentRevision!.recipe).toEqual(finalRecipe);
  expect(backend.writes.filter(write => write.path.endsWith("/revisions"))).toHaveLength(1);
  // No download/pixel comparison: the link points to the fixture image only.
});

for (const otherHasDetail of [false, true]) {
  test(`R38 cross-photo navigation isolates ${otherHasDetail ? "different retained layers" : "a photo with no detail"}`, async ({ page, backend }) => {
    const first = blush(), second = colorDetail("eyes", "p2");
    seed(backend, [first]);
    seed(backend, otherHasDetail ? [ordinary(), second] : [ordinary()], "p2");
    const untouchedSecond = structuredClone(backend.photos.p2!.currentRevision!.recipe);
    await ready(page);
    await handoff(page, first.id);
    await input(portrait(page).getByTestId("portrait-detail-amount"), .53);
    await switchMode(page, "creative");
    const firstBefore = await checkpoint(page, backend);
    const filmstrip = page.getByRole("region", { name: "照片胶片栏", exact: true });
    await filmstrip.getByRole("button", { name: "打开 光影练习.png", exact: true }).click();
    await expect(page).toHaveURL(/#\/creative\/project\?photoId=p2$/);
    await settled(page);
    expect((await state(page)).document.recipe).toEqual(untouchedSecond);
    expect((await state(page)).document.canUndo).toBe(false);
    expect((await state(page)).document.canRedo).toBe(false);
    const secondBefore = await checkpoint(page, backend);
    if (otherHasDetail) {
      await expect(picker(page)).toHaveValue(second.id);
      await expect(picker(page).locator("option")).toHaveCount(1);
      await expect(summary(page)).not.toContainText("腮红");
      await handoff(page, second.id);
      await unchanged(page, backend, secondBefore);
      await switchMode(page, "creative", "p2");
    } else {
      await expect(summary(page)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "到专业模式调整", exact: true })).toHaveCount(0);
    }
    await filmstrip.getByRole("button", { name: "打开 人像练习.png", exact: true }).click();
    await expect(picker(page)).toHaveValue(first.id);
    await expect(picker(page).locator("option")).toHaveCount(1);
    await handoff(page, first.id);
    await expect(portrait(page).getByTestId("portrait-detail-amount")).toHaveValue("0.53");
    await unchanged(page, backend, firstBefore);
    expect(backend.photos.p2!.currentRevision!.recipe).toEqual(untouchedSecond);
    expect(backend.histories.p1).toHaveLength(1);
    expect(backend.histories.p2).toHaveLength(1);
  });
}
