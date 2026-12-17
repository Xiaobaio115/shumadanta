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
const runDir = path.join(root, ".run", "subject-classes-" + Date.now());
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
  const alpha = async () => (await draft())?.recipe.localAdjustments.find(item => item.mask?.kind === "ALPHA");
  const loaded = async () => {
    await expect(page.locator(".result-pane img")).toBeVisible({ timeout: 60000 });
    await expect.poll(() => page.locator(".result-pane img").evaluate(image => image.complete && image.naturalWidth > 1), { timeout: 60000 }).toBe(true);
  };

  await check("导入真实人像并进入专业工作室", async () => {
    await page.getByRole("button", { name: "新建项目并导入" }).click();
    await page.getByLabel("项目名称").fill("M3 语义主体类别");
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
    await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "专业工作室" }).click();
    await loaded();
    return { projectId, photoId };
  });

  await check("专业面板创建 AI 主体蒙版后出现语义类别", async () => {
    await page.getByRole("button", { name: "蒙版与图层", exact: true }).click();
    const panel = page.getByRole("region", { name: "手动蒙版" });
    await expect(panel).toBeVisible();
    await page.getByRole("button", { name: "AI 识别主体", exact: true }).click();
    const layer = await until(async () => {
      const value = await alpha();
      return value ? value : null;
    }, 60000);
    assert.ok(layer.id.startsWith("subject-"));
    assert.deepEqual(layer.mask.classes, []);
    const group = page.getByRole("group", { name: "识别内容" });
    await expect(group).toBeVisible();
    for (const label of ["全部人像", "头发", "面部皮肤", "身体皮肤", "衣物", "配饰"]) {
      await expect(group.getByRole("button", { name: label, exact: true })).toBeVisible();
    }
    await expect(group.getByRole("button", { name: "全部人像", exact: true })).toHaveAttribute("aria-pressed", "true");
    return { maskId: layer.id };
  });

  await check("切换类别立即写入草稿且顺序固定", async () => {
    const group = page.getByRole("group", { name: "识别内容" });
    await group.getByRole("button", { name: "衣物", exact: true }).click();
    await until(async () => (await alpha())?.mask.classes?.join() === "CLOTHES");
    await group.getByRole("button", { name: "头发", exact: true }).click();
    const classes = await until(async () => {
      const value = (await alpha())?.mask.classes;
      return value?.join() === "HAIR,CLOTHES" ? value : null;
    });
    await expect(group.getByRole("button", { name: "头发", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(group.getByRole("button", { name: "衣物", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(group.getByRole("button", { name: "全部人像", exact: true })).toHaveAttribute("aria-pressed", "false");
    await group.getByRole("button", { name: "头发", exact: true }).click();
    await until(async () => (await alpha())?.mask.classes?.join() === "CLOTHES");
    await group.getByRole("button", { name: "全部人像", exact: true }).click();
    const cleared = await until(async () => {
      const value = (await alpha())?.mask.classes;
      return Array.isArray(value) && value.length === 0 ? value : null;
    });
    return { classes, cleared, order: "HAIR,BODY_SKIN,FACE_SKIN,CLOTHES,ACCESSORY" };
  });

  await check("类别蒙版触发本机预览并完成", async () => {
    const panel = page.getByRole("region", { name: "手动蒙版" });
    await panel.getByLabel("主体蒙版羽化数值").fill("1");
    await expect(page.locator(".canvas-badges .spin")).toHaveCount(0, { timeout: 120000 });
    await loaded();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(root, "verification", "m3-subject-classes-1440.png") });
    return { screenshot: "verification/m3-subject-classes-1440.png" };
  });

  await check("轻松创作不暴露专业语义类别", async () => {
    await page.getByRole("navigation", { name: "工作模式" }).getByRole("button", { name: "轻松创作" }).click();
    await page.getByRole("button", { name: "换背景", exact: true }).click();
    await expect(page.getByTestId("easy-background")).toBeVisible();
    await expect(page.locator(".alpha-classes")).toHaveCount(0);
    await expect(page.getByRole("group", { name: "识别内容" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /重新抠图|一键抠出人像/ })).toBeVisible();
    return { creativeChips: 0 };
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
  fs.writeFileSync(path.join(root, "verification", "m3-subject-classes.json"), JSON.stringify(report, null, 2) + "\n");
  console.log("报告: verification/m3-subject-classes.json");
}
