import { test, expect } from "@playwright/test";
import { mockFaces, openRetouch, detect, readDraft } from "./face-detection.fixture";
// Real Vue/store/UI integration with mocked detection HTTP, not inference quality acceptance.
for (const mode of ["studio", "creative"]) {
  for (const ready of [true, false]) test(`R72 incremental ${mode}: mutual protection capability=${ready}`, async ({page}) => {
    const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
    await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback());
    await mockFaces(page);
    await page.context().route(url => ["/api/v1/projects/project/albums", "/api/v1/projects/project/background-sources"].includes(url.pathname), route => route.fulfill({json:{data:{items:[]}}}));
    await page.route("**/api/v1/system/capabilities", route => route.fulfill({json:{data:{tools:[
      ...["FACE_DETECT", "FACE_PROTECTION"].map(toolId => ({toolId,implementationState:"IMPLEMENTED",availability:"READY",reason:""})),
      {toolId:"SHARED_FACE_PROTECTION",implementationState:"IMPLEMENTED",availability:ready ? "READY" : "UNAVAILABLE",reason:""}
    ],worker:{}}}}));
    await openRetouch(page,mode); await detect(page);
    for (const index of [1, 2]) {
      await page.getByLabel("选择人脸 " + index, {exact:true}).check();
      await page.getByRole("button",{name:"创建柔肤选区",exact:true}).click();
      await expect.poll(async () => (await readDraft(page))?.localAdjustments.length).toBe(index);
    }
    const pair = (await readDraft(page))!.localAdjustments;
    const flags = async () => (await readDraft(page))!.localAdjustments.map(l => l.kind === "LOCAL_RETOUCH" && !!l.params.sharedProtection?.enabled);
    expect(await flags()).toEqual([false,ready]);
    const apply=page.getByRole("button",{name:"为全部有效人脸层开启相互保护",exact:true});
    if (mode === "studio" && ready) {
      await expect(page.getByText("还有 1 个有效人脸层未避开其他人的五官。")).toBeVisible();
      await apply.click(); await expect.poll(flags).toEqual([true,true]);
      await expect(page.getByText("已开启 2 个有效人脸层的相互保护。")).toBeVisible();
      await page.getByLabel("撤销草稿操作",{exact:true}).click();
      await expect.poll(async () => (await readDraft(page))?.localAdjustments).toEqual(pair);
      await page.getByLabel("重做草稿操作",{exact:true}).click(); await expect.poll(flags).toEqual([true,true]);
    }
    await expect(apply).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
