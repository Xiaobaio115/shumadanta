import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, copyFileSync, openSync, closeSync, readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { root } from './environment.mjs';
import path from 'node:path';
const runDir = path.join(root, '.run', 'r39-checks-' + randomUUID());
mkdirSync(runDir, { recursive: true });
copyFileSync(path.join(root, 'scripts/test-r39-frontend.mjs'), path.join(runDir, 'runner.mjs'));
const resultFile = path.join(runDir, 'results.json');
const logFile = path.join(runDir, 'tests.log');
const config = path.join(runDir, 'vitest.config.mjs');
writeFileSync(config, 'export default ' + JSON.stringify({
  root: path.join(root, 'frontend'), cacheDir: path.join(runDir, 'cache'),
  test: { include: ['tests/**/*.test.ts'], environment: 'node', clearMocks: true,
    cache: false, maxWorkers: 2, minWorkers: 1, watch: false,
    reporters: ['default', 'json'],
    outputFile: { json: resultFile } }
}, null, 2) + ';\n');
const log = openSync(logFile, 'wx');
const result = spawnSync(process.execPath,
  [path.join(root, 'frontend/node_modules/vitest/vitest.mjs'), 'run', '--config', config],
  { cwd: path.join(root, 'frontend'), stdio: ['ignore', log, log], windowsHide: true,
    env: { ...process.env, NODE_COMPILE_CACHE: path.join(runDir, 'node-cache'),
      TEMP: runDir, TMP: runDir, TMPDIR: runDir } });
closeSync(log);
console.log(JSON.stringify({runDir, status: result.status, error: result.error?.message}));
console.log(readFileSync(logFile, 'utf8').slice(-7000));
if (existsSync(resultFile)) copyFileSync(resultFile, path.join(root, 'verification/r39-frontend-tests.json'));
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
