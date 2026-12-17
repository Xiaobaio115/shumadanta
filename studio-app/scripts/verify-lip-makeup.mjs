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
const runDir = path.join(root, ".run", "lip-makeup-e2e-" + Date.now());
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

  let projectId, portrait, astronaut;
  const evidenceDir = path.join(root, "verification/r17-lip-makeup");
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

  await check("导入两张现有公开人像，使用隔离项目及真实本机模型", async () => {
    await page.getByRole("button", { name: "新建项目并导入" }).click();
    await page.getByLabel("项目名称").fill("R17 自动唇色验收");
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
    await page.getByRole("button", { name: "完成", exact: true }).click();
    return { photos: photos.map(photo => photo.displayName) };
  });
  let savedMask, ids;
  await check("专业模式真实478点定位：上下唇两个多边形实时进入草稿", async () => {
    await page.goto(base + "/#/studio/" + projectId + "?photoId=" + portrait.id, { waitUntil: "networkidle" });
    await loaded(); await portraitPanel();
    await expect(page.getByRole("button", { name:"唇色 玫瑰", exact:true })).toBeEnabled({timeout:60000});
    await page.getByRole("button", { name:"唇色 玫瑰", exact:true }).click();
    const value = await until(async()=>{
      const d=await draft(portrait.id); return d?.recipe.localAdjustments.length===2 && d;
    },180000);
    const layers=value.recipe.localAdjustments;
    ids=layers.map(l=>l.id); savedMask=layers[0].mask;
    assert.ok(layers.every(l=>l.kind==="LOCAL_TINT" && l.mask.kind==="POLYGON" && l.mask.points.length===22 && l.mask.feather===0));
    await expect(page.getByTestId("lip-status")).toContainText("1 张人脸");
    await expect(page.getByRole("button", {name:"编辑人脸 1 · 上唇轮廓"})).toBeVisible();
    await settlePreview();
    await page.screenshot({path:path.join(evidenceDir,"professional.png"),animations:"disabled"});
    return {layers:2,points:22,feather:0,ids};
  });
  await check("换色和强度实时更新同一组唇部选区，保留轮廓",async()=>{
    await page.getByRole("button",{name:"唇色 豆沙",exact:true}).click();
    await page.getByTestId("lip-amount").evaluate(el=>{el.value="0.65";el.dispatchEvent(new Event("input",{bubbles:true}));});
    const value=await until(async()=>{
      const d=await draft(portrait.id); return d?.recipe.localAdjustments.every(l=>l.params.color==="#93434B" && l.params.amount===.65) && d;
    });
    assert.deepEqual(value.recipe.localAdjustments.map(l=>l.id),ids);
    assert.deepEqual(value.recipe.localAdjustments[0].mask,savedMask);
    await page.getByTestId("preview-quality").selectOption("EXACT");
    await settlePreview();
    await expect(page.getByTestId("preview-quality-current")).toContainText("精确",{timeout:120000});
    return {amount:.65,color:"#93434B",unchangedIds:true};
  });
  await check("上下唇成组撤销重做，选区可显示和拖动后撤回",async()=>{
    for(let i=0;i<3;i++) await page.getByRole("button",{name:"撤销草稿操作",exact:true}).first().click();
    await until(async()=>((await draft(portrait.id))?.recipe.localAdjustments.length??0)===0);
    for(let i=0;i<3;i++) await page.getByRole("button",{name:"重做草稿操作",exact:true}).first().click();
    await until(async()=>(await draft(portrait.id))?.recipe.localAdjustments[0]?.params.amount===.65);
    await page.getByRole("button",{name:"编辑人脸 1 · 上唇轮廓"}).click();
    await expect(page.getByTestId("lasso-hint")).toBeVisible();
    const handle=page.locator('[data-testid="polygon-move"]');
    await expect(handle).toBeVisible();
    const box=await handle.boundingBox(); assert.ok(box);
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down(); await page.mouse.move(box.x+box.width/2+10,box.y+box.height/2+5,{steps:3}); await page.mouse.up();
    await until(async()=>JSON.stringify((await draft(portrait.id))?.recipe.localAdjustments[0].mask)!==JSON.stringify(savedMask));
    await page.getByRole("button",{name:"撤销草稿操作",exact:true}).first().click();
    await until(async()=>JSON.stringify((await draft(portrait.id))?.recipe.localAdjustments[0].mask)===JSON.stringify(savedMask));
    await page.getByRole("button",{name:"完成范围编辑，查看结果",exact:true}).click();
    return {oneCreationUndo:true,movable:true};
  });
  let saved;
  await check("保存版本并刷新，继续换色不新增重复层",async()=>{
    await settlePreview();
    const previous=(await api("/photos/"+portrait.id)).currentRevisionId;
    await page.getByRole("button",{name:"保存版本",exact:true}).click();
    saved=await until(async()=>{const p=await api("/photos/"+portrait.id);return p.currentRevisionId!==previous&&p;},120000);
    assert.equal(saved.currentRevision.recipe.localAdjustments.length,2);
    await page.reload({waitUntil:"networkidle"}); await loaded(); await portraitPanel();
    await page.getByRole("button",{name:"唇色 暖桃",exact:true}).click();
    const d=await until(async()=>{const d=await draft(portrait.id);return d?.recipe.localAdjustments[0]?.params.color==="#C66F61"&&d;});
    assert.deepEqual(d.recipe.localAdjustments.map(l=>l.id),ids);
    await page.getByRole("button",{name:"撤销草稿操作",exact:true}).first().click();
    return {savedRevision:saved.currentRevisionId,restoredIds:true};
  });
  await check("闭口人像正式PNG导出：唇部生效，选区外像素保持",async()=>{
    const reference=JSON.parse(JSON.stringify(saved.currentRevision.recipe)); reference.localAdjustments=[];
    const plain=(await post("/photos/"+portrait.id+"/revisions",{parentId:saved.currentRevisionId,recipe:reference,label:"R17 关闭唇色参考"},saved.version)).photo;
    const edited=await exported(saved.currentRevisionId,"lip-makeup"), original=await exported(plain.currentRevisionId,"reference");
    const detection=(await api("/photos/"+portrait.id+"/face-landmarks")).detection;
    const input=path.join(evidenceDir,"pixel-input.json");
    fs.writeFileSync(input,JSON.stringify({layers:saved.currentRevision.recipe.localAdjustments,faces:detection.faces}));
    const metrics=spawnSync(python,[path.join(root,"scripts/verify-lip-pixels.py"),original,edited,input,path.join(evidenceDir,"comparison.png")],{encoding:"utf8",windowsHide:true,timeout:60000});
    assert.equal(metrics.status,0,metrics.stderr||metrics.stdout);
    const result=JSON.parse(metrics.stdout.trim());
    fs.writeFileSync(path.join(evidenceDir,"pixel-metrics.json"),JSON.stringify(result,null,2));
    return result;
  });
  await check("轻松模式提供颜色与强度，手动参数默认折叠；移除可撤销",async()=>{
    await page.goto(base+"/#/creative/"+projectId+"?photoId="+astronaut.id,{waitUntil:"networkidle"}); await loaded();
    await page.getByRole("button",{name:"妆发",exact:true}).click();
    await expect(page.getByRole("heading",{name:"挑一个喜欢的唇色"})).toBeVisible();
    await expect(page.getByTestId("creative-local-kind")).toHaveCount(0);
    await page.getByRole("button",{name:"唇色 暖桃",exact:true}).click();
    await until(async()=>(await draft(astronaut.id))?.recipe.localAdjustments.length===2,180000);
    await expect(page.getByRole("button",{name:"编辑人脸 1 · 上唇轮廓"})).toHaveCount(0);
    await page.getByTestId("lip-amount").evaluate(el=>{el.value="0.4";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await until(async()=>(await draft(astronaut.id))?.recipe.localAdjustments.every(l=>l.params.amount===.4));
    await settlePreview();
    await page.screenshot({path:path.join(evidenceDir,"easy.png"),animations:"disabled"});
    await page.getByRole("button",{name:"移除自动唇色",exact:true}).click();
    await until(async()=>((await draft(astronaut.id))?.recipe.localAdjustments.length??0)===0);
    await page.getByRole("button",{name:"历史",exact:true}).click();
    await page.getByRole("button",{name:"撤销草稿操作",exact:true}).first().click();
    await until(async()=>(await draft(astronaut.id))?.recipe.localAdjustments.length===2);
    await page.getByRole("button",{name:"妆发",exact:true}).click();
    await page.getByText("手动妆发与局部编辑",{exact:true}).click();
    await expect(page.getByTestId("creative-local-kind")).toBeVisible();
    return {defaultTools:"colour-and-strength",manualCollapsed:true,realSecondPortrait:true};
  });
  await check("开口微笑人像正式导出：口腔核心有样本且像素不变",async()=>{
    await page.getByRole("button",{name:"完成范围编辑，查看结果",exact:true}).click();
    await page.getByTestId("preview-quality").selectOption("EXACT"); await settlePreview();
    const previous=(await api("/photos/"+astronaut.id)).currentRevisionId;
    await page.getByRole("button",{name:"保存版本",exact:true}).click();
    const saved=await until(async()=>{const p=await api("/photos/"+astronaut.id);return p.currentRevisionId!==previous&&p;},120000);
    const reference=JSON.parse(JSON.stringify(saved.currentRevision.recipe)); reference.localAdjustments=[];
    const plain=(await post("/photos/"+astronaut.id+"/revisions",{parentId:saved.currentRevisionId,recipe:reference,label:"R17 微笑人像关闭唇色"},saved.version)).photo;
    const edited=await exported(saved.currentRevisionId,"smile-lips",astronaut.id), original=await exported(plain.currentRevisionId,"smile-reference",astronaut.id);
    const detection=(await api("/photos/"+astronaut.id+"/face-landmarks")).detection;
    const input=path.join(evidenceDir,"smile-input.json");
    fs.writeFileSync(input,JSON.stringify({layers:saved.currentRevision.recipe.localAdjustments,faces:detection.faces}));
    const metrics=spawnSync(python,[path.join(root,"scripts/verify-lip-pixels.py"),original,edited,input,path.join(evidenceDir,"smile-comparison.png")],{encoding:"utf8",windowsHide:true,timeout:60000});
    assert.equal(metrics.status,0,metrics.stderr||metrics.stdout);
    const result=JSON.parse(metrics.stdout.trim()); assert.ok(result.oralCorePixels>0,"开口样本须有实际口腔核心像素");
    fs.writeFileSync(path.join(evidenceDir,"smile-metrics.json"),JSON.stringify(result,null,2));
    return result;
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
  fs.writeFileSync(path.join(root, "verification", "r17-lip-makeup-e2e.json"), JSON.stringify(report, null, 2));
  await browser?.close().catch(() => {}); stop();
}
console.log("R17 自动唇色真实界面联调：passed");
