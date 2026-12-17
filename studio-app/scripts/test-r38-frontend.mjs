import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { root } from './environment.mjs';
import path from 'node:path';
const runDir = path.join(root, '.run', 'r38-checks-' + randomUUID());
mkdirSync(runDir, { recursive: true });
const config = path.join(runDir, 'vitest.config.mjs');
writeFileSync(config, 'export default ' + JSON.stringify({
  root: path.join(root, 'frontend'), cacheDir: path.join(runDir, 'cache'),
  test: { include: ['tests/**/*.test.ts'], environment: 'node', clearMocks: true,
    cache: false, maxWorkers: 2, minWorkers: 1, watch: false,
    reporters: ['default', 'json'],
    outputFile: { json: path.join(root, 'verification/r38-frontend-tests.json') } }
}, null, 2) + ';\n');
const result = spawnSync(process.execPath,
  [path.join(root, 'frontend/node_modules/vitest/vitest.mjs'), 'run', '--config', config],
  { cwd: path.join(root, 'frontend'), stdio: 'inherit', windowsHide: true,
    env: { ...process.env, NODE_COMPILE_CACHE: path.join(runDir, 'node-cache'),
      TEMP: runDir, TMP: runDir, TMPDIR: runDir } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
