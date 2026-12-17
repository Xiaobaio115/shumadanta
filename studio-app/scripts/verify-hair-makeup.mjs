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
const runDir = path.join(root, ".run", "hair-makeup-e2e-" + Date.now());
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
  const runtimeFiles = ['backend/target/studio-backend-0.1.0.jar', 'worker/requirements.txt', 'worker/requirements-face.txt', 'worker/requirements-landmarks.txt',
    ...fs.readdirSync(path.join(root, 'worker/studio_worker')).filter(n => n.endsWith('.py')).map(n => 'worker/studio_worker/' + n),
    ...fs.readdirSync(path.join(root, 'worker/models')).map(n => 'worker/models/' + n)];
  const hashFile = file => createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest("hex");
  report.runtimeFileHashes = Object.fromEntries(runtimeFiles.map(file => [file, hashFile(file)]));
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
    const item = { url: response.url(), status: response.status() };
    if (response.status() === 404 && response.request().method() === "GET" && /^\/api\/v1\/photos\/[a-f0-9-]+\/face-landmarks$/.test(new URL(response.url()).pathname)) {
      report.expectedCacheMisses = [...(report.expectedCacheMisses ?? []), item];
    } else report.failedResponses = [...(report.failedResponses ?? []), item];
  });
  await page.goto(base + "/", { waitUntil: "networkidle" });
  await expect(page.getByRole("button", { name: "新建项目并导入" })).toBeVisible({ timeout: 30000 });

  let projectId, portrait, astronaut, blank, noHair, smallHair;
  const evidenceDir = path.join(root, "verification/r18-hair-makeup");
  fs.mkdirSync(evidenceDir, { recursive: true });
  report.build = { jarSha256: createHash("sha256").update(fs.readFileSync(path.join(root,"backend/target/studio-backend-0.1.0.jar"))).digest("hex") };
  const loaded = async () => {
    await expect(page.locator(".result-pane img")).toBeVisible({ timeout: 60000 });
    await expect.poll(() => page.locator(".result-pane img").evaluate(image => image.complete && image.naturalWidth > 1), { timeout: 60000 }).toBe(true);
  };
  const draft = async id => page.evaluate(photoId => JSON.parse(localStorage.getItem("tart:draft:" + photoId) || "null"), id);
  const portraitPanel = async () => {
    const button = page.getByRole("button", { name: "手动妆发与修补", exact: true });
    if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  };
  const settlePreview = async () => {
    await expect.poll(() => page.locator(".canvas-badges .spin").count(), { timeout: 120000 }).toBe(0);
    await loaded();
    await expect(page.locator(".canvas-error")).toHaveCount(0);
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
  async function exported(revisionId, name, photoId = portrait.id) {
    const batch = await post("/export-batches", { projectId, items: [{ photoId, revisionId }], options: { format: "PNG", quality: 95 } });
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

  const blankPath = path.join(runDir, "blank.png");
  const generated = spawnSync(python, ["-c", "from PIL import Image; import sys; Image.new('RGB',(256,256),(240,240,240)).save(sys.argv[1])", blankPath], { encoding: "utf8", windowsHide: true });
  assert.equal(generated.status, 0, generated.stderr);
  await check("导入四张真实人像与空白图，使用隔离项目", async () => {
    await page.getByRole("button", { name: "新建项目并导入" }).click();
    await page.getByLabel("项目名称").fill("R18 自动发色验收");
    await page.locator("input[type=file]").setInputFiles([
      path.join(root, "verification/r10-samples/NHQ202009150003.png"),
      path.join(root, "verification/r10-samples/NHQ202009150002.png"),
      path.join(root, "verification/r10-samples/koichi-wakata-portrait_52232657212_o.png"),
      path.join(root, "assets/samples/astronaut.png"), blankPath,
    ]);
    await page.getByRole("dialog").getByRole("button", { name: "导入照片", exact: true }).click();
    await expect(page.getByRole("button", { name: "完成", exact: true })).toBeVisible({ timeout: 120000 });
    projectId = (await api("/projects")).items[0].id;
    const photos = await until(async () => {
      const items = (await api("/projects/" + projectId + "/photos")).items;
      return items.length === 5 && items.every(photo => photo.importState === "READY") && items;
    }, 120000);
    portrait = photos.find(photo => photo.displayName === "NHQ202009150003.png");
    smallHair = photos.find(photo => photo.displayName === "koichi-wakata-portrait_52232657212_o.png");
    noHair = photos.find(photo => photo.displayName === "NHQ202009150002.png");
    astronaut = photos.find(photo => photo.displayName === "astronaut.png");
    blank = photos.find(photo => photo.displayName === "blank.png");
    assert.ok(portrait && astronaut && blank && noHair && smallHair);
    await page.getByRole("button", { name: "完成", exact: true }).click();
    return { photos: photos.map(photo => photo.displayName) };
  });
  const hairPanel = () => page.getByTestId("hair-makeup");
  const hairIn = d => d?.recipe.localAdjustments.find(l => l.id === "auto-hair");
  async function colour(name) { await page.getByRole("button", { name: "发色 " + name, exact: true }).click(); }
  async function strength(value) { await page.getByTestId("hair-amount").evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); }, String(value)); }
  async function exact() {
    await page.getByTestId("preview-quality").selectOption("EXACT");
    await expect(page.getByTestId("preview-quality-current")).toContainText("精确", { timeout: 120000 });
    await expect(hairPanel().getByTestId("hair-status").or(hairPanel().getByRole("alert"))).toContainText(/发色已写入草稿|未识别到足够的头发/, { timeout: 120000 });
    await expect(hairPanel().getByTestId("hair-status")).toContainText("发色已写入草稿");
    await expect(hairPanel().getByRole("alert")).toHaveCount(0);
    await loaded();
  }
  await check("轻松模式独立发色入口：真实头发识别即时进入草稿", async () => {
    await page.goto(base + "/#/creative/" + projectId + "?photoId=" + astronaut.id, { waitUntil: "networkidle" }); await loaded();
    await page.getByRole("button", { name: "妆发", exact: true }).click();
    await expect(page.getByRole("heading", { name: "挑一个喜欢的唇色" })).toBeVisible();
    await page.getByRole("button", { name: "发色", exact: true }).click();
    await expect(page.getByRole("heading", { name: "试试新发色" })).toBeVisible();
    await expect(page.getByLabel("自动发色颜色", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("creative-local-kind")).toHaveCount(0);
    await colour("栗棕");
    const d = await until(async () => { const d = await draft(astronaut.id); return hairIn(d) && d; });
    assert.equal(d.recipe.localAdjustments.length, 1);
    assert.deepEqual(hairIn(d).mask, { kind: "ALPHA", version: 1, inverted: false, feather: 0, classes: ["HAIR"] });
    await exact(); await page.screenshot({ path: path.join(evidenceDir, "easy.png"), animations: "disabled" });
    return { hairOnly: true, professionalControlsHidden: true };
  });
  await check("换色及强度直接预览；零强度、关闭与移除可恢复", async () => {
    await colour("莓红"); await strength(.7);
    await until(async () => { const l = hairIn(await draft(astronaut.id)); return l?.params.color === "#864552" && l.params.amount === .7; });
    await strength(0); await exact();
    await strength(.7);
    await page.getByRole("button", { name: "暂时关闭发色", exact: true }).click();
    await until(async () => hairIn(await draft(astronaut.id))?.enabled === false);
    await colour("雾紫");
    await until(async () => { const l = hairIn(await draft(astronaut.id)); return l?.params.color === "#56507D" && !l.enabled; });
    await page.getByRole("button", { name: "显示发色效果", exact: true }).click(); await exact();
    await page.getByRole("button", { name: "移除自动发色", exact: true }).click();
    await until(async () => !hairIn(await draft(astronaut.id)));
    await page.getByRole("button", { name: "历史", exact: true }).click();
    await page.getByRole("button", { name: "撤销草稿操作", exact: true }).first().click();
    await until(async () => hairIn(await draft(astronaut.id))?.params.color === "#56507D");
    return { sameId: "auto-hair", zeroIntensity: true, toggle: true, removalUndo: true };
  });
  await check("换背景不误用头发：完整人物蒙版独立创建，再抠图不叠加或删除发色", async () => {
    await page.getByRole("button", { name: "换背景", exact: true }).click();
    await expect(page.getByRole("button", { name: /一键抠出人像/ })).toBeVisible();
    await page.getByRole("button", { name: /一键抠出人像/ }).click();
    let d = await until(async () => { const d = await draft(astronaut.id); return d?.recipe.background.mode === "TRANSPARENT" && d; });
    assert.equal(d.recipe.localAdjustments.length, 2);
    const id = d.recipe.background.foregroundMaskId;
    assert.notEqual(id, "auto-hair"); assert.deepEqual(d.recipe.localAdjustments.find(l => l.id === id).mask.classes, []);
    await page.getByRole("button", { name: "重新抠图", exact: true }).click();
    d = await until(async () => { const d = await draft(astronaut.id); return d?.recipe.background.foregroundMaskId && d.recipe.background.foregroundMaskId !== id && d; });
    assert.equal(d.recipe.localAdjustments.length, 2); assert.equal(hairIn(d).params.color, "#56507D");
    await page.getByRole("button", { name: "恢复原背景", exact: true }).click();
    await until(async () => (await draft(astronaut.id))?.recipe.background.mode === "KEEP");
    return { separateForeground: true, layersAfterRetry: 2 };
  });
  let saved;
  await check("专业模式保留同一草稿，提供自定义色、边缘柔化和明暗控制", async () => {
    const before = await draft(astronaut.id);
    await page.goto(base + "/#/studio/" + projectId + "?photoId=" + astronaut.id, { waitUntil: "networkidle" }); await loaded(); await portraitPanel();
    assert.deepEqual((await draft(astronaut.id)).recipe, before.recipe);
    await expect(page.getByLabel("自动发色颜色", { exact: true })).toBeVisible();
    await page.getByLabel("发色边缘柔化", { exact: true }).evaluate(el => { el.value = "1.2"; el.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.getByLabel("发色保留原有明暗", { exact: true }).uncheck(); await colour("莓红");
    await until(async () => { const l = hairIn(await draft(astronaut.id)); return l?.mask.feather === .012 && !l.params.preserveLuminance && l.params.color === "#864552"; });
    await page.getByLabel("发色边缘柔化", { exact: true }).evaluate(el => { el.value = "0"; el.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.getByLabel("发色保留原有明暗", { exact: true }).check(); await strength(.65); await exact();
    await page.screenshot({ path: path.join(evidenceDir, "professional.png"), animations: "disabled" });
    const previous = (await api("/photos/" + astronaut.id)).currentRevisionId;
    await page.getByRole("button", { name: "保存版本", exact: true }).click();
    saved = await until(async () => { const p = await api("/photos/" + astronaut.id); return p.currentRevisionId !== previous && p; }, 120000);
    return { advancedControls: true, sharedRecipe: true, revisionId: saved.currentRevisionId };
  });
  await check("刷新恢复发色，继续编辑同层；正式PNG仅改变模型头发区域", async () => {
    await page.reload({ waitUntil: "networkidle" }); await loaded(); await portraitPanel();
    await colour("栗棕");
    const d = await until(async () => { const d = await draft(astronaut.id); return hairIn(d)?.params.color === "#76503B" && d; });
    assert.equal(d.recipe.localAdjustments.length, 2);
    await page.getByRole("button", { name: "撤销草稿操作", exact: true }).first().click();
    const reference = JSON.parse(JSON.stringify(saved.currentRevision.recipe)); reference.localAdjustments = reference.localAdjustments.filter(l => l.id !== "auto-hair");
    const plain = (await post("/photos/" + astronaut.id + "/revisions", { parentId: saved.currentRevisionId, recipe: reference, label: "R18 发色参考" }, saved.version)).photo;
    const edited = await exported(saved.currentRevisionId, "hair", astronaut.id), original = await exported(plain.currentRevisionId, "reference", astronaut.id);
    const metrics = spawnSync(python, [path.join(root, "scripts/verify-hair-pixels.py"), original, edited, path.join(root, "assets/samples/astronaut.png"), path.join(evidenceDir, "comparison.png")], { encoding: "utf8", windowsHide: true, timeout: 60000 });
    assert.equal(metrics.status, 0, metrics.stderr || metrics.stdout);
    const result = JSON.parse(metrics.stdout.trim());
    fs.writeFileSync(path.join(evidenceDir, "pixel-metrics.json"), JSON.stringify(result, null, 2)); return result;
  });
  await check("第二张真实人像独立试色与导出，不沿用上一张的参数", async () => {
    await page.goto(base + "/#/studio/" + projectId + "?photoId=" + portrait.id, { waitUntil: "networkidle" }); await loaded(); await portraitPanel();
    await expect(page.getByTestId("hair-amount")).toHaveValue("0.45"); await colour("雾紫"); await strength(.65); await exact();
    const previous = (await api("/photos/" + portrait.id)).currentRevisionId;
    await page.getByRole("button", { name: "保存版本", exact: true }).click();
    const current = await until(async () => { const p = await api("/photos/" + portrait.id); return p.currentRevisionId !== previous && p; });
    const edited = await exported(current.currentRevisionId, "portrait-hair", portrait.id), original = await exported(previous, "portrait-reference", portrait.id);
    const metrics = spawnSync(python, [path.join(root, "scripts/verify-hair-pixels.py"), original, edited, path.join(root, "verification/r10-samples/NHQ202009150003.png"), path.join(evidenceDir, "portrait-comparison.png")], { encoding: "utf8", windowsHide: true, timeout: 60000 });
    assert.equal(metrics.status, 0, metrics.stderr || metrics.stdout);
    const result = JSON.parse(metrics.stdout.trim()); fs.writeFileSync(path.join(evidenceDir, "portrait-metrics.json"), JSON.stringify(result, null, 2)); return result;
  });
  await check("无头发、小面积头发与空白图明确失败；关闭恢复，零强度导出保持原像素", async () => {
    const samples = [];
    for (const [photo, source, label] of [[noHair, path.join(root, "verification/r10-samples/NHQ202009150002.png"), "no-hair"], [smallHair, path.join(root, "verification/r10-samples/koichi-wakata-portrait_52232657212_o.png"), "small-hair"], [blank, blankPath, "blank"]]) {
      await page.goto(base + "/#/creative/" + projectId + "?photoId=" + photo.id, { waitUntil: "networkidle" }); await loaded();
      const hairTab = page.getByRole("button", { name: "发色", exact: true });
      if (!await hairTab.isVisible()) await page.getByRole("button", { name: "妆发", exact: true }).click();
      await hairTab.click(); await colour("栗棕");
      await expect(hairPanel().getByRole("alert")).toContainText("未识别到足够的头发", { timeout: 120000 });
      await hairPanel().getByRole("alert").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(evidenceDir, label + "-failure.png"), animations: "disabled" });
      await page.getByRole("button", { name: "暂时关闭发色", exact: true }).click(); await exact();
      await strength(0); await page.getByRole("button", { name: "显示发色效果", exact: true }).click(); await exact();
      const previous = (await api("/photos/" + photo.id)).currentRevisionId;
      await page.getByRole("button", { name: "保存版本", exact: true }).click();
      const current = await until(async () => { const p = await api("/photos/" + photo.id); return p.currentRevisionId !== previous && p; });
      const output = await exported(current.currentRevisionId, label + "-zero", photo.id);
      const compared = spawnSync(python, ["-c", "from PIL import Image; import numpy as np; import sys; assert np.array_equal(np.asarray(Image.open(sys.argv[1]).convert('RGB')),np.asarray(Image.open(sys.argv[2]).convert('RGB')))", source, output], { encoding: "utf8", windowsHide: true });
      assert.equal(compared.status, 0, compared.stderr);
      samples.push({ sample: label, expectedFailure: "SUBJECT_NOT_FOUND", recoveryOnDisable: true, zeroAmountPixelsIdentical: true });
    }
    return { samples, zeroAmountPixelsIdentical: samples.every(sample => sample.zeroAmountPixelsIdentical) };
  });
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.failedResponses ?? [], []);
  for (const [file, digest] of Object.entries(report.runtimeFileHashes)) assert.equal(hashFile(file), digest, file + " changed during acceptance");
  report.runtimeFilesUnchanged = true;
  report.status = "passed";
} catch (error) {
  report.status = "failed"; report.error = error.message;
  if (page) await page.screenshot({ path: path.join(runDir, "failure.png") }).catch(() => {});
  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, "verification", "r18-hair-makeup-e2e.json"), JSON.stringify(report, null, 2));
  await browser?.close().catch(() => {}); stop();
}
console.log("R18 自动发色真实界面联调：passed");
