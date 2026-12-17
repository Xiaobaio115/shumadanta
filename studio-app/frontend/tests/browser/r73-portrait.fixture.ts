import { expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";

export async function openPortrait(page: Page, mode: "studio" | "creative" = "studio") {
  const context = page.context();
  // Block unmatched API calls without blocking Vite's /src/api/ modules.
  await context.route("**/api/**", route =>
    new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback());
  const backend = await mockBackend(page);
  await context.route(url => ["/api/v1/projects/project/albums", "/api/v1/projects/project/background-sources"].includes(url.pathname),
    route => route.request().method() === "GET" ? route.fulfill({ json: { data: { items: [] } } }) : route.fallback());
  await context.route("**/api/v1/system/capabilities", route => route.request().method() === "GET"
    ? route.fulfill({ json: { data: { tools: [{ toolId: "PARAMETRIC_RESHAPE", availability: "READY" }], worker: {} } } })
    : route.fallback());
  await page.goto("/#/" + mode + "/project?photoId=p1");
  const image = page.locator(".result-pane img");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: mode === "studio" ? "人像精修" : "美颜", exact: true }).click();
  return backend;
}
