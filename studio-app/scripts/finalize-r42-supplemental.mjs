import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { root, python } from './environment.mjs';

// Read-only consistency checks, followed by one new receipt. Never rebuild or rerun tests.
const resolve = name => path.resolve(root, name);
const read = name => JSON.parse(fs.readFileSync(resolve(name), 'utf8'));
const output = 'verification/r42-supplemental-consistency.json';
assert.equal(fs.existsSync(resolve(output)), false, 'Never overwrite a sealed receipt');
async function sha(name) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(resolve(name))) hash.update(chunk);
  return hash.digest('hex');
}
async function fingerprint(name, expected) {
  const actual = await sha(name);
  if (expected) assert.equal(actual, expected, name);
  return { path: name, bytes: fs.statSync(resolve(name)).size, sha256: actual };
}
async function verifyIndex(name) {
  const index = read(name);
  for (const entry of index.copies) {
    for (const file of [entry.source, entry.copy]) {
      const checked = await fingerprint(file, entry.sha256);
      assert.equal(checked.bytes, entry.bytes, file);
    }
  }
  const additional = [];
  for (const record of index.additionalRecords ?? []) {
    const checked = await fingerprint(record.path, record.sha256);
    assert.equal(checked.bytes, record.bytes, record.path);
    additional.push(checked);
  }
  for (const [field, file] of [
    ['sourceLicenseSha256', 'source-license.json'],
    ['mainVisualReviewSha256', 'main-visual-review.json'],
  ]) {
    if (index[field]) additional.push(await fingerprint(path.posix.join(path.posix.dirname(name), file), index[field]));
  }
  return { ...(await fingerprint(name)), status: index.status, copiesVerified: index.copies.length,
    sourceAndArchiveHashesMatch: true, additionalRecords: additional };
}
function filesBelow(directory) {
  const result = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else { assert.ok(entry.isFile(), full); result.push(path.relative(directory, full).replaceAll('\\', '/')); }
    }
  }
  walk(directory);
  return result.sort();
}

const pinnedReceipt = await fingerprint('verification/r42-validation.json', '747ee0a62ffee6f1b65d3e5f232fafb6a7c652e754bb0b05591e654aa01d031f');
const pinnedIndex = await fingerprint('verification/r42-selection-live/evidence-index.json', 'eb3f2fd9d4e9edca22358ebe65b90437b42efe18458f5955e91a55313baad6be');
const priorConsistency = await fingerprint('verification/r42-final-consistency.json');
const receipt = read(pinnedReceipt.path);
assert.equal(receipt.status, 'code-build-live-and-replay-passed');
assert.equal(receipt.stage2And3, 'open');
assert.equal(receipt.stage4, 'not-started');
assert.equal(Object.keys(receipt.sourceInputs).length, 327);
for (const [file, expected] of Object.entries(receipt.sourceInputs)) await fingerprint(file, expected);
const jar = await fingerprint('backend/target/studio-backend-0.1.0.jar', receipt.build.jarSha256);
assert.equal(jar.sha256, '8ea93b99344af772383bca4cea2191bfab09d6d6789fa312429a26f3d3c4f10d');
const staticNames = Object.keys(receipt.build.webFiles).sort();
assert.equal(staticNames.length, 8);
assert.deepEqual(filesBelow(resolve('frontend/dist')), staticNames);
for (const file of staticNames) await fingerprint('frontend/dist/' + file, receipt.build.webFiles[file]);
const code = 'import sys,json,zipfile,hashlib\nwith zipfile.ZipFile(sys.argv[1]) as z:\n print(json.dumps({n[len("BOOT-INF/classes/static/"):]:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith("BOOT-INF/classes/static/") and not n.endswith("/")}))';
const probe = spawnSync(python, ['-B', '-X', 'utf8', '-c', code, resolve(jar.path)], {
  cwd: root, windowsHide: true, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
});
assert.equal(probe.status, 0, probe.error?.message || probe.stderr);
assert.deepEqual(JSON.parse(probe.stdout), receipt.build.webFiles);
const mainArchive = await verifyIndex(pinnedIndex.path);
assert.equal(mainArchive.copiesVerified, 54);
const supplemental = [];
for (const folder of ['r42-alpha-live', 'r42-edge-repair', 'r42-edge-guidance']) {
  supplemental.push(await verifyIndex('verification/' + folder + '/evidence-index.json'));
}
assert.deepEqual(supplemental.map(x => x.copiesVerified), [77, 114, 66]);
const alphaPath = 'verification/r42-alpha-live/report.json';
await fingerprint(alphaPath, 'a878220941c21c142bcc4fa09c01894c7f9c42a28b45c07457e7116335c53a8a');
const alpha = read(alphaPath);
assert.equal(alpha.status, 'passed');
assert.equal(alpha.checks.length, 10);
assert.ok(alpha.checks.every(x => x.passed));
for (const field of ['pageErrors', 'httpErrors', 'observerErrors', 'cleanupErrors']) assert.deepEqual(alpha[field] ?? [], [], field);
assert.equal(alpha.isolationUnchanged, true);
assert.equal(alpha.port8080FinallyFree, true);
const cleanupPath = 'verification/r42-alpha-live/main-cleanup-check.json';
const cleanup = read(cleanupPath);
assert.equal(cleanup.listener8080Count, 0);
assert.equal(cleanup.matchingRunProcessCount, 0);
assert.equal(cleanup.ownedProcessCheck.verifiedPidAndCreationDateIdentities, 12);
assert.equal(cleanup.ownedProcessCheck.remainingCount, 0);
const release = await fingerprint('releases/digitaltart-r39-local-web.zip', '6fc01c05a8d694af303e6498c74a9f059fd89da90122573df89c817e236e607c');
const documents = [];
for (const file of ['../交付使用说明.md', '../outputs/project-plan/07-阶段与交付进度.md', '../蒙版与智能圈选使用指南.md',
  'contracts/NEXT-M2-M3-QUALITY-CLOSURE.md', 'contracts/M2-M3-EXIT-AUDIT.md', 'verification/R42-DELIVERY.md']) {
  const text = fs.readFileSync(resolve(file), 'utf8');
  let localLinks = 0;
  for (const match of text.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    let target = match[1].trim().replace(/^<|>$/g, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
    target = decodeURIComponent(target.split('#')[0]);
    assert.ok(fs.existsSync(path.resolve(path.dirname(resolve(file)), target)), file + ': ' + target);
    localLinks++;
  }
  documents.push({ ...(await fingerprint(file)), localLinksVerified: localLinks });
}
// Verify frozen records again after all reads; nothing above writes to them.
await fingerprint(pinnedReceipt.path, pinnedReceipt.sha256);
await fingerprint(pinnedIndex.path, pinnedIndex.sha256);
await fingerprint(priorConsistency.path, priorConsistency.sha256);
const result = {
  status: 'passed', finishedAt: new Date().toISOString(),
  scope: 'Supplemental archive/source/build/document integrity only; no new test run, rebuild, inference or release',
  sourceCount: 327, sourceInputsUnchanged: true, jar,
  embeddedStaticMatchesValidatedBuild: true, staticFiles: 8,
  frozenMainEvidence: { receipt: pinnedReceipt, finalConsistency: priorConsistency, archive: mainArchive },
  supplementalArchives: supplemental,
  alphaLive: { report: alphaPath, checks: 10, passed: true, fullServiceRestarts: 3,
    boundary: alpha.boundary, isolationVerifiedDuringRun: true, currentFormalDataRescan: false },
  operatorAndQualityResults: { manualErase: 'operator-invariants-passed-visual-quality-failed',
    guidedFilterA: 'quality-failed-not-integrated', guidedFilterB: 'quality-failed-not-integrated' },
  processCleanup: { evidence: cleanupPath, independentlyCheckedAt: cleanup.checkedAt,
    ownedProcessCheckAt: cleanup.ownedProcessCheck.checkedAt, remainingOwnedProcesses: 0,
    freshProcessInspectionInThisConsistencyCheck: false },
  documents, localLinksVerified: documents.reduce((sum, doc) => sum + doc.localLinksVerified, 0),
  preservedR39Package: release, releaseCreated: false, stage2And3: 'open', stage4: 'not-started',
  remainingQualityGroups: ['实拍自然美颜/多人遮挡及普通用户观察', '复杂选区/发丝/透明材质及非人主体',
    'RAW/压缩细节及跨相机', '实拍闭眼筛片', '可靠性/迁移/安全/界面/颜色'],
};
fs.writeFileSync(resolve(output), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ status: result.status, receipt: output, sources: result.sourceCount,
  staticFiles: result.staticFiles, mainCopies: mainArchive.copiesVerified,
  supplementalCopies: supplemental.map(x => x.copiesVerified), localLinks: result.localLinksVerified,
  stage2And3: result.stage2And3, stage4: result.stage4 }));
