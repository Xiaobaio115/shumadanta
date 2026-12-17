"""Update only current progress notes, retaining prior text as history."""
from pathlib import Path
import json,os,re,sys
ROOT=Path(__file__).resolve().parents[1]
assert len(sys.argv)==5,'benchmark, Worker, browser, resources receipts required'
paths=[(ROOT/n).resolve() for n in sys.argv[1:]];benchmark,worker,live,resources=[json.loads(p.read_text('utf8')) for p in paths]
assert all(r['status']=='passed' for r in [benchmark,worker,live,resources])
summary={r['sample']:r for r in benchmark['summary']}
can=summary['canon-m5'];nik=summary['nikon-lights'];count=worker['totals']['tests']
canon_ms=live['checks'][2]['result']['actualWorker']['metrics']
web_seconds=sum(canon_ms[k] for k in ['decodeMs','renderMs','encodeMs'])/1000
mem=max(r['sampledPeakRssBytes'] for r in resources['records'] if r['variant']=='after')/1024**2
receipts=[('三次交替计时与像素重放',paths[0]),('完整Worker回归',paths[1]),('网页编辑闭环',paths[2]),('进程树内存补测',paths[3]),('性能契约',ROOT/'contracts/R43-PREVIEW-PERFORMANCE.md'),('当前证据索引',ROOT/'verification/R43-EVIDENCE.json')]
def links(base):return ' · '.join(f'[{label}]({os.path.relpath(p,base).replace(chr(92),"/")})' for label,p in receipts)
paragraphs=f'''## 当前进度 R43：原尺寸彩色降噪开销优化（2026-12-01）

对完整不透明区域及其6像素邻域，省去恒为1的透明度权重乘除和一次重复均值计算。涉及透明像素时继续使用原alpha加权路径。没有缩小处理尺寸、改变降噪强度/半径、修改配方语义或添加模型；专业与轻松模式沿用各自界面，共享即时草稿。

同一机器、同一RAW、相同线程设置，在修改前冻结源码与修改后源码之间顺序交替3次：Canon 6024×4020精确预览处理时间中位数 **{can['medianProcessingMs']['before']/1000:.3f}→{can['medianProcessingMs']['after']/1000:.3f}秒（约{can['improvementPercent']:.1f}%）**，Nikon 2868×4310为 **{nik['medianProcessingMs']['before']/1000:.3f}→{nik['medianProcessingMs']['after']/1000:.3f}秒（约{nik['improvementPercent']:.1f}%）**。这些是该批次解码+处理+编码计时，不含排队、网络、显示；后续补测明显波动，不能推断固定响应时间，也不与旧34.781秒单次记录直接比较。

6组预览配对与4组完整PNG配对全部逐像素一致，包含两台相机的中性和彩色降噪导出。另增45组修改前冻结像素回放、1项仅邻域透明的隐藏RGB隔离、2项中断后输入不变回归。完整Worker **{count}/{count}通过**；网页专项 **7/7组通过**，覆盖参数即时进入草稿、原尺寸EXACT、撤销重做、跨模式、保存只新增一版、PNG导出与重启一致。当前网页单次Canon处理记录 **{web_seconds:.3f}秒**，仅是该次观察。

前端1644、Java1253、共享UI9组和启动器9项沿用上一轮收据，相关前后端源码及网页JAR未改变，本轮没有重跑这些检查。当前构建仍为 **d776fe878cda7be56…**。初次性能脚本只采集到Python启动器的内存，相关RSS数字明确排除；另做4次进程树资源测量，当前版本最大采样占用约 **{mem:.1f}MiB**，并保留网页真实Worker的资源守卫检查。正式data、旧构建和旧证据保持。

**阶段2–3仍开放，阶段4未开始。** 本轮关闭不透明彩色降噪的重复运算子项，没有新增画质改善承诺。仍需完成5组质量门槛：广泛自然人像/多人/遮挡与普通用户观察；复杂发丝/透明材质/非人主体；高ISO亮度颗粒、重压缩与更多相机；独立闭眼筛片与人工复核；完整UI可访问性/可靠性/安全及颜色验收。后续先冻结未参与调参的安全素材和可复核标准，再推进亮度颗粒/压缩问题。仍按并发1、网页优先执行。
'''
docs=['README.md','verification/README.md','verification/R43-DELIVERY.md','verification/R43-UI-ACCEPTANCE.md','contracts/M2-M3-EXIT-AUDIT.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md','../outputs/project-plan/05-验收与实施计划.md','../outputs/project-plan/07-阶段与交付进度.md']
for n in docs:
 p=ROOT/n;text=p.read_text('utf8');assert text.count('<!-- R43-CURRENT -->')==1,n
 assert '## 当前进度 R43：原尺寸彩色降噪开销优化' not in text,n
 text=text.replace('<!-- R43-CURRENT -->','<!-- R43-HISTORY-CHROMA -->')
 text=re.sub(r'(<!-- R43-HISTORY-CHROMA -->\s*## )当前',r'\1历史',text,count=1)
 title,rest=text.split('\n',1)
 p.write_text(title+'\n\n<!-- R43-CURRENT -->\n\n'+paragraphs+'\n'+links(p.parent)+'\n\n'+rest.lstrip('\n'),encoding='utf8')
contract=ROOT/'contracts/R43-PREVIEW-PERFORMANCE.md'
contract.write_text('''# R43 原尺寸彩色降噪性能契约

日期：2026-12-01。范围仅为已存在的CHROMA_LOCAL_V1不透明路径开销优化。

## 处理与兼容性

在整个tile及完整6像素halo均不透明时，alpha和加权分母恰为1，直接使用相同的float64 box均值。只要halo出现透明或半透明像素，保留原加权分支；不能只检查核心区域。Y、色差、方差、收缩系数、色域约束及最终量化顺序不变，原尺寸、半径、epsilon和strength不变。无全局缓存、新依赖、模型或协议变更，旧配方及撤销/保存语义保持。

## 验证口径

源码冻结在性能分段记录的before目录。计时使用生产子进程配置OMP=4、OPENBLAS=1，前后各启动独立进程，按AB、BA、AB顺序交替；两份RAW各3对精确预览。完整导出另核对中性与强度0.75两种配方。以完整解码像素相等作为验收，ICC确认sRGB，文件哈希用于定位证据；不同进程创建的ICC时间字段可导致文件哈希不同，不能据此判断像素变化。

稳定部分是去除重复运算和像素一致性。运行负载会影响耗时；本机的单张几十秒仍在已选需求范围内，没有新增“瞬时完成”的门槛。预览最大边1600只影响最终显示图；原尺寸处理尺寸始终保留6024×4020/2868×4310。

初次诊断的cProfile线程统计不用于性能结论；采用单线程墙钟分段记录。初次配对计时中的sampledPeakRssBytes只对应Windows venv启动器，明确排除资源结论，原报告不改写，另附measurement-scope.json。修正后4次资源补测对整个子进程树采样，网页链路仍由现有生产资源守卫约束。补测只有每相机1对，不能替代3次交替计时。

## 本轮结果

'''+paragraphs.replace('## 当前进度 R43：原尺寸彩色降噪开销优化（2026-12-01）\n\n','')+'\n'+links(contract.parent)+'\n',encoding='utf8')
p=ROOT/'contracts/R43-COLOR-DENOISE.md';text=p.read_text('utf8')
text+='\n## 后续性能优化（2026-12-01）\n\n原有画质、配方与限制保持。已完成不透明区域的等价计算优化及完整像素重放，当前验证口径见[原尺寸预览性能契约](R43-PREVIEW-PERFORMANCE.md)。本文件上面的时间与测试计数属于此前可选功能接入轮次。\n'
p.write_text(text,encoding='utf8');print(json.dumps({'updated':docs+['contracts/R43-PREVIEW-PERFORMANCE.md','contracts/R43-COLOR-DENOISE.md'],'workerTests':count,'webProcessingSeconds':web_seconds},ensure_ascii=False))
