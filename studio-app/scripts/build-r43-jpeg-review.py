"""Build a local, read-only candidate comparison without claiming human acceptance."""
from pathlib import Path
from urllib.parse import quote
import hashlib,json,os,sys,uuid
ROOT=Path(__file__).resolve().parents[1]
def sha(p):
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
assert len(sys.argv)==2
source=(ROOT/sys.argv[1]).resolve();report=json.loads(source.read_text('utf8'));assert report['status']=='evaluated'
run=ROOT/'.run'/('r43-jpeg-review-'+str(uuid.uuid4()));run.mkdir()
def link(p):return quote(os.path.relpath(p,run).replace('\\','/'),safe='/.' )
data={'reportSha256':sha(source),'protocolSha256':report['protocol']['sha256'],'source':link(source),'items':[],'candidateDecisions':report['candidateDecisions'],'reportText':source.read_bytes().decode('utf8')}
for scene in report['scenes']:
 for case in scene['cases']:
  for sheet in case['comparisonSheets']:
   p=ROOT/sheet['path'];assert sha(p)==sheet['sha256']
   data['items'].append({'id':scene['id']+'/'+case['id']+'/'+sheet['region']['id'],'scene':scene['id'],'case':case['id'],'region':sheet['region'],'image':link(p),'sha256':sheet['sha256'],'inputMetrics':case['inputMetrics'],'variants':[{key:row[key] for key in ['id','metrics','contrastRetention','gates','allNumericGatesPassed','measurement']} for row in case['variants']]})
html=r'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'">
<title>数码蛋挞 · JPEG 修复候选对照</title>
<style>*{box-sizing:border-box}body{margin:0;background:#202225;color:#ecebe8;font:15px/1.6 system-ui,"Microsoft YaHei",sans-serif}main{max-width:1280px;margin:auto;padding:24px}h1{font-size:26px;margin:4px 0 12px}p{color:#cbc8c1;margin:8px 0}.eyebrow{font-size:12px;color:#d0aa73;letter-spacing:.12em}.controls{display:flex;flex-wrap:wrap;gap:12px;align-items:end;margin:22px 0}label{display:grid;gap:5px}select,button{font:inherit;padding:8px 12px;background:#303238;color:#f3f1ed;border:1px solid #656870;border-radius:5px}button{cursor:pointer}button:disabled{opacity:.4;cursor:default}:focus-visible{outline:3px solid #e7b96c;outline-offset:3px}.canvas{overflow:auto;padding:12px;background:#151619;border:1px solid #50535a}.canvas img{display:block;max-width:none}.canvas.fit img{max-width:100%;height:auto}.table-scroll{overflow:auto}table{border-collapse:collapse;width:100%;margin:18px 0;font-size:13px}th,td{padding:10px 12px;text-align:left;border-bottom:1px solid #4e5058;white-space:nowrap}th{color:#d7b77d;font-weight:500}a{color:#e3bd82}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;color:#bfc2c8}#status{color:#edbe7e}.small{font-size:13px}@media(max-width:600px){main{padding:16px}h1{font-size:21px}select{max-width:100%}}</style></head><body><main>
<div class="eyebrow">DIGITAL TART / DEVELOPMENT EXPERIMENT</div><h1>重压缩照片：修复与细节损失对照</h1>
<p>本页展示隔离开发实验。候选尚未接入产品；自动指标和代理观察都不能代替独立人工画质验收。</p>
<p class="small">上排：参考图、处理前、双边方案 12；下排：双边方案 20、DCT 方案 6、DCT 方案 10。Panasonic 参考含原生传感器噪声，合成图只用于检查特定缺陷；两者均不能代表真实高 ISO 或所有相机。</p>
<p id="status" role="status"></p>
<div class="controls"><label>场景<select id="scene"></select></label><label>输入类型<select id="case"><option value="jpeg12x30">双次 JPEG 压缩</option><option value="native">未压缩负向检查</option></select></label><label>固定区域<select id="region"></select></label><button id="prev" type="button">上一处</button><button id="next" type="button">下一处</button><button id="zoom" type="button" aria-pressed="false">适应窗口</button></div>
<p id="context"></p><div id="canvas" class="canvas"><img id="image" width="768" height="568" alt="六组原尺寸图像对照"></div><p id="scale" class="small">100% 原生像素；每格 256×256。可横向滚动，适应窗口仅用于导航。</p>
<div class="table-scroll"><table><caption id="caption">本场景整图数值</caption><thead><tr><th scope="col">方案</th><th scope="col">亮度 RMSE</th><th scope="col">亮度梯度误差</th><th scope="col">纹理对比保留</th><th scope="col">本场景门槛</th></tr></thead><tbody id="scores"></tbody></table></div>
<p class="small">JPEG 门槛：整图亮度 RMSE 至少降低 10%、梯度误差和 RGB RMSE 不增加，九个固定区域均不得明显退化。未压缩图另检查误改和纹理损失。单个场景通过不能代表整体通过。</p>
<details><summary>所有候选的未通过项</summary><pre id="decisions"></pre></details><details><summary>本页证据标识</summary><pre id="evidence"></pre></details><p><a id="report" download="jpeg-experiment-report.json">下载完整实验记录</a></p>
</main><script>
const data=__DATA__;const $=id=>document.getElementById(id);
const names={'panasonic-rowan':'Panasonic 树木 / 细节','ramp':'合成渐变','thin-lines':'合成细线','low-contrast-texture':'合成低对比纹理','slanted-edges':'合成斜边','saturated-boundaries':'合成饱和色边界'};
const choices=[...new Set(data.items.map(x=>x.scene))];choices.forEach(s=>{const o=document.createElement('option');o.value=s;o.textContent=names[s]||s;$('scene').append(o)});
for(let r=1;r<=3;r++)for(let c=1;c<=3;c++){const o=document.createElement('option');o.value=`r${r}c${c}`;o.textContent=`第 ${r} 行 / 第 ${c} 列`;$('region').append(o)}
let index=0,fit=false;
function show(i){index=i;const item=data.items[i];$('scene').value=item.scene;$('case').value=item.case;$('region').value=item.region.id;$('image').src=item.image;$('image').alt=`${names[item.scene]} ${item.case==='native'?'未压缩':'双次JPEG'} ${item.region.id} 六组原尺寸对照`;$('context').textContent=`${i+1} / ${data.items.length} · ${names[item.scene]} · 像素区域 ${item.region.box.join(', ')}`;$('prev').disabled=i===0;$('next').disabled=i===data.items.length-1;
$('scores').replaceChildren();for(const row of [{id:'处理前',metrics:item.inputMetrics},...item.variants]){const tr=document.createElement('tr');const values=[row.id,row.metrics.lumaRmse.toFixed(5),row.metrics.lumaGradientErrorMae.toFixed(5),row.contrastRetention==null?'—':(row.contrastRetention*100).toFixed(2)+'%',row.allNumericGatesPassed==null?'参考基线':row.allNumericGatesPassed?'通过本场景数值门槛':'未通过'];for(const value of values){const td=document.createElement('td');td.textContent=value;tr.append(td)}$('scores').append(tr)}
$('evidence').textContent=JSON.stringify({reportSha256:data.reportSha256,protocolSha256:data.protocolSha256,imageSha256:item.sha256,region:item.region,stageClosure:false},null,2)}
function select(){show(data.items.findIndex(x=>x.scene===$('scene').value&&x.case===$('case').value&&x.region.id===$('region').value))}
for(const id of ['scene','case','region'])$(id).addEventListener('change',select);
$('prev').addEventListener('click',()=>show(index-1));$('next').addEventListener('click',()=>show(index+1));$('zoom').addEventListener('click',()=>{fit=!fit;$('canvas').classList.toggle('fit',fit);$('zoom').setAttribute('aria-pressed',String(fit));$('zoom').textContent=fit?'返回 100%':'适应窗口';$('scale').textContent=fit?'适应窗口，仅用于导航；判断纹理请返回 100%。':'100% 原生像素；每格 256×256。可横向滚动，适应窗口仅用于导航。'});
$('status').textContent=`四组候选中，${data.candidateDecisions.filter(c=>c.allNumericGatesPassed).length} 组通过全部数值门槛；产品接入与阶段关闭均未发生。`;$('decisions').textContent=JSON.stringify(data.candidateDecisions,null,2);$('report').href=data.source;$('report').addEventListener('click',event=>{event.preventDefault();const url=URL.createObjectURL(new Blob([data.reportText],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='jpeg-experiment-report.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)});show(0);
</script></body></html>'''
(run/'index.html').write_text(html.replace('__DATA__',json.dumps(data,ensure_ascii=False).replace('<','\\u003c')),encoding='utf8')
(run/'review-data.json').write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf8');(run/'builder.py').write_bytes(Path(__file__).read_bytes())
receipt={'status':'built-awaiting-headless-check','sourceReport':{'path':source.relative_to(ROOT).as_posix(),'sha256':sha(source)},'page':{'path':(run/'index.html').relative_to(ROOT).as_posix(),'sha256':sha(run/'index.html')},'comparisonCells':len(data['items']),'humanAcceptance':False,'stageClosure':False}
(run/'report.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps(receipt,ensure_ascii=False))
