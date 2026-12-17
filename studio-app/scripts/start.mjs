import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { root } from './environment.mjs';

// Keep the launcher attached to this console so Ctrl+C stops its own children.
const check = spawnSync(process.execPath, [path.join(root, 'scripts/doctor.mjs'), '--runtime'], {
  cwd: root, stdio: 'inherit', windowsHide: true,
});
if (check.error || check.status !== 0) {
  console.error('启动检查未通过。请按上方提示修复；完整安装步骤见 交付使用说明.md。');
  process.exitCode = 1;
} else {
  process.argv.push('--production');
  await import('./dev.mjs');
}
