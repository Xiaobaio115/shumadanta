"""Record the bounded experiment and preserve the previous project status as history."""
from pathlib import Path
import json,sys,os,re
ROOT=Path(__file__).resolve().parents[1]
assert len(sys.argv)==6,'experiment, tests, review-build, review-check, agent observation receipts'
paths=[(ROOT/p).resolve() for p in sys.argv[1:]]
experiment,tests,page,ui,observation=[json.loads(p.read_text('utf8')) for p in paths]
assert experiment['status']=='evaluated' and tests['status']==ui['status']=='passed'
assert observation['independentHumanAcceptance'] is False
photo=next(s for s in experiment['scenes'] if s['id']=='panasonic-rowan')
jpeg=next(c for c in photo['cases'] if c['id']=='jpeg12x30');native=next(c for c in photo['cases'] if c['id']=='native')
passed=sum(c['allNumericGatesPassed'] for c in experiment['candidateDecisions']);checks=len(ui['checks'])
measurements=[v['measurement'] for s in experiment['scenes'] for c in s['cases'] for v in c['variants']]
assert len(measurements)==48
rows=[]
for v in jpeg['variants']:
 clean=next(n for n in native['variants'] if n['id']==v['id'])
 rows.append(f"| {v['id']} | {v['metrics']['lumaRmse']:.6f} | {100*(1-v['metrics']['lumaRmse']/jpeg['inputMetrics']['lumaRmse']):.2f}% | {'通过' if v['allNumericGatesPassed'] else '未通过'} | {clean['metrics']['lumaRmse']:.6f} | {'通过' if clean['allNumericGatesPassed'] else '未通过'} |")
paragraphs=f'''## 当前进度 R43：重压缩修复候选与细节损失检查（2026-12-01）

在隔离目录完成两类CPU算法、四组冻结参数的JPEG修复实验：双边保边滤波两档，以及重叠DCT系数收缩两档。使用已公开的Panasonic树木照片和五类确定性合成控制，分别检查双次压缩和未压缩输入，共48次整图计算、108张固定区域六格对照。Panasonic是开发基线，本轮没有新的未见素材，也没有新增真实高ISO或相机覆盖。

四组候选中，**{passed}组通过全部冻结数值门槛**。单张照片的误差改善与合成细纹理/色边界的损失分别保留，不能只以平均分或最好区域宣布通过。既有100MiB、2500万像素、2GiB/300秒约束未放宽。新候选全部保留在实验脚本，生产算法、参数默认值、网页构建未改，未新增“JPEG修复已完成”的产品承诺。

候选专项单元测试**9/9**通过，包含独立标量/稠密矩阵算法对照、全局分块一致性、边界、常量、输入与ICC保持；离线比较页**{checks}/{checks}**组隐藏浏览器检查通过，覆盖全部108张对照、指标绑定、导航、窄窗口与下载。代理观察范围见单独记录，不计独立人工验收。计算子进程最大{max(m['seconds'] for m in measurements):.3f}秒、最大采样RSS {max(m['sampledPeakRssBytes'] for m in measurements):,}字节，仅代表本机此次离线计算。

继续使用网页构建**d776fe878cda7be5…**；前端1644/1644、Java1253/1253、Worker2424/2424、产品彩色降噪网页7/7、共享UI9/9、启动器9/9均继承对应原收据，本轮未重跑。正式data、backend/target、frontend/dist、生产源码和旧构建保持。专业/轻松布局差异、共享实时草稿与保存版本语义沿用。

**阶段2–3仍开放，阶段4未开始。** 五组剩余质量门槛仍为：广泛自然人像/多人/遮挡与用户观察；复杂发丝/透明材质/非人主体；真实高ISO/重压缩/相机覆盖；独立闭眼筛片；完整可访问性/可靠性/安全/颜色验收。重压缩候选的失败已缩小后续算法方向，但不代表这组门槛关闭。继续并发1、网页优先，不启动桌面应用、不使用goal模式。
'''

def links(parent):
 labels=['完整实验','候选测试','比较页收据','比较页检查','代理观察']
 result=[f"[{label}]({os.path.relpath(p,parent).replace(chr(92),'/')})" for label,p in zip(labels,paths)]
 result.append(f"[离线对照页面]({os.path.relpath(ROOT/page['page']['path'],parent).replace(chr(92),'/')})")
 return ' · '.join(result)

docs=['README.md','verification/README.md','verification/R43-DELIVERY.md','verification/R43-UI-ACCEPTANCE.md','contracts/M2-M3-EXIT-AUDIT.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md','../outputs/project-plan/05-验收与实施计划.md','../outputs/project-plan/07-阶段与交付进度.md']
for name in docs:
 p=ROOT/name;text=p.read_text('utf8');assert text.count('<!-- R43-CURRENT -->')==1
 assert '## 当前进度 R43：重压缩修复候选与细节损失检查' not in text
 text=text.replace('<!-- R43-CURRENT -->','<!-- R43-HISTORY-DETAIL-BASELINE -->')
 text=re.sub(r'(<!-- R43-HISTORY-DETAIL-BASELINE -->\s*## )当前',r'\1历史',text,count=1)
 title,rest=text.split('\n',1);p.write_text(title+'\n\n<!-- R43-CURRENT -->\n\n'+paragraphs+'\n'+links(p.parent)+'\n\n'+rest.lstrip('\n'),encoding='utf8')
contract=ROOT/'contracts/R43-JPEG-REPAIR-RESULTS.md';assert not contract.exists()
controls=[]
for decision in experiment['candidateDecisions']:
 controls.append('### '+decision['id']+'\n\n'+'\n'.join('- '+f["scene"]+' / '+f['case']+'：'+', '.join(f['gates']) for f in decision['failures']))
text='''# R43 重压缩修复候选实验结论

日期：2026-12-01。实验协议：`R43-JPEG-REPAIR-EXPERIMENT-v1.json`。全部参数在完整开发照片输出前固定；不修改既有门槛。自编NumPy/Pillow候选，不增加依赖，不宣称复现文献或恢复已丢失的真实纹理。

## 整图方法和检查范围

双边候选使用联合RGB距离与局部空间权重；DCT候选使用8×8块、步长4、Y/Cb/Cr编码域、保留直流分量、firm阈值和正弦平方重叠权重。分块坐标基于全图，不在裁切图上调参。只接受RGB；暂未设计RGBA、预览缩放、参数版本兼容或生产接口，因此不得由界面调用实验函数。

五类控制：平滑渐变、单像素细线、低对比周期纹理、斜边、饱和色边界。控制图公式固定在冻结runner副本，输入哈希在第一张候选输出前保存。压缩统一q12、3px扩展偏移、q30。未压缩检查限制亮度RMSE≤1.2、梯度误差≤0.75；细线与低对比纹理投影对比度要求保留90%–110%。这些是回归警报，不是感知评价或自然照片真值。

## Panasonic逐候选结果

| 候选 | 压缩后亮度RMSE | 相对输入改善 | 本场景全部数值门槛 | 原生误改RMSE | 原生负向检查 |
|---|---:|---:|---|---:|---|
'''+ '\n'.join(rows)+'\n\n输入双次压缩亮度RMSE：'+f"{jpeg['inputMetrics']['lumaRmse']:.6f}"+'。基准RAW导出本身有原生传感器噪声；原生误改不能等价为纯粹纹理损失。\n\n## 各候选失败项\n\n'+'\n\n'.join(controls)+'\n\n## 比较页修复记录\n\n首轮本地文件下载没有产生下载事件；改为本地Blob后，第二轮校验发现换行转换导致报告哈希变化。最终按原始字节解码并封装Blob，下载文件与原报告哈希完全一致，4/4组检查通过。前两轮失败报告和页面均保留，没有覆盖或计为通过。\n\n## 代理观察\n\n'+observation['summaryZh']+'\n\n## 产品接入判定\n\n'+paragraphs.split('\n',2)[2]+'''

后续方向：先处理“压缩边界”和“真实低对比纹理”的区分，再冻结小范围候选。当前两类通用平滑/收缩方法不直接进入产品。后续如果针对本轮数据改参数，仍按开发实验记录；通过所有负向检查后才用新冻结安全素材做独立算法验证。独立人工、真实高ISO、更多相机门槛继续保留，不能通过新增自动化测试替代。

'''+links(contract.parent)+'\n'
contract.write_text(text,encoding='utf8');print(json.dumps({'updated':docs+[contract.relative_to(ROOT).as_posix()]},ensure_ascii=False))
