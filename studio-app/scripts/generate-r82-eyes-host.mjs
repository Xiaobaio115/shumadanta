// Generate a separate offline host page. Keep the blind reader ZIP and R80 records immutable.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {root} from './environment.mjs';
import path from 'node:path';
const read=f=>fs.readFileSync(path.resolve(root,f));
const hash=f=>createHash('sha256').update(read(f)).digest('hex');
const template='verification/R80-EYES-HOST.html';
const result='.run/r82-eyes-live-9635ed6c-6a23-444c-9620-a84734fa1d5f/report.json';
assert.equal(hash(template),'5412463ffcb3cf7b848ff45f5303630ab0ac478802d93484b0a1246044c63d44');
assert.equal(hash(result),'5d396d4518ffbf61fb2cffb35b860655e6981e8b42a106968a57b950b4d56fde');
const selected=JSON.parse(read('releases/current-web-build.json'));
const r=JSON.parse(read(result)), folder='verification/r67-culling/', pack=JSON.parse(read(folder+'evidence.json'));
assert.equal(hash(selected.jar),selected.sha256);
assert.equal(r.build.jarSha256,selected.sha256);
assert.equal(r.status,'passed');assert.equal(r.checks.length,20);
assert.equal(r.pack,pack.pack);assert.equal(r.records.length,18);
for(const [file,sha] of Object.entries(pack.files))assert.equal(hash(folder+file),sha);
const data=r.records.flatMap(photo=>photo.results.map(row=>[row.id,{row,sha:photo.sourceSha256}]));
const byId=new Map(data);assert.equal(data.length,24);assert.equal(byId.size,24);
const live=pack.rows.map(item=>{
  const {row,sha}=byId.get(item.id);
  assert.equal(sha,item.sourceSha256);assert.equal(row.faceId,item.faceId);
  assert.equal(row.eyes.length,2);
  row.eyes.forEach((eye,i)=>{
    assert.equal(eye.position,item.eyes[i].position);
    if(!row.faceId)return assert.equal(eye.hint,'UNDETECTED');
    const [l,t,right,b]=item.eyes[i].detail.box;
    assert.ok(l<=eye.x && eye.x<right && t<=eye.y && eye.y<b);
  });
  return row;
});
let html=read(template).toString().replaceAll('R80','R82').replaceAll('r80-eye-review-v1','r82-eye-review-v1');
function patch(from,to){assert.equal(html.split(from).length,2,from.slice(0,50));html=html.replace(from,()=>to);}
patch(html.match(/^const live=.*$/m)[0],`const live=${JSON.stringify(live).replaceAll('<','\\u003c')},runHash='${hash(result)}',jarHash='${selected.sha256}';`);
patch('<span id="upload"','<button id="different" hidden>下个复核分歧</button><span id="upload"');
patch("$('save').disabled=!!$('error').textContent&&imageFailed;",`$('save').disabled=checking;
  const n=disagreements().length;
  $('different').hidden=false;$('different').disabled=!n;
  $('different').textContent='下个复核分歧（'+n+' 眼）';`);
patch("complete===48?'下载核对记录'", "complete===48&&!imageFailed?'下载核对记录'");
patch('let imageFailed=false;',`let imageFailed=false,checking=false;
function disagreements(){
  const ids=[];
  decisions.forEach((r,j)=>r.eyes.forEach((v,i)=>{if(v && v!==loaded[j].eyes[i])ids.push(j*2+i)}));
  return ids;
}
let lastEye=-1;
$('different').onclick=()=>{
  const list=disagreements();if(!list.length)return;
  const from=Math.floor(lastEye/2)===index?lastEye:index*2-1;
  lastEye=list.find(v=>v>from)??list[0];index=Math.floor(lastEye/2);show();
  $('eyes').querySelectorAll('textarea')[lastEye%2].focus();
  $('feedback').textContent=slides[index].id+' · '+slides[index].sides[lastEye%2]+' 的复核与读者判断不同，请结合原图核对。';
};
async function missingImages(){
  const missing=[];
  for(const slide of slides){
    const files=[slide.scene,slide.face,...slide.details].filter(Boolean);
    try{await Promise.all(files.map(src=>{const img=new Image();img.src=url(src);return img.decode()}))}
    catch{missing.push(slide.id)}
  }
  return missing;
}`);
patch('index=review?','lastEye=-1;index=review?');
patch('if(file.size>100000', 'if(checking)return;\n    if(file.size>100000');
patch("$('save').onclick=()=>{\n  if(!loaded||imageFailed)return;",`$('save').onclick=async()=>{
  if(!loaded||checking)return;`);
patch('  const complete=decisions.every(r=>r.eyes.every(choice));',`  ++ticket;
  let missing=[];
  if(decisions.every(r=>r.eyes.every(choice))){
    checking=true;refresh();$('feedback').textContent='正在检查整图、人脸和眼部裁片…';
    const controls=Array.from(document.querySelectorAll('input,button,textarea,select')).filter(e=>!e.disabled);
    controls.forEach(e=>e.disabled=true);
    try{missing=await missingImages()}finally{controls.forEach(e=>e.disabled=false);checking=false;refresh()}
    imageFailed=missing.length>0;
    $('error').textContent=imageFailed?'图片无法读取，已保留核对进度。请补齐图片后重新核对 '+missing.join('、'):'';
  }
  const complete=!imageFailed&&decisions.every(r=>r.eyes.every(choice));`);
patch('complete,entries:decisions,','complete,missing,entries:decisions,');
patch("function failed(){imageFailed=true;$('error').textContent='图片缺失，请保留完整目录并重新打开。';$('save').disabled=true}",`function failed(){imageFailed=true;$('error').textContent='图片缺失。可先下载进度，补齐素材后再核对。';refresh()}`);
patch('只把“疑似闭眼”计作强提示。','“历史分歧”比较读者与旧标注，“复核分歧”比较主持人与读者。只把“疑似闭眼”计作强提示。');
fs.writeFileSync(path.resolve(root,'verification/R82-EYES-HOST.html'),html);
