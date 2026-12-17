// Only the reader gets a draft format. The existing comparison page accepts final ballots only.
const draftSchema='r77-reader-draft-v1';
const noteOK=n=>typeof n==='string' && n.length<=240 && !/\\|:\/|(?:^|\s)\/[a-z]+\//i.test(n);
const hasWork=()=>entries.some(e=>e.eyes.some(Boolean)||e.notes.some(Boolean));
const feedback=s=>{$('feedback').textContent=s};
let dirty=false, pending=null;
function onEdit(){
  dirty=true;
  $('pause').disabled=!hasWork();
  feedback('当前修改尚未下载。');
}
$('eyes').addEventListener('input',onEdit);
$('eyes').addEventListener('change',e=>{if(e.target.type==='radio')onEdit()});
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=true}});
function download(final){
  if(!hasWork() || (final && ($('error').textContent || entries.some(e=>e.eyes.includes(null)))))return;
  const invalid=entries.findIndex(e=>!e.notes.every(noteOK));
  if(invalid>=0){feedback(`${entries[invalid].id} 的备注含路径或超出长度，请修改。`);return}
  const data=final?{schema:'r67-eyes-v1',pack,entries}:{schema:draftSchema,pack,at:slides[index].id,entries};
  const a=document.createElement('a');
  a.download=(final?'R67-':'仅供续填-')+pack.slice(0,10)+'.json';
  a.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500);
  dirty=false;
  feedback(final?'已请求下载答卷，请检查下载文件后再关闭。':'已请求下载进度，请确认文件已保存。进度文件只供本人续填。');
}
$('pause').onclick=()=>download(false);
$('save').onclick=()=>download(true);
function parseDraft(data){
  const at=slides.findIndex(s=>s.id===data.at);
  if(at<0 || data.schema!==draftSchema || data.pack!==pack || !Array.isArray(data.entries) || data.entries.length!==slides.length)throw Error();
  const rows=data.entries.map((row,i)=>{
    if(row.id!==slides[i].id || !Array.isArray(row.eyes) || row.eyes.length!==2 ||
       !row.eyes.every(v=>v===null || (typeof v==='string' && Object.hasOwn(choices,v))) ||
       !Array.isArray(row.notes) || row.notes.length!==2 || !row.notes.every(noteOK))throw Error();
    return {id:row.id,eyes:row.eyes,notes:row.notes};
  });
  if(!rows.some(e=>e.eyes.some(Boolean)||e.notes.some(Boolean)))throw Error();
  return {at,rows};
}
$('resume').onclick=()=>$('progressFile').click();
$('progressFile').onchange=async e=>{
  const file=e.target.files[0];if(!file)return;
  e.target.value='';$('resume').disabled=true;
  try{
    if(file.size>100000)throw Error();
    pending=parseDraft(JSON.parse(await file.text()));
    const count=pending.rows.flatMap(e=>e.eyes).filter(Boolean).length;
    $('summary').textContent=`已填 ${count} / 48 眼，将返回 ${slides[pending.at].id}。`+(dirty?'当前修改尚未下载，替换后无法撤销。':'');
    $('replace').returnValue='cancel';$('replace').showModal();
  }catch{
    pending=null;feedback('未载入。请选择本版「仅供续填」进度文件，当前填写内容已保留。');
  }finally{$('resume').disabled=false}
};
$('replace').onclose=()=>{
  if(pending && $('replace').returnValue==='confirm'){
    entries.splice(0,entries.length,...pending.rows);index=pending.at;show();
    dirty=false;$('pause').disabled=false;feedback(`已恢复到 ${slides[index].id}。`);$('jump').focus();
  }else{feedback('已取消，当前填写内容已保留。');$('resume').focus()}
  pending=null;
};
