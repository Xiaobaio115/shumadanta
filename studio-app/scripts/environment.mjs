import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const python = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
export function findMaven() {
  const candidates = [process.env.MAVEN_HOME, process.env.M2_HOME].filter(Boolean);
  const wrapperRoot = path.join(os.homedir(), '.m2', 'wrapper', 'dists');
  function scan(dir, depth) {
    if (depth < 0 || !fs.existsSync(dir)) return;
    if (fs.existsSync(path.join(dir, 'bin', 'mvn.cmd')) || fs.existsSync(path.join(dir, 'bin', 'mvn'))) candidates.push(dir);
    else for (const e of fs.readdirSync(dir, {withFileTypes:true})) if (e.isDirectory()) scan(path.join(dir, e.name), depth - 1);
  }
  scan(wrapperRoot, 3);
  return candidates.sort((a,b) => b.localeCompare(a, undefined, {numeric:true}))[0];
}
export function run(command, args, cwd = root) {
  const r = spawnSync(command, args, {cwd, stdio:'inherit', windowsHide:true});
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(command + ' exited ' + r.status);
}
export function runMaven(args) {
  const home = findMaven();
  if (!home) throw new Error('找不到 Maven。请设置 MAVEN_HOME，或先在 IDEA 导入 backend/pom.xml 下载 Maven。');
  const boot = fs.readdirSync(path.join(home,'boot')).find(x => x.startsWith('plexus-classworlds') && x.endsWith('.jar'));
  if (!boot) throw new Error('Maven boot JAR 不完整');
  run('java', ['-Dmaven.home='+home, '-Dmaven.multiModuleProjectDirectory='+path.join(root,'backend'), '-Dclassworlds.conf='+path.join(home,'bin','m2.conf'), '-classpath',path.join(home,'boot',boot),'org.codehaus.plexus.classworlds.launcher.Launcher',...args],path.join(root,'backend'));
}
export function npmCli() {
  const paths = [path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js'), path.join(process.env.NVM_SYMLINK || '', 'node_modules/npm/bin/npm-cli.js')];
  const p = paths.find(p => fs.existsSync(p));
  if (!p) throw new Error('找不到 npm-cli.js，请使用 Node.js LTS 提供的 node 命令启动。');
  return p;
}

