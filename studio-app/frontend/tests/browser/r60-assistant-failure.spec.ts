import { test, expect } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import { readDraft } from "./face-detection.fixture";

// Browser integration with injected HTTP job failure; not a real font/model test.
for (const mode of ["studio", "creative"]) {
  test(`R60 ${mode}: failed assistant candidate stays isolated and can be regenerated`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback());
    const backend = await mockBackend(page);
    await page.route(url => ["/api/v1/projects/project/albums", "/api/v1/projects/project/background-sources"].includes(url.pathname), route => route.fulfill({ json: { data: { items: [] } } }));
    let injectFailure = true;
    await page.route(/\/api\/v1\/jobs\/[^/]+$/, async route => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
      const job = backend.jobs[id];
      if (!job?.request.draftHash || !injectFailure) return route.fallback();
      await route.fulfill({ json: { data: { ...job, state: "FAILED", errorCode: "SYSTEM_FONT_UNAVAILABLE", artifacts: [], errorDetails: { message: "private-worker-path-must-not-render" } } } });
    });
    await page.goto(`/#/${mode}/project?photoId=p1`);
    await expect.poll(() => page.locator(".result-pane img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    const initial = await readDraft(page);
    await page.locator(".app-header").getByRole("button", { name: "AI 助手", exact: true }).click();
    await page.getByTestId("assistant-generate").click();
    await expect(page.getByTestId("assistant-status")).toContainText("系统字体");
    await expect(page.getByTestId("assistant-status")).toContainText("候选未写入草稿");
    await expect(page.getByTestId("assistant-status")).not.toContainText("private-worker-path");
    await expect(page.getByTestId("assistant-apply")).toBeDisabled();
    await expect(page.getByTestId("assistant-preview")).toHaveCount(0);
    expect(await readDraft(page)).toEqual(initial);
    expect(backend.histories.p1).toHaveLength(1);
    injectFailure = false;
    await page.getByTestId("assistant-generate").click();
    await expect(page.getByTestId("assistant-apply")).toBeEnabled();
    await expect(page.getByTestId("assistant-preview")).toBeVisible();
    expect(await readDraft(page)).toEqual(initial);
    await page.getByTestId("assistant-apply").click();
    await expect(page.getByTestId("assistant-status")).toContainText("方案已写入草稿");
    await expect.poll(() => readDraft(page)).not.toEqual(initial);
    await page.locator(".assistant-panel").getByLabel("撤销草稿操作", { exact: true }).click();
    await expect.poll(() => readDraft(page)).toEqual(initial);
    expect(backend.histories.p1).toHaveLength(1);
    expect(backend.writes.filter(write => write.path.endsWith("/revisions"))).toHaveLength(0);
    expect(errors).toEqual([]);
  });
}
