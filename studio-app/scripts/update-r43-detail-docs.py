"""Publish measured baseline scope; keep historical progress sections intact."""
from pathlib import Path
import json,os,re,sys
ROOT=Path(__file__).resolve().parents[1]
assert len(sys.argv)==8
paths=[(ROOT/n).resolve() for n in sys.argv[1:]]
eligibility,prep,baseline,page,ui,obs,metric=[json.loads(p.read_text('utf8')) for p in paths]
assert baseline['status']=='baseline-computed-awaiting-review' and ui['status']=='passed'
sample=baseline['samples'][0];cases={c['id']:c for c in sample['cases']}
def pct(c):return 100*(1-next(v for v in cases[c]['variants'] if v['id']=='base35')['metricsToReference']['lumaRmse']/cases[c]['degradedMetrics']['lumaRmse'])
receipts=[('范围与超限拒绝',paths[0]),('RAW准备',paths[1]),('整图数值与27处对照',paths[2]),('离线复核页面',ROOT/page['page']['path']),('复核页7组检查',paths[4]),('有限代理观察',paths[5]),('指标16项测试',paths[6]),('基线契约',ROOT/'contracts/R43-DETAIL-QUALITY-BASELINE.md'),('当前证据索引',ROOT/'verification/R43-EVIDENCE.json')]
def links(base):return ' · '.join(f'[{label}]({os.path.relpath(p,base).replace(chr(92),"/")})' for label,p in receipts)
paragraphs=f'''## 当前进度 R43：新 RAW 细节与重压缩基线（2026-12-01）

本轮完成新增 Panasonic RW2 的真实导入、3568×4752 原尺寸中性导出与重复像素一致性检查；基础降噪0.35、彩色降噪0.75处理整个画面后，按冻结九宫格展示原生、人工亮度噪声、双次JPEG压缩三类，共27张对照。生产源码、算法默认值和网页构建未改；本轮建立质量基线，不新增产品画质承诺。正向素材在本轮评估前未参与调参，评估后已成为公开基线，后续不能再当作未见验收集。

保留v1/v2协议及失败记录；v3在成功解码/输出前缩小范围，指标、强度、限制和位置规则不变。Sony样本有效尺寸7028×4688，共32947264像素，真实INGEST返回IMAGE_TOO_LARGE且没有生成输出，保留2500万像素上限。它只计超限负例，不计高ISO画质通过。Panasonic附加EXIF读取失败被明确记录，相机型号/ISO未核实；生产RAW方向和尺寸检查通过，不用可选元数据解析冒充解码失败。

人工亮度噪声下，基础降噪亮度RMSE从{cases['luma12']['degradedMetrics']['lumaRmse']:.4f}降至{cases['luma12']['variants'][0]['metricsToReference']['lumaRmse']:.4f}，降低{pct('luma12'):.2f}%，梯度误差亦下降，满足冻结数值门槛。双次JPEG压缩下仅降低{pct('jpeg12x30'):.2f}%，**未通过**至少10%的门槛；彩色降噪在两种人工退化下都未通过亮度误差门槛。所有失败逐项保留。人工退化以带原生传感器噪声的sRGB8导出为参考，不能替代真实高ISO或主观画质验收。

已生成离线复核页面：100%/适应窗口、27处切换、观察与备注、本机保存、导出JSON；存储不可用会提示导出。7/7组headless检查通过，页面零脚本错误、零网络请求；指标辅助模块16/16项通过。实际代理观察同样三处位置×三类共9张原尺寸图和2张页面截图，重压缩色块/阶梯仍明显；不是27处独立人工复核，不接受为重压缩修复完成。独立人工验收仍pending；自动化记录均标记fixture，不能用来关阶段。

网页JAR继续 **d776fe878cda7be5…**。前端1644/1644、Java1253/1253、Worker2424/2424、产品彩色降噪网页7/7、共享UI9/9、启动9/9均继承原收据，本轮未重跑；新增复核页7组是另一套离线检查。正式data、backend/target、frontend/dist及生产源码哈希保持，旧报告与旧构建保留。专业/轻松界面差异、共享实时草稿和保存版本语义沿用。

**阶段2–3仍开放，阶段4未开始。** 本轮完成可复核基线和超限负例，不关闭五组质量门槛：广泛人像/多人/遮挡与用户观察；复杂发丝/透明材质/非人主体；真实高ISO/重压缩/相机覆盖；独立闭眼筛片；完整可访问性/可靠性/安全/颜色验收。下一步针对已确认的压缩色块问题单独评估候选方案，冻结新验收素材；不提高默认强度来掩盖未通过项。继续并发1、网页优先，不启动桌面应用。
'''
docs=['README.md','verification/README.md','verification/R43-DELIVERY.md','verification/R43-UI-ACCEPTANCE.md','contracts/M2-M3-EXIT-AUDIT.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md','../outputs/project-plan/05-验收与实施计划.md','../outputs/project-plan/07-阶段与交付进度.md']
for n in docs:
 p=ROOT/n;text=p.read_text('utf8');assert text.count('<!-- R43-CURRENT -->')==1,n
 assert '## 当前进度 R43：新 RAW 细节与重压缩基线' not in text,n
 text=text.replace('<!-- R43-CURRENT -->','<!-- R43-HISTORY-PREVIEW-PERFORMANCE -->')
 text=re.sub(r'(<!-- R43-HISTORY-PREVIEW-PERFORMANCE -->\s*## )当前',r'\1历史',text,count=1)
 title,rest=text.split('\n',1)
 p.write_text(title+'\n\n<!-- R43-CURRENT -->\n\n'+paragraphs+'\n'+links(p.parent)+'\n\n'+rest.lstrip('\n'),encoding='utf8')
contract=ROOT/'contracts/R43-DETAIL-QUALITY-BASELINE.md';assert not contract.exists()
rows=[]
for c in sample['cases']:
 if c['id']=='native':continue
 for v in c['variants']:
  rows.append(f"| {c['id']} | {v['id']} | {c['degradedMetrics']['lumaRmse']:.6f} | {v['metricsToReference']['lumaRmse']:.6f} | {c['degradedMetrics']['lumaGradientErrorMae']:.6f} | {v['metricsToReference']['lumaGradientErrorMae']:.6f} | {'通过' if v['controlledSignalPass'] else '未通过'} |")
contract.write_text('''# R43 新RAW细节与重压缩质量基线

日期：2026-12-01。只记录现有算法，不调参、不修改生产源码、不建立新的画质宣传。

## 固定协议与来源范围

冻结协议v1的Panasonic来源404；v2修正来源。下载过程中一次跳转域断言失败、一次直连S3传输超时均保留原报告；完整下载通过站点CDN，先对照原站跳转对象长度和ETag。素材来源、作者CC0声明片段、页面和完整RAW哈希见来源记录。原计划Sony场景最初错误简写为室内建筑，后据来源更正为建筑/草坪与衣着完整访客；该图因尺寸被拒绝，未进行图像质量观察。

v3在成功prepare/评估前排除Sony超限正样本，原生产限额100MiB、2500万像素、2GiB/300秒保持，数值门槛不变。仅Panasonic完成正向基线；未核实附加EXIF的相机型号/ISO。RAW的可用传感器区域、crop字段、旋转后导出尺寸分别保存，不能混淆。

## 计算口径

原生RAW使用execute_task进行INGEST和完整PNG EXPORT，重复中性输出RGBA/RGB像素完全一致。人工退化从中性RGB sRGB8整图生成，共用RGB亮度噪声sigma12/seed431201，或JPEG q12、边缘扩展并偏移3px后q30；基础降噪0.35和彩色降噪0.75采用生产apply_detail算子离线整图处理。后者是算子诊断，没有新跑产品网页或任务队列。

不先裁切处理，不缩图计算指标。每类处理完毕再裁固定九宫格256×256，全部27处可复核。编码亮度RMSE至少下降10%且亮度梯度误差不增加，两者同时满足才记该格数值通过；不平均掩盖失败。指标实现16项测试与独立全数组oracle比对，包括跨条带边界。中性参考本身含传感器噪声，不是干净真值。

ICC存在、输出尺寸/模式/alpha保持；原生导出各进程ICC创建时间可不同，不以ICC字节相等代表颜色验收。人工退化算子输出保持输入ICC字节。彩色降噪三类相对输入最大编码亮度变化均低于0.50，符合冻结≤1.01的限制。实际计算子进程每50ms采样RSS，时间/内存约束为本地保护与记录，不代表端到端服务时延或所有硬件能力。

## 逐格数值

| 人工退化 | 算子 | 输入亮度RMSE | 输出亮度RMSE | 输入梯度误差 | 输出梯度误差 | 冻结数值门槛 |
|---|---|---:|---:|---:|---:|---|
'''+ '\n'.join(rows)+'''

## 复核与当前结论

'''+paragraphs.replace('## 当前进度 R43：新 RAW 细节与重压缩基线（2026-12-01）\n\n','')+'\n'+links(contract.parent)+'\n',encoding='utf8')
print(json.dumps({'updated':docs+[str(contract.relative_to(ROOT))],'lumaReductionPct':pct('luma12'),'jpegReductionPct':pct('jpeg12x30')},ensure_ascii=False))
