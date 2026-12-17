// Replay only the traced gestures of this particular licensed sample in an isolated browser.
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
const build = JSON.parse(read('verification/R79-EVIDENCE.json')).receipts.build;
assert.equal(digest(read(build.file)),build.sha256);
process.argv[2]=path.resolve(root,build.file);
const runner = original
  .replace("'r76' + '-hair-repair-ui-'", "'r79-contour-ui-'")
  .replace('R76 耳后与发冠八笔修边','R79 脸颊与颈部修边')
  .replace('head-only pointer gestures','head, collar and contour pointer gestures')
  .replace('scripts/verify-r58-hair-pixels.py','scripts/verify-r79-contour-pixels.py')
  .replace("fs.copyFileSync(strokePlan,path.join(run,'stroke-plan.json'));", `
    const extFile=path.join(root,'verification/R79-CONTOUR.json');
    const ext=JSON.parse(fs.readFileSync(extFile));
    const baseFile=path.join(root,ext.base);
    assert.equal(hash(baseFile),ext.baseSha256);
    const basePlan=JSON.parse(fs.readFileSync(baseFile));
    assert.equal(hash(strokePlan),basePlan.baseSha256);
    assert.deepEqual(ext.origin,[1370,2080]);
    plan.operations.push(...basePlan.extra,...ext.extra);
    assert.equal(plan.operations.length,18);
    report.extension={file:rel(extFile),sha256:hash(extFile)};
    fs.copyFileSync(extFile,path.join(run,'extension.json'));
    fs.writeFileSync(path.join(run,'stroke-plan.json'),JSON.stringify(plan));
  `);
const temp=path.join(root,'scripts',`.r79-contour-${randomUUID()}.mjs`);
fs.writeFileSync(temp,runner,{flag:'wx'});
try { await import(pathToFileURL(temp).href); } finally { fs.unlinkSync(temp); }
