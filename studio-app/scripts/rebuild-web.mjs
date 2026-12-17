// Refresh only the embedded web client after a verified backend build.
import fs from 'node:fs';
import path from 'node:path';
import {root,run,runMaven,npmCli} from './environment.mjs';
const frontend=path.join(root,'frontend');
const target=path.resolve(root,'backend/target/classes/static');
if(path.relative(root,target)!==path.join('backend','target','classes','static'))throw Error('Unexpected static output path');
if(!fs.existsSync(path.join(root,'backend/target/classes/cn/digitaltart/studio/StudioApplication.class')))throw Error('Build backend first');
run(process.execPath,[npmCli(),'run','typecheck'],frontend);
run(process.execPath,[npmCli(),'run','build'],frontend);
if(fs.existsSync(target)) {if(fs.lstatSync(target).isSymbolicLink())throw Error('Unexpected static output symlink');fs.rmSync(target,{recursive:true});}
function copy(a,b){fs.mkdirSync(b,{recursive:true});for(const item of fs.readdirSync(a,{withFileTypes:true})){const from=path.join(a,item.name),to=path.join(b,item.name);if(item.isDirectory())copy(from,to);else if(item.isFile())fs.copyFileSync(from,to);else throw Error('Unexpected build entry');}}
copy(path.join(frontend,'dist'),target);
runMaven(['-B','-DskipTests','package']);
