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
const runDir = path.join(root, ".run", "alpha-transform-e2e-" + Date.now());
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

  let projectId, portrait, blank;
  const evidenceDir = path.join(root, "verification/r21-alpha-transform");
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
  let subjectId, basePng, repairedPng, repairedRecipe;
  const currentRecipe = async id => (await draft(id))?.recipe ?? (await api("/photos/"+id)).currentRevision.recipe;
  const subject = async () => (await currentRecipe(portrait.id)).localAdjustments.find(layer => layer.id === subjectId);
  const maskPanel = () => page.getByRole("region", {name:"手动蒙版"});
  const openMasks = async () => {
    const button = page.getByRole("button", {name:"蒙版与图层",exact:true});
    if (await button.getAttribute("aria-expanded") !== "true") await button.click();
    await expect(maskPanel()).toBeVisible();
  };
  const ready = async () => {
    await expect(page.locator('[data-testid="alpha-overlay"][data-ready="true"]')).toBeVisible({timeout:150000});
    await expect(page.getByTestId("alpha-overlay-status")).toHaveCount(0);
  };
  const locate = async () => {
    const button=page.getByRole("button", {name:"定位并编辑蒙版",exact:true});
    if (await button.isVisible()) await button.click();
    await ready();
  };
  const at = async (x,y) => {
    const box=await page.getByTestId("mask-image-frame").boundingBox(); assert.ok(box);
    return {x:box.x+x*box.width,y:box.y+y*box.height};
  };
  const dot = async (x,y) => {
    const pos=await at(x,y); await page.mouse.click(pos.x,pos.y);
  };
  const save = async () => {
    const old=(await api("/photos/"+portrait.id)).currentRevisionId;
    await page.getByRole("button", {name:"保存版本",exact:true}).click();
    return until(async () => { const photo=await api("/photos/"+portrait.id); return photo.currentRevisionId!==old && photo.currentRevisionId; },120000);
  };
  const undo = () => page.getByRole("button", {name:"撤销草稿操作",exact:true}).first().click();
  const redo = () => page.getByRole("button", {name:"重做草稿操作",exact:true}).first().click();
  const count = async () => (await subject())?.mask.strokes?.length ?? 0;
  const overlayPixel = async (x,y) => page.getByTestId("alpha-overlay").evaluate((canvas,[x,y]) => {
    const ctx=canvas.getContext("2d"); return ctx.getImageData(Math.floor(x*canvas.width),Math.floor(y*canvas.height),1,1).data[3];
  },[x,y]);
  await check("隔离导入真实人像与空白图，专业服务宣告蒙版修边能力", async () => {
    await page.getByRole("button", {name:"新建项目并导入"}).click();
    await page.getByLabel("项目名称").fill("R21 模型蒙版移动验收");
    await page.locator("input[type=file]").setInputFiles([path.join(root,"assets/samples/astronaut.png"),blankPath]);
    await page.getByRole("dialog").getByRole("button",{name:"导入照片",exact:true}).click();
    await expect(page.getByRole("button",{name:"完成",exact:true})).toBeVisible({timeout:120000});
    projectId=(await api("/projects")).items[0].id;
    const photos=await until(async()=>{const p=(await api("/projects/"+projectId+"/photos")).items;return p.length===2 && p.every(x=>x.importState==="READY") && p;},120000);
    portrait=photos.find(p=>p.displayName==="astronaut.png"); blank=photos.find(p=>p.displayName==="blank.png");
    await page.getByRole("button",{name:"完成",exact:true}).click();
    await page.goto(base+"/#/studio/"+projectId+"?photoId="+portrait.id,{waitUntil:"networkidle"}); await loaded();
    await openMasks();
    await page.getByRole("button",{name:"AI 识别主体",exact:true}).click();
    const layer=await until(async()=> (await draft(portrait.id))?.recipe.localAdjustments.find(l=>l.mask.kind==="ALPHA"));
    subjectId=layer.id; assert.equal(layer.mask.version,1); assert.equal(layer.mask.strokes,undefined);
    await expect(page.getByRole("button",{name:"补选模型蒙版",exact:true})).toBeEnabled();
    return {projectId,photoId:portrait.id,subjectId};
  });
  const offset = async () => { const m=(await subject()).mask; return [m.offsetX??0,m.offsetY??0]; };
  const moveMode = async () => { await locate(); await page.getByRole("button",{name:"移动模型蒙版",exact:true}).click(); await ready(); };
  const dragBy = async (dx,dy,release=true) => {
    const a=await at(.5,.55), b=await at(.5+dx,.55+dy);
    await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:8});
    if(release) await page.mouse.up();
  };
  const position = async (axis,value) => {const field=page.getByLabel(axis==="x"?"模型蒙版水平位移":"模型蒙版垂直位移",{exact:true});await field.fill(String(value));await field.press("Tab");await ready();};
  await check("服务宣告真实移动能力，先保存带补选擦除的透明底基线",async()=>{
    assert.ok((await api("/system/capabilities")).tools.some(t=>t.toolId==="MASK_TRANSFORM"&&t.availability==="READY"));
    await locate();await page.getByLabel("画笔半径数值",{exact:true}).fill("4");await page.getByLabel("画笔硬度数值",{exact:true}).fill("100");
    await page.getByRole("button",{name:"补选模型蒙版",exact:true}).click();await dot(.08,.25);await expect.poll(count).toBe(1);
    await page.getByRole("button",{name:"擦除模型蒙版",exact:true}).click();await dot(.5,.5);await expect.poll(count).toBe(2);
    await page.getByRole("button",{name:"完成范围编辑，查看结果"}).click();await page.getByTestId("preview-quality").selectOption("EXACT");await settlePreview();
    basePng=await exported(await save(),"repaired-baseline");
  });
  await check("拖动实时显示范围，松手只写一次位移且修边跟随",async()=>{
    await moveMode();const before=structuredClone((await subject()).mask);await dragBy(.125,.0625,false);
    assert.deepEqual(await offset(),[0,0]);
    await expect.poll(()=>overlayPixel(.205,.3125)).toBe(112);await expect.poll(()=>overlayPixel(.625,.5625)).toBe(0);
    await page.mouse.up();await expect.poll(async()=>Math.round((await offset())[0]*10000)).toBe(1250);await ready();
    assert.equal((await subject()).mask.version,3);assert.deepEqual((await subject()).mask.strokes,before.strokes);
    await page.screenshot({path:path.join(evidenceDir,"moved-overlay.png")});
    await undo();await expect.poll(async()=> (await subject()).mask.version).toBe(2);await ready();
    await redo();await expect.poll(async()=> (await subject()).mask.version).toBe(3);await ready();
  });
  await check("移动后的精确预览与正式PNG一致，alpha平移且照片RGB未移动",async()=>{
    await position("x",12.5);await position("y",6.25);
    await page.getByRole("button",{name:"完成范围编辑，查看结果"}).click();await settlePreview();
    const previewUrl=await page.locator(".result-pane img").getAttribute("src");
    const previewFile=path.join(runDir,"translated-preview.png");fs.writeFileSync(previewFile,Buffer.from(await(await fetch(new URL(previewUrl,base))).arrayBuffer()));
    repairedPng=await exported(await save(),"translated-result");
    const output=spawnSync(python,["-c",`from PIL import Image
import numpy as np,sys,json
before=np.array(Image.open(sys.argv[1]).convert('RGBA'));after=np.array(Image.open(sys.argv[2]).convert('RGBA'));preview=np.array(Image.open(sys.argv[3]).convert('RGBA'))
expected=np.zeros((512,512),np.uint8);expected[32:,64:]=before[:-32,:-64,3]
diff=np.abs(after[:,:,3].astype(int)-expected.astype(int));assert diff.max()<=1, int(diff.max())
assert np.array_equal(before[:,:,:3],after[:,:,:3]);assert np.array_equal(preview,after)
assert after[160,105,3]==255 and after[288,320,3]==0
print(json.dumps({'maxAlphaDifference':int(diff.max()),'changedAlphaPixels':int(np.count_nonzero(before[:,:,3]!=after[:,:,3])),'rgbUnchanged':True,'previewExportEqual':True}))`,basePng,repairedPng,previewFile],{encoding:"utf8",windowsHide:true});
    assert.equal(output.status,0,output.stderr||output.stdout);report.pixelMetrics=JSON.parse(output.stdout.trim());return report.pixelMetrics;
  });
  await check("画出旧坐标边界的补选仍位于鼠标位置，重置与撤销保留笔画",async()=>{
    await moveMode();await position("x",80);await page.getByRole("button",{name:"补选模型蒙版",exact:true}).click();await dot(.08,.25);
    await expect.poll(count).toBe(3);assert.ok((await subject()).mask.strokes[2].points[0][0]<-.7);
    await expect.poll(()=>overlayPixel(.08,.25)).toBe(112);
    await page.getByRole("button",{name:"蒙版位置归零",exact:true}).click();await expect.poll(offset).toEqual([0,0]);await ready();assert.equal(await count(),3);
    await undo();await expect.poll(async()=> (await offset())[0]).toBe(.8);await ready();
    await page.getByRole("button",{name:"恢复模型范围",exact:true}).click();await expect.poll(count).toBe(0);assert.equal((await offset())[0],.8);
    await undo();await expect.poll(count).toBe(3);await ready();
  });
  await check("越界隐藏无环绕，移回后笔画可恢复，空点击与Esc不污染历史",async()=>{
    const before=structuredClone((await subject()).mask.strokes);
    await position("x",100);await position("y",100);await expect.poll(()=>overlayPixel(.9,.9)).toBe(0);
    await position("x",12.5);await position("y",6.25);assert.deepEqual((await subject()).mask.strokes,before);
    await moveMode();const original=structuredClone((await subject()).mask);await dot(.5,.5);assert.deepEqual((await subject()).mask,original);
    await dragBy(.1,.1,false);await page.keyboard.press("Escape");await page.mouse.up();assert.deepEqual((await subject()).mask,original);
    await page.screenshot({path:path.join(evidenceDir,"restored-overlay.png")});
  });
  await check("方向键按原图1像素与Shift10像素移动，撤销恢复整次动作",async()=>{
    await moveMode();await page.locator(".canvas-stage").focus();const old=await offset();await page.keyboard.press("ArrowRight");
    await expect.poll(async()=> (await offset())[0]).toBeCloseTo(old[0]+1/512,6);await ready();
    await page.keyboard.press("Shift+ArrowDown");await expect.poll(async()=> (await offset())[1]).toBeCloseTo(old[1]+10/512,6);await ready();
    await undo();await expect.poll(async()=> (await offset())[1]).toBeCloseTo(old[1],6);await ready();
    await undo();await expect.poll(async()=> (await offset())[0]).toBeCloseTo(old[0],6);await ready();
  });
  await check("刷新恢复位置草稿，轻松模式共享结果并隐藏专业移动参数",async()=>{
    const before=structuredClone((await subject()).mask);
    await page.reload({waitUntil:"networkidle"});await page.getByRole("button",{name:"恢复草稿",exact:true}).click();await loaded();await openMasks();await locate();
    assert.deepEqual((await subject()).mask,before);
    await page.getByRole("navigation",{name:"工作模式"}).getByRole("button",{name:"轻松创作"}).click();await page.getByRole("button",{name:"换背景",exact:true}).click();
    await expect(page.getByTestId("easy-background")).toBeVisible();await expect(page.getByRole("button",{name:"移动模型蒙版",exact:true})).toHaveCount(0);
    await expect(page.getByLabel("模型蒙版水平位移",{exact:true})).toHaveCount(0);assert.deepEqual((await subject()).mask,before);await settlePreview();
    await page.screenshot({path:path.join(evidenceDir,"easy-shared.png")});
    await page.getByRole("navigation",{name:"工作模式"}).getByRole("button",{name:"专业工作室"}).click();await openMasks();await locate();
  });
  await check("1100像素窗口仍能操作移动与归零，界面不横向溢出",async()=>{
    await page.setViewportSize({width:1100,height:760});await ready();await page.getByRole("button",{name:"移动模型蒙版",exact:true}).scrollIntoViewIfNeeded();
    await expect(page.getByRole("button",{name:"移动模型蒙版",exact:true})).toBeInViewport();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.screenshot({path:path.join(evidenceDir,"studio-1100.png")});await page.setViewportSize({width:1440,height:900});
  });
  await check("发色图层可独立移动，换色仍保留位置且不改背景引用",async()=>{
    await page.getByRole("button",{name:"完成范围编辑，查看结果"}).click();await portraitPanel();
    await page.getByRole("button",{name:"发色 栗棕",exact:true}).click();await settlePreview();await openMasks();
    await page.getByRole("button",{name:/选择自动发色蒙版/}).click();await ready();await position("x",2);
    const hair=async()=> (await currentRecipe(portrait.id)).localAdjustments.find(l=>l.id==="auto-hair");const before=structuredClone((await hair()).mask);
    await page.getByRole("button",{name:"完成范围编辑，查看结果"}).click();await portraitPanel();await page.getByRole("button",{name:"发色 莓红",exact:true}).click();
    await expect.poll(async()=> (await hair()).params.color).toBe("#864552");assert.deepEqual((await hair()).mask,before);
    assert.equal((await currentRecipe(portrait.id)).background.foregroundMaskId,subjectId);
  });
  assert.deepEqual(report.pageErrors,[]);
  assert.deepEqual(report.failedResponses ?? [],[]);
  report.runtimeFilesUnchanged=Object.entries(report.runtimeFileHashes).every(([file,hash])=>hashFile(file)===hash);
  assert.equal(report.runtimeFilesUnchanged,true);
  report.status="passed";
} catch(error) {
  report.status="failed"; report.error=error.stack ?? error.message;
  if(page) await page.screenshot({path:path.join(runDir,"failure.png")}).catch(()=>{});
  console.error("失败: "+error.message); process.exitCode=1;
} finally {
  stop(); if(browser) await browser.close().catch(()=>{});
  if(logFd!==undefined) fs.closeSync(logFd);
  report.finishedAt=new Date().toISOString();
  fs.writeFileSync(path.join(root,"verification/r21-alpha-transform-e2e.json"),JSON.stringify(report,null,2)+"\n");
  console.log("报告: verification/r21-alpha-transform-e2e.json");
}
