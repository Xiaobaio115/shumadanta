"""Build an offline review page without changing the immutable compute report."""
from pathlib import Path
import hashlib,json,os,sys,uuid
from PIL import Image
from urllib.parse import quote
ROOT=Path(__file__).resolve().parents[1]
assert len(sys.argv)==2
report_path=Path(sys.argv[1]).resolve();report=json.loads(report_path.read_text("utf8"));assert report["status"]=="baseline-computed-awaiting-review"
assert hashlib.sha256((ROOT/report["protocol"]["path"]).read_bytes()).hexdigest()==report["protocol"]["sha256"]
run=ROOT/".run"/("r43-detail-review-"+str(uuid.uuid4()));run.mkdir()
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def link(p):return quote(os.path.relpath(p,run).replace(chr(92),"/"),safe="/.")
data={"reportSha256":sha(report_path),"protocolSha256":report["protocol"]["sha256"],"items":[]}
for sample in report["samples"]:
    for case in sample["cases"]:
        for sheet in case["comparisonSheets"]:
            assert sha(ROOT/sheet["path"])==sheet["sha256"]
            with Image.open(ROOT/sheet["path"]) as image: assert image.size==(792 if case["id"]=="native" else 1060,286)
            data["items"].append({"id":sample["id"]+"/"+case["id"]+"/"+sheet["region"]["id"],"sample":sample["id"],"case":case["id"],"region":sheet["region"],"image":link(ROOT/sheet["path"]),"sha256":sheet["sha256"],"camera":sample["exif"],"metrics":[{"id":v["id"],"signalPass":v["controlledSignalPass"],**v["metricsToReference"]} for v in case["variants"]]})
assert data["items"] and len({x["id"] for x in data["items"]})==len(data["items"])
template=r'''<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'">
<title>数码蛋挞 · 细节质量复核</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#202225;color:#ecebe8;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif}main{max-width:1360px;margin:auto;padding:26px 32px}h1{margin:4px 0 12px;font-size:26px;font-weight:600}p{margin:8px 0;color:#cbc8c1}.eyebrow{color:#d0aa73;font-size:13px;letter-spacing:.12em}.controls{display:flex;gap:14px;flex-wrap:wrap;align-items:end;padding:18px 0}label{display:flex;gap:6px;flex-direction:column}select,input,textarea,button{font:inherit;background:#303238;color:#f3f1ed;border:1px solid #60636c;border-radius:5px;padding:8px 12px}button{cursor:pointer}button:hover{border-color:#ddbb83}button:disabled{opacity:.45;cursor:default}:focus-visible{outline:3px solid #e7b96c;outline-offset:3px}.canvas{overflow:auto;border:1px solid #50535a;background:#18191c;padding:16px}.canvas img{display:block;max-width:none}.canvas.fit img{max-width:100%;height:auto}.caption{font-size:13px;color:#b8b7b3;margin:8px 0 18px}.review{display:grid;grid-template-columns:220px 1fr;gap:18px;margin:24px 0}textarea{min-height:90px;resize:vertical}details{margin:20px 0}pre{white-space:pre-wrap;font-size:12px;color:#babbbd}footer{border-top:1px solid #484b51;padding-top:20px}#status{color:#e3bd82}#save{background:#d7b77d;color:#1c1e21}.check{display:flex;flex-direction:row;align-items:center;max-width:620px}.muted{font-size:13px} @media(max-width:700px){main{padding:18px}.review{grid-template-columns:1fr}h1{font-size:22px}}
</style>
<main><div class="eyebrow">DIGITAL TART / QUALITY REVIEW</div><h1>原尺寸细节复核</h1>
<p>这是现有算法的冻结对照。本轮纳入的 RAW 未参与本轮参数调优；此页不会自动判定画质通过，也不会关闭阶段。</p>
<p class="muted">中性 RAW 解码图本身含传感器噪声。人工添加噪声和双次 JPEG 的误差，只衡量对这个参考的接近程度。图内英文依次表示输入、基础降噪 35%、彩色降噪 75%；人工退化场景最左另有参考图。</p>
<div class="controls"><label>对照位置<select id="item"></select></label><button id="prev" type="button">上一处</button><button id="next" type="button">下一处</button><button id="zoom" type="button" aria-pressed="false">适应窗口</button></div>
<p id="context"></p><div id="canvas" class="canvas"><img id="image" alt="固定位置的原尺寸算法对照"></div><p id="scale" class="caption">100% 原生像素；横向内容可滚动。适应窗口只帮助导航，不用于细节判定。</p>
<div class="review"><label>这一处的观察<select id="verdict"><option value="">尚未复核</option><option value="acceptable">可接受</option><option value="unacceptable">不可接受</option><option value="uncertain">不确定</option></select></label><label>具体观察<textarea id="notes" placeholder="注明基础降噪或彩色降噪：细纹是否消失、噪点是否减少、是否出现色块、光晕或方块边界。"></textarea></label></div>
<details><summary>查看本组数值与证据标识</summary><pre id="metrics"></pre></details>
<footer><p id="status" role="status" aria-live="polite"></p><div class="controls"><label>复核者名称<input id="reviewer" autocomplete="off" placeholder="填写后随记录导出"></label><button id="save" type="button">导出复核记录</button></div><label class="check"><input id="independent" type="checkbox">我独立观察了上述图像，未用这批样本调节算法参数。</label><p class="muted">记录仅保存在当前浏览器与导出的 JSON 中。自动化检查、未填项、代理观察均不能充当独立人工验收。导出不会向网络发送资料。</p></footer></main>
<script>
const data=__DATA__;const $=id=>document.getElementById(id);const storageKey='digitaltart.detail.review.'+data.reportSha256;
let state={reviewer:'',independent:false,observations:{}};let storageAvailable=true;
try{const old=JSON.parse(localStorage.getItem(storageKey));if(old&&typeof old==='object'){
state.reviewer=typeof old.reviewer==='string'?old.reviewer:'';state.independent=old.independent===true;
for(const item of data.items){const obs=old.observations?.[item.id];if(obs&&typeof obs==='object')state.observations[item.id]={verdict:['acceptable','unacceptable','uncertain'].includes(obs.verdict)?obs.verdict:'',notes:typeof obs.notes==='string'?obs.notes:''}}
}}catch{storageAvailable=false}
let index=0;let fit=false;const sampleNames={'sony-indoor':'Sony 超限素材（未纳入）','panasonic-rowan':'Panasonic 树木 / 细节'};const caseNames={native:'原生 RAW',luma12:'人工亮度噪声',jpeg12x30:'双次 JPEG 压缩'};
data.items.forEach((item,i)=>{const o=document.createElement('option');o.value=String(i);o.textContent=`${sampleNames[item.sample]} · ${caseNames[item.case]} · ${item.region.id}`;$('item').append(o)});
const count=()=>data.items.filter(item=>['acceptable','unacceptable','uncertain'].includes(state.observations[item.id]?.verdict)).length;
function persist(){state.reviewer=$('reviewer').value;state.independent=$('independent').checked;try{localStorage.setItem(storageKey,JSON.stringify(state));storageAvailable=true}catch{storageAvailable=false};$('status').textContent=`已记录 ${count()} / ${data.items.length} 处；独立人工验收仍待汇总。${storageAvailable?'':' 浏览器存储不可用，请在关闭页面前导出记录。'}`}
function edit(){state.observations[data.items[index].id]={verdict:$('verdict').value,notes:$('notes').value};persist()}
function show(i){index=i;const item=data.items[i];$('item').value=String(i);$('image').src=item.image;$('image').alt=`${sampleNames[item.sample]} ${caseNames[item.case]} ${item.region.id} 原尺寸对照`;$('context').textContent=`${sampleNames[item.sample]} · ${caseNames[item.case]} · 像素区域 ${item.region.box.join(', ')} · ${item.camera.Model||'附加相机/ISO 元数据未读取'}`;const obs=state.observations[item.id]||{};$('verdict').value=obs.verdict||'';$('notes').value=obs.notes||'';$('prev').disabled=i===0;$('next').disabled=i===data.items.length-1;$('metrics').textContent=JSON.stringify({protocolSha256:data.protocolSha256,reportSha256:data.reportSha256,imageSha256:item.sha256,metrics:item.metrics},null,2);persist()}
$('reviewer').value=state.reviewer||'';$('independent').checked=state.independent===true;
$('item').addEventListener('change',()=>show(Number($('item').value)));$('prev').addEventListener('click',()=>show(index-1));$('next').addEventListener('click',()=>show(index+1));$('verdict').addEventListener('change',edit);$('notes').addEventListener('input',edit);$('reviewer').addEventListener('input',persist);$('independent').addEventListener('change',persist);
$('zoom').addEventListener('click',()=>{fit=!fit;$('canvas').classList.toggle('fit',fit);$('zoom').setAttribute('aria-pressed',String(fit));$('zoom').textContent=fit?'返回 100%':'适应窗口';$('scale').textContent=fit?'适应窗口，仅用于导航；判断纹理请返回 100%。':'100% 原生像素；横向内容可滚动。适应窗口只帮助导航，不用于细节判定。'});
$('save').addEventListener('click',()=>{persist();const record={schemaVersion:1,kind:'human-observation-form',createdAt:new Date().toISOString(),sourceReportSha256:data.reportSha256,protocolSha256:data.protocolSha256,reviewer:state.reviewer,independentDeclaration:state.independent,completedCells:count(),totalCells:data.items.length,status:count()===data.items.length&&state.reviewer.trim()&&state.independent?'ready-for-manual-assessment':'draft',stageClosure:false,observations:state.observations};const url=URL.createObjectURL(new Blob([JSON.stringify(record,null,2)+'\n'],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='detail-quality-review.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)});show(0);
</script></html>'''
(run/"index.html").write_text(template.replace("__DATA__",json.dumps(data,ensure_ascii=False).replace("<","\\u003c")),encoding="utf8")
(run/"review-data.json").write_text(json.dumps(data,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
(run/"builder.py").write_bytes(Path(__file__).read_bytes())
receipt={"status":"built-awaiting-headless-check","sourceReport":{"path":str(report_path.relative_to(ROOT)).replace(chr(92),"/"),"sha256":sha(report_path)},"page":{"path":str((run/"index.html").relative_to(ROOT)).replace(chr(92),"/"),"sha256":sha(run/"index.html")},"comparisonCells":len(data["items"]),"humanAcceptance":False}
(run/"report.json").write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+"\n",encoding="utf8");print(json.dumps(receipt,ensure_ascii=False))
