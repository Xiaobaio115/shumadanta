import { test, expect } from "@playwright/test";
import { mockFaces, openRetouch, detect, readDraft, deferred } from "./face-detection.fixture";
import { faceJob, detection } from "../face-detection.fixture";
import { faceRetouchLayer } from "../../src/domain/face-detection";
import type { FaceDetectionJob, ManualMask } from "../../src/api/types";
// Mock HTTP tests exercise real Vue stores, layout and Edge input. They do not claim model inference quality.
for (const mode of ["studio", "creative"]) test("R8 " + mode + ": original canvas selection, atomic creation, editing and undo", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const backend = await mockFaces(page); await openRetouch(page, mode); await detect(page);
  expect(await readDraft(page)).toBeNull(); expect(backend.writes.filter(w => /draft-previews|revisions/.test(w.path))).toEqual([]);
  expect(backend.state.posts).toEqual([{ photoId: "p1", body: {}, nonce: "fixture-nonce" }]);
  await expect(page.getByLabel("人脸候选列表")).toContainText("置信度 98.0%");
  const frame = await page.getByTestId("mask-image-frame").boundingBox(); const rect = await page.getByRole("button", { name: "画布人脸 1", exact: true }).boundingBox();
  expect(rect!.x - frame!.x).toBeCloseTo(frame!.width * .16, 0); expect(rect!.y - frame!.y).toBeCloseTo(frame!.height * .14, 0);
  expect(rect!.width).toBeCloseTo(frame!.width * .24, 0); expect(rect!.height).toBeCloseTo(frame!.height * .25, 0);
  await page.getByRole("button", { name: "画布人脸 1", exact: true }).click(); await expect(page.getByLabel("选择人脸 1", { exact: true })).toBeChecked();
  await page.getByLabel("选择人脸 2", { exact: true }).check(); expect(await readDraft(page)).toBeNull();
  await page.getByRole("button", { name: "创建柔肤选区", exact: true }).click();
  await expect.poll(async () => (await readDraft(page))?.localAdjustments.length).toBe(2);
  const created = (await readDraft(page))!.localAdjustments; expect(created[0]).toMatchObject({ kind: "LOCAL_RETOUCH", params: { amount: .35, radius: .006, detailProtection: .65 }, mask: { kind: "PROTECTED_RADIAL", version: 1, protection: 1, x1: .16, y1: .14, x2: .4, y2: .39, feather: .5 } });
  await expect(page.getByTestId("face-candidate-overlay")).toHaveCount(0); await expect(page.getByRole("button", { name: "移动蒙版", exact: true })).toBeVisible();
  const move = page.getByRole("button", { name: "移动蒙版", exact: true }), handle = await move.boundingBox();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2); await page.mouse.down(); await page.mouse.move(handle!.x + handle!.width / 2 + 24, handle!.y + handle!.height / 2 + 16, { steps: 4 }); await page.mouse.up();
  await expect.poll(async () => ((await readDraft(page))!.localAdjustments[0]!.mask as ManualMask).x1).toBeGreaterThan(.16);
  const moved = ((await readDraft(page))!.localAdjustments[0]!.mask as ManualMask).x2;
  await page.getByRole("button", { name: "右下缩放", exact: true }).focus(); await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => ((await readDraft(page))!.localAdjustments[0]!.mask as ManualMask).x2).toBeGreaterThan(moved);
  await page.getByLabel("撤销草稿操作", { exact: true }).click(); await page.getByLabel("撤销草稿操作", { exact: true }).click();
  await expect.poll(async () => (await readDraft(page))?.localAdjustments).toEqual(created);
  await page.getByLabel("撤销草稿操作", { exact: true }).click(); await expect.poll(async () => (await readDraft(page))?.localAdjustments.length ?? 0).toBe(0);
  await page.getByLabel("重做草稿操作", { exact: true }).click(); await expect.poll(async () => (await readDraft(page))?.localAdjustments).toEqual(created);
  expect(errors).toEqual([]);
});

test("R8 cropped rotated draft: candidates remain at full-original coordinates and do not require saving", async ({ page }) => {
  await mockFaces(page); await openRetouch(page);
  await page.getByRole("button", { name: "人像精修", exact: true }).click(); await page.getByRole("button", { name: "基础调色", exact: true }).click();
  await page.getByRole("button", { name: "裁剪", exact: true }).click();
  await page.getByLabel("左侧 %", { exact: true }).fill("25"); await page.getByLabel("左侧 %", { exact: true }).press("Tab");
  await page.getByLabel("宽度 %", { exact: true }).fill("50"); await page.getByLabel("宽度 %", { exact: true }).press("Tab");
  await page.getByLabel("顺时针旋转90度", { exact: true }).click();
  const before = await readDraft(page); await page.getByRole("button", { name: "人像精修", exact: true }).click(); await detect(page);
  await expect(page.locator(".crop-box")).toHaveCount(0); await expect(page.locator(".comparison-label")).toHaveText("人脸候选 · 完整原构图");
  expect(await readDraft(page)).toEqual(before);
  await page.getByLabel("选择人脸 1", { exact: true }).check(); await page.getByRole("button", { name: "创建柔肤选区", exact: true }).click();
  await expect.poll(async () => (await readDraft(page))?.localAdjustments.length).toBe(1);
  expect((await readDraft(page))!.localAdjustments[0]!.mask).toMatchObject({ x1: .16, y1: .14, x2: .4, y2: .39 }); expect((await readDraft(page))!.framing).toEqual(before!.framing);
});

for (const mode of ["studio", "creative"]) test("R8 " + mode + ": eight-layer capacity rejects entire selection", async ({ page }) => {
  const backend = await mockFaces(page); backend.histories.p1![0]!.recipe.localAdjustments = Array.from({ length: 7 }, () => ({ ...faceRetouchLayer(detection().faces[0]!), enabled: false }));
  await openRetouch(page, mode); await detect(page); await page.getByLabel("选择人脸 1", { exact: true }).check(); await page.getByLabel("选择人脸 2", { exact: true }).check();
  await expect(page.getByRole("button", { name: "创建柔肤选区", exact: true })).toBeDisabled(); await expect(page.getByRole("region", { name: "人脸检测", exact: true })).toContainText("当前剩余1层"); expect(await readDraft(page)).toBeNull();
  await page.getByLabel("选择人脸 2", { exact: true }).uncheck(); await page.getByRole("button", { name: "创建柔肤选区", exact: true }).click();
  await expect.poll(async () => (await readDraft(page))?.localAdjustments.length).toBe(8);
  await page.getByLabel("撤销草稿操作", { exact: true }).click(); await expect(page.getByTestId("mask-capacity")).toContainText("7/8");
});

test("R8 switches photos while an old poll is in flight", async ({ page }) => {
  const backend = await mockFaces(page), pending = deferred<FaceDetectionJob>(); backend.state.poll = async () => pending.promise;
  await openRetouch(page); await page.getByRole("button", { name: "检测人脸", exact: true }).click(); await expect.poll(() => backend.state.polls.length).toBe(1);
  await page.getByRole("button", { name: "打开 光影练习.png", exact: true }).first().click(); await expect.poll(() => backend.state.queries.includes("p2")).toBe(true);
  pending.resolve(faceJob()); await page.waitForTimeout(900);
  await expect(page.getByLabel("选择人脸 1", { exact: true })).toHaveCount(0); await expect(page.getByTestId("face-candidate-overlay")).toHaveCount(0);
  expect(await readDraft(page, "p1")).toBeNull(); expect(await readDraft(page, "p2")).toBeNull(); expect(backend.state.polls).toHaveLength(1);
});

test("R8 cancel before POST completes cancels its returned job and leaves no draft", async ({ page }) => {
  const backend = await mockFaces(page), pending = deferred<FaceDetectionJob>(); backend.state.create = async () => pending.promise;
  await openRetouch(page); await page.getByRole("button", { name: "检测人脸", exact: true }).click(); await expect.poll(() => backend.state.posts.length).toBe(1);
  await page.getByRole("button", { name: "取消检测", exact: true }).click(); pending.resolve(faceJob("RUNNING")); await expect.poll(() => backend.state.cancellations).toEqual(["faces-1"]);
  await expect(page.getByRole("button", { name: "检测人脸", exact: true })).toBeEnabled(); await expect(page.getByLabel("选择人脸 1", { exact: true })).toHaveCount(0);
  expect(await readDraft(page)).toBeNull(); expect(backend.state.polls).toEqual([]);
});

test("R8 failed task retries through jobs endpoint and empty result remains honest", async ({ page }) => {
  const backend = await mockFaces(page); backend.state.poll = async (id, jobId) => faceJob("FAILED", id, jobId);
  await openRetouch(page); await page.getByRole("button", { name: "检测人脸", exact: true }).click(); await expect(page.getByRole("alert")).toContainText("MODEL_MISSING");
  backend.state.poll = async (id, jobId) => { const result = faceJob("SUCCEEDED", id, jobId); result.detection!.faces = []; return result; };
  await page.getByRole("button", { name: "重试检测", exact: true }).click(); await expect(page.getByRole("region", { name: "人脸检测", exact: true })).toContainText("未检测到人脸");
  expect(backend.state.retries).toEqual(["faces-1"]); expect(backend.state.posts).toHaveLength(1); expect(await readDraft(page)).toBeNull(); await expect(page.getByRole("button", { name: "创建柔肤选区", exact: true })).toHaveCount(0);
});

test("R8 unavailable capability and invalid result never create candidates", async ({ page }) => {
  const backend = await mockFaces(page); backend.state.available = false;
  await page.goto("/#/studio/project?photoId=p1"); await page.getByRole("button", { name: "人像精修", exact: true }).click();
  await expect(page.getByRole("button", { name: "检测人脸", exact: true })).toBeDisabled(); await expect(page.getByTestId("face-unavailable")).toContainText("模型缺失");
  backend.state.available = true; await page.getByRole("button", { name: "重新检查检测能力", exact: true }).click(); await expect(page.getByRole("button", { name: "检测人脸", exact: true })).toBeEnabled();
  backend.state.poll = async () => { const value = faceJob(); value.detection!.sourceSha256 = "f".repeat(64); return value; };
  await page.getByRole("button", { name: "检测人脸", exact: true }).click(); await expect(page.getByRole("alert")).toContainText("原图不一致");
  await expect(page.getByLabel("选择人脸 1", { exact: true })).toHaveCount(0); expect(await readDraft(page)).toBeNull();
});

test("R8 latest restores an active task; unmount stops polling and ignores its late result", async ({ page }) => {
  const backend = await mockFaces(page), pending = deferred<FaceDetectionJob>(); backend.state.latest.set("p1", faceJob("RUNNING")); backend.state.poll = async () => pending.promise;
  await page.goto("/#/studio/project?photoId=p1"); await page.getByRole("button", { name: "人像精修", exact: true }).click();
  await expect(page.getByRole("progressbar", { name: "人脸检测进度" })).toHaveAttribute("value", "0.25"); await expect.poll(() => backend.state.polls.length).toBe(1);
  await page.getByRole("button", { name: "基础调色", exact: true }).click(); pending.resolve(faceJob()); await page.waitForTimeout(1200);
  expect(backend.state.polls).toHaveLength(1); expect(backend.state.posts).toEqual([]); expect(await readDraft(page)).toBeNull(); await expect(page.getByTestId("face-candidate-overlay")).toHaveCount(0);
});

test("R8 new mask and reshape interactions close candidates without losing the result", async ({ page }) => {
  await mockFaces(page); await openRetouch(page); await detect(page);
  await page.getByRole("button", { name: "开始手动液化", exact: true }).click(); await expect(page.getByTestId("face-candidate-overlay")).toHaveCount(0);
  await page.getByRole("button", { name: "查看原图候选", exact: true }).click(); await expect(page.getByTestId("face-candidate-overlay")).toBeVisible(); await expect(page.getByTestId("canvas-reshape-status")).toHaveCount(0);
  await page.getByRole("button", { name: "添加柔肤椭圆", exact: true }).click(); await expect(page.getByRole("button", { name: "移动蒙版", exact: true })).toBeVisible(); await expect(page.getByTestId("face-candidate-overlay")).toHaveCount(0);
  await page.getByRole("button", { name: "查看原图候选", exact: true }).click(); await expect(page.getByRole("button", { name: "移动蒙版", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "画布人脸 1", exact: true }).focus(); await page.keyboard.press("Enter"); await expect(page.getByLabel("选择人脸 1", { exact: true })).toBeChecked();
  await page.keyboard.press("Escape"); await expect(page.getByTestId("face-candidate-overlay")).toHaveCount(0); await expect(page.getByRole("button", { name: "创建柔肤选区", exact: true })).toBeDisabled();
});

test("R8 saving a new baseline clears candidates and ignores an in-flight response", async ({ page }) => {
  const backend = await mockFaces(page); await openRetouch(page); await page.getByRole("button", { name: "添加柔肤椭圆", exact: true }).click();
  await expect.poll(async () => (await readDraft(page))?.localAdjustments.length).toBe(1);
  const pending = deferred<FaceDetectionJob>(); backend.state.poll = async () => pending.promise;
  await page.getByRole("button", { name: "检测人脸", exact: true }).click(); await expect.poll(() => backend.state.polls.length).toBe(1);
  await page.getByRole("button", { name: "保存版本", exact: true }).click(); await expect(page.locator(".save-status")).toHaveText("已保存");
  pending.resolve(faceJob()); await page.waitForTimeout(900); await expect(page.getByLabel("选择人脸 1", { exact: true })).toHaveCount(0);
  expect(backend.photos.p1!.currentRevision!.recipe.localAdjustments).toHaveLength(1); expect(await readDraft(page)).toBeNull();
});

for (const mode of ["studio", "creative"]) test("R9 " + mode + ": visible protection holes, independent drag, cancel, strength and undo", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
  await mockFaces(page); await openRetouch(page, mode); await detect(page);
  await page.getByLabel("选择人脸 1", { exact:true }).check(); await page.getByRole("button", {name:"创建柔肤选区",exact:true}).click();
  const mask = async () => (await readDraft(page))!.localAdjustments[0]!.mask as import("../../src/api/types").ProtectedRadialMask;
  await expect.poll(async () => (await mask()).kind).toBe("PROTECTED_RADIAL");
  await expect(page.locator(".original-pane [data-feature-id]")).toHaveCount(3);
  const original = await mask(); const control = page.locator(".original-pane").getByRole("button",{name:"移动左侧眼眉保护点",exact:true});
  await control.press("ArrowRight"); await expect.poll(async () => (await mask()).features[0]!.x).toBeGreaterThan(original.features[0]!.x);
  expect((await mask()).features.slice(1)).toEqual(original.features.slice(1));
  await page.getByRole("button",{name:"撤销草稿操作",exact:true}).click(); await expect.poll(async () => await mask()).toEqual(original);
  const locate = page.getByRole("button",{name:"定位并编辑蒙版",exact:true}); if (await locate.isVisible()) await locate.click();
  const box = (await control.boundingBox())!; await page.mouse.move(box.x+box.width/2,box.y+box.height/2); await page.mouse.down(); await page.mouse.move(box.x+40,box.y+30,{steps:3}); await page.keyboard.press("Escape"); await page.mouse.up();
  expect(await mask()).toEqual(original);
  await page.getByLabel("五官保护强度数值",{exact:true}).fill("45"); await expect.poll(async () => (await mask()).protection).toBe(.45);
  await page.getByText("左侧眼眉保护范围",{exact:true}).click(); await page.getByLabel("左侧眼眉保护横向半径",{exact:true}).fill("22"); await expect.poll(async () => (await mask()).features[0]!.rx).toBe(.22);
  await page.getByLabel("保护左侧眼眉",{exact:true}).uncheck(); await expect.poll(async () => (await mask()).features[0]!.enabled).toBe(false);
  await page.reload(); await page.getByRole("button",{name:"恢复草稿",exact:true}).click(); await page.getByRole("button",{name:mode === "studio" ? "人像精修" : "美颜",exact:true}).click();
  if (mode === "creative") await page.getByText("手动液化与局部柔肤", { exact: true }).click();
  await expect(page.getByLabel("五官保护强度数值",{exact:true})).toHaveValue("45");
  expect((await mask()).features[0]!.enabled).toBe(false); expect(errors).toEqual([]);
});

test("R9 unavailable protection cannot silently create unprotected retouch", async ({ page }) => {
  const backend = await mockFaces(page); backend.state.protectionAvailable = false;
  await openRetouch(page); await detect(page); await page.getByLabel("选择人脸 1",{exact:true}).check();
  await expect(page.getByRole("button",{name:"创建柔肤选区",exact:true})).toBeDisabled(); expect(await readDraft(page)).toBeNull();
  backend.state.protectionAvailable = true; await page.getByRole("button",{name:"重新检查保护能力",exact:true}).click();
  await expect(page.getByRole("button",{name:"创建柔肤选区",exact:true})).toBeEnabled();
});
