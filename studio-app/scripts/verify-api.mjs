import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root } from './environment.mjs';

if (process.argv.includes('--help')) {
  console.log('用法：npm run verify:api\n先完成 npm run build:backend，并释放 8080 端口。脚本创建隔离数据目录，启动真实后端，检查基础协议与重启持久化；不启动 worker，不验证图像效果。日志保存在 .run，结果在 verification/api-smoke.json。');
  process.exit(0);
}
const jar = path.join(root, 'backend', 'target', 'studio-backend-0.1.0.jar');
const base = 'http://127.0.0.1:8080';
const report = { startedAt: new Date().toISOString(), status: 'running', scope: 'backend bootstrap/security/projects/restart persistence; no worker or image validation', checks: [] };
let child;
let logFd;
let runDir;
let nonce;
let stage = 'prerequisites';

async function requirePort() {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error('8080 端口已占用。请先停止现有服务；脚本不会连接或停止已有服务。')));
    server.listen(8080, '127.0.0.1', () => server.close(resolve));
  });
}
function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    if (process.platform === 'win32') {
      const result = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
      if (result.error || result.status !== 0) child.kill('SIGTERM');
    } else child.kill('SIGTERM');
  }
}
async function stopAndWait() {
  const previous = child;
  stop();
  const deadline = Date.now() + 10000;
  while (previous && previous.exitCode === null && previous.signalCode === null && Date.now() < deadline) await delay(50);
  if (previous && previous.exitCode === null && previous.signalCode === null) throw new Error('测试后端未能停止，请检查本轮日志。');
  child = undefined;
  if (logFd !== undefined) { fs.closeSync(logFd); logFd = undefined; }
}
async function start() {
  logFd = fs.openSync(path.join(runDir, 'backend.log'), 'a');
  child = spawn('java', ['-jar', jar], {
    cwd: root, windowsHide: true, stdio: ['ignore', logFd, logFd],
    env: { ...process.env, STUDIO_DATA_DIR: path.join(runDir, 'data'), STUDIO_WORKER_TOKEN: '' },
  });
  let launchError;
  child.on('error', error => { launchError = error; });
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (launchError) throw launchError;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('测试后端提前退出，详见 backend.log');
    try {
      const response = await fetch(`${base}/api/v1/system/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok && (await response.json()).data?.databaseVersion === 4) return;
    } catch {}
    await delay(250);
  }
  throw new Error('测试后端未在45秒内就绪');
}
async function api(route, { method = 'GET', body, headers = {}, expected = 200, useNonce = true } = {}) {
  const response = await fetch(`${base}${route}`, {
    method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(useNonce && nonce ? { 'X-Studio-Nonce': nonce } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, expected, `${method} ${route} 返回 ${response.status}，期望 ${expected}`);
  const payload = await response.json();
  assert.equal(typeof payload.requestId, 'string', '响应必须含 requestId');
  assert.equal(response.headers.get('x-request-id'), payload.requestId, '响应头与正文 requestId 一致');
  if (expected >= 400) {
    assert.equal(typeof payload.error?.code, 'string');
    return payload.error;
  }
  assert.ok(Object.hasOwn(payload, 'data'));
  return payload.data;
}
async function check(name, work) {
  try { await work(); report.checks.push({ name, passed: true }); console.log(`通过 · ${name}`); }
  catch (error) { report.checks.push({ name, passed: false, message: error.message }); throw error; }
}
process.on('exit', stop);
process.on('SIGINT', () => { stop(); process.exit(130); });
process.on('SIGTERM', () => { stop(); process.exit(143); });

try {
  assert.ok(fs.existsSync(jar), '后端 JAR 尚未生成，请先完成 npm run build:backend');
  await requirePort();
  const runs = path.join(root, '.run');
  fs.mkdirSync(runs, { recursive: true });
  runDir = fs.mkdtempSync(path.join(runs, 'api-smoke-'));
  report.runDirectory = path.relative(root, runDir).split(path.sep).join('/');
  stage = 'runtime';
  await start();
  await check('真实后端已启动，未配置 worker 时状态准确', async () => {
    const health = await api('/api/v1/system/health');
    assert.equal(health.databaseVersion, 4);
    assert.equal(health.workerConfigured, false);
    assert.equal(health.workerOnline, false);
  });
  await check('读取会话 nonce', async () => {
    const data = await api('/api/v1/system/bootstrap');
    assert.equal(data.apiVersion, 'v1');
    assert.ok(typeof data.nonce === 'string' && data.nonce.length > 0);
    nonce = data.nonce;
  });
  await check('无 nonce 的写请求被拒绝', () => api('/api/v1/projects', { method: 'POST', body: { name: '不可写入' }, useNonce: false, expected: 403 }));
  await check('外部 Origin 被拒绝', () => api('/api/v1/projects', { headers: { Origin: 'https://outside.invalid' }, expected: 403 }));
  await check('浏览器不能访问 worker 内部路由', () => api('/internal/v1/jobs/claim', { method: 'POST', body: { workerId: 'smoke' }, headers: { Origin: base }, expected: 403 }));
  await check('未配置 worker 凭证时内部接口不可用', () => api('/internal/v1/jobs/claim', { method: 'POST', body: { workerId: 'smoke' }, expected: 503 }));
  await check('未运行图像服务时不报告工具就绪', async () => {
    const data = await api('/api/v1/system/capabilities');
    assert.ok(Array.isArray(data.tools) && data.tools.length > 0);
    assert.ok(data.tools.every(tool => tool.availability !== 'READY'));
  });
  let projectId;
  await check('新数据库无预置项目，创建项目可读取', async () => {
    assert.deepEqual((await api('/api/v1/projects')).items, []);
    const created = await api('/api/v1/projects', { method: 'POST', body: { name: '接口验证项目' }, expected: 201 });
    projectId = created.id;
    assert.equal(typeof projectId, 'string');
    const projects = (await api('/api/v1/projects')).items;
    assert.equal(projects.length, 1);
    assert.equal(projects[0].id, projectId);
    assert.equal(projects[0].name, '接口验证项目');
  });
  await check('重启后保留项目，旧会话失效', async () => {
    const oldNonce = nonce;
    await stopAndWait();
    await requirePort();
    await start();
    const projects = (await api('/api/v1/projects')).items;
    assert.ok(projects.some(project => project.id === projectId));
    nonce = (await api('/api/v1/system/bootstrap')).nonce;
    assert.notEqual(nonce, oldNonce);
    await api('/api/v1/projects', { method: 'POST', body: { name: '旧会话不应创建' }, headers: { 'X-Studio-Nonce': oldNonce }, expected: 403 });
    assert.equal((await api('/api/v1/projects')).items.length, 1);
  });
  report.status = 'passed';
} catch (error) {
  report.status = stage === 'prerequisites' ? 'blocked' : 'failed';
  report.error = error.message;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  try { await stopAndWait(); } catch (error) { report.cleanupError = error.message; report.status = 'failed'; process.exitCode = 1; }
  report.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.join(root, 'verification'), { recursive: true });
  fs.writeFileSync(path.join(root, 'verification', 'api-smoke.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`后端基础验证：${report.status}。结果：verification/api-smoke.json`);
}
