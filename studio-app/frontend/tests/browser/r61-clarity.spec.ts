import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import { readDraft } from "./face-detection.fixture";
import { clone } from "../../src/domain/recipe";
import type { Recipe } from "../../src/api/types";

// Real Vue UI + backend.fixture HTTP mocks. Static fixture images do not verify
// real worker execution, protected-clarity pixels, performance, or export quality.
const METHOD = "CLARITY_PROTECTED_V1";
type Mode = "studio" | "creative";
type Capability = "READY" | "UNAVAILABLE" | "MISSING";
type Backend = Awaited<ReturnType<typeof mockBackend>>;
const panel = (page: Page) => page.getByRole("region", { name: "细节增强", exact: true });
const toggle = (page: Page) => panel(page).getByTestId("clarity-protection-toggle");
const range = (page: Page) => panel(page).getByTestId("detail-clarity-range");
const previews = (backend: Backend) => backend.writes.filter(w => w.path === "/photos/p1/draft-previews");
const observations = new WeakMap<Page, { backend: Backend; initial: Recipe; errors: string[]; capability: Capability }>();

async function openPanel(page: Page, mode: Mode) {
  await page.getByRole("button", { name: mode === "studio" ? "细节增强" : "细节", exact: true }).click();
  await expect(range(page)).toBeVisible();
}

async function setup(page: Page, mode: Mode, capability: Capability = "READY", amount = 0, protectedMethod = false) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // Reject API requests that escape the fixture; never reach a real backend.
  await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback());
  const backend = await mockBackend(page);
  const recipe = backend.photos.p1!.currentRevision!.recipe;
  recipe.detail.clarity = amount;
  if (protectedMethod) recipe.detail.clarityMethod = METHOD;
  else delete recipe.detail.clarityMethod;
  const initial = clone(recipe);
  observations.set(page, { backend, initial, errors, capability });
  await page.route("**/api/v1/system/capabilities", route => route.fulfill({
    json: { data: { tools: capability === "MISSING" ? [] : [{
      toolId: METHOD, implementationState: "IMPLEMENTED", availability: capability,
      reason: capability === "READY" ? "" : "保护细节服务未就绪（HTTP fixture）",
    }], worker: {} }, requestId: "r61-http-fixture" },
  }));
  await page.route(url => ["/api/v1/projects/project/albums", "/api/v1/projects/project/background-sources"].includes(url.pathname),
    route => route.fulfill({ json: { data: { items: [] } } }));
  await page.goto(`/#/${mode}/project?photoId=p1`);
  await expect.poll(() => page.locator(".result-pane img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await openPanel(page, mode);
  await expect(page.getByTestId("preview-quality")).toHaveValue("FAST");
  return backend;
}

async function expectAmount(page: Page, mode: Mode, amount: number) {
  await expect(range(page)).toHaveValue(String(amount));
  if (mode === "studio") {
    await expect(panel(page).getByTestId("detail-clarity")).toHaveValue(String(amount));
    await expect(panel(page).getByTestId("detail-clarity-value")).toHaveCount(0);
  } else {
    await expect(panel(page).getByTestId("detail-clarity")).toHaveCount(0);
    await expect(panel(page).getByTestId("detail-clarity-value")).toHaveText(`${Math.round(amount * 100)}%`);
    await expect(range(page)).toHaveAttribute("aria-valuetext", `${Math.round(amount * 100)}%`);
  }
}

async function expectDraft(page: Page, amount: number, protectedMethod: boolean) {
  await expect.poll(async () => {
    const recipe = await readDraft(page);
    return recipe ? { amount: recipe.detail.clarity, method: recipe.detail.clarityMethod,
      hasMethod: Object.hasOwn(recipe.detail, "clarityMethod") } : null;
  }).toEqual({ amount, method: protectedMethod ? METHOD : undefined, hasMethod: protectedMethod });
}

async function expectPreview(page: Page, backend: Backend, after: number, amount: number, protectedMethod: boolean, quality: "FAST" | "EXACT") {
  await expect.poll(() => previews(backend).length).toBeGreaterThan(after);
  const write = previews(backend).at(-1)!;
  expect(write.body.recipe.detail.clarity).toBe(amount);
  expect(write.body.recipe.detail.clarityMethod).toBe(protectedMethod ? METHOD : undefined);
  expect(Object.hasOwn(write.body.recipe.detail, "clarityMethod")).toBe(protectedMethod);
  expect(write.body.previewQuality).toBe(quality);
  expect(write.body.basisRevisionId).toBe("p1-r0");
  expect(write.body.draftHash).toMatch(/^[a-f0-9]{64}$/);
  expect(write.headers["x-studio-nonce"]).toBe("fixture-nonce");
  await expect(page.getByTestId("preview-quality-current")).toHaveText(`当前：${quality === "EXACT" ? "精确" : "快速"}`);
  await expect(page.getByTestId("preview-quality")).toHaveValue("FAST");
  await expect(page.getByTestId("protected-clarity-preview-note")).toHaveCount(protectedMethod && amount > 0 ? 1 : 0);
}

// Dispatch input only: no change, blur, Apply, or Save is needed for a draft.
async function inputAmount(page: Page, amount: number) {
  await range(page).evaluate((el: HTMLInputElement, value) => {
    el.value = String(value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, amount);
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
}

// Record the actual requests and check that UI-only operations never save a revision.
test.afterEach(async ({ page }, testInfo) => {
  const state = observations.get(page);
  if (!state) return;
  await testInfo.attach("http-mock-evidence", { contentType: "application/json", body: Buffer.from(JSON.stringify({
    scope: "HTTP mock via backend.fixture; no real worker or pixel-quality verification",
    capability: state.capability, initialRecipe: state.initial, finalDraft: await readDraft(page),
    writes: state.backend.writes, pageErrors: state.errors,
  }, null, 2)) });
  expect(state.errors).toEqual([]);
  expect(state.backend.histories.p1).toHaveLength(1);
  expect(state.backend.photos.p1!.currentRevision!.recipe).toEqual(state.initial);
  expect(state.backend.writes.filter(w => w.path.endsWith("/revisions"))).toHaveLength(0);
  expect(state.backend.writes.filter(w => w.path.endsWith("/current-revision"))).toHaveLength(0);
});

for (const mode of ["studio", "creative"] as const) {
  test(`R61 ${mode}: live slider, method history, protected EXACT and zero FAST without Apply`, async ({ page }, testInfo) => {
    const backend = await setup(page, mode);
    await expect(toggle(page)).toBeEnabled();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(toggle(page)).toHaveText(mode === "studio" ? "清晰度 · 保护细节 · 开启" : "自然纹理 · 开启");
    await expectAmount(page, mode, 0);
    let count = previews(backend).length;
    await inputAmount(page, .37);
    await expectDraft(page, .37, false);
    await expectAmount(page, mode, .37);
    await expectPreview(page, backend, count, .37, false, "FAST");
    count = previews(backend).length;
    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    await expectDraft(page, .37, true);
    await expectPreview(page, backend, count, .37, true, "EXACT");
    const beforeDrag = await readDraft(page);
    await range(page).scrollIntoViewIfNeeded();
    const box = (await range(page).boundingBox())!;
    count = previews(backend).length;
    // Native pointer input, held down until draft AND HTTP preview have updated.
    await page.mouse.move(box.x + box.width * .37, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .68, box.y + box.height / 2);
    let dragged = 0;
    try {
      dragged = Number(await range(page).inputValue());
      expect(dragged).toBeGreaterThan(.5);
      await expectDraft(page, dragged, true);
      await expectAmount(page, mode, dragged);
      await expectPreview(page, backend, count, dragged, true, "EXACT");
      await capture(page, testInfo, `${mode}-live-pointer-held`);
    } finally {
      await page.mouse.up();
    }
    const afterDrag = await readDraft(page);
    count = previews(backend).length;
    await panel(page).getByLabel("撤销草稿操作", { exact: true }).click();
    await expect.poll(() => readDraft(page)).toEqual(beforeDrag);
    await expectPreview(page, backend, count, .37, true, "EXACT");
    count = previews(backend).length;
    await panel(page).getByLabel("重做草稿操作", { exact: true }).click();
    await expect.poll(() => readDraft(page)).toEqual(afterDrag);
    await expectPreview(page, backend, count, dragged, true, "EXACT");
    count = previews(backend).length;
    await toggle(page).click();
    await expectDraft(page, dragged, false);
    await expectPreview(page, backend, count, dragged, false, "FAST");
    count = previews(backend).length;
    await panel(page).getByLabel("撤销草稿操作", { exact: true }).click();
    await expect.poll(() => readDraft(page)).toEqual(afterDrag);
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    await expectPreview(page, backend, count, dragged, true, "EXACT");
    count = previews(backend).length;
    await panel(page).getByLabel("重做草稿操作", { exact: true }).click();
    await expectDraft(page, dragged, false);
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await expectPreview(page, backend, count, dragged, false, "FAST");
    count = previews(backend).length;
    await toggle(page).click();
    await expectPreview(page, backend, count, dragged, true, "EXACT");
    count = previews(backend).length;
    await range(page).focus();
    await range(page).press("Home");
    await expectDraft(page, 0, true);
    await expectAmount(page, mode, 0);
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    await expectPreview(page, backend, count, 0, true, "FAST");
    await capture(page, testInfo, `${mode}-zero-disabled-effect-fast`);
  });

  test(`R61 ${mode}: legacy omitted method survives opening, mode switch and unrelated edit`, async ({ page }, testInfo) => {
    const backend = await setup(page, mode, "READY", .28);
    await expectAmount(page, mode, .28);
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    expect(await readDraft(page)).toBeNull();
    expect(previews(backend)).toHaveLength(0);
    await capture(page, testInfo, `${mode}-legacy-ui`);
    const nextMode: Mode = mode === "studio" ? "creative" : "studio";
    await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", {
      name: nextMode === "studio" ? "专业工作室" : "轻松创作", exact: true,
    }).click();
    await openPanel(page, nextMode);
    await expectAmount(page, nextMode, .28);
    await expect(toggle(page)).toHaveText(nextMode === "studio" ? "清晰度 · 保护细节 · 开启" : "自然纹理 · 开启");
    expect(await readDraft(page)).toBeNull();
    expect(previews(backend)).toHaveLength(0);
    const count = previews(backend).length;
    await panel(page).getByTestId("detail-denoise-range").evaluate((el: HTMLInputElement) => {
      el.value = ".12"; el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expectDraft(page, .28, false);
    await expectPreview(page, backend, count, .28, false, "FAST");
    const expected = clone(observations.get(page)!.initial);
    expected.detail.denoise = .12;
    expect(await readDraft(page)).toEqual(expected);
    await capture(page, testInfo, `${nextMode}-legacy-unrelated-edit`);
  });

  for (const capability of ["MISSING", "UNAVAILABLE"] as const) {
    test(`R61 ${mode}: ${capability} service prevents enabling legacy clarity`, async ({ page }, testInfo) => {
      const backend = await setup(page, mode, capability, .21);
      await expect(toggle(page)).toBeDisabled();
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
      await expect(panel(page).getByRole("status").filter({ hasText: /^保护细节服务尚未就绪/ })).toContainText("保护细节服务尚未就绪");
      // Native disabled-button activation cannot alter the recipe.
      await toggle(page).evaluate((el: HTMLButtonElement) => el.click());
      expect(await readDraft(page)).toBeNull();
      const count = previews(backend).length;
      await inputAmount(page, .43);
      await expectDraft(page, .43, false);
      await expectAmount(page, mode, .43);
      await expectPreview(page, backend, count, .43, false, "FAST");
      await expect(toggle(page)).toBeDisabled();
      await capture(page, testInfo, `${mode}-${capability}-cannot-enable`);
    });

    test(`R61 ${mode}: ${capability} service allows disabling previously protected recipe`, async ({ page }, testInfo) => {
      const backend = await setup(page, mode, capability, .34, true);
      await expect(toggle(page)).toBeEnabled();
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
      await expect(panel(page).getByRole("status").filter({ hasText: /^保护细节服务尚未就绪/ })).toContainText("可以关闭后继续使用基础清晰度");
      expect(await readDraft(page)).toBeNull();
      await capture(page, testInfo, `${mode}-${capability}-old-enabled`);
      const count = previews(backend).length;
      await toggle(page).click();
      await expectDraft(page, .34, false);
      await expectAmount(page, mode, .34);
      await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
      await expect(toggle(page)).toBeDisabled();
      await expectPreview(page, backend, count, .34, false, "FAST");
      const expected = clone(observations.get(page)!.initial);
      delete expected.detail.clarityMethod;
      expect(await readDraft(page)).toEqual(expected);
      await capture(page, testInfo, `${mode}-${capability}-old-disabled`);
    });
  }
}


