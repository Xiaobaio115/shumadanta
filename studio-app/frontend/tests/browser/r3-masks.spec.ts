import { test, expect, type Page } from "@playwright/test";
import { mockBackend } from "./backend.fixture";
import { zeroColor } from "../../src/domain/recipe";
import type { Recipe, BrushMask, LocalColor } from "../../src/api/types";
// MOCK HTTP integration: the actual Vue app/canvas and browser pointer events run.
// Worker previews/exports are static fixtures, never evidence of real R3 rendering.
async function draft(page: Page): Promise<Recipe | undefined> { return page.evaluate(() => JSON.parse(localStorage.getItem("tart:draft:p1") || "null")?.recipe); }
async function count(page: Page) { return ((await draft(page))?.localAdjustments[0]?.mask as BrushMask | undefined)?.strokes?.length ?? 0; }
async function setup(page: Page, mode = "studio") {
  await page.context().route("**/api/**", route => new URL(route.request().url()).pathname.startsWith("/api/") ? route.abort() : route.fallback()); // Block any unmatched API; no proxy to 8080.
  const backend = await mockBackend(page);
  await page.context().route(url => ["/api/v1/projects/project/albums", "/api/v1/projects/project/background-sources"].includes(url.pathname), route => route.request().method() === "GET" ? route.fulfill({status:200,json:{data:{items:[]}}}) : route.fallback());
  await page.goto("/#/" + mode + "/project?photoId=p1");
  await expect(page.locator(".result-pane img")).toBeVisible();
  await expect.poll(() => page.locator(".result-pane img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: mode === "studio" ? "蒙版与图层" : "局部光线", exact: true }).click();
  return backend;
}
async function add(page: Page) { await page.getByLabel("添加画笔蒙版", { exact: true }).click(); await expect.poll(async () => (await draft(page))?.localAdjustments.length).toBe(1); await expect(page.getByTestId("mask-image-frame")).toBeVisible(); }
async function rect(page: Page) { const r = await page.getByTestId("mask-image-frame").boundingBox(); expect(r).toBeTruthy(); return r!; }
async function gesture(page: Page, from = [.3,.4], to = [.6,.55], release = true) {
  const r = await rect(page); await page.mouse.move(r.x+r.width*from[0]!,r.y+r.height*from[1]!); await page.mouse.down(); await page.mouse.move(r.x+r.width*to[0]!,r.y+r.height*to[1]!,{ steps: 5 }); if (release) await page.mouse.up();
}
async function overlayAlpha(page: Page, x: number, y: number) { return page.getByTestId("mask-image-frame").getByTestId("brush-overlay").evaluate((el: HTMLCanvasElement, p) => el.getContext("2d")!.getImageData(Math.floor(el.width*p.x),Math.floor(el.height*p.y),1,1).data[3], { x,y }); }

test("R3 live stroke overlay, source coordinates, brush cursor, add/erase and separate undo", async ({page}) => {
  const errors: string[] = []; page.on("pageerror",e => errors.push(e.message));
  await setup(page); await add(page);
  await page.getByLabel("画笔半径数值",{exact:true}).fill("10");
  await page.getByLabel("画笔硬度数值",{exact:true}).fill("100");
  await page.getByLabel("画笔不透明度数值",{exact:true}).fill("50");
  await gesture(page,[.3,.4],[.6,.55],false);
  await expect.poll(() => overlayAlpha(page,.45,.475)).toBe(56);
  expect(await count(page)).toBe(0);
  const r = await rect(page), cursor = await page.getByTestId("brush-cursor").boundingBox();
  expect(cursor!.width).toBeCloseTo(Math.min(r.width,r.height)*.2,0);
  await page.mouse.up(); await expect.poll(() => count(page)).toBe(1);
  const first = ((await draft(page))!.localAdjustments[0]!.mask as BrushMask).strokes[0]!;
  expect(first).toMatchObject({ radius:.1,hardness:1,opacity:.5,mode:"ADD" });
  expect(first.points[0]![0]).toBeCloseTo(.3,2); expect(first.points.at(-1)![1]).toBeCloseTo(.55,2);
  await page.getByRole("button",{name:"放大",exact:true}).click();
  const r2 = await rect(page); await page.mouse.move(r2.x+r2.width*.5,r2.y+r2.height*.5);
  expect((await page.getByTestId("brush-cursor").boundingBox())!.width).toBeCloseTo(Math.min(r2.width,r2.height)*.2,0);
  await page.getByRole("button",{name:"适应",exact:true}).click();
  await page.getByLabel("橡皮擦",{exact:true}).click(); await gesture(page);
  await expect.poll(() => count(page)).toBe(2);
  expect(((await draft(page))!.localAdjustments[0]!.mask as BrushMask).strokes[1]!.mode).toBe("ERASE");
  await expect.poll(() => overlayAlpha(page,.45,.475)).toBe(28);
  await page.getByLabel("撤回最后一笔",{exact:true}).click(); await expect.poll(() => count(page)).toBe(1);
  await page.getByLabel("撤销草稿操作",{exact:true}).click(); await expect.poll(() => count(page)).toBe(2);
  await page.getByLabel("重做草稿操作",{exact:true}).click(); await expect.poll(() => count(page)).toBe(1);
  expect(errors).toEqual([]);
  await page.screenshot({path:test.info().outputPath("brush-studio-dark-1440.png")});
});

test("R3 pointercancel, lost capture, blur, Escape and tool switch cancel half strokes; Space pans", async ({page}) => {
  await setup(page); await add(page);
  for (const action of ["cancel","capture","blur","escape","tool"]) {
    await gesture(page,[.3,.4],[.5,.5],false);
    if (action === "cancel") await page.locator(".canvas-stage").dispatchEvent("pointercancel",{pointerId:1});
    if (action === "capture") await page.locator(".canvas-stage").dispatchEvent("lostpointercapture",{pointerId:1});
    if (action === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    if (action === "escape") await page.keyboard.press("Escape");
    if (action === "tool") await page.getByLabel("画布橡皮擦",{exact:true}).dispatchEvent("click");
    await page.mouse.up(); expect(await count(page)).toBe(0);
    await page.getByLabel("画笔添加",{exact:true}).click();
  }
  await gesture(page,[.3,.4],[.5,.5],false); await page.keyboard.down("Space"); await page.mouse.up();
  expect(await count(page)).toBe(0); const before = await rect(page);
  await gesture(page,[.3,.4],[.4,.5]); await page.keyboard.up("Space");
  expect(await count(page)).toBe(0); expect((await rect(page)).x).toBeGreaterThan(before.x+5);
  await page.getByRole("button",{name:"适应",exact:true}).click(); await gesture(page);
  await expect.poll(() => count(page)).toBe(1);
});

test("R3 local seven numeric inputs and old exposure/feather update without blur", async ({page}) => {
  await setup(page); await page.getByRole("button",{name:"添加椭圆蒙版",exact:true}).click();
  await page.getByLabel("蒙版曝光数值",{exact:true}).fill("1.25");
  await expect.poll(async () => (await draft(page))?.localAdjustments[0]).toMatchObject({exposureEv:1.25});
  await page.getByLabel("蒙版羽化数值",{exact:true}).fill("70");
  await expect.poll(async () => (await draft(page))?.localAdjustments[0]?.mask).toMatchObject({feather:.7});
  await page.getByLabel("启用局部色彩",{exact:true}).click();
  const fields = [["蒙版曝光数值","exposureEv",.8],["局部色温数值","temperatureOffset",.2],["局部色调数值","tint",-.15],["局部对比度数值","contrast",.3],["局部高光数值","highlights",-.4],["局部阴影数值","shadows",.25],["局部饱和度数值","saturation",.1]] as const;
  for (const [label,key,value] of fields) { await page.getByLabel(label,{exact:true}).fill(String(value)); await expect.poll(async () => ((await draft(page))?.localAdjustments[0] as LocalColor)?.params[key]).toBe(value); }
  const before = await draft(page); await page.getByLabel("局部色调数值",{exact:true}).fill("2");
  expect(await draft(page)).toEqual(before); await expect(page.getByRole("region",{name:"手动蒙版",exact:true})).toContainText("−1至1");
});

test("R3 whole brush movement, copy/sort/delete and background reference undo", async ({page}) => {
  await setup(page); await add(page); await gesture(page); await expect.poll(() => count(page)).toBe(1);
  const before = (await draft(page))!.localAdjustments[0]!.mask as BrushMask;
  await page.getByLabel("移动画笔蒙版",{exact:true}).click(); await gesture(page,[.4,.5],[.5,.6]);
  await expect.poll(async () => ((await draft(page))!.localAdjustments[0]!.mask as BrushMask).strokes[0]!.points[0]![0]).toBeCloseTo(.4,2);
  const after = (await draft(page))!.localAdjustments[0]!.mask as BrushMask;
  expect(after.strokes[0]!.radius).toBe(before.strokes[0]!.radius); expect(after.strokes[0]!.points.length).toBe(before.strokes[0]!.points.length);
  const source = (await draft(page))!.localAdjustments[0]!.id;
  await page.getByLabel("启用当前蒙版",{exact:true}).uncheck();
  await page.getByLabel("背景模式",{exact:true}).selectOption("TRANSPARENT");
  await page.getByLabel("复制蒙版",{exact:true}).click();
  await expect.poll(async () => (await draft(page))?.localAdjustments.length).toBe(2);
  const copy = (await draft(page))!.localAdjustments[1]!.id; expect(copy).not.toBe(source);
  expect((await draft(page))!.background.foregroundMaskId).toBe(source);
  await page.getByLabel("上移蒙版",{exact:true}).click(); await expect.poll(async () => (await draft(page))?.localAdjustments[0]?.id).toBe(copy);
  await page.getByLabel("撤销草稿操作",{exact:true}).click(); await expect.poll(async () => (await draft(page))?.localAdjustments[0]?.id).toBe(source);
  await page.getByLabel("当前画布蒙版",{exact:true}).selectOption(source); await page.getByLabel("删除蒙版",{exact:true}).click();
  await expect.poll(async () => (await draft(page))?.background.mode).toBe("KEEP");
  await page.getByLabel("撤销草稿操作",{exact:true}).click(); await expect.poll(async () => (await draft(page))?.background.foregroundMaskId).toBe(source);
  await page.getByLabel("背景模式",{exact:true}).selectOption("SOLID");
  await page.getByLabel("背景颜色十六进制",{exact:true}).fill("#3366aa"); await page.getByLabel("背景颜色十六进制",{exact:true}).press("Tab");
  await expect.poll(async () => (await draft(page))?.background).toMatchObject({mode:"SOLID",color:"#3366AA"});
  await page.getByLabel("背景模式",{exact:true}).selectOption("TRANSPARENT");
  await page.getByRole("button",{name:"完成范围编辑，查看结果",exact:true}).click();
  await expect(page.getByTestId("result-image-frame")).toHaveClass(/canvas-transparency/);
  await expect(page.locator(".canvas-area")).toHaveAttribute("data-canvas-backdrop", "checker");
  await expect(page.getByTestId("result-image-frame")).toHaveCSS("background-image", /gradient/);
  await page.locator(".export-button").click(); await expect(page.getByTestId("export-alpha-note")).toContainText("JPEG");
});

test("R3 single stroke capacity cancels all 257 turning points and accepts next stroke", async ({page}) => {
  await setup(page); await add(page); const r = await rect(page);
  await page.mouse.move(r.x+r.width*.3,r.y+r.height*.4); await page.mouse.down();
  await page.locator(".canvas-stage").evaluate((el,r) => { for(let i=0;i<257;i++) el.dispatchEvent(new PointerEvent("pointermove",{ bubbles:true,pointerId:1,clientX:r.x+r.width*(.3+i*.0005),clientY:r.y+r.height*(.4+(i%2)*.02) })); },r);
  await page.mouse.up(); await expect(page.getByTestId("canvas-mask-status")).toContainText("整笔已取消"); expect(await count(page)).toBe(0);
  await gesture(page); await expect.poll(() => count(page)).toBe(1);
});

test("R3 creative cutout stays simple, studio uses hand-painted background and recovers a shared draft", async ({page}) => {
  const backend = await setup(page,"creative");
  await page.getByRole("button",{name:"换背景",exact:true}).click();
  await expect(page.getByRole("button",{name:/一键抠出人像/})).toBeVisible();
  await expect(page.getByLabel("添加背景画笔选区",{exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"局部光线",exact:true}).click();
  await add(page);
  await expect(page.getByLabel("画笔半径数值",{exact:true})).toBeVisible(); await expect(page.getByLabel("橡皮擦",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"收起工具参数",exact:true}).click();
  await expect(page.locator(".creative-tray")).toBeHidden();
  await expect(page.getByTestId("mask-image-frame")).toBeVisible();
  await gesture(page,[.25,.4],[.45,.5]); await expect.poll(() => count(page)).toBe(1);
  await page.getByRole("button",{name:"局部光线",exact:true}).click();
  await expect(page.getByLabel("画笔半径数值",{exact:true})).toBeVisible();
  const painted = await draft(page);
  await page.getByRole("navigation",{name:"工作模式"}).getByRole("button",{name:"专业工作室",exact:true}).click();
  expect(await draft(page)).toEqual(painted);
  await page.getByRole("button",{name:"蒙版与图层",exact:true}).click();
  await page.getByLabel("背景模式",{exact:true}).selectOption("SOLID");
  await page.getByLabel("编辑背景保留区域",{exact:true}).click();
  await expect(page.getByLabel("画笔不透明度数值",{exact:true})).toBeVisible();
  await page.getByLabel("蒙版曝光数值",{exact:true}).fill(".6");
  await expect.poll(async () => ((await draft(page))?.localAdjustments[0] as LocalColor)?.params.exposureEv).toBe(.6);
  const saved = await draft(page);
  await page.getByRole("navigation",{name:"工作模式"}).getByRole("button",{name:"轻松创作",exact:true}).click();
  expect(await draft(page)).toEqual(saved);
  await page.getByRole("navigation",{name:"工作模式"}).getByRole("button",{name:"专业工作室",exact:true}).click();
  expect(await draft(page)).toEqual(saved);
  await page.reload(); await page.getByRole("button",{name:"恢复草稿",exact:true}).click();
  await page.getByRole("button",{name:"蒙版与图层",exact:true}).click();
  await expect(page.getByLabel("蒙版曝光数值",{exact:true})).toHaveValue("0.6");
  await expect(page.getByLabel("背景模式",{exact:true})).toHaveValue("SOLID");
  await page.getByRole("button",{name:"保存版本",exact:true}).click(); await expect(page.locator(".save-status")).toHaveText("已保存");
  expect(backend.photos.p1!.currentRevision!.recipe).toEqual(saved);
  await page.reload(); await page.getByRole("button",{name:"蒙版与图层",exact:true}).click();
  await expect(page.getByLabel("蒙版曝光数值",{exact:true})).toHaveValue("0.6");
});

test("R3 mode switch cancels half stroke and legacy geometry remains editable after framing", async ({page}) => {
  await setup(page); await add(page); await gesture(page,[.3,.4],[.5,.5],false);
  await page.getByRole("navigation",{name:"工作模式"}).getByRole("button",{name:"轻松创作",exact:true}).dispatchEvent("click");
  await page.mouse.up(); expect(await count(page)).toBe(0);
  await page.getByRole("button",{name:"局部光线",exact:true}).click(); await page.getByRole("button",{name:"添加椭圆蒙版",exact:true}).click();
  await expect(page.getByLabel("当前画布蒙版",{exact:true})).toHaveValue((await draft(page))!.localAdjustments[1]!.id);
  await page.getByRole("button",{name:"完成范围编辑，查看结果",exact:true}).click();
  await page.getByRole("button",{name:"顺时针旋转照片90度",exact:true}).click();
  await page.getByRole("button",{name:"定位并编辑蒙版",exact:true}).click();
  const r = await rect(page); expect(r.width/r.height).toBeCloseTo(342/512,2);
  await expect(page.locator(".mask-handle-move")).toBeVisible();
  await page.locator(".mask-handle-move").focus(); await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await draft(page))?.localAdjustments[1]?.mask).toMatchObject({kind:"RADIAL"});
});

test("R3 creative brush parameters and canvas toolbar remain reachable at narrow widths", async ({page}) => {
  await setup(page,"creative"); await add(page);
  for (const [width,height] of [[1024,768],[390,844]]) {
    await page.setViewportSize({width:width!,height:height!});
    await page.getByLabel("画笔半径数值",{exact:true}).fill("8");
    await page.getByLabel("画笔硬度数值",{exact:true}).fill("75");
    await page.getByLabel("画笔不透明度数值",{exact:true}).fill("60");
    await expect(page.getByLabel("画笔不透明度数值",{exact:true})).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("button",{name:"顺时针旋转照片90度",exact:true}).click();
    await expect.poll(async () => (await draft(page))?.framing.rotateQuarterTurns).toBe(width === 1024 ? 1 : 2);
  }
  await page.screenshot({path:test.info().outputPath("brush-creative-light-390.png")});
});
