"""Build an auditable R46 experiment review; does not modify earlier receipts.
Outputs only .run/r46-object-review-*; reads pinned original experiment directories.
"""
import sys
sys.dont_write_bytecode=True
import hashlib,importlib.util,json,os,time,uuid
from datetime import datetime,timezone
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
FIRST=ROOT/'.run/r46-object-hints-20261205T150536Z-8f9f72ac'
SECOND=ROOT/'.run/r46-object-verification-20261205T151012Z-cca2707c'
sp=importlib.util.spec_from_file_location('r45_readonly',ROOT/'scripts/verify-r45-real-object-selection.py')
r45=importlib.util.module_from_spec(sp);sp.loader.exec_module(r45)
RUN=ROOT/'.run'/('r46-object-review-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:8])
r45.no_links(RUN);RUN.mkdir();os.chdir(RUN);observed=r45.restrict_writes(RUN)
(RUN/'temp').mkdir()
for k in ('TEMP','TMP','TMPDIR','MPLCONFIGDIR','XDG_CACHE_HOME'):os.environ[k]=str(RUN/'temp')
import tempfile
tempfile.tempdir=str(RUN/'temp')
sys.path.insert(0,str(ROOT/'worker'))
import cv2,numpy as np
from PIL import Image,ImageDraw,ImageFont
from studio_worker import polygon_geometry as geometry
from studio_worker.polygon import PolygonMask
from studio_worker.errors import WorkerError
cv2.setNumThreads(1);cv2.ocl.setUseOpenCL(False)
sp=importlib.util.spec_from_file_location('studio_worker.r46_frozen_object_refine',FIRST/'evidence/object_refine.py')
product=importlib.util.module_from_spec(sp);sp.loader.exec_module(product)
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def dump(p,v):Path(p).write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
def rel(p):return Path(p).relative_to(ROOT).as_posix()
def save(p,a):Image.fromarray(a.astype(np.uint8)).save(p)
a=json.loads((FIRST/'report.json').read_text()); b=json.loads((SECOND/'report.json').read_text())
protocol=json.loads((FIRST/'protocol.json').read_text())
scenes={c['id']:c for c in protocol['scenes']}
cases={c['id']:c for c in a['cases']}
variants={c['id']:{v['variant']['id']:v for v in c['variants']} for c in a['cases']}
assert sha(ROOT/'worker/studio_worker/polygon_geometry.py')==a['protectedHashesBefore']['worker/studio_worker/polygon_geometry.py']
assert sha(ROOT/'worker/studio_worker/polygon.py')==a['protectedHashesBefore']['worker/studio_worker/polygon.py']
(RUN/'runner.py').write_bytes(Path(__file__).read_bytes())
review={'createdAt':datetime.now(timezone.utc).isoformat(),'inputs':[{'path':rel(p),'sha256':sha(p)} for p in [FIRST/'report.json',FIRST/'protocol.json',SECOND/'report.json']],
        'realQualityPassed':None,'automaticInitializationRecommended':False,'explicitHintsWorthOptionalIntegration':True,
        'heldOutProbes':{},'backgroundOnlyAblation':[],'coarseGeometryFailure':[],'binaryTopologyProbes':{},'visuals':[]}
# Observation probes outside BOTH hint brushes plus 2px margin. These remain hand-labelled sparse observations.
for caseid in ('cup-with-handle','handle-detail'):
    folder=FIRST/caseid/'user-fg-bg'
    fg=np.asarray(Image.open(folder/'foreground-hints.png'))>0;bg=np.asarray(Image.open(folder/'background-hints.png'))>0
    exclusion=cv2.dilate((fg|bg).astype(np.uint8),np.ones((5,5),np.uint8))>0
    alpha=np.asarray(Image.open(folder/'product-polygon-alpha.png'))
    result={}
    for name,(l,t,r,bt) in scenes[caseid]['regions'].items():
        eligible=~exclusion[t:bt,l:r]; values=(alpha[t:bt,l:r]>=128)[eligible]
        result[name]={'unpromptedPixels':int(eligible.sum()),'selectedFraction':float(values.mean()) if values.size else None,
                      'labelStatus':'sparse visual observation, no dense or alpha truth; not statistically independent'}
    review['heldOutProbes'][caseid]=result
# Exclusion-only does not add a foreground anchor. Keep all product postprocessing.
for caseid in ('cup-with-handle','handle-detail'):
    scene=scenes[caseid]; image=np.asarray(Image.open(FIRST/caseid/'source.png'));h,w=image.shape[:2]
    inside=np.asarray(Image.open(FIRST/caseid/'rough.png'))>0
    bg=np.asarray(Image.open(FIRST/caseid/'user-fg-bg/background-hints.png'))>0
    mask=np.where(inside,3,0).astype(np.uint8);mask[bg]=0
    bgd=np.zeros((1,65),np.float64);fgd=np.zeros((1,65),np.float64)
    cv2.setRNGSeed(0);tick=time.perf_counter()
    cv2.grabCut(cv2.cvtColor(image,cv2.COLOR_RGB2BGR),mask,None,bgd,fgd,5,cv2.GC_INIT_WITH_MASK)
    raw=np.where((mask==1)|(mask==3),255,0).astype(np.uint8)
    rec={'case':caseid,'iterations':5,'seed':0,'inputExclusionMask':rel(FIRST/caseid/'user-fg-bg/background-hints.png'),
         'inputExclusionMaskSha256':sha(FIRST/caseid/'user-fg-bg/background-hints.png'),'solverMs':(time.perf_counter()-tick)*1000,'rawPixels':int(np.count_nonzero(raw))}
    rough=np.rint(np.array(scene['points'])*[w-1,h-1]).astype(np.int32)
    save(RUN/(caseid+'-background-only-raw.png'),raw)
    try:
        outer,ratio,holes=product._contour_polygon(raw,rough,reference_area=w*h,preserve_holes=True)
        alpha=np.rint(PolygonMask({'kind':'POLYGON','version':2,'inverted':False,'feather':0,'points':outer,'holes':holes},w,h).weights(w,h,0,h)*255).astype(np.uint8)
        save(RUN/(caseid+'-background-only-polygon.png'),alpha)
        rec['status']='accepted';rec['regions']={}
        for name,(l,t,r,bt) in scene['regions'].items():rec['regions'][name]=float((alpha[t:bt,l:r]>=128).mean())
    except WorkerError as exc:rec['status']=exc.code
    review['backgroundOnlyAblation'].append(rec)
# Check why coarser place-setting polygons also fail despite individually simple rings.
opened=np.asarray(Image.open(FIRST/'place-setting/baseline/opened.png'))
ct,hi=cv2.findContours(opened,cv2.RETR_TREE,cv2.CHAIN_APPROX_NONE);links=hi[0]
oi=max((i for i,v in enumerate(links) if v[3]==-1),key=lambda i:cv2.contourArea(ct[i]))
holes=[ct[i] for i,v in enumerate(links) if v[3]==oi and cv2.contourArea(ct[i])>=4]
holes.sort(key=lambda c:(cv2.boundingRect(c)[1],cv2.boundingRect(c)[0]))
for fraction in (.008,.012):
    rings=[]
    for ring in [ct[oi],*holes]:
        approx=cv2.approxPolyDP(ring,max(.15,cv2.arcLength(ring,True)*fraction),True).reshape(-1,2)
        rings.append([[round(float(x)/599,6),round(float(y)/399,6)] for x,y in approx])
    problems=[]
    for i,left in enumerate(rings[1:]):
        for j,right in enumerate(rings[1:i+1]):
            hit=geometry.boundaries_intersect(left,right);nested=geometry.strictly_inside(left[0],right) or geometry.strictly_inside(right[0],left)
            if hit or nested: problems.append({'holeIndices':[i,j],'boundariesIntersect':hit,'nested':nested})
    review['coarseGeometryFailure'].append({'fraction':fraction,'allRingsSimple':all(geometry.simple(p) for p in rings),'invalidHolePairs':problems})
# Quantify specific known background regions in synthetic truth, including the concavity.
probes={'ring-hole':(150,110,170,130),'open-notch':(198,118,240,123),'shared-colour-handle':(201,107,222,133)}
for name,(l,t,r,bt) in probes.items():
    review['binaryTopologyProbes'][name]={}
    for variant in ('baseline','auto-core','user-fg-bg'):
        p=FIRST/name/variant/'product-polygon-alpha.png'
        if p.exists():
            alpha=np.asarray(Image.open(p));review['binaryTopologyProbes'][name][variant]={'truthBackgroundPixels':(r-l)*(bt-t),'selectedPixels':int((alpha[t:bt,l:r]>=128).sum())}
font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',17)
small=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',14)
def panel(image,title):
    out=Image.new('RGB',(image.width,image.height+56),'#17212d');out.paste(image,(0,56));ImageDraw.Draw(out).text((10,7),title,font=small,fill='white');return out

def grid(images,cols):
    w=max(i.width for i in images);h=max(i.height for i in images);out=Image.new('RGB',(w*cols,h*((len(images)+cols-1)//cols)),'#17212d')
    for n,im in enumerate(images):out.paste(im,((n%cols)*w,(n//cols)*h))
    return out

def comp(image,mask):
    alpha=np.asarray(mask).astype(float)/255
    return Image.fromarray(np.rint(np.asarray(image)*alpha[...,None]+240*(1-alpha[...,None])).astype(np.uint8))
photo=Image.open(FIRST/'cup-with-handle/source.png').convert('RGB')
panels=[panel(photo,'Original / NO photographic alpha ground truth'),
        panel(Image.open(FIRST/'cup-with-handle/user-fg-bg/input-hints.png'),'Explicit inputs: green keep / pink exclude')]
for name,title in [('baseline','Baseline: body + handle absent'),('user-anchor','One handle stroke: body returns; spoon leakage'),('user-fg','Several keep strokes: same spoon leakage'),('user-fg-bg','Keep + exclude: improvement, NOT quality pass')]:
    panels.append(panel(Image.open(FIRST/'cup-with-handle'/name/'diagnostic-on-gray.png'),title))
grid(panels,2).save(RUN/'coffee-comparison.png')
# Detail views intentionally show cup/saucer boundary and handle gap ambiguity at 3x, no smoothing.
box=(175,205,350,325)
panels=[]
for name,title in [('source','Original 3x nearest'),('baseline','Baseline polygon'),('user-anchor','One keep stroke'),('user-fg-bg','Keep + exclude; boundary remains uncertain')]:
    im=photo if name=='source' else Image.open(FIRST/'cup-with-handle'/name/'diagnostic-on-gray.png')
    panels.append(panel(im.crop(box).resize((525,360),Image.Resampling.NEAREST),title))
grid(panels,2).save(RUN/'cup-base-handle-detail.png')
panels=[]
for name in ('ring-hole','open-notch','shared-colour-handle','tiny-speck-support'):
    im=Image.open(FIRST/name/'source.png');truth=Image.open(FIRST/name/'truth.png')
    panels.append(panel(comp(im,truth),name+' | known truth'))
    for var in ('baseline','auto-core','user-fg-bg'):
        p=FIRST/name/var/'product-polygon-alpha.png';rec=variants[name][var]
        if p.exists():out=comp(im,Image.open(p))
        else:
            out=Image.new('RGB',im.size,'#2c2530');ImageDraw.Draw(out).text((10,90),rec['status'],font=small,fill='#ffb394')
        panels.append(panel(out,var+' | '+rec['status']+'\n'+('IoU '+str(round(rec.get('polygon',{}).get('truth',{}).get('iou',0),3)) if p.exists() else 'No output accepted')))
grid(panels,4).save(RUN/'synthetic-counterexamples.png')
pin=Image.open(SECOND/'place-setting-invalid-hole.png').convert('RGB')
grid([panel(pin,'Pink: rejected hole; green: nonadjacent intersections'),panel(pin.crop((325,215,380,270)).resize((600,400),Image.Resampling.NEAREST),'Self-touching hole at (355,241), enlarged')],2).save(RUN/'place-setting-topology.png')
for name in ('coffee-comparison.png','cup-base-handle-detail.png','synthetic-counterexamples.png','place-setting-topology.png'): review['visuals'].append(rel(RUN/name))
# Compact machine-readable rows distinguish diagnostic truth scores from accepted polygons.
rows=[]
for case in a['cases']:
    for v in case['variants']:
        rows.append({'case':case['id'],'kind':case['kind'],'variant':v['variant']['id'],'status':v['status'],
                     'rawPixels':v.get('raw',{}).get('pixels'),'openedPixels':v.get('opened',{}).get('pixels'),
                     'polygonPixels':v.get('polygon',{}).get('pixels'),'polygonIoU':v.get('polygon',{}).get('truth',{}).get('iou'),
                     'holes':len(v['selection']['holes']) if 'selection' in v else None,
                     'solverMs':v.get('solveWallMs'),'contourMs':v.get('contourWallMs')})
dump(RUN/'comparison-table.json',rows)
review['inputManifestsValid']={rel(run):all(sha(run/p)==m['sha256'] for p,m in json.loads((run/'manifest.json').read_text()).items()) for run in (FIRST,SECOND)}
review['scripts']=[{'path':rel(p),'sha256':sha(p)} for p in [ROOT/'scripts/r46-object-hint-experiment.py',ROOT/'scripts/r46-object-hint-verification.py',Path(__file__)]]
review['workerAtReview']={'objectRefineCurrentSha256':sha(ROOT/'worker/studio_worker/object_refine.py'),
                         'experimentSnapshotSha256':sha(FIRST/'evidence/object_refine.py'),
                         'note':'Experiments execute the saved snapshot. This agent makes no product writes.'}
dump(RUN/'report.json',review)
# Chinese review, evidence first. The experiment results stay immutable in their original directories.
lines=['# R46 真实咖啡杯圈选实验结论','',
'结论：建议将显式“保留前景／排除背景”提示作为可选交互路线；不建议替换默认无提示初始化。真实照片质量仍未通过，不能宣称恢复完整杯子或正确把手孔。',
'', '## 范围与可复核性','',
f'- 首轮：`{rel(FIRST)}`；13 个输入（固定咖啡三圈、9 个合成边界例、已有猫图），80 个变体结果。',
f'- 复核：`{rel(SECOND)}`；16 个提示扰动／种子／镜像试验，9 次零迭代初始模型观测。',
'- 本报告补充 2 次“只有排除背景”消融。所有阶段均为已有 OpenCV CPU，单线程、OpenCL 关闭；未下载模型，未启动浏览器、桌面、HTTP 或其他聊天。',
'- 首轮原产品调用与分步实验的所有 13 个基线一致；咖啡三圈的原始掩膜与 R45 逐像素一致。16 次复核中的默认重复也与首轮最终 alpha 逐像素一致。',
'- 首轮保护文件前后 SHA256 一致；两批原始回执及产物清单重新逐文件校验通过。原始失败、源码快照、输入、笔触、逐迭代模型数组与掩膜、每次耗时均保留。',
'- 所有图片都是实验诊断或产品 PolygonMask 的离线栅格化；没有执行本轮 HTTP/前端/导出验收。accepted 仅表示几何/支持度及实验提示校验通过。',
'- 真实咖啡与猫图没有二值/alpha 真值；小矩形观察区来自目视标注，且部分与笔触重叠。本文不将其称为精度、召回率或质量验收。合成图仅有精确二值真值。',
'', '## 失败发生在哪一阶段','',
'|固定圈选|原始 GrabCut 像素|3×3 开运算后|判定|',
'|---|---:|---:|---|',
'|杯与把手|35136|35091|第一次迭代把手观察区已为 0；杯身/把手在分割阶段丢失|',
'|局部把手|62|9|第一次迭代仅 40 像素且把手观察区为 0；清理进一步减小，支持度拒绝正确|',
'|全餐具|108267|108097|轮廓转换拒绝；保留 4 孔，远未超过 16 孔上限|',
'',
'杯与把手的最终基线多边形为 34628 个二值像素。漏掉杯身／把手不是轮廓转换造成，也不是去掉开运算即可恢复。局部把手虽然清理从 62 减至 9，但即使保留 62 像素也不能恢复已丢失的目标。',
'',
'全餐具最大孔面积 5739，边界重复经过 (355,241) 和 (354,242)。epsilon fraction=.003/.0015/.00075/.005 存在非简单内孔，.0003/0 超点数预算；.008/.012 虽单环简单，仍出现孔间相交或嵌套，具体见本报告 JSON。没有删孔、凸包、闭运算、减弱拓扑或 v1 回退。',
'',
'初始化和颜色模型进一步区分：零迭代模型观测显示，三圈从 probable foreground 改为 explicit foreground 时，初始 bgd/fgd 的全部 65 项与基线完全相同；仅增加明确保留约束就能恢复。因而不是证明了某个 GMM 随机初始化错误，而是现有圈选只提供可能前景，前后景共色时缺少足够的用户约束。所有颜色分桶重叠指标仅是描述性线索，不等同于模型后验。',
'', '## 无提示与显式提示路线','',
'|杯与把手变体|把手观察区|杯身两个观察区|杯底外碟子／左侧碟子／勺子观察区|判断|',
'|---|---:|---|---|---|',
'|原基线、15 次迭代、seed 1/7、局部上下文|0%|未恢复|0 / 0 / 0|无提示未修好|',
'|自动内部强制前景|0%|仅局部杯身 14.4%，下部 0%|0 / 0 / 0|无提示未修好|',
'|Lab 颜色实验|0%|仅局部杯身 18.0%，下部 0%|0 / 0 / 0|无提示未修好|',
'|单条把手保留笔触|98.7%|100% / 100%|0 / 0 / 25%|有恢复但仍带入部分勺子|',
'|多条保留笔触|98.7%|100% / 100%|0 / 0 / 25%|并非前景笔触越多就解决排除|',
'|保留 + 排除笔触|99.3%|100% / 100%|0 / 0 / 0|值得可选集成，尚非质量通过|',
'',
'完整对照图见 `coffee-comparison.png`，杯底和把手的 3 倍邻近像素图见 `cup-base-handle-detail.png`。视觉检查没有把整个碟子并进杯子，但接壤轮廓仍不准确。暗色把手内侧究竟是孔、阴影还是相邻物体，没有真值；不能拿孔数代替真实孔质量。',
'',
'自动内部种子在局部把手圈选会返回前景，却在完整杯圈仍漏把手。合成反例更明确：圆环中央被填，开口凹槽被补，微小目标被扩成大块前景而通过原支持度阈值。因此即便数值保护未改，制造强制前景仍可能破坏保护原意，不可作为透明回退。',
'', '## 边界证据','',
'|合成例|基线|自动内部种子|显式提示|',
'|---|---|---|---|',
'|圆环|IoU 0.980，保留孔|IoU 0.802，填中心|IoU 0.980，保留孔|',
'|开口凹槽|IoU 0.976|IoU 0.789，补凹陷|IoU 0.976，保留开口|',
'|与背景共色的杯身/把手|IoU 0.361|IoU 0.780，误收背景|IoU 0.988|',
'|两像素细桥|清理断桥，最大组件丢另一端|制造大片连接|实验最终提示校验明确拒绝|',
'|微小目标|OBJECT_NOT_FOUND|错误接受；IoU 0.0044|OBJECT_NOT_FOUND|',
'|纯色／无背景样本|OBJECT_NOT_FOUND|仍拒绝|仍拒绝|',
'|贴图像边界|IoU 0.984|同基线|同基线，不涂伪背景边框|',
'|17 个孔|OBJECT_SELECTION_TOO_COMPLEX|填掉部分孔后接受|OBJECT_SELECTION_TOO_COMPLEX|',
'',
'证据图见 `synthetic-counterexamples.png`；所有 IoU 均仅针对合成二值真值，拒绝时不存在可接受结果，不能把 raw mask 的高 IoU 当成功。已有猫图只作非咖啡输入观察，没有真值，不计通过率。',
'', '## 提示稳定性与限制','',
'杯与把手／局部把手各进行了 seed=0/1/7、半径=1/3/5、±2 像素偏移、水平镜像的 8 个检查，16 次都满足现有几何检查和实验最终提示核心检查。杯把手观察区约 98.7%–100%，所列碟子／勺子观察区均为 0。',
'',
'孔数并不稳定：杯与把手 4–8 孔；局部把手 0–1 孔。较宽笔刷、轻微偏移或镜像可能让局部孔消失。仅能证明所测保留区域相对稳定，不能证明细孔、未知边界或所有照片泛化。',
'',
'复核的纯分割 wall time：杯与把手约 711–902 ms，局部把手约 395–433 ms；首轮包含逐迭代 PNG/模型写入，总耗时不可作为产品延迟 SLA。单机少量样本、可能有其他工作并行，未做性能基准。',
'', '## 可以集成的最小改动建议','',
'1. 保留无提示请求的现有行为。新增可选、有限规模的用户保留／排除笔触，统一使用 EXIF 校正后的规范化图片坐标。界面显示笔触，不能悄悄推断“中心就是前景”。',
'2. 只在初始掩膜构造处将明确保留笔触写为 GC_FGD、排除笔触写为 GC_BGD。其余圈内继续 probable foreground，圈外继续 definite background；越界、非有限值、冲突提示明确拒绝。照片特定坐标只属于测试输入，不能进入算法。',
'3. 原 3×3 开运算、面积、局部支持度、16 孔、每环 256 点、总点数、面积误差及严格拓扑全部保留；不能为了提示通过自动闭孔、扩大支撑或取凸包。',
'4. 在最终多边形栅格上验证用户提示仍满足。实验按笔触内缩 1 像素后的核心检查；产品需明确规定笔刷／单点核心与边缘覆盖容差，避免细笔触核心为空而假通过。若清理/组件筛选/简化丢了保留或收进排除，返回明确可重试失败，让用户修改圈选/提示。',
'5. 裁切、缩放和透明源捷径需传递并核对提示，不能静默忽略。加入请求模式/版本或严格兼容扩展时，继续验证原无提示像素、事件及持久化身份；本实验未实现全栈协议。',
'',
'不建议将全餐具复杂度拒绝一并“修复”。它需要另行设计有真值支持的拓扑转换方案；当前没有足够证据推荐任何简化、分裂孔或去噪阈值改动。',
'', '## 文件与复跑','',
'新增脚本仅三份：',
'- `scripts/r46-object-hint-experiment.py`：首轮完整矩阵，每次创建新隔离目录。',
'- `scripts/r46-object-hint-verification.py`：复核固定首轮回执；使用保存的 object_refine 源码快照。',
'- `scripts/r46-object-review-report.py`：只新增最终审阅目录与背景单独提示消融。',
'',
'在 studio-app 下依次运行 `.venv\\Scripts\\python.exe -B -X utf8 scripts\\r46-object-hint-experiment.py`、`scripts\\r46-object-hint-verification.py`、`scripts\\r46-object-review-report.py`（后两条使用同一 Python 命令前缀）。后两脚本固定引用本次已保存回执；若需复核新的首轮，应显式修改脚本顶部输入目录。没有覆盖旧回执。',
'',
f'Worker 源码快照 SHA256：`{a["protectedHashesBefore"]["worker/studio_worker/object_refine.py"]}`。咖啡原文件 SHA256：`{a["protectedHashesBefore"]["assets/samples/coffee.png"]}`。全部输入/脚本/产物哈希见 report.json 和 manifest.json。',
'',
'原始咖啡图片为已有 CC0 样例，作者 Rachel Michetti / Pikolo Espresso Bar；来源声明已原样保存在首轮 evidence 中。本报告及产物未修改 Worker、前后端或既有发布文档。',
'', '## 补充消融与未落笔观察','']
for rec in review['backgroundOnlyAblation']:
    lines.append(f'- 只有排除提示 {rec["case"]}: {rec["status"]}; raw={rec["rawPixels"]}; handle={rec.get("regions",{}).get("handle_material")}.')
lines+=['','将前后景笔触及其外扩 2 像素剔除后，杯与把手的未落笔观察如下（没有剩余像素则不能作为独立支持）：','',
'|观察区|未落笔像素数|被保留比例|','|---|---:|---:|']
for name in ('handle_material','cup_body','cup_lower_body','saucer_below_cup','saucer_left_inside_cup_lasso','spoon_inside_cup_lasso'):
    m=review['heldOutProbes']['cup-with-handle'][name]
    lines.append(f'|{name}|{m["unpromptedPixels"]}|{m["selectedFraction"]}|')
lines+=['','这些小块仍是同一照片上的人工观察，不能替代完整杯子与碟子交界的真值标注。']
(RUN/'FINDINGS.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
dump(RUN/'manifest.json',{p.relative_to(RUN).as_posix():{'sha256':sha(p),'bytes':p.stat().st_size} for p in RUN.rglob('*') if p.is_file()})
print(json.dumps({'run':str(RUN),'heldout':review['heldOutProbes']['cup-with-handle'],'backgroundOnly':review['backgroundOnlyAblation'],
                  'geometry':review['coarseGeometryFailure'],'inputManifestsValid':review['inputManifestsValid']},ensure_ascii=False),flush=True)
