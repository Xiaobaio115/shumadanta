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
const runDir = path.join(root, ".run", "alpha-refine-e2e-" + Date.now());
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
  const evidenceDir = path.join(root, "verification/r19-alpha-refine");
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
    await page.getByLabel("项目名称").fill("R19 模型蒙版修边验收");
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
  await check("真实模型橙色覆盖可见，透明底图保存基线", async()=>{
    await locate();
    await expect(page.getByRole("button",{name:"移动 / 缩放",exact:true})).toHaveCount(0);
    await expect(page.getByRole("button",{name:"重画范围",exact:true})).toHaveCount(0);
    await expect.poll(()=>overlayPixel(.5,.5)).toBeGreaterThan(80);
    await expect.poll(()=>overlayPixel(.08,.25)).toBeLessThan(30);
    await page.screenshot({path:path.join(evidenceDir,"model-overlay.png")});
    await page.getByRole("button",{name:"完成范围编辑，查看结果"}).click();
    await page.getByTestId("preview-quality").selectOption("EXACT"); await settlePreview();
    basePng=await exported(await save(),"model-before");
    return {overlay:"verification/r19-alpha-refine/model-overlay.png",basePng:path.relative(root,basePng)};
  });
  await check("补选与擦除即写草稿，覆盖按笔画顺序更新且不重跑模型", async()=>{
    await locate();
    let guideRequests=0;
    const listener=req=>{if(req.method()==="POST" && req.url().includes("/draft-preview") && req.postData()?.includes("alpha-guide-"))guideRequests++;};
    page.on("request",listener);
    await page.getByLabel("画笔半径数值",{exact:true}).fill("4");
    await page.getByLabel("画笔硬度数值",{exact:true}).fill("100");
    await page.getByLabel("画笔不透明度数值",{exact:true}).fill("100");
    await page.getByRole("button",{name:"补选模型蒙版",exact:true}).click(); await dot(.08,.25);
    await expect.poll(count).toBe(1); assert.equal((await subject()).mask.version,2);
    await expect.poll(()=>overlayPixel(.08,.25)).toBe(112);
    await page.getByRole("button",{name:"擦除模型蒙版",exact:true}).click(); await dot(.5,.5);
    await expect.poll(count).toBe(2); await expect.poll(()=>overlayPixel(.5,.5)).toBe(0);
    assert.deepEqual((await subject()).mask.strokes.map(s=>s.mode),["ADD","ERASE"]);
    await page.screenshot({path:path.join(evidenceDir,"refined-overlay.png")});
    page.off("request",listener); assert.equal(guideRequests,0);
    return {guideRequests,strokes:(await subject()).mask.strokes};
  });
  await check("撤回末笔、草稿撤销重做和恢复模型范围均保留历史", async()=>{
    await page.getByRole("button",{name:"撤回最后一笔"}).click(); await expect.poll(count).toBe(1);
    await undo(); await expect.poll(count).toBe(2);
    await redo(); await expect.poll(count).toBe(1);
    await undo(); await expect.poll(count).toBe(2);
    await page.getByRole("button",{name:"恢复模型范围"}).click();
    await expect.poll(async()=> (await subject()).mask.version).toBe(1); assert.equal((await subject()).mask.strokes,undefined);
    await undo(); await expect.poll(count).toBe(2);
    await ready(); await expect.poll(()=>overlayPixel(.5,.5)).toBe(0);
  });
  await check("Esc取消未完成笔画，轻松模式隐藏修边控件并共享已有笔画", async()=>{
    await page.getByRole("button",{name:"补选模型蒙版",exact:true}).click();
    const p=await at(.3,.3); await page.mouse.move(p.x,p.y); await page.mouse.down();
    await page.mouse.move(p.x+15,p.y+15); await page.keyboard.press("Escape"); await page.mouse.up();
    assert.equal(await count(),2);
    await page.getByRole("navigation",{name:"工作模式"}).getByRole("button",{name:"轻松创作"}).click();
    await page.getByRole("button",{name:"换背景",exact:true}).click();
    await expect(page.getByTestId("easy-background")).toBeVisible();
    await expect(page.getByRole("button",{name:"补选模型蒙版",exact:true})).toHaveCount(0); assert.equal(await count(),2);
    await settlePreview();
    await page.screenshot({path:path.join(evidenceDir,"easy-shared-result.png")});
    await page.getByRole("navigation",{name:"工作模式"}).getByRole("button",{name:"专业工作室"}).click();
    await openMasks(); await locate(); assert.equal(await count(),2);
  });
  await check("刷新恢复修边草稿，精确预览与正式PNG导出逐像素一致", async()=>{
    await page.reload({waitUntil:"networkidle"});
    await page.getByRole("button",{name:"\u6062\u590d\u8349\u7a3f",exact:true}).click();
    await loaded(); await openMasks(); await locate();
    assert.equal(await count(),2);
    repairedRecipe=(await draft(portrait.id)).recipe;
    await page.getByRole("button",{name:"完成范围编辑，查看结果"}).click();
    await page.getByTestId("preview-quality").selectOption("EXACT"); await settlePreview();
    const previewUrl=await page.locator(".result-pane img").getAttribute("src");
    const preview=Buffer.from(await (await fetch(new URL(previewUrl,base))).arrayBuffer());
    const previewFile=path.join(runDir,"refined-preview.png");fs.writeFileSync(previewFile,preview);
    repairedPng=await exported(await save(),"refined-after");
    const metrics=spawnSync(python,["-c",`from PIL import Image
import numpy as np,sys,json
before=np.array(Image.open(sys.argv[1]).convert('RGBA')); after=np.array(Image.open(sys.argv[2]).convert('RGBA')); preview=np.array(Image.open(sys.argv[3]).convert('RGBA'))
assert before.shape==after.shape==(512,512,4)
assert before[128,41,3]<50 and after[128,41,3]==255
assert before[256,256,3]>200 and after[256,256,3]==0
assert np.array_equal(before[:,:,:3],after[:,:,:3])
y,x=np.ogrid[:512,:512]; outside=((x+.5-40.96)**2+(y+.5-128)**2>21.5**2)&((x+.5-256)**2+(y+.5-256)**2>21.5**2)
assert np.array_equal(before[outside],after[outside])
assert np.array_equal(preview,after)
print(json.dumps({'changedAlphaPixels':int(np.count_nonzero(before[:,:,3]!=after[:,:,3])),'outsideUnchanged':True,'rgbUnchanged':True,'previewExportEqual':True}))`,basePng,repairedPng,previewFile],{encoding:"utf8",windowsHide:true});
    assert.equal(metrics.status,0,metrics.stderr||metrics.stdout); return JSON.parse(metrics.stdout.trim());
  });
  await check("反选在修边之后执行，原笔画和恢复版本保持可编辑", async()=>{
    await locate();
    await page.getByLabel("反选当前蒙版",{exact:true}).check();
    await expect.poll(()=>overlayPixel(.08,.25)).toBe(0); await expect.poll(()=>overlayPixel(.5,.5)).toBe(112);
    await page.getByLabel("反选当前蒙版",{exact:true}).uncheck();
    await expect.poll(()=>overlayPixel(.08,.25)).toBe(112); assert.equal(await count(),2);
  });
  await check("迟到的蒙版预览不得覆盖切图后的新画布", async()=>{
    let release; const gate=new Promise(resolve=>release=resolve); let captured=false;
    const handler=async route=>{
      if(route.request().postData()?.includes("alpha-guide-")){captured=true; await gate;}
      try{await route.continue();}catch{}
    };
    await page.route("**/api/v1/photos/*/draft-previews",handler);
    await page.getByLabel("主体蒙版羽化数值",{exact:true}).fill("2");
    // Feather changes the guide identity; only this request is delayed.
    try {
      await expect.poll(async()=> (await subject()).mask.feather).toBe(.02);
      await expect.poll(()=>captured).toBe(true);
      await page.goto(base+"/#/studio/"+projectId+"?photoId="+blank.id,{waitUntil:"domcontentloaded"});
    } finally { release(); await page.unroute("**/api/v1/photos/*/draft-previews",handler); }
    await loaded(); await expect(page.getByTestId("alpha-overlay")).toHaveCount(0);
    assert.equal((await draft(blank.id))?.recipe.localAdjustments.length ?? 0,0);
    await page.goto(base+"/#/studio/"+projectId+"?photoId="+portrait.id,{waitUntil:"networkidle"}); await loaded(); await openMasks();
    await page.getByLabel("主体蒙版羽化数值",{exact:true}).fill("1"); await locate(); assert.equal(await count(),2);
  });
  await check("小窗口仍可定位选区和操作补选擦除",async()=>{
    await page.setViewportSize({width:1100,height:760}); await ready();
    await page.getByRole("button",{name:"擦除模型蒙版",exact:true}).click();
    await expect(page.getByRole("button",{name:"擦除模型蒙版",exact:true})).toBeInViewport();
    assert.equal(await count(),2);
    await page.screenshot({path:path.join(evidenceDir,"studio-1100.png")});
    await page.setViewportSize({width:1440,height:900});
  });

  await check("自动发色可独立修边，换色保留笔画且背景仍引用人物层",async()=>{
    await page.getByRole("button",{name:"完成范围编辑，查看结果"}).click();
    await portraitPanel();
    await page.getByRole("button",{name:"发色 栗棕",exact:true}).click(); await settlePreview();
    await openMasks();
    await page.getByRole("button",{name:/选择自动发色蒙版/}).click(); await ready();
    await page.getByRole("button",{name:"擦除模型蒙版",exact:true}).click(); await dot(.5,.2);
    const hair=async()=> (await draft(portrait.id))?.recipe.localAdjustments.find(l=>l.id==="auto-hair");
    await expect.poll(async()=> (await hair())?.mask.strokes?.length).toBe(1);
    const original=structuredClone((await hair()).mask);
    await page.getByRole("button",{name:"完成范围编辑，查看结果"}).click(); await portraitPanel();
    await page.getByRole("button",{name:"发色 莓红",exact:true}).click();
    await expect.poll(async()=> (await hair())?.params.color).toBe("#864552");
    assert.deepEqual((await hair()).mask,original);
    assert.equal((await draft(portrait.id)).recipe.background.foregroundMaskId,subjectId);
    return {refinedHair:true,backgroundSeparated:true};
  });
  await check("无主体时显示真实失败并阻止画笔落盘，移除失败层可恢复",async()=>{
    await page.goto(base+"/#/studio/"+projectId+"?photoId="+blank.id,{waitUntil:"networkidle"}); await loaded(); await openMasks();
    await page.getByRole("button",{name:"AI 识别主体",exact:true}).click();
    const locateButton=page.getByRole("button",{name:"定位并编辑蒙版",exact:true});
    if(await locateButton.isVisible()) await locateButton.click();
    await expect(page.getByTestId("alpha-overlay-status")).toContainText(/未识别到|失败/,{timeout:150000});
    await expect(page.getByRole("button",{name:"画布补选模型蒙版"})).toBeDisabled();
    await page.getByRole("button",{name:"补选模型蒙版",exact:true}).click(); await dot(.5,.5);
    const failed=(await draft(blank.id)).recipe;
    assert.equal(failed.localAdjustments[0].mask.version,1); assert.equal(failed.localAdjustments[0].mask.strokes,undefined);
    await page.screenshot({path:path.join(evidenceDir,"subject-failure.png")});
    await page.getByRole("button",{name:"删除蒙版",exact:true}).click(); await settlePreview();
    assert.equal((await currentRecipe(blank.id)).background.mode,"KEEP");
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
  fs.writeFileSync(path.join(root,"verification/r19-alpha-refine-e2e.json"),JSON.stringify(report,null,2)+"\n");
  console.log("报告: verification/r19-alpha-refine-e2e.json");
}
