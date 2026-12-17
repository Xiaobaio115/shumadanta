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
const runDir = path.join(root, ".run", "eyeshadow-makeup-e2e-" + Date.now());
fs.mkdirSync(runDir, { recursive: true });
const report = { startedAt: new Date().toISOString(), status: "running", runDirectory: path.relative(root, runDir), checks: [], pageErrors: [] };
let launcher, eyeshadowser, page, logFd;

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
  eyeshadowser = await chromium.launch({ channel: "msedge", headless: true });
  page = await (await eyeshadowser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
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

  let projectId, portrait, astronaut, blank;
  const evidenceDir = path.join(root, "verification/r22-eyeshadow-makeup");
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


  const inputBlank=path.join(runDir,"no-face.png");
  const makeBlank=spawnSync(python,["-c","from PIL import Image; import sys; Image.new('RGB',(512,512),(210,210,210)).save(sys.argv[1])",inputBlank],{encoding:"utf8",windowsHide:true});
  assert.equal(makeBlank.status,0,makeBlank.stderr);
  await check("导入两张既有人像和无脸负样本，隔离数据并使用真实本机模型",async()=>{
    await page.getByRole("button",{name:"新建项目并导入"}).click();
    await page.getByLabel("项目名称").fill("R22 自动眼影验收");
    await page.locator("input[type=file]").setInputFiles([
      path.join(root,"verification/r10-samples/NHQ202009150002.png"),
      path.join(root,"assets/samples/astronaut.png"),inputBlank,
    ]);
    await page.getByRole("dialog").getByRole("button",{name:"导入照片",exact:true}).click();
    await expect(page.getByRole("button",{name:"完成",exact:true})).toBeVisible({timeout:120000});
    projectId=(await api("/projects")).items[0].id;
    const photos=await until(async()=>{
      const items=(await api("/projects/"+projectId+"/photos")).items;
      return items.length===3&&items.every(p=>p.importState==="READY")&&items;
    },120000);
    portrait=photos.find(p=>p.displayName==="NHQ202009150002.png");
    astronaut=photos.find(p=>p.displayName==="astronaut.png"); blank=photos.find(p=>p.displayName==="no-face.png");
    assert.ok(portrait&&astronaut&&blank);
    await page.getByRole("button",{name:"完成",exact:true}).click();
    return {independentExistingPortraits:2,syntheticNegative:1,newRealPortraits:0};
  });
  let savedMask,ids;
  await check("专业模式真实478点定位：左右眼影十六顶点选区实时进入草稿",async()=>{
    await page.goto(base+"/#/studio/"+projectId+"?photoId="+portrait.id,{waitUntil:"networkidle"});
    await loaded(); await portraitPanel();
    await expect(page.getByRole("button",{name:"眼影 奶茶",exact:true})).toBeEnabled({timeout:60000});
    await page.getByRole("button",{name:"眼影 奶茶",exact:true}).click();
    const d=await until(async()=>{const d=await draft(portrait.id);return d?.recipe.localAdjustments.length===2&&d;},180000);
    const layers=d.recipe.localAdjustments; ids=layers.map(l=>l.id); savedMask=layers[0].mask;
    assert.ok(layers.every(l=>l.kind==="LOCAL_TINT"&&l.mask.kind==="POLYGON"&&l.mask.points.length===16&&l.mask.feather===0));
    await expect(page.getByTestId("eyeshadow-status")).toContainText("1 张人脸");
    await expect(page.getByRole("button",{name:"编辑人脸 1 · 画面左眼影轮廓"})).toBeVisible();
    await settlePreview();
    await page.screenshot({path:path.join(evidenceDir,"professional.png"),animations:"disabled"});
    return {layers:2,points:16,feather:0,ids};
  });
  await check("换色与强度即时写入同一组眼睑选区，无需应用",async()=>{
    await page.getByRole("button",{name:"眼影 玫瑰",exact:true}).click();
    await page.getByTestId("eyeshadow-amount").evaluate(el=>{el.value="0.65";el.dispatchEvent(new Event("input",{bubbles:true}));});
    const d=await until(async()=>{const d=await draft(portrait.id);return d?.recipe.localAdjustments.every(l=>l.params.color==="#AE777C"&&l.params.amount===.65)&&d;});
    assert.deepEqual(d.recipe.localAdjustments.map(l=>l.id),ids); assert.deepEqual(d.recipe.localAdjustments[0].mask,savedMask);
    await page.getByTestId("preview-quality").selectOption("EXACT"); await settlePreview();
    await expect(page.getByTestId("preview-quality-current")).toContainText("精确",{timeout:120000});
    return {color:"#AE777C",amount:.65,sameContours:true};
  });
  await check("成组撤销重做、轮廓显示与移动、换色退出范围编辑",async()=>{
    for(let i=0;i<3;i++) await page.getByRole("button",{name:"撤销草稿操作",exact:true}).first().click();
    await until(async()=>((await draft(portrait.id))?.recipe.localAdjustments.length??0)===0);
    for(let i=0;i<3;i++) await page.getByRole("button",{name:"重做草稿操作",exact:true}).first().click();
    await until(async()=>(await draft(portrait.id))?.recipe.localAdjustments[0]?.params.amount===.65);
    await page.getByRole("button",{name:"编辑人脸 1 · 画面左眼影轮廓"}).click();
    await expect(page.getByTestId("lasso-hint")).toBeVisible();
    const handle=page.getByTestId("polygon-move"); await expect(handle).toBeVisible();
    const box=await handle.boundingBox(); assert.ok(box);
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2); await page.mouse.down();
    await page.mouse.move(box.x+box.width/2+10,box.y+box.height/2+5,{steps:3}); await page.mouse.up();
    await until(async()=>JSON.stringify((await draft(portrait.id))?.recipe.localAdjustments[0].mask)!==JSON.stringify(savedMask));
    await page.getByRole("button",{name:"撤销草稿操作",exact:true}).first().click();
    await until(async()=>JSON.stringify((await draft(portrait.id))?.recipe.localAdjustments[0].mask)===JSON.stringify(savedMask));
    await page.screenshot({path:path.join(evidenceDir,"outline.png"),animations:"disabled"});
    // Re-selecting the current swatch closes the overlay without adding a history entry.
    await page.getByRole("button",{name:"眼影 玫瑰",exact:true}).click();
    await expect(page.getByTestId("polygon-selection")).toHaveCount(0);
    await settlePreview();
    return {atomicCreation:true,movable:true,colourShowsResult:true};
  });
  await check("专业明暗保留与停用状态、归零恢复和左右眼影图层名称",async()=>{
    const preserve=page.getByRole("checkbox",{name:"眼影保留明暗",exact:true});
    await preserve.uncheck(); await until(async()=>(await draft(portrait.id))?.recipe.localAdjustments.every(l=>!l.params.preserveLuminance));
    await preserve.check(); await until(async()=>(await draft(portrait.id))?.recipe.localAdjustments.every(l=>l.params.preserveLuminance));
    await page.getByRole("button",{name:"编辑人脸 1 · 画面右眼影轮廓"}).click();
    const enabled=page.getByRole("checkbox",{name:"启用当前蒙版",exact:true}); await enabled.uncheck();
    await page.getByRole("button",{name:"眼影 玫瑰",exact:true}).click();
    await page.getByTestId("eyeshadow-amount").evaluate(el=>{el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await until(async()=>{const d=await draft(portrait.id);return d?.recipe.localAdjustments.every(l=>l.params.amount===0)&&d.recipe.localAdjustments[1].enabled===false;});
    await expect(page.getByTestId("eyeshadow-makeup")).toContainText("部分眼影层已停用");
    await page.getByRole("button",{name:"编辑人脸 1 · 画面右眼影轮廓"}).click(); await enabled.check();
    await page.getByTestId("eyeshadow-amount").evaluate(el=>{el.value="0.65";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await until(async()=>(await draft(portrait.id))?.recipe.localAdjustments.every(l=>l.params.amount===.65&&l.enabled));
    await settlePreview();
    return {preserveLuminance:true,disabledNotReenabledByColour:true,zeroStrengthStored:true};
  });
  let saved,previewFile;
  await check("保存版本与刷新恢复，调整眼影不新增图层",async()=>{
    await settlePreview(); const previous=(await api("/photos/"+portrait.id)).currentRevisionId;
    await page.getByRole("button",{name:"保存版本",exact:true}).click();
    saved=await until(async()=>{const p=await api("/photos/"+portrait.id);return p.currentRevisionId!==previous&&p;},120000);
    assert.equal(saved.currentRevision.recipe.localAdjustments.length,2);
    await page.reload({waitUntil:"networkidle"}); await loaded(); await portraitPanel();
    await page.getByRole("button",{name:"眼影 烟紫",exact:true}).click();
    const d=await until(async()=>{const d=await draft(portrait.id);return d?.recipe.localAdjustments[0]?.params.color==="#807086"&&d;});
    assert.deepEqual(d.recipe.localAdjustments.map(l=>l.id),ids);
    await page.getByRole("button",{name:"撤销草稿操作",exact:true}).first().click(); await settlePreview();
    await page.getByTestId("preview-quality").selectOption("EXACT"); await settlePreview();
    await expect(page.getByTestId("preview-quality-current")).toContainText("精确",{timeout:120000});
    previewFile=path.join(runDir,"eyeshadow-preview.jpg");
    const url=await page.locator(".result-pane img").getAttribute("src"); const response=await fetch(new URL(url,base)); assert.equal(response.status,200);
    fs.writeFileSync(previewFile,Buffer.from(await response.arrayBuffer()));
    return {savedRevision:saved.currentRevisionId,restoredIds:true};
  });
  await check("正式PNG导出像素验证：眼睑生效，眼睛嘴唇及范围外不变，按预览编码比较一致",async()=>{
    const reference=JSON.parse(JSON.stringify(saved.currentRevision.recipe)); reference.localAdjustments=[];
    const plain=(await post("/photos/"+portrait.id+"/revisions",{parentId:saved.currentRevisionId,recipe:reference,label:"R22 关闭眼影参考"},saved.version)).photo;
    const edited=await exported(saved.currentRevisionId,"eyeshadow-makeup"), original=await exported(plain.currentRevisionId,"reference");
    const detection=(await api("/photos/"+portrait.id+"/face-landmarks")).detection;
    const input=path.join(evidenceDir,"pixel-input.json");
    fs.writeFileSync(input,JSON.stringify({layers:saved.currentRevision.recipe.localAdjustments,faces:detection.faces}));
    const metrics=spawnSync(python,[path.join(root,"scripts/verify-eyeshadow-pixels.py"),original,edited,input,path.join(evidenceDir,"comparison.png"),previewFile],{encoding:"utf8",windowsHide:true,timeout:60000});
    assert.equal(metrics.status,0,metrics.stderr||metrics.stdout); const result=JSON.parse(metrics.stdout.trim());
    fs.writeFileSync(path.join(evidenceDir,"pixel-metrics.json"),JSON.stringify(result,null,2));
    // The zero-intensity recipe uses the production renderer too, not a local image substitute.
    const zero=JSON.parse(JSON.stringify(saved.currentRevision.recipe)); zero.localAdjustments.forEach(l=>{l.params.amount=0;});
    const zeroSaved=(await post("/photos/"+portrait.id+"/revisions",{parentId:plain.currentRevisionId,recipe:zero,label:"R22 眼影归零参考"},plain.version)).photo;
    const zeroFile=await exported(zeroSaved.currentRevisionId,"zero-eyeshadows");
    const equal=spawnSync(python,["-c","from PIL import Image; import numpy as np,sys; assert np.array_equal(np.array(Image.open(sys.argv[1])),np.array(Image.open(sys.argv[2])))",original,zeroFile],{encoding:"utf8",windowsHide:true});
    assert.equal(equal.status,0,equal.stderr); result.zeroRestoresOriginal=true; fs.writeFileSync(path.join(evidenceDir,"pixel-metrics.json"),JSON.stringify(result,null,2)); return result;
  });
  await check("轻松模式眼影入口仅显示色卡与强度，手动参数折叠，移除可撤销",async()=>{
    await page.goto(base+"/#/creative/"+projectId+"?photoId="+astronaut.id,{waitUntil:"networkidle"}); await loaded();
    await page.getByRole("button",{name:"妆发",exact:true}).click(); await page.getByRole("button",{name:"眼影",exact:true}).click();
    await expect(page.getByRole("heading",{name:"给眼睛添一点色彩"})).toBeVisible();
    await expect(page.getByTestId("creative-local-kind")).toHaveCount(0);
    await page.getByRole("button",{name:"眼影 玫瑰",exact:true}).click();
    await until(async()=>(await draft(astronaut.id))?.recipe.localAdjustments.length===2,180000);
    await expect(page.getByRole("button",{name:"编辑人脸 1 · 画面左眼影轮廓"})).toHaveCount(0);
    await expect(page.getByRole("checkbox",{name:"眼影保留明暗"})).toHaveCount(0);
    await page.getByTestId("eyeshadow-amount").evaluate(el=>{el.value="0.4";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await until(async()=>(await draft(astronaut.id))?.recipe.localAdjustments.every(l=>l.params.amount===.4));
    await settlePreview(); await page.screenshot({path:path.join(evidenceDir,"easy.png"),animations:"disabled"});
    await page.getByRole("button",{name:"移除自动眼影",exact:true}).click();
    await until(async()=>((await draft(astronaut.id))?.recipe.localAdjustments.length??0)===0);
    await page.getByRole("button",{name:"历史",exact:true}).click(); await page.getByRole("button",{name:"撤销草稿操作",exact:true}).first().click();
    await until(async()=>(await draft(astronaut.id))?.recipe.localAdjustments.length===2);
    return {simpleTools:true,manualCollapsed:true,secondExistingPortrait:true,removeUndo:true};
  });
  await check("两种模式共用结果，1100px专业布局与另一张真人的正式导出",async()=>{
    await page.goto(base+"/#/studio/"+projectId+"?photoId="+astronaut.id,{waitUntil:"networkidle"}); await loaded(); await portraitPanel();
    await expect(page.getByTestId("eyeshadow-amount")).toHaveValue("0.4");
    await expect(page.getByTestId("eyeshadow-makeup")).not.toContainText("已移除自动眼影");
    await page.getByRole("button",{name:"完成范围编辑，查看结果",exact:true}).click();
    await page.getByTestId("preview-quality").selectOption("EXACT"); await settlePreview();
    await page.setViewportSize({width:1100,height:800});
    await page.getByRole("button",{name:"编辑人脸 1 · 画面左眼影轮廓"}).scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(evidenceDir,"studio-1100.png"),animations:"disabled"});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),"窗口不应产生横向滚动");
    await page.setViewportSize({width:1440,height:900});
    const previous=(await api("/photos/"+astronaut.id)).currentRevisionId; await page.getByRole("button",{name:"保存版本",exact:true}).click();
    const saved=await until(async()=>{const p=await api("/photos/"+astronaut.id);return p.currentRevisionId!==previous&&p;},120000);
    const reference=JSON.parse(JSON.stringify(saved.currentRevision.recipe)); reference.localAdjustments=[];
    const plain=(await post("/photos/"+astronaut.id+"/revisions",{parentId:saved.currentRevisionId,recipe:reference,label:"R22 第二人像关闭眼影"},saved.version)).photo;
    const edited=await exported(saved.currentRevisionId,"smile-eyeshadows",astronaut.id), original=await exported(plain.currentRevisionId,"smile-reference",astronaut.id);
    const detection=(await api("/photos/"+astronaut.id+"/face-landmarks")).detection;
    const input=path.join(evidenceDir,"smile-input.json"); fs.writeFileSync(input,JSON.stringify({layers:saved.currentRevision.recipe.localAdjustments,faces:detection.faces}));
    const metrics=spawnSync(python,[path.join(root,"scripts/verify-eyeshadow-pixels.py"),original,edited,input,path.join(evidenceDir,"smile-comparison.png")],{encoding:"utf8",windowsHide:true,timeout:60000});
    assert.equal(metrics.status,0,metrics.stderr||metrics.stdout); const result=JSON.parse(metrics.stdout.trim());
    fs.writeFileSync(path.join(evidenceDir,"smile-metrics.json"),JSON.stringify(result,null,2)); return result;
  });
  await check("无脸负样本显示定位失败原因，不生成假眼影图层",async()=>{
    await page.goto(base+"/#/creative/"+projectId+"?photoId="+blank.id,{waitUntil:"networkidle"}); await loaded();
    await page.getByRole("button",{name:"妆发",exact:true}).click(); await page.getByRole("button",{name:"眼影",exact:true}).click();
    await page.getByRole("button",{name:"眼影 奶茶",exact:true}).click();
    await expect(page.getByTestId("eyeshadow-status")).toContainText("没有可用的人脸轮廓",{timeout:180000});
    assert.equal((await draft(blank.id))?.recipe.localAdjustments.length??0,0);
    await page.screenshot({path:path.join(evidenceDir,"no-face.png"),animations:"disabled"});
    return {layers:0,realModelNegative:true};
  });
  assert.deepEqual(report.pageErrors,[]); assert.deepEqual(report.failedResponses??[],[]);
  for(const [file,digest] of Object.entries(report.runtimeFileHashes)) assert.equal(hashFile(file),digest,file+" changed during acceptance");
  report.runtimeFilesUnchanged=true; report.status="passed";
} catch(error) {
  report.status="failed"; report.error=error.message;
  if(page) await page.screenshot({path:path.join(runDir,"failure.png")}).catch(()=>{});
  throw error;
} finally {
  report.finishedAt=new Date().toISOString();
  fs.writeFileSync(path.join(root,"verification/r22-eyeshadow-makeup-e2e.json"),JSON.stringify(report,null,2));
  await eyeshadowser?.close().catch(()=>{}); stop();
}
console.log("R22 自动眼影真实界面联调：passed");
