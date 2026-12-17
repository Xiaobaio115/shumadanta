// Reuse the frozen browser workflow without editing the release or its receipts.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { root } from './environment.mjs';

const read = name => fs.readFileSync(path.resolve(root, name), 'utf8');
const digest = text => createHash('sha256').update(text).digest('hex');
const original = read('scripts/verify-r76-hair-repair-ui.mjs');
assert.equal(digest(original), '9b9f4dcd3f51da5aa6e525c1f8e39173e0d73e837864678a1b51b14492c60b30');
const release = JSON.parse(read('releases/current-web-build.json'));
assert.equal(release.sha256, 'ce1063b03c3a4962ac056d932951a927138933117cbb514dfe2a4fbf95f1f170');
assert.equal(JSON.parse(read(process.argv[2])).webJar.sha256, release.sha256);
const runner = original
  .replace("'r76' + '-hair-repair-ui-'", "'r78-collar-ui-'")
  .replace('R76 耳后与发冠八笔修边', 'R78 领口与发顶补修')
  .replace('head-only pointer gestures', 'head and collar pointer gestures')
  .replace('scripts/verify-r58-hair-pixels.py', 'scripts/verify-r78-collar-pixels.py')
  .replace("fs.copyFileSync(strokePlan,path.join(run,'stroke-plan.json'));", `
    const extraPath=path.join(root,'verification/r78-collar/extension.json');
    const spec=JSON.parse(fs.readFileSync(extraPath,'utf8'));
    assert.equal(hash(strokePlan),spec.baseSha256);
    assert.equal(plan.operations.length,8);
    plan.operations.push(...spec.extra);
    report.extension={file:rel(extraPath),sha256:hash(extraPath)};
    fs.copyFileSync(extraPath,path.join(run,'extension.json'));
    fs.copyFileSync(strokePlan,path.join(run,'original-plan.json'));
  `);
const temp = path.join(root, 'scripts', `.r78-collar-${randomUUID()}.mjs`);
fs.writeFileSync(temp, runner, {flag:'wx'});
try { await import(pathToFileURL(temp).href); }
finally { fs.unlinkSync(temp); }