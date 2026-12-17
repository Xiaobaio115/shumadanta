import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { root, python } from './environment.mjs';
import { resolveRuntimeBuild } from './runtime-build.mjs';

const production = process.argv.includes('--production');
const backendOnly = process.argv.includes('--backend-only');
const noWorker = backendOnly || process.argv.includes('--no-worker');
const apiPort = Number(process.env.STUDIO_PORT || 8080);
if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) throw new Error('STUDIO_PORT 必须是 1–65535 的整数。');
if (!production && !backendOnly && apiPort !== 8080) throw new Error('STUDIO_PORT 自定义端口用于生产或仅后端模式；Vite 开发模式使用 8080。');
const children = [];
let closing = false;
let workerRestartTimer;
const workerRestarts = [];
const env = {
  ...process.env,
  STUDIO_DATA_DIR: path.resolve(process.env.STUDIO_DATA_DIR || path.join(root, 'data')),
  STUDIO_WORKER_TOKEN: noWorker ? '' : randomBytes(32).toString('hex'),
  STUDIO_API_URL: `http://127.0.0.1:${apiPort}`,
  PYTHONDONTWRITEBYTECODE: '1',
  PYTHONUNBUFFERED: '1',
};

async function requirePort(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error(`端口 ${port} 已被占用，请先关闭现有服务。`)));
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}

function stop(code = 0) {
  if (closing) return;
  closing = true;
  clearTimeout(workerRestartTimer);
  for (const child of children.slice().reverse()) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore', windowsHide: true, timeout: 5000,
      });
    } else {
      child.kill('SIGTERM');
    }
  }
  process.exitCode = code;
}

function launch(command, args, cwd, name, onStopped) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
  children.push(child);
  child.on('error', error => console.error(`${name}：${error.message}`));
  child.once('close', (code, signal) => {
    const index = children.indexOf(child);
    if (index >= 0) children.splice(index, 1);
    if (closing) return;
    console.error(`${name} 已停止 (${signal ?? code})`);
    if (onStopped) onStopped();
    else stop(code || 1);
  });
  return child;
}

function launchWorker() {
  if (closing) return;
  launch(python, ['-m', 'studio_worker'], path.join(root, 'worker'), '图像服务', production ? restartWorker : undefined);
}

function restartWorker() {
  const now = Date.now();
  while (workerRestarts.length && workerRestarts[0] <= now - 300_000) workerRestarts.shift();
  if (workerRestarts.length >= 3) {
    console.error('图像服务在五分钟内已重启三次。网页仍可访问。请检查错误后重新运行网页启动器。');
    return;
  }
  const delay = 1000 * 2 ** workerRestarts.length;
  workerRestarts.push(now);
  console.error(`图像服务将在 ${delay / 1000} 秒后重启。`);
  workerRestartTimer = setTimeout(launchWorker, delay);
}

process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
process.on('exit', () => stop());

try {
  const runtime = resolveRuntimeBuild({ backendOnly });
  const { jar } = runtime;
  const vite = path.join(root, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(jar)) throw new Error('缺少后端构建，请先 npm run build:backend；完整应用使用 npm run build。');
  if (!backendOnly && !production && !fs.existsSync(vite)) throw new Error('前端尚未安装，请先完成 frontend 工程并运行 npm ci；仅检查后端可用 npm run dev:backend。');
  if (!noWorker && (!fs.existsSync(python) || !fs.existsSync(path.join(root, 'worker', 'studio_worker', '__main__.py')))) {
    throw new Error('Python 环境或 worker 入口尚未就绪，请先完成图像模块；仅检查后端可用 npm run dev:backend。');
  }
  await requirePort(apiPort);
  if (!production && !backendOnly) await requirePort(5173);
  console.log(`当前构建：${path.relative(root, jar)}（SHA-256 ${runtime.sha256.slice(0, 12)}）`);
  launch('java', ['-jar', jar, `--server.port=${apiPort}`], root, '后端');
  let ready = false;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !closing) {
    try {
      const response = await fetch(`${env.STUDIO_API_URL}/api/v1/system/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) {
        const result = await response.json();
        if (result.data?.databaseVersion === runtime.databaseVersion) { ready = true; break; }
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  if (!ready) throw new Error('后端45秒内没有就绪，请查看上方错误。');
  if (!noWorker) launchWorker();
  if (!production && !backendOnly) launch(process.execPath, [vite, '--host', '127.0.0.1', '--port', '5173', '--strictPort'], path.join(root, 'frontend'), '前端');
  if (backendOnly) console.log(`\n后端 API 已就绪：${env.STUDIO_API_URL}/api/v1/system/health`);
  else console.log(`\n请打开：http://127.0.0.1:${production ? apiPort : '5173'}`);
  console.log(noWorker ? '当前未启动图像服务，照片处理任务不会执行。' : '图像服务正在登记，实际可用状态以界面检测为准。');
  console.log('按 Ctrl+C 停止本启动器创建的服务。');
} catch (error) {
  console.error(error.message);
  stop(1);
}
