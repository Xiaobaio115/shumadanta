// Repeat the frozen batch fault/recovery scenario against the selected R82 web build.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
const fixture = new URL('../.run/r79-batch-recheck-f2756c92-3a2a-4064-a06e-1889d28fe85a/runner.mjs', import.meta.url);
const base = fs.readFileSync(fixture);
assert.equal(createHash('sha256').update(base).digest('hex'), '4c05a01bc1219364a75ef73ade3493b843461bf9cd8814b33f8ae89cf96c387b');
const jar = 'e2d0285f91437012de62bf49d1a554a981f00233a05eb2224a5cbec390e1fbc5';
let script = base.toString();
for (const [from, to] of [
  ['aa3b1380269b26b0ed022682abbd12732ab7c49772fd1a3ebafd35c6532cdd32', jar],
  ['ce1063b03c3a4962ac056d932951a927138933117cbb514dfe2a4fbf95f1f170', jar],
  ['1ebbe264-cdf1-433b-8a2a-6d4d0019414a', '807335f3-7c75-4e0a-be03-9b4b34078c11'],
  ['98f36ea3ca5be50d9eab2119ee26b84a5b3b47224008456059dbcf38e9ce0a11', '024996a8a141cf163aef828b7b0da4c874d2bf98456677de2b94c0ce20547bc0'],
  ['R79', 'R82'], ['r78Hash', 'selectedHash'], ['r78-web/', 'r82-web/'],
  ['r79-batch-recheck-', 'r82-batch-recheck-'], ['digitaltart.r79.', 'digitaltart.r82.'], ['.r79-fault', '.r82-fault'],
  ["'scripts/r79-batch-recheck.mjs'", "'scripts/r82-batch-recheck.mjs', 'scripts/r79-batch-recheck.mjs'"],
]) { assert.ok(script.includes(from), from); script = script.replaceAll(from, to); }
const temp = new URL(`./.r82-batch-${randomUUID()}.mjs`, import.meta.url);
fs.writeFileSync(temp, script, { flag: 'wx' });
try { await import(temp.href); } finally { fs.unlinkSync(temp); }

