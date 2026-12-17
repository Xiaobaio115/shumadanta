import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { root } from "./environment.mjs";

const require = createRequire(path.join(root, "frontend/package.json"));
const { chromium, expect } = require("@playwright/test");
const base = "http://127.0.0.1:8080";
const runDir = path.join(root, ".run", "lasso-e2e-" + Date.now());
fs.mkdirSync(runDir, { recursive: true });
const report = { startedAt: new Date().toISOString(), status: "running", runDirectory: path.relative(root, runDir), checks: [], pageErrors: [] };
let launcher, browser, page, logFd;

const api = async route => {
  const response = await fetch(base + "/api/v1" + route, { signal: AbortSignal.timeout(10000) });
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
  page.on("response", response => { if (response.status() >= 400) report.failedResponses = [...(report.failedResponses ?? []), { url: response.url(), status: response.status() }]; });
  await page.goto(base + "/", { waitUntil: "networkidle" });
  await expect(page.getByRole("button", { name: "新建项目并导入" })).toBeVisible({ timeout: 30000 });

  let photoId;
  const loaded = async () => {
    await expect(page.locator(".result-pane img")).toBeVisible({ timeout: 45000 });
    await expect.poll(() => page.locator(".result-pane img").evaluate(image => image.complete && image.naturalWidth > 1), { timeout: 45000 }).toBe(true);
  };
  const draft = async () => page.evaluate(id => JSON.parse(localStorage.getItem("tart:draft:" + id) || "null"), photoId);
  const panel = page.getByRole("region", { name: "手动蒙版" });
  const studio = () => page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "专业工作室" }).click();
  const creative = () => page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "轻松创作" }).click();

  await check("导入真实样片并打开编辑器", async () => {
    await page.getByRole("button", { name: "新建项目并导入" }).click();
    await page.getByLabel("项目名称").fill("R12 智能选区验收");
    await page.locator("input[type=file]").setInputFiles([path.join(root, "assets/samples/astronaut.png")]);
    await page.getByRole("dialog").getByRole("button", { name: "导入照片", exact: true }).click();
    await expect(page.getByRole("button", { name: "完成", exact: true })).toBeVisible({ timeout: 60000 });
    const projectId = (await api("/projects")).items[0].id;
    const photos = await until(async () => {
      const items = (await api(`/projects/${projectId}/photos`)).items;
      return items.length === 1 && items[0].importState === "READY" && items;
    });
    photoId = photos[0].id;
    await page.getByRole("button", { name: "完成", exact: true }).click();
    await loaded();
    if (!page.url().includes(photoId)) { await page.getByRole("button", { name: "打开 astronaut.png", exact: true }).first().click(); await loaded(); }
    return { projectId, photoId };
  });

  await check("专业模式按Esc取消未完成的圈选且不留下蒙版层", async () => {
    await studio();
    await page.getByRole("button", { name: "蒙版与图层", exact: true }).click();
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "添加智能套索选区", exact: true }).click();
    await until(async () => (await draft())?.recipe.localAdjustments.length === 1);
    await expect(page.getByTestId("polygon-selection")).toBeVisible();
    await page.keyboard.press("Escape");
    // Reverting to the saved baseline deletes the recovery entry entirely, so
    // "no draft" and "draft without layers" both mean the same thing here.
    const after = await until(async () => {
      const value = await draft();
      const count = value ? value.recipe.localAdjustments.length : 0;
      return count === 0 ? { layers: count, hasDraft: !!value } : null;
    });
    assert.equal(after.layers, 0, "Esc 后不应残留占位蒙版");
    return after;
  });

  await check("专业模式智能套索吸附成多边形选区", async () => {
    await panel.getByRole("button", { name: "添加智能套索选区", exact: true }).click();
    await until(async () => (await draft())?.recipe.localAdjustments.length === 1);
    await expect(page.getByTestId("polygon-selection")).toBeVisible();
    const frame = await page.locator(".original-pane .image-transform").boundingBox();
    assert.ok(frame, "可见的原图画布");
    const cx = frame.x + frame.width * 0.5, cy = frame.y + frame.height * 0.5;
    const radius = Math.min(frame.width, frame.height) * 0.26;
    await page.mouse.move(cx + radius, cy);
    await page.mouse.down();
    for (let step = 1; step <= 40; step++) {
      const angle = (step / 40) * Math.PI * 2;
      await page.mouse.move(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
    }
    await page.mouse.up();
    const mask = await until(async () => {
      const layer = (await draft())?.recipe.localAdjustments[0];
      return layer?.mask?.kind === "POLYGON" && layer.mask.points.length >= 8 && layer.mask;
    });
    const xs = mask.points.map(point => point[0]), ys = mask.points.map(point => point[1]);
    assert.ok(Math.min(...xs) < 0.4 && Math.max(...xs) > 0.6, "水平方向圈选范围");
    assert.ok(Math.min(...ys) < 0.4 && Math.max(...ys) > 0.6, "垂直方向圈选范围");
    assert.equal(mask.inverted, false);
    assert.ok(mask.points.length <= 256);
    const layer = (await draft()).recipe.localAdjustments[0];
    assert.equal(layer.exposureEv, 0, "未调参数前不应偷偷改变曝光");
    return { points: mask.points.length, bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(value => +value.toFixed(3)) };
  });

  await check("选区可整体移动并进入真实预览", async () => {
    const before = await draft();
    const pointsBefore = before.recipe.localAdjustments[0].mask.points;
    const frame = await page.locator(".original-pane .image-transform").boundingBox();
    const handle = await page.getByTestId("polygon-move").boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + frame.width * 0.05, handle.y + handle.height / 2 + frame.height * 0.04, { steps: 8 });
    await page.mouse.up();
    const pointsAfter = await until(async () => {
      const points = (await draft())?.recipe.localAdjustments[0].mask.points;
      return points && JSON.stringify(points) !== JSON.stringify(pointsBefore) && points;
    });
    assert.ok(Math.abs(pointsAfter[0][0] - pointsBefore[0][0] - 0.05) < 0.02);
    // While a mask is being edited the canvas shows the original pane only, so
    // finish the range edit before checking the real preview image.
    await page.getByRole("button", { name: "完成范围编辑，查看结果", exact: true }).click();
    await expect(page.locator(".canvas-badges .spin")).toHaveCount(0, { timeout: 60000 });
    await loaded();
    const preview = await page.locator(".result-pane img").getAttribute("src");
    assert.ok(preview, "预览地址存在");
  });

  await check("保存版本后草稿中的多边形选区与参数持久化", async () => {
    if (!(await panel.isVisible())) await page.getByRole("button", { name: "蒙版与图层", exact: true }).click();
    await expect(panel).toBeVisible();
    // Selecting the layer re-enters range editing, which is where the exposure
    // field lives; the collapsed view only shows the summary button.
    await panel.getByRole("button", { name: /选择套索选区蒙版/ }).first().click();
    await expect(panel.getByLabel("蒙版曝光数值")).toBeVisible();
    await panel.getByLabel("蒙版曝光数值").fill("0.8");
    await panel.getByLabel("蒙版曝光数值").press("Tab");
    await until(async () => (await draft())?.recipe.localAdjustments[0].exposureEv === 0.8);
    const finish = page.getByRole("button", { name: "完成范围编辑，查看结果", exact: true });
    if (await finish.isVisible()) await finish.click();
    const previous = (await api("/photos/" + photoId)).currentRevisionId;
    await page.getByRole("button", { name: "保存版本", exact: true }).click();
    const photo = await until(async () => { const current = await api("/photos/" + photoId); return current.currentRevisionId !== previous && current; }, 60000);
    const mask = photo.currentRevision.recipe.localAdjustments[0].mask;
    assert.equal(mask.kind, "POLYGON");
    assert.ok(mask.points.length >= 8);
    assert.equal(photo.currentRevision.recipe.localAdjustments[0].exposureEv, 0.8);
    return { revisionId: photo.currentRevisionId, points: mask.points.length };
  });

  await check("轻松模式一圈即选区，预设按钮直接生效", async () => {
    await creative();
    await page.getByRole("button", { name: "圈选", exact: true }).click();
    await page.getByTestId("easy-selection").getByRole("button").first().click();
    await until(async () => (await draft()).recipe.localAdjustments.length === 2);
    const frame = await page.locator(".original-pane .image-transform").boundingBox();
    const cx = frame.x + frame.width * 0.42, cy = frame.y + frame.height * 0.5;
    const radius = Math.min(frame.width, frame.height) * 0.2;
    await page.mouse.move(cx + radius, cy);
    await page.mouse.down();
    for (let step = 1; step <= 36; step++) {
      const angle = (step / 36) * Math.PI * 2;
      await page.mouse.move(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
    }
    await page.mouse.up();
    await until(async () => (await draft())?.recipe.localAdjustments[1].mask.points.length >= 8);
    await page.getByTestId("easy-brighten").click();
    const layer = await until(async () => {
      const item = (await draft())?.recipe.localAdjustments[1];
      return item?.exposureEv === 0.7 && item;
    });
    assert.equal(layer.kind, "LOCAL_EXPOSURE");
    assert.equal(layer.mask.kind, "POLYGON");
    assert.ok(layer.mask.points.length >= 8);
    assert.equal(layer.mask.inverted, false);

    // 压暗背景必须落在选区外，且两个预设互斥
    await page.getByTestId("easy-darken").click();
    const darkened = await until(async () => {
      const item = (await draft())?.recipe.localAdjustments[1];
      return item?.mask.inverted === true && item.exposureEv === -0.6 && item;
    });
    assert.equal(darkened.mask.inverted, true);
    assert.equal(darkened.exposureEv, -0.6);
    await page.getByTestId("easy-brighten").click();
    const brightened = await until(async () => {
      const item = (await draft())?.recipe.localAdjustments[1];
      return item?.mask.inverted === false && item.exposureEv === 0.7 && item;
    });
    assert.equal(brightened.exposureEv, 0.7);

    // 更有色彩会把层升级为局部色彩，提亮仍然有效，还原要清干净
    await page.getByTestId("easy-vivid").click();
    const vivid = await until(async () => {
      const item = (await draft())?.recipe.localAdjustments[1];
      return item?.kind === "LOCAL_COLOR" && item.params.saturation === 0.3 && item;
    });
    assert.equal(vivid.params.saturation, 0.3);
    await page.getByTestId("easy-brighten").click();
    const afterVivid = await until(async () => {
      const item = (await draft())?.recipe.localAdjustments[1];
      return item?.kind === "LOCAL_COLOR" && item.params.exposureEv === 0.7 && item;
    });
    assert.equal(afterVivid.params.exposureEv, 0.7);
    await page.getByTestId("easy-selection").getByRole("button", { name: "还原", exact: true }).click();
    const restored = await until(async () => {
      const item = (await draft())?.recipe.localAdjustments[1];
      return item?.kind === "LOCAL_COLOR" && item.params.exposureEv === 0 && item.params.saturation === 0 && item.params.temperatureOffset === 0 && item;
    });
    assert.equal(restored.mask.inverted, false);
    return { presets: ["brighten", "darken", "vivid", "brighten", "reset"] };
  });

  await page.screenshot({ path: path.join(runDir, "lasso-final.png"), animations: "disabled" });
  assert.deepEqual(report.pageErrors, []);
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = error.message;
  if (page) await page.screenshot({ path: path.join(runDir, "lasso-failure.png") }).catch(() => {});
  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, "verification", "r12-lasso-e2e.json"), JSON.stringify(report, null, 2));
  await browser?.close().catch(() => {});
  stop();
}
console.log("R12 智能选区真实界面联调：passed");
