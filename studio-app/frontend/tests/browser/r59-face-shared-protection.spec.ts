import { test, expect } from "@playwright/test";
import { mockFaces, openRetouch, detect, readDraft } from "./face-detection.fixture";
// Real Vue/store/UI integration with mocked detection HTTP, not inference quality acceptance.
for (const mode of ["studio", "creative"]) {
  for (const ready of [true, false]) test(`R59 ${mode}: multi-face shared protection capability=${ready}`, async ({page}) => {
    const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
    await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback());
    await mockFaces(page);
    await page.context().route(url => ["/api/v1/projects/project/albums", "/api/v1/projects/project/background-sources"].includes(url.pathname), route => route.fulfill({json:{data:{items:[]}}}));
    await page.route("**/api/v1/system/capabilities", route => route.fulfill({json:{data:{tools:[
      ...["FACE_DETECT", "FACE_PROTECTION"].map(toolId => ({toolId,implementationState:"IMPLEMENTED",availability:"READY",reason:""})),
      {toolId:"SHARED_FACE_PROTECTION",implementationState:"IMPLEMENTED",availability:ready ? "READY" : "UNAVAILABLE",reason:""}
    ],worker:{}}}}));
    await openRetouch(page,mode); await detect(page);
    await page.getByLabel("选择人脸 1",{exact:true}).check();
    await page.getByLabel("选择人脸 2",{exact:true}).check();
    await page.getByRole("button",{name:"创建柔肤选区",exact:true}).click();
    await expect.poll(async () => (await readDraft(page))?.localAdjustments.length).toBe(2);
    const created = (await readDraft(page))!.localAdjustments;
    for (const layer of created) {
      expect(layer.kind).toBe("LOCAL_RETOUCH");
      if (layer.kind !== "LOCAL_RETOUCH") throw new Error("Expected retouch layer");
      if (ready) expect(layer.params.sharedProtection).toEqual({version:1,enabled:true});
      else expect(Object.hasOwn(layer.params,"sharedProtection")).toBe(false);
    }
    await expect(page.getByRole("button",{name:"移动蒙版",exact:true})).toBeVisible();
    await page.getByLabel("撤销草稿操作",{exact:true}).click();
    await expect.poll(async () => (await readDraft(page))?.localAdjustments.length ?? 0).toBe(0);
    await page.getByLabel("重做草稿操作",{exact:true}).click();
    await expect.poll(async () => (await readDraft(page))?.localAdjustments).toEqual(created);
    expect(errors).toEqual([]);
  });
}
