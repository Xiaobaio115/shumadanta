// R82 keeps the same samples, checkpoints and isolated lifecycles as the original tests.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
const jobs = {
  eyes: ['verify-r80-eyes-live.mjs','af9e6ce0c2dab234d590f6698fc037e0bcc30fdf438e1863da1e10245480b54d', [['R80','R82'],['r80-eyes-', 'r82-eyes-']]],
  easy: ['verify-r66-easy-ui.mjs','28fae83e8175e3d4a1ddaea0657e8a1d96994782578bf8f33777e5d44cb187d4', [
    ['959321f8a9cae231c39ca4ecb5dcdf7922bb1199fdc7444182723dee2d60c900', 'e2d0285f91437012de62bf49d1a554a981f00233a05eb2224a5cbec390e1fbc5'],
    ['r63-web','r82-web'],['R63','R82'],['.run/r66-easy-', '.run/r82-easy-']]],
};
const job = process.argv.pop();
assert.ok(Object.hasOwn(jobs, job), 'Choose eyes or easy');
const [name,expected,changes]=jobs[job];
let source = fs.readFileSync(new URL(name, import.meta.url),'utf8');
assert.equal(createHash('sha256').update(source).digest('hex'), expected);
for(const [from,to] of changes){assert.ok(source.includes(from));source=source.replaceAll(from,to);}
const temp=new URL(`.r82-${job}-${randomUUID()}.mjs`,import.meta.url);
fs.writeFileSync(temp,source,{flag:'wx'});
try{await import(temp.href)}finally{fs.unlinkSync(temp)}
