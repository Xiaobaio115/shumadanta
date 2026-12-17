// No services, builds or model execution. Read the two fixed inference caches in memory.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../frontend/package.json', import.meta.url));
const ts = require('typescript');
const hashes = {};
require.extensions['.ts'] = (m, file) => {
  const source = readFileSync(file);
  hashes[path.relative(root, file).replaceAll('\\', '/')] = createHash('sha256').update(source).digest('hex');
  m._compile(ts.transpileModule(source.toString('utf8'), {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText, file);
};
const {reviewFaces, eyeLabels} = require('./src/domain/culling-faces.ts');
const {blinkLabels} = require('./src/domain/culling-expression.ts');
const rows = [];
for (const input of ['r31-quality/landmarks.json', 'r43-culling-signals/fixture.json']) {
  const {samples} = JSON.parse(readFileSync(path.join(root, 'verification', input), 'utf8'));
  for (const {file, sourceSha256, metrics: {faceDetection: d}} of samples) {
    const snapshot = JSON.stringify(d);
    const faces = reviewFaces(d, {sourceSha256, width:d.width, height:d.height});
    assert.equal(JSON.stringify(d), snapshot);
    for (const face of faces) {
      const eyes = face.expression.eyes.map(({side,hint}, i) => {
        const {side:position, state, ratio} = face.eyes[i];
        assert.equal(side, ['左','右'][i]);
        assert.equal(position, side);
        assert.ok(blinkLabels[hint] && eyeLabels[state]);
        return {side,hint,signal:blinkLabels[hint],state,geometry:eyeLabels[state],ratio};
      });
      rows.push({file,id:face.id,crop:face.crop,eyes});
    }
  }
}
assert.equal(rows.length,21);
console.log(JSON.stringify({hashes, rows}));
