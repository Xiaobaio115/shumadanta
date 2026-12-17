from pathlib import Path
import json, hashlib, sys
root=Path(__file__).resolve().parents[1]
def read(p):return (root/p).read_text(encoding='utf-8-sig')
def sha(p):return hashlib.sha256((root/p).read_bytes()).hexdigest()
folder='verification/r67-culling/'
run=Path(sys.argv[1]) if len(sys.argv)>1 else Path('.run/r80-eyes-live-46042169-17cf-4e41-b558-bf5bbee0ef0c/report.json')
r=json.loads(read(run)); e=json.loads(read(folder+'evidence.json')); selected=json.loads(read('releases/current-web-build.json'))
assert r['status']=='passed' and r['pack']==e['pack'] and len(r['records'])==18 and len(r['checks'])==20
assert r['build']['jarSha256']==selected['sha256']==sha(selected['jar']) and 'r80-web' in selected['jar']
for file,h in e['files'].items():assert sha(folder+file)==h
lookup={row['id']:(row,photo['sourceSha256']) for photo in r['records'] for row in photo['results']}
assert len(lookup)==24
live=[]
for row in e['rows']:
    current,source=lookup[row['id']]
    assert source==row['sourceSha256'] and current['faceId']==row['faceId'] and len(current['eyes'])==2
    for old,eye in zip(row['eyes'],current['eyes']):
        assert old['position']==eye['position']
        if row['faceId']:
            l,t,right,b=old['detail']['box'];assert l<=eye['x']<right and t<=eye['y']<b
        else:assert eye['hint']=='UNDETECTED'
    live.append(current)
base=read(folder+'compare.html')
def sub(old,new):
    global base
    assert base.count(old)==1,old[:40]
    base=base.replace(old,new)
sub('<title>逐眼阅片</title>','<title>R80 逐眼核对 · 主持人</title>')
sub('</style>','''
#eyes article,aside,section,figure,main,nav>*{min-width:0}#eyes article{overflow-wrap:anywhere}article select,article strong{display:block;margin:9px 0}textarea{width:100%}#feedback{color:var(--accent)}#summary{font-size:14px;line-height:1.8}#upload.show{display:flex;gap:12px;flex-wrap:wrap}#upload label{min-width:0;max-width:100%;margin:0}#upload input{max-width:100%}#intro,.signal{color:#c6d3dd}.signal{min-height:3.2em}header h1{font-size:19px}#save{font-weight:600}#note{min-width:0}#reason{color:#c2c5c7}#eyes textarea{box-sizing:border-box}#eyes .empty{font-size:14px}#summary p{overflow-wrap:anywhere}
@media(max-width:540px){#eyes{grid-template-columns:1fr}.detail,.detail img{height:46vw}.signal{min-height:0}#status{width:100%}#upload.show{gap:4px}nav{align-items:start}#eyes article+article{border-top:1px solid #555;padding-top:14px}}
</style>''')
sub('id="title">逐眼阅片','id="title">R80 逐眼核对 · 主持人')
sub('<button id="find">下个未填</button><span id="upload">载入本版答卷 <input aria-label="选择本版答卷" type="file" accept=".json" id="file"></span>', '''<button id="find" hidden>下个历史分歧</button><button id="nextOpen" hidden>下个待核对</button><span id="upload" class="show"><label>原答卷 <input aria-label="选择本版答卷" type="file" accept=".json" id="file"></label><label>恢复核对 <input type="file" accept=".json" id="resume" disabled></label></span>''')
sub('<output id="status"></output>','<output id="status">等待独立读者交卷</output>')
sub(base[base.index('<p id="intro">'):base.index('<p id="error"')],'''<p id="intro">交卷后再打开本页。请先载入完整的 R67 答卷，续填时再选择匹配的 R80 核对记录。点击人脸或眼图放大。只把“疑似闭眼”计作强提示。</p><p id="feedback" role="status"></p>
''')
sub(base[base.index('<footer>'):base.index('<dialog')],'''<div id="summary"></div><footer><p id="note">只在本机核对。下载前请去掉个人信息。记录包含复核决定、理由和原答卷指纹，原答卷请另存。<a href="r67-culling/reader/credits.txt">素材署名</a></p><button id="save" class="main" hidden>下载核对进度</button></footer>
''')
sub("reference?'reader/':''","reference?'r67-culling/reader/':''")
sub(base[base.index('function update()'):base.index('function show()')],f"const live={json.dumps(live,ensure_ascii=False)},runHash='{sha(run)}',jarHash='{selected['sha256']}';\n"+read('scripts/r80-eyes-host.js')+'\n')
sub('  update();','  refresh();');sub('function failed(){','function failed(){imageFailed=true;');sub('if(reference)compare(panel,i);else form(panel,i);','compare(panel,i);')
sub(base[base.index("$('save').onclick=()=>{\n  if(reference"):base.rindex('show();')],'')
sub("const entries=slides.map(s=>({id:s.id,eyes:[null,null],notes:['','']}));",'')
sub('offset<=entries.length','offset<=slides.length');sub('(index+offset)%entries.length','(index+offset)%slides.length');sub('reference?loaded[j].eyes.some((v,i)=>v!==reference[j].eyes[i].previous):entries[j].eyes.includes(null)','loaded?.[j].eyes.some((v,i)=>v!==reference[j].eyes[i].previous)')
(root/'verification/R80-EYES-HOST.html').write_text(base,encoding='utf-8',newline='\n')
