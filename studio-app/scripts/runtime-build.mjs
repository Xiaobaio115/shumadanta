import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { root } from './environment.mjs';

export const DATABASE_VERSION = 4;
const manifestName = 'releases/current-web-build.json';
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function containedFile(projectRoot, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)) throw new Error('构建清单的 JAR 路径必须在项目内。');
  const base = fs.realpathSync(projectRoot);
  const file = fs.realpathSync(path.resolve(base, relative));
  const diff = path.relative(base, file);
  if (diff === '..' || diff.startsWith('..' + path.sep) || path.isAbsolute(diff) || !fs.statSync(file).isFile()) {
    throw new Error('构建清单的 JAR 路径越界或不是文件。');
  }
  return file;
}

export function resolveRuntimeBuild({ projectRoot = root, backendOnly = false } = {}) {
  const manifestPath = path.join(projectRoot, manifestName);
  if (!backendOnly && fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.version !== 1 || manifest.databaseVersion !== DATABASE_VERSION || !/^[a-f0-9]{64}$/.test(manifest.sha256)) {
      throw new Error('当前网页构建清单格式或数据库版本不匹配，请重新构建。');
    }
    const jar = containedFile(projectRoot, manifest.jar);
    if (digest(jar) !== manifest.sha256) throw new Error('当前网页构建的 SHA-256 不匹配，已停止启动，请重新构建。');
    return { jar, databaseVersion: manifest.databaseVersion, sha256: manifest.sha256, manifestPath };
  }
  const jar = path.join(projectRoot, 'backend/target/studio-backend-0.1.0.jar');
  if (!fs.existsSync(jar)) throw new Error('缺少后端构建，请先 npm run build；仅后端开发使用 npm run build:backend。');
  return { jar, databaseVersion: DATABASE_VERSION, sha256: digest(jar), manifestPath: null };
}

export function selectWebBuild(jar, { projectRoot = root, sourceReceipt = null } = {}) {
  const relative = path.relative(projectRoot, path.resolve(jar)).replaceAll('\\', '/');
  const file = containedFile(projectRoot, relative);
  const manifest = { version: 1, databaseVersion: DATABASE_VERSION, jar: relative, sha256: digest(file), selectedAt: new Date().toISOString(), sourceReceipt };
  const target = path.join(projectRoot, manifestName);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = target + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  fs.renameSync(temp, target);
  return manifest;
}
