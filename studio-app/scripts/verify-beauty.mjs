import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { root, python } from "./environment.mjs";

const require = createRequire(path.join(root, "frontend/package.json"));
const { chromium, expect } = require("@playwright/test");
const base = "http://127.0.0.1:8080";
const runDir = path.join(root, ".run", "beauty-e2e-" + Date.now());
fs.mkdirSync(runDir, { recursive: true });
const report = { startedAt: new Date().toISOString(), status: "running", runDirectory: path.relative(root, runDir), checks: [], pageErrors: [] };
let launcher, browser, page, logFd;

const api = async route => {
  const response = await fetch(base + "/api/v1" + route, { signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, route);
  return (await response.json()).data;
};
const until = async (fn, timeout = 45000) => {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; } catch (error) { last = error; }
    await delay(200);
  }
  throw new Error("等待超时" + (last ? ": " + last.message : ""));
};
async function check(name, fn) {
  const details = await fn();
  report.checks.push({ name, passed: true, ...(details ? { details } : {}) });
  console.log("通过 · " + name);
}
const stop = () => {
  if (launcher && launcher.exitCode === null) {
    spawnSync("taskkill", ["/PID", String(launcher.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 10000 });
  }
};

try {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", () => reject(new Error("8080 已占用；请先停止正在运行的服务。")));
    server.listen(8080, "127.0.0.1", () => server.close(resolve));
  });
  logFd = fs.openSync(path.join(runDir, "launcher.log"), "a");
  launcher = spawn(process.execPath, [path.join(root, "scripts/start.mjs")], {
    cwd: root, windowsHide: true, stdio: ["ignore", logFd, logFd],
    env: { ...process.env, STUDIO_DATA_DIR: path.join(runDir, "data") },
  });
  await until(async () => { const h = await api("/system/health"); return h.workerOnline && h; }, 90000);
  browser = await chromium.launch({ channel: "msedge", headless: true });
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", error => report.pageErrors.push(error.message));
  page.on("response", response => {
    if (response.status() < 400) return;
    const item = { url: response.url(), status: response.status(), method: response.request().method() };
    const emptyLatest = item.status === 404 && item.method === "GET" && /^\/api\/v1\/photos\/[a-f0-9-]+\/face-(detections|landmarks)$/.test(new URL(item.url).pathname);
    if (emptyLatest) report.expectedCacheMisses = [...(report.expectedCacheMisses ?? []), item];
    else report.failedResponses = [...(report.failedResponses ?? []), item];
  });
  await page.goto(base + "/", { waitUntil: "networkidle" });
  await expect(page.getByRole("button", { name: "新建项目并导入" })).toBeVisible({ timeout: 30000 });

  let projectId, portrait, astronaut;
  const loaded = async () => {
    await expect(page.locator(".result-pane img")).toBeVisible({ timeout: 60000 });
    await expect.poll(() => page.locator(".result-pane img").evaluate(image => image.complete && image.naturalWidth > 1), { timeout: 60000 }).toBe(true);
  };
  const draft = async id => page.evaluate(photoId => JSON.parse(localStorage.getItem("tart:draft:" + photoId) || "null"), id);
  const portraitPanel = async () => {
    const button = page.getByRole("button", { name: "人像精修", exact: true });
    if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  };
  const settlePreview = async () => {
    await expect.poll(() => page.locator(".canvas-badges .spin").count(), { timeout: 120000 }).toBe(0);
    await loaded();
  };
  async function post(route, body, version) {
    const { nonce } = await api("/system/bootstrap");
    const response = await fetch(base + "/api/v1" + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Studio-Nonce": nonce, "Idempotency-Key": randomUUID(), ...(version === undefined ? {} : { "If-Match": '"' + version + '"' }) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    const json = await response.json();
    assert.ok(response.ok, route + ": " + JSON.stringify(json));
    return json.data;
  }
  const finished = id => until(async () => {
    const job = await api("/jobs/" + id);
    if (["FAILED", "CANCELLED"].includes(job.state)) throw new Error(JSON.stringify(job));
    return job.state === "SUCCEEDED" && job;
  }, 180000);
  async function exported(revisionId, name) {
    const batch = await post("/export-batches", { projectId, items: [{ photoId: portrait.id, revisionId }], options: { format: "PNG", quality: 95 } });
    const job = await finished(batch.items[0].jobId);
    const artifact = job.artifacts.find(item => item.role === "EXPORT");
    assert.ok(artifact, "导出产物缺失");
    const response = await fetch(base + artifact.url);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(createHash("sha256").update(bytes).digest("hex"), artifact.sha256);
    const output = path.join(runDir, name + ".png");
    fs.writeFileSync(output, bytes);
    report.downloads = [...(report.downloads ?? []), { path: path.relative(root, output), bytes: bytes.length, sha256: artifact.sha256 }];
    return output;
  }

  await check("导入两张真实公开人像样片", async () => {
    await page.getByRole("button", { name: "新建项目并导入" }).click();
    await page.getByLabel("项目名称").fill("R13 一键自然美颜验收");
    await page.locator("input[type=file]").setInputFiles([
      path.join(root, "verification/r10-samples/NHQ202009150002.png"),
      path.join(root, "assets/samples/astronaut.png"),
    ]);
    await page.getByRole("dialog").getByRole("button", { name: "导入照片", exact: true }).click();
    await expect(page.getByRole("button", { name: "完成", exact: true })).toBeVisible({ timeout: 120000 });
    projectId = (await api("/projects")).items[0].id;
    const photos = await until(async () => {
      const items = (await api("/projects/" + projectId + "/photos")).items;
      return items.length === 2 && items.every(photo => photo.importState === "READY") && items;
    }, 120000);
    portrait = photos.find(photo => photo.displayName === "NHQ202009150002.png");
    astronaut = photos.find(photo => photo.displayName === "astronaut.png");
    assert.ok(portrait && astronaut);
    const caps = await api("/system/capabilities");
    for (const id of ["FACE_LANDMARKS", "FACE_PROTECTION"]) assert.equal(caps.tools.find(tool => tool.toolId === id)?.availability, "READY", id);
    await page.getByRole("button", { name: "完成", exact: true }).click();
    return { projectId, photos: photos.map(photo => photo.displayName) };
  });

  await check("专业模式一键标准美颜：真实定位、肤色取样与保护孔一次性写入草稿", async () => {
    await page.goto(base + "/#/studio/" + projectId + "?photoId=" + portrait.id, { waitUntil: "networkidle" });
    await loaded();
    await portraitPanel();
    await expect(page.getByTestId("beauty-presets")).toBeVisible();
    await expect(page.getByTestId("beauty-balanced")).toBeEnabled({ timeout: 60000 });
    await page.getByTestId("beauty-balanced").click();
    const layer = await until(async () => {
      const value = await draft(portrait.id);
      const item = value?.recipe.localAdjustments?.[0];
      return item?.kind === "LOCAL_RETOUCH" && item.params?.amount === .42 && item;
    }, 180000);
    assert.equal(layer.mask.kind, "PROTECTED_RADIAL");
    assert.equal(layer.mask.features.length, 3);
    assert.equal(layer.params.radius, .01);
    assert.equal(layer.params.detailProtection, .7);
    assert.equal(layer.params.skinRange.enabled, true);
    assert.equal(layer.params.skinRange.tolerance, .09);
    assert.equal(layer.params.skinRange.softness, .5);
    const record = await api("/photos/" + portrait.id + "/face-landmarks");
    assert.equal(record.detection.version, "mediapipe-landmarks-v1");
    const face = record.detection.faces[0];
    const sample = layer.params.skinRange;
    assert.ok(sample.sampleX >= face.x + face.width * .1 && sample.sampleX <= face.x + face.width * .9);
    assert.ok(sample.sampleY >= face.y + face.height * .1 && sample.sampleY <= face.y + face.height * .9);
    await expect(page.getByTestId("beauty-status")).toContainText("标准");
    await expect(page.getByTestId("beauty-status")).toContainText("1 张人脸");
    await expect(page.getByRole("button", { name: "完成范围编辑，查看结果", exact: true })).toHaveCount(0);
    return { amount: .42, radius: .01, detailProtection: .7, sample: [+sample.sampleX.toFixed(4), +sample.sampleY.toFixed(4)], faceBox: [face.x, face.y, face.width, face.height].map(value => +value.toFixed(4)), features: layer.mask.features.length };
  });

  await check("切换精致档在原层更新，不叠加第二个柔肤层", async () => {
    const before = await draft(portrait.id);
    const id = before.recipe.localAdjustments[0].id;
    await page.getByTestId("beauty-polished").click();
    const after = await until(async () => {
      const value = await draft(portrait.id);
      const item = value?.recipe.localAdjustments?.[0];
      return item?.params?.amount === .58 && value;
    }, 30000);
    assert.equal(after.recipe.localAdjustments.length, 1);
    assert.equal(after.recipe.localAdjustments[0].id, id);
    assert.equal(after.recipe.localAdjustments[0].params.radius, .012);
    assert.equal(after.recipe.localAdjustments[0].params.skinRange.tolerance, .11);
    assert.equal(after.recipe.localAdjustments[0].params.skinRange.sampleX, before.recipe.localAdjustments[0].params.skinRange.sampleX);
    await expect(page.getByTestId("beauty-status")).toContainText("精致");
    return { layers: 1, amount: .58 };
  });

  await check("创建与换档各自一步历史，可逐步撤销并完整重做", async () => {
    await page.getByRole("button", { name: "撤销草稿操作" }).first().click();
    await until(async () => (await draft(portrait.id))?.recipe.localAdjustments[0]?.params.amount === .42);
    await page.getByRole("button", { name: "撤销草稿操作" }).first().click();
    await until(async () => ((await draft(portrait.id))?.recipe.localAdjustments.length ?? 0) === 0);
    await page.getByRole("button", { name: "重做草稿操作" }).first().click();
    await until(async () => (await draft(portrait.id))?.recipe.localAdjustments[0]?.params.amount === .42);
    await page.getByRole("button", { name: "重做草稿操作" }).first().click();
    const restored = await until(async () => {
      const value = await draft(portrait.id);
      return value?.recipe.localAdjustments[0]?.params.amount === .58 && value;
    });
    assert.equal(restored.recipe.localAdjustments.length, 1);
    return { undoRedo: "creation-and-switch" };
  });

  await check("保存版本后保护范围与肤色取样持久化", async () => {
    await settlePreview();
    const previous = (await api("/photos/" + portrait.id)).currentRevisionId;
    await page.getByRole("button", { name: "保存版本", exact: true }).click();
    const photo = await until(async () => {
      const current = await api("/photos/" + portrait.id);
      return current.currentRevisionId !== previous && current;
    }, 120000);
    const saved = photo.currentRevision.recipe.localAdjustments[0];
    assert.equal(saved.kind, "LOCAL_RETOUCH");
    assert.equal(saved.mask.kind, "PROTECTED_RADIAL");
    assert.equal(saved.mask.features.length, 3);
    assert.equal(saved.params.amount, .58);
    assert.equal(saved.params.skinRange.enabled, true);
    return { revisionId: photo.currentRevisionId, amount: saved.params.amount };
  });

  await check("正式PNG导出证明柔肤只落在脸部，脸部以外逐像素不变", async () => {
    const photo = await api("/photos/" + portrait.id);
    const saved = photo.currentRevision;
    const reference = JSON.parse(JSON.stringify(saved.recipe));
    reference.localAdjustments = [];
    const plain = (await post("/photos/" + portrait.id + "/revisions", { parentId: saved.id, recipe: reference, label: "R13验收参考：关闭美颜" }, photo.version)).photo;
    const beautyPng = await exported(saved.id, "r13-beauty");
    const plainPng = await exported(plain.currentRevisionId, "r13-reference");
    // The protection ellipse can be a few pixels wider than YuNet\'s detector
    // box, so the affected region is the ellipse itself plus a 1% safety band.
    const mask = saved.recipe.localAdjustments[0].mask;
    const pad = .01;
    const x0 = Math.max(0, mask.x1 - pad), y0 = Math.max(0, mask.y1 - pad);
    const x1 = Math.min(1, mask.x2 + pad), y1 = Math.min(1, mask.y2 + pad);
    const box = [x0, y0, x1 - x0, y1 - y0].map(value => value.toFixed(5)).join(",");
    const result = spawnSync(python, [path.join(root, "scripts/verify-beauty-pixels.py"), beautyPng, plainPng, box], { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const metrics = JSON.parse(result.stdout.trim());
    assert.equal(metrics.status, "passed");
    assert.equal(metrics.outsideMax, 0);
    return metrics;
  });

  await check("轻松模式一键自然美颜在首位，手动柔肤能力保留", async () => {
    await page.goto(base + "/#/creative/" + projectId + "?photoId=" + astronaut.id, { waitUntil: "networkidle" });
    await loaded();
    await page.getByRole("button", { name: "美颜", exact: true }).first().click();
    await expect(page.getByTestId("beauty-presets")).toBeVisible();
    await expect(page.getByRole("button", { name: "一键美颜 自然" })).toBeVisible();
    const presetBox = await page.getByTestId("beauty-presets").boundingBox();
    const manualHeading = page.getByRole("heading", { name: "手动柔肤与五官保护", exact: true });
    await expect(manualHeading).toBeVisible();
    const manualBox = await manualHeading.boundingBox();
    assert.ok(presetBox && manualBox && presetBox.y < manualBox.y, "一键入口应排在手动参数之前");
    await expect(page.getByTestId("beauty-natural")).toBeEnabled({ timeout: 60000 });
    await page.getByTestId("beauty-natural").click();
    const layer = await until(async () => {
      const value = await draft(astronaut.id);
      const item = value?.recipe.localAdjustments?.[0];
      return item?.kind === "LOCAL_RETOUCH" && item.params?.amount === .26 && item;
    }, 180000);
    assert.equal(layer.mask.kind, "PROTECTED_RADIAL");
    assert.equal(layer.params.radius, .008);
    assert.equal(layer.params.detailProtection, .86);
    assert.equal(layer.params.skinRange.tolerance, .07);
    await expect(page.getByTestId("beauty-status")).toContainText("自然");
    await expect(page.getByTestId("beauty-status")).toContainText("1 张人脸");
    return { amount: .26, tools: "easy-first", manualBelowPresets: true };
  });

  await page.screenshot({ path: path.join(runDir, "beauty-final.png"), animations: "disabled" });
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.failedResponses ?? [], []);
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = error.message;
  if (page) await page.screenshot({ path: path.join(runDir, "beauty-failure.png") }).catch(() => {});
  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, "verification", "r13-beauty-e2e.json"), JSON.stringify(report, null, 2));
  await browser?.close().catch(() => {});
  stop();
}
console.log("R13 一键自然美颜真实界面联调：passed");
