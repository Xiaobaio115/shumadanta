import fs from 'node:fs';
import path from 'node:path';
import { root, run, runMaven, npmCli } from './environment.mjs';
import { selectWebBuild } from './runtime-build.mjs';

// Copy the Vite output explicitly: fs.cpSync crashes natively on this Windows runtime.
function copyDirectory(source, destination) {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) copyDirectory(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
    else throw new Error(`构建产物包含不支持的文件类型：${entry.name}`);
  }
}

try {
  if (process.argv.includes('--backend-only')) {
    runMaven(['-B', 'clean', 'package']);
    console.log('后端构建完成。npm run dev:backend');
  } else {
    const frontend = path.join(root, 'frontend');
    if (!fs.existsSync(path.join(frontend, 'package.json'))) throw new Error('前端工程尚未就绪。仅构建后端请用 npm run build:backend。');
    run(process.execPath, [npmCli(), 'run', 'typecheck'], frontend);
    run(process.execPath, [npmCli(), 'run', 'build'], frontend);
    runMaven(['-B', 'clean', 'process-resources']);
    const target = path.join(root, 'backend', 'target', 'classes', 'static');
    fs.mkdirSync(target, { recursive: true });
    copyDirectory(path.join(frontend, 'dist'), target);
    runMaven(['-B', 'package']);
    selectWebBuild(path.join(root, 'backend/target/studio-backend-0.1.0.jar'));
    console.log('生产构建完成，网页启动入口已切换到本次构建。npm start');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
