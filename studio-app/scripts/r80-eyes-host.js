// The reader ballot is kept separate. Only host decisions and a ballot digest go into the review file.
const schema='r80-eye-review-v1';
let ballotHash='', decisions=[], dirty=false, ticket=0;
const noteOK=s=>typeof s==='string'&&s.length<=240&&!/\\|:\/|(?:^|\s)\/[a-z]+\//i.test(s);
const pair=(v,valid)=>Array.isArray(v)&&v.length===2&&v.every(valid);
const choice=v=>typeof v==='string'&&Object.hasOwn(choices,v);
const resetRows=()=>slides.map(s=>({id:s.id,eyes:[null,null],notes:['','']}));
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
function classify(v,h){
  if(!v)return '待核对';
  if(v==='UNKNOWN')return '无法判断';
  if(h==='UNDETECTED')return '未检出';
  if(v==='CLOSED')return h==='CLOSED'?'闭眼有强提示':'闭眼缺强提示';
  return h==='CLOSED'?'睁眼有强提示':'睁眼无强提示';
}
function counts(group,data){
  const totals={};
  data.forEach((r,j)=>{if(r.id.startsWith(group))r.eyes.forEach((v,i)=>{
    const k=classify(v,live[j].eyes[i].hint);totals[k]=(totals[k]||0)+1;
  })});return totals;
}
function refresh(){
  if(!loaded)return;
  const complete=decisions.flatMap(r=>r.eyes).filter(Boolean).length;
  $('status').textContent=`已核对 ${complete} / 48 眼${dirty?' · 有修改未下载':''}`;
  $('nextOpen').disabled=complete===48;
  $('save').disabled=!!$('error').textContent&&imageFailed;
  $('save').textContent=complete===48?'下载核对记录':'下载核对进度';
  $('summary').replaceChildren();
  for(const group of ['A','B']){
    const line=Object.entries(counts(group,decisions)).map(([key,n])=>`${key} ${n}`).join('　');
    text($('summary'),'p',group+' 组　'+line);
  }
}
function compare(panel,i){
  const data=live[index].eyes[i],previous=reference[index].eyes[i].previous;
  text(panel,'p','R80 网页 · '+data.label).className='signal';
  if(!loaded)return;
  const reader=loaded[index].eyes[i];
  text(panel,'h2','读者 · '+choices[reader]);
  text(panel,'p',loaded[index].notes[i]||'未写依据');
  text(panel,'p','历史单人标注 · '+choices[previous]+(reader!==previous?'　与读者有分歧':''));
  const r=decisions[index],side=slides[index].sides[i];
  const select=text(panel,'select','');select.setAttribute('aria-label',side+'复核决定');
  select.add(new Option('待核对',''));
  for(const [v,s] of Object.entries(choices))select.add(new Option(s,v));
  select.value=r.eyes[i]||'';
  const result=text(panel,'strong',classify(r.eyes[i],data.hint));
  select.onchange=()=>{r.eyes[i]=select.value||null;result.textContent=classify(r.eyes[i],data.hint);dirty=true;refresh()};
  const note=text(panel,'textarea','');note.rows=2;note.maxLength=240;note.placeholder='复核理由（选填）';note.value=r.notes[i];note.setAttribute('aria-label',side+'复核理由');
  note.oninput=()=>{r.notes[i]=note.value;dirty=true;refresh()};
}
let imageFailed=false;
async function receive(input,review){
  const file=input.files[0];if(!file)return;input.value='';
  const request=++ticket;
  try{
    if(file.size>100000||review&&!loaded)throw Error();
    const bytes=await file.arrayBuffer(),data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if(data.schema!==(review?schema:'r67-eyes-v1')||data.pack!==pack||!Array.isArray(data.entries)||data.entries.length!==slides.length)throw Error();
    const rows=data.entries.map((r,j)=>{
      if(r.id!==slides[j].id||!pair(r.eyes,v=>choice(v)||(review&&v===null))||!pair(r.notes,noteOK))throw Error();
      return {id:r.id,eyes:r.eyes,notes:r.notes};
    });
    const id=await digest(bytes);if(request!==ticket)return;
    if(review&&(data.ballotSha256!==ballotHash||data.runSha256!==runHash||data.jarSha256!==jarHash))throw Error();
    if(!review&&id===ballotHash){$('feedback').textContent='同一份答卷已载入，现有复核保留。';return}
    if(dirty&&!confirm('替换当前未下载的核对记录？'))return;
    if(!review){loaded=rows;ballotHash=id;decisions=resetRows()}else decisions=rows;
    index=review?Math.max(0,rows.findIndex(r=>r.eyes.includes(null))):0;dirty=false;
    $('feedback').textContent=review?'已恢复与这份答卷匹配的记录。':'已载入 48 眼，复核决定请按原图逐眼填写。';
    $('resume').disabled=false;$('save').hidden=false;$('nextOpen').hidden=false;
    $('find').hidden=!loaded.some((r,j)=>r.eyes.some((v,i)=>v!==reference[j].eyes[i].previous));
    show();refresh();
  }catch{if(request===ticket)$('feedback').textContent='文件内容、版本或对应答卷不符。原记录已保留。'}
}
$('file').onchange=()=>receive($('file'),false);
$('resume').onchange=()=>receive($('resume'),true);
$('nextOpen').onclick=()=>{for(let step=1;step<=slides.length;step++){
  const next=(index+step)%slides.length;if(decisions[next].eyes.includes(null)){index=next;show();break}
}};
$('save').onclick=()=>{
  if(!loaded||imageFailed)return;
  if(decisions.some(r=>!pair(r.notes,noteOK))){$('feedback').textContent='请去掉复核理由中的本机路径。';return}
  const complete=decisions.every(r=>r.eyes.every(choice));
  const record={schema,pack,ballotSha256:ballotHash,runSha256:runHash,jarSha256:jarHash,complete,entries:decisions,
    counts:{A:counts('A',decisions),B:counts('B',decisions)},signals:live.map(r=>({id:r.id,hints:r.eyes.map(e=>e.hint)}))};
  const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([JSON.stringify(record,null,2)],{type:'application/json'}));
  link.download=`R80-逐眼核对-${ballotHash.slice(0,10)}-${complete?'记录':'进度'}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1500);
  dirty=false;refresh();$('feedback').textContent='已请求下载，请确认文件已保存并另存读者原答卷。';
};
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=true}});
