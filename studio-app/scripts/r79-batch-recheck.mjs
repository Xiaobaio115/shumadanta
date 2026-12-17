// Keep the frozen R78 scenario intact. Only the build, previous release and run labels change.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
const base=fs.readFileSync(new URL('./r78-batch-recheck.mjs', import.meta.url));
assert.equal(createHash('sha256').update(base).digest('hex'),'49d3894cfe1f90793154a4c131b0f676c072cffe25c9ac1ab579e10887b41beb');
let script=base.toString();
for(const [from,to] of [
  ['r78','r79'],['R78','R79'],['r77','r78'],
  ['ce1063b03c3a4962ac056d932951a927138933117cbb514dfe2a4fbf95f1f170','aa3b1380269b26b0ed022682abbd12732ab7c49772fd1a3ebafd35c6532cdd32'],
  ['0cc20dd9bc3a47417dff3c9f19d92f5c6b616301be9410ae08af55291c145cae','ce1063b03c3a4962ac056d932951a927138933117cbb514dfe2a4fbf95f1f170'],
  ['7ea3378d-d771-4803-9a51-92b008778f14','1ebbe264-cdf1-433b-8a2a-6d4d0019414a'],
  ['515c902a966a7c331cfe31398e55de90b6d78bffe02a61964bf07405ed3ea6ee','98f36ea3ca5be50d9eab2119ee26b84a5b3b47224008456059dbcf38e9ce0a11'],
  ['      import.meta.filename,',"      path.join(run,'runner.mjs'), 'scripts/r79-batch-recheck.mjs', 'scripts/r78-batch-recheck.mjs',"]
]) {assert.ok(script.includes(from));script=script.replaceAll(from,to);}
const temp=new URL(`./.r79-batch-${randomUUID()}.mjs`,import.meta.url);
fs.writeFileSync(temp,script,{flag:'wx'});
try {await import(temp.href);} finally {fs.unlinkSync(temp);}
