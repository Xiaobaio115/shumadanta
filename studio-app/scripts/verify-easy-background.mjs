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
const runDir = path.join(root, ".run", "easy-background-" + Date.now());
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
  const draft = async () => page.evaluate(id => JSON.parse(localStorage.getItem("tart:draft:" + id) || "null"), photoId);
  const loaded = async () => {
    await expect(page.locator(".result-pane img")).toBeVisible({ timeout: 60000 });
    await expect.poll(() => page.locator(".result-pane img").evaluate(image => image.complete && image.naturalWidth > 1), { timeout: 60000 }).toBe(true);
  };

  await check("导入真实人像并进入轻松创作", async () => {
    await page.getByRole("button", { name: "新建项目并导入" }).click();
    await page.getByLabel("项目名称").fill("M3 轻松一键抠图");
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
    await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "轻松创作" }).click();
    await loaded();
    return { projectId, photoId };
  });

  await check("轻松模式只给一个抠图按钮，不出现专业蒙版面板", async () => {
    await page.getByRole("button", { name: "换背景", exact: true }).click();
    await expect(page.getByTestId("easy-background")).toBeVisible();
    await expect(page.locator(".easy-background input[type=color]")).toHaveCount(0);
    await expect(page.getByLabel("背景保留区域")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "AI 识别主体" })).toHaveCount(0);
    return { professionalControls: 0 };
  });

  await check("一键抠出人像并自动切透明背景", async () => {
    await page.getByRole("button", { name: /一键抠出人像/ }).click();
    const value = await until(async () => {
      const current = await draft();
      const layer = current?.recipe.localAdjustments.find(item => item.mask?.kind === "ALPHA");
      return layer && current.recipe.background?.mode === "TRANSPARENT" ? { layer, background: current.recipe.background } : null;
    }, 60000);
    assert.ok(value.layer.id.startsWith("subject-"));
    assert.deepEqual(value.layer.mask.classes, []);
    assert.equal(value.background.foregroundMaskId, value.layer.id);
    await expect(page.getByRole("button", { name: "透明", exact: true })).toHaveClass(/active/);
    return { maskId: value.layer.id, mode: value.background.mode };
  });

  await check("预览生成且透明棋盘格可见", async () => {
    await expect(page.locator(".canvas-badges .spin")).toHaveCount(0, { timeout: 120000 });
    await loaded();
    const src = await page.locator(".result-pane img").getAttribute("src");
    assert.ok(src, "预览地址存在");
    const response = await page.request.get(base + src);
    assert.equal(response.status(), 200);
    return { src: src.slice(0, 80) };
  });

  await check("白色背景切换写入同一 AI 主体层", async () => {
    await page.getByRole("button", { name: "白色", exact: true }).click();
    const value = await until(async () => {
      const current = await draft();
      return current?.recipe.background?.mode === "SOLID" ? current.recipe.background : null;
    });
    assert.equal(value.color, "#FFFFFF");
    assert.equal((await draft()).recipe.localAdjustments.filter(item => item.mask?.kind === "ALPHA").length, 1);
    await expect(page.locator(".canvas-badges .spin")).toHaveCount(0, { timeout: 120000 });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(root, "verification", "m3-easy-background-1440.png"), fullPage: false });
    return { mode: value.mode, color: value.color };
  });

  await check("恢复原背景并清除保留区域引用", async () => {
    await page.getByRole("button", { name: "恢复原背景", exact: true }).click();
    const value = await until(async () => {
      const current = await draft();
      return current?.recipe.background?.mode === "KEEP" ? current.recipe.background : null;
    });
    assert.equal(value.foregroundMaskId, null);
    return value;
  });

  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = error.message;
  console.error("失败: " + error.message);
  throw error;
} finally {
  stop();
  if (browser) { await browser.close().catch(() => {}); browser = null; }
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, "verification", "m3-easy-background.json"), JSON.stringify(report, null, 2) + "\n");
  console.log("报告: verification/m3-easy-background.json");
}
