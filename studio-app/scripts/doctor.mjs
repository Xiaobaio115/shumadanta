import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { root, python, findMaven } from './environment.mjs';
import { resolveRuntimeBuild } from './runtime-build.mjs';

const runtimeOnly = process.argv.includes('--runtime');
const report = {
  mode: runtimeOnly ? 'runtime' : 'development',
  capturedAt: new Date().toISOString(),
  timezone: 'Asia/Shanghai',
  os: process.platform,
  arch: process.arch,
  cpu: os.cpus()[0]?.model ?? 'unknown',
  logicalCpus: os.cpus().length,
  ramBytes: os.totalmem(),
  node: process.versions.node,
  java: null,
  maven: null,
  python: null,
  packages: {},
  gpuInference: false,
  checks: [],
};

function check(name, passed, detail) {
  report.checks.push({ name, passed, detail });
  console.log(`${passed ? '通过' : '缺失'} · ${name}：${detail}`);
  if (!passed) process.exitCode = 1;
}

console.log(`数码蛋挞 · 本机环境\n项目：${root}`);
console.log(`CPU：${report.cpu} / ${report.logicalCpus} 逻辑核；内存：${Math.round(report.ramBytes / 1024 ** 3)} GiB`);
check('Node', Number(process.versions.node.split('.')[0]) >= 22, process.version);
const java = spawnSync('java', ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
const javaText = `${java.stderr ?? ''}\n${java.stdout ?? ''}`.trim();
report.java = javaText.match(/version\s+"([^"]+)"/)?.[1] ?? null;
check('Java', java.status === 0 && Number(report.java?.split('.')[0]) >= 17, report.java ?? java.error?.message ?? javaText);

if (!runtimeOnly) {
const mavenHome = findMaven();
if (mavenHome) {
  const bootDir = path.join(mavenHome, 'boot');
  const bootJar = fs.existsSync(bootDir) && fs.readdirSync(bootDir).find(name => name.startsWith('plexus-classworlds') && name.endsWith('.jar'));
  if (bootJar) {
    const result = spawnSync('java', [
      `-Dmaven.home=${mavenHome}`, `-Dmaven.multiModuleProjectDirectory=${path.join(root, 'backend')}`,
      `-Dclassworlds.conf=${path.join(mavenHome, 'bin', 'm2.conf')}`, '-classpath', path.join(bootDir, bootJar),
      'org.codehaus.plexus.classworlds.launcher.Launcher', '-version',
    ], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    report.maven = result.stdout?.match(/Apache Maven ([\d.]+)/)?.[1] ?? null;
    check('Maven', result.status === 0 && report.maven !== null, report.maven ?? result.error?.message ?? 'Maven 启动失败');
  } else check('Maven', false, '缺少 Maven 启动 JAR');
} else check('Maven', false, '未找到；请设置 MAVEN_HOME');
}

if (fs.existsSync(python)) {
  const packages = ['Pillow', 'numpy', 'rawpy', 'requests', 'psutil', ...(!runtimeOnly ? ['pytest'] : [])];
  const probe = `import json,platform,importlib.metadata as m; import PIL.Image, numpy, rawpy, requests, psutil; print(json.dumps({"python":platform.python_version(),"packages":{n:m.version(n) for n in ${JSON.stringify(packages)}}}))`;
  const result = spawnSync(python, ['-c', probe], {
    encoding: 'utf8', windowsHide: true, timeout: 10000, env: {...process.env, PYTHONIOENCODING: 'utf-8'},
  });
  if (result.status === 0) {
    try {
      const values = JSON.parse(result.stdout.trim());
      report.python = values.python;
      report.packages = values.packages;
      check('Python 与依赖', true, `${values.python}；${Object.entries(values.packages).map(([name, version]) => `${name} ${version}`).join('，')}`);
    } catch { check('Python 与依赖', false, 'Python 版本输出格式错误'); }
  } else check('Python 与依赖', false, result.error?.message ?? result.stderr.trim());
} else check('Python 与依赖', false, runtimeOnly ? '缺少项目 .venv，请运行首次安装运行依赖.cmd' : '缺少项目 .venv，请先运行 scripts/setup.ps1');

// Optional capability: missing face support must not prevent existing manual tools from starting.
if (fs.existsSync(python) && fs.existsSync(path.join(root, 'worker/studio_worker/face.py'))) {
  const face = spawnSync(python, ['-c', 'import json; from studio_worker.face import face_detection_available; print(json.dumps({"available":face_detection_available()}))'], {
    cwd: path.join(root, 'worker'), encoding: 'utf8', windowsHide: true, timeout: 15000,
    env: {...process.env, PYTHONIOENCODING:'utf-8'},
  });
  let available = false;
  try { available = face.status === 0 && JSON.parse(face.stdout.trim()).available === true; } catch {}
  report.faceDetection = {available, requiredForManualEditing:false};
  console.log(`人脸定位：${available ? '本地模型及CPU推理自检通过' : '暂不可用；检查 worker/models 与 requirements-face.txt，现有手动工具可继续使用'}`);
}

// Optional precision localization uses a real face self-test, without requiring a GPU.
if (fs.existsSync(python) && fs.existsSync(path.join(root, 'worker/studio_worker/landmarks.py'))) {
  const landmarks = spawnSync(python, ['-c', 'import json; from studio_worker.landmarks import landmarks_available; print(json.dumps({"available":landmarks_available()}))'], {
    cwd: path.join(root, 'worker'), encoding: 'utf8', windowsHide: true, timeout: 45000,
    env: {...process.env, PYTHONIOENCODING:'utf-8'},
  });
  let available = false;
  try { available = landmarks.status === 0 && JSON.parse(landmarks.stdout.trim()).available === true; } catch {}
  report.faceLandmarks = {available, requiredForManualEditing:false};
  console.log('精细五官定位：' + (available ? '本地478点模型及CPU推理自检通过' : '暂不可用；检查 worker/models 与 requirements-landmarks.txt，现有手动工具可继续使用'));
}

if (runtimeOnly) {
  let jar;
  try {
    const runtime = resolveRuntimeBuild(); jar = runtime.jar;
    check('生产应用', true, `${path.relative(root, jar)}；SHA-256 ${runtime.sha256}`);
  } catch (error) { check('生产应用', false, error.message); }
  if (fs.existsSync(python) && jar) {
    const result = spawnSync(python, ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert "BOOT-INF/classes/static/index.html" in z.namelist(), "Missing bundled frontend"; print("前端已嵌入应用")', jar], {encoding:'utf8', windowsHide:true, timeout:10000, env:{...process.env, PYTHONIOENCODING:'utf-8'}});
    check('内置界面', result.status === 0, result.status === 0 ? result.stdout.trim() : '构建包没有可读的完整前端，请运行 npm run build');
  }
  const entry = path.join(root, 'worker', 'studio_worker', '__main__.py');
  check('图像服务', fs.existsSync(entry), fs.existsSync(entry) ? 'CPU 图像引擎入口已就绪' : '缺少 worker 模块');
}

report.status = report.checks.every(item => item.passed) ? 'passed' : 'failed';
if (process.argv.includes('--write-report')) {
  const file = path.join(root, 'verification', runtimeOnly ? 'runtime-environment.json' : 'environment.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`环境记录已保存：${file}`);
}
console.log('此检查只验证本机运行环境，不代表业务、图像处理或应用构建已通过。');

