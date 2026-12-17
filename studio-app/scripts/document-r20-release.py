"""Publish R20 documentation only after the recorded same-build acceptance passes."""
from pathlib import Path
import json
import hashlib
import xml.etree.ElementTree as ET
app=Path(__file__).resolve().parents[1]
project=app.parent
read=lambda name:json.loads((app/"verification"/name).read_text(encoding="utf-8"))
brows=read("r20-brow-makeup-e2e.json")
assert brows["status"]=="passed" and len(brows["checks"])==10
suites=[("r11-release-e2e.json",162),("r12-lasso-e2e.json",6),("r13-beauty-e2e.json",7),("r15-object-selection-e2e.json",10),("m3-easy-background.json",6),("m3-subject-classes.json",5),("r16-beauty-quality.json",12),("r17-lip-makeup-e2e.json",8),("r18-hair-makeup-e2e.json",8),("r19-alpha-refine-e2e.json",11),("r20-brow-makeup-e2e.json",10)]
for name,count in suites:
 r=read(name)
 assert r["status"]=="passed" and len(r["checks"])==count and all(c["passed"] for c in r["checks"])
 for rel,digest in r.get("runtimeFileHashes",{}).items():
  assert hashlib.sha256((app/rel).read_bytes()).hexdigest()==digest
assert read("r19-alpha-refine-e2e.json")["finishedAt"]<=brows["startedAt"]
f=read("r20-frontend-tests.json")
assert f["success"] and f["numPassedTests"]==f["numTotalTests"]==710
java=[ET.parse(p).getroot() for p in (app/"backend/target/surefire-reports").glob("TEST-*.xml")]
assert sum(int(s.get("tests",0)) for s in java)==1096
assert all(int(s.get(k,0))==0 for s in java for k in ("errors","failures","skipped"))
metrics=brows["checks"][6]["details"];smile=brows["checks"][8]["details"]
summary="新增本机自动眉部定位与试色：左右眉各有独立可见选区，色卡和强度即时写入草稿；专业模式可拖动顶点、移动轮廓、自定义颜色并保留明暗，轻松模式仅显示色卡、强度和移除。支持撤销重做、刷新恢复、保存版本和正式导出。"
validation="前端 **710 项 / 33 文件**、Java **1096 项**、类型检查与生产构建通过；同一生产构建串行完成 **11 套网页验收 245/245**，其中眉色 **10/10**，取样记录离线审计 **12/12** 另计。Worker 未修改；核对运行文件集合和 SHA-256 与 R19 一致后，沿用 R19 **1939 项**单元证据，本轮未重跑这 1939 项。"
limits="眉色是定位轮廓内的局部着色，可能包含眉部皮肤；尚非逐根眉毛分割或生成眉毛。本轮复用两张已有真人照片，无新增独立实拍样本。M2 仍有真实人像质量 1 组未关闭；M3 的 F02 基础完成，其余 6 类仍有缺口，尚未进入 M4。"
package="当前网页包为 `studio-app/releases/digitaltart-r20-local-web.zip`，不含 Java/Python/Node 运行时、用户照片或数据库。R19 原 ZIP 与原始证据快照保留；现有桌面安装器仍是 M3/R14，不含 R15–R20。"
def links(prefix):
 return f"见 [R20 交付报告]({prefix}verification/R20-DELIVERY.md)、[眉色质量与界面]({prefix}verification/R20-QUALITY.md)和[功能契约]({prefix}contracts/RELEASE-R20-BROW-MAKEUP.md)。"
write=lambda p,text:p.write_text(text.rstrip()+"\n",encoding="utf-8")
rows="\n".join(f"| {name} | {count} |" for name,count in suites)
write(app/"verification/R20-DELIVERY.md",f"""# R20 自动眉色 · 网页交付报告

日期：2026-11-27（Asia/Shanghai）。并发 1，串行执行；只运行隔离后台服务和无头 Edge，未启动桌面应用或可见浏览器。

## 本轮交付

{summary}

复用既有人脸 478 点定位、局部着色及多边形引擎，无新模型、依赖和数据库迁移。首次选择色卡后原子创建左右眉层，后续调色不重复定位或新增层，保留手工轮廓、停用状态及各层明暗设置。取消、换图、草稿变化、模型失败和容量不足时不写入迟到或部分结果。共享轮廓校验已从唇色抽出，唇色保持原行为；撤销/重做恢复眉层时会清除过期的移除提示。规则见[契约](../contracts/RELEASE-R20-BROW-MAKEUP.md)。

{limits}

## 验证

{validation}

| 网页报告 | 通过数 |
|---|---:|
{rows}

眉色专项验证真实模型、轮廓显示与移动、即时草稿、停用/明暗、保存刷新、移除撤销、模式区别、小窗口和无脸失败；前端新增29项测试还覆盖多脸容量、坏轮廓、取消和过期请求、其他图层隔离。

两张既有人像的正式 PNG 分别改变 **{metrics['changedBrowPixels']} / {smile['changedBrowPixels']}** 个眉部像素，选区外最大差0；眼、唇核心均有非空样本且差0，源 alpha 不变。这里的核心与范围来自模型，不能代替人工标注或复杂人像质量结论。第一张强度归零后与关闭眉色的正式导出逐像素一致。

RGB 精确预览使用 JPEG quality95/subsampling0；正式 PNG 按同一传输编码重编码后，与预览逐像素一致。JPEG 预览不与无损 PNG 的原始像素直接宣称相等；EXACT 指原尺寸计算后缩小。

JAR SHA-256：`{brows['build']['jarSha256']}`。前端证据 `r20-frontend-tests.json/.log`，构建 `r20-build.log`，Worker 历史证据 `worker-suite-r19-final.xml/.log`；主回归与新增专项记录运行输入哈希；全部11套报告按串行执行时间关联，打包与离线核验再次校验。最终一致性报告为 `r20-final-consistency.json`。

## 运行包与历史

{package} 包根 `release-manifest.json` 提供逐文件 SHA-256；`verification/r20-package.json` 记录 ZIP 校验。R19 原153条证据文件保存于 `r19-evidence-before-r20.zip`，固定名称网页报告由本轮回归刷新，历史结果以快照和旧ZIP为准。图文质量与真人截图留在源工程，不随运行包分发；包内仅加入本轮 JSON 指标及契约、交付报告。

## 阶段与复现

M2 高像素、多光照、侧脸/遮挡等真实自然美颜质量仍缺充分评审。M3 F01 实际相机RAW/色彩/批量、F03完整五官身体、F04眼部等妆容和复杂眉形/人像质量、F05复杂与自动多物体/多区域语义选区、F06真正2×模型超分、F07闭眼表情/选片质量仍有缺口。R20只是F04基础眉色增量，不等于M3完成。

完整网页：`npm run verify:r20`；眉色专项：`npm run verify:brow-makeup`；打包：`.venv/Scripts/python.exe scripts/package-release.py --release r20`；离线核验：`.venv/Scripts/python.exe scripts/verify-r20-package.py`。操作与视觉观察见源工程 `studio-app/verification/R20-QUALITY.md`（图文资料不随运行包分发）。
""")
write(app/"verification/R20-QUALITY.md",f"""# R20 自动眉色 · 有限质量与界面观察

日期：2026-11-27（Asia/Shanghai）。使用既有NHQ202009150002人像、astronaut人像及合成无脸图；没有新增独立真人样本，没有人工眉毛或皮肤分割真值。

## 专业模式与可编辑范围

专业侧栏提供自定义眉色、保留明暗和左右眉独立编辑入口。轮廓为每眉10个顶点，可拖顶点和整体移动。选色或改强度退出范围编辑并显示真实结果；普通选区面板的既有行为仍为打开后定位范围，点击「完成范围编辑，查看结果」回到成片。

![专业眉色参数](r20-brow-makeup/professional.png)

![画布左右眉轮廓](r20-brow-makeup/outline.png)

初始轮廓来自关键点，放大可见部分皮肤被包含，不能视为逐根眉毛分割。第一张对照经过专项的轮廓移动操作并使用65%强度，用于验证真实处理和边界，不是默认30%效果的美学质量结论。

![首张人像：原图、眉色、范围](r20-brow-makeup/comparison.png)

正式PNG改变{metrics['changedBrowPixels']}个眉部像素；范围外、模型推导眼睛{metrics['eyesCorePixels']}个核心像素及嘴唇{metrics['lipsCorePixels']}个核心像素零变化。强度归零完全恢复。精确RGB预览经过JPEG95/subsampling0编码，校验与正式导出采用相同编码后的结果一致，不宣称JPEG和PNG未经处理的像素相同。

## 轻松模式与窗口适配

轻松妆发新增「唇色 / 眉色 / 发色」，眉色仅露三色卡、强度和移除，专业轮廓和明暗设置隐藏，手动工具默认折叠。颜色和强度直接改变共享草稿，切换专业后保留40%强度。

![轻松眉色工具](r20-brow-makeup/easy.png)

![1100×800专业模式](r20-brow-makeup/studio-1100.png)

第二张正式导出改变{smile['changedBrowPixels']}个眉部像素，范围外和模型眼/唇核心差0，源alpha不变。小图中变化较细微，现有证据只支持操作与计算边界；高像素、侧脸、遮挡、复杂眉形、不同肤色/光照需更多独立实拍评审。

![第二张人像对照](r20-brow-makeup/smile-comparison.png)

## 失败与阶段边界

![无脸失败提示](r20-brow-makeup/no-face.png)

真实模型在空白图中无脸时明确提示，不创建假眉层。层容量不足、坏轮廓、取消、换图和定位期间草稿变化由状态测试覆盖。{limits} 完整验证见 [交付报告](R20-DELIVERY.md)。图文资料只留在源工程，不随运行包分发。
""")

# Insert a new current entry, retaining every historical release's numbers.
def insert_after_title(relative,content,replacements=()):
 p=project/relative;s=p.read_text(encoding="utf-8")
 assert "R20" not in s.split("\n\n",2)[1],f"R20 already documented: {p}"
 for a,b in replacements:s=s.replace(a,b,1)
 title,rest=s.split("\n",1);write(p,title+"\n\n"+content+"\n"+rest)
intro=f"## 当前增量 R20：自动眉色与可编辑眉部范围（2026-11-27）\n\n{summary}\n\n{validation}\n\n{limits}\n\n{package} "
insert_after_title("studio-app/README.md",intro+links(""),[("## 当前增量 R19","## 历史增量 R19")])
insert_after_title("AI摄影后期桌面软件项目方案.md",intro+links("studio-app/"),[("## R19 当前实现","## R19 历史实现")])
insert_after_title("outputs/project-plan/README.md",intro+links("../../studio-app/"),[("当前增量为 **R19","历史增量为 **R19"),("R19 当前交付","R20 当前交付")])
insert_after_title("studio-app/verification/README.md",f"## 当前 R20：自动眉色（2026-11-27）\n\n{validation}\n\n[交付报告](R20-DELIVERY.md)、[图文观察](R20-QUALITY.md)、[眉色专项](r20-brow-makeup-e2e.json)、[打包记录](r20-package.json)、离线一致性 `r20-final-consistency.json`。{limits}\n\nR19 的153条原始证据保存在 [R19快照](r19-evidence-before-r20.zip)，原ZIP字节未改。以下R19及更早数字按对应快照理解。",[("## 当前 R19","## 历史 R19")])
ui="轻松「妆发 → 眉色」仅显示灰棕、暖棕、柔黑、强度和移除；专业「手动妆发与修补」提供左右眉轮廓、自定义色和明暗保留。画布支持十顶点轮廓调整与整体移动，颜色/强度立即写入草稿并返回结果；两种模式共用图像、参数和历史。已有ALPHA修边、唇色和发色工具保留。"
insert_after_title("outputs/project-plan/06-UI重新设计方案.md",f"R20 当前交互（2026-11-27）：{ui}\n\n{validation} {limits} {links('../../studio-app/')}",[("R19 当前交互","R19 历史交互")])
insert_after_title("outputs/project-plan/07-阶段与交付进度.md",f"**当前增量 R20（自动眉色，2026-11-27）**：{summary} {validation} {limits} {package} {links('../../studio-app/')}",[("**当前增量 R19","**历史增量 R19")])
p=project/"outputs/project-plan/07-阶段与交付进度.md";s=p.read_text(encoding="utf-8")
start=s.index("## 二、距离下一步还有多少")
end=s.index("此前M2剩余",start)
s=s[:start]+f"## 二、距离下一步还有多少\n\n{validation} 本轮增加F04基础自动眉色；{limits}\n\n"+s[end:]
s=s.replace("换色保留笔画 | 眼部、眉部及其他妆容、复杂人像细节质量仍缺。","换色保留笔画；R20自动左右眉可编辑轮廓和即时试色 | 眼部及其他妆容、复杂眉形和人像细节质量仍缺。自动眉色已具基础，轮廓可能包含皮肤，仅两张既有小图验证，不能代表逐根分割。")
s=s.replace("继续完善眼眉等妆容与复杂人像质量（R19 已补齐基础手工修边）","继续完善眼部等妆容与复杂眉形/人像质量（R19 已补齐基础手工修边，R20 已增加自动眉色）")
s=s.replace("现有安装器不含 R15–R19","现有安装器不含 R15–R20")
write(p,s)
p=project/"交付使用说明.md";s=p.read_text(encoding="utf-8");marker=s.index("## 模型蒙版在哪里")
usage=f"""# 数码蛋挞 · 使用说明（本地 Web 交付 R20，2026-11-27）

{summary}

{validation}

{limits}

{package} 包根 `release-manifest.json` 提供逐文件校验，源工程 `verification/r20-package.json` 记录ZIP校验。真人质量截图留在完整源工程。

## 自动眉色怎么用（R20）

1. 轻松模式进入 **妆发 → 眉色**，选灰棕、暖棕或柔黑。首次点击会在本机定位左右眉，显示处理状态；后续换色和拖动强度直接更新草稿与预览，无需应用。
2. 专业模式进入 **手动妆发与修补 → 自动眉部定位与试色**，可自定义颜色和保留明暗。点「编辑人脸1 · 画面左眉/右眉轮廓」，放大后拖顶点或移动整片轮廓；左右按照片画面命名。
3. 轮廓会包含部分眉部皮肤，需检查并手调。专业选区面板打开时会定位范围，点击 **完成范围编辑，查看结果** 回到效果预览；换色、调整强度也会退出范围编辑。
4. **移除自动眉色**、撤销、重做、保存版本和导出沿用同一套流程。强度归零不生效；停用的眉层不会因换色被自动启用。最多8个局部层，每张人脸眉色需2层，容量不足会明确提示。
5. 无脸、侧脸遮挡定位异常或模型不可用时不会生成假眉层。已有眉色仍可继续调色；轻松与专业共享草稿和历史。

"""
write(p,usage+s[marker:])
# Refresh current navigation without changing historical evidence counts.
p=project/"交付使用说明.md";s=p.read_text(encoding="utf-8")
s=s.replace("本轮 R19 网页回归确认", "本轮 R20 网页回归确认")
s=s.replace("眼眉等完整自动妆容定位", "眼部等其他自动妆容与复杂眉形处理")
s=s.replace("不含 R15–R19", "不含 R15–R20")
s=s.replace("R3–R9沿用SQLite版本3", "R3–R20沿用SQLite版本3")
lines=s.splitlines()
for i,line in enumerate(lines):
 if line.startswith("最新验收见 [R19"):
  lines[i]="最新验收见 [R20 交付报告](studio-app/verification/R20-DELIVERY.md)、[眉色记录](studio-app/verification/r20-brow-makeup-e2e.json)，共 **245/245** 项真实网页检查通过。R19 原始证据保存在 `studio-app/verification/r19-evidence-before-r20.zip`。R20 逐文件 SHA-256 清单随包根 `release-manifest.json` 提供。"
write(p,"\n".join(lines))
p=project/"outputs/project-plan/README.md";s=p.read_text(encoding="utf-8").replace("[R19交付报告](../../studio-app/verification/R19-DELIVERY.md)","[R20交付报告](../../studio-app/verification/R20-DELIVERY.md)");write(p,s)
p=project/"outputs/project-plan/07-阶段与交付进度.md";s=p.read_text(encoding="utf-8")
s=s.replace("R19 同一生产构建的完整 Web 回归 162/162", "R20 同一生产构建的完整 Web 回归 162/162")
s=s.replace("- R19：模型选区", "- R20：自动左右眉轮廓、实时试色、专业范围编辑和轻松简洁工具，详见 [R20 记录](../../studio-app/verification/R20-DELIVERY.md)。\n- R19：模型选区")
lines=s.splitlines()
for i,line in enumerate(lines):
 if line.startswith("| M3 专业工作流"):
  lines[i]=line.replace("**部分完成，当前主要开发区间**。","**部分完成，当前主要开发区间**。R20增加自动眉色与左右眉可编辑范围；")
write(p,"\n".join(lines))
print("Updated R20 delivery, quality and seven entry documents from passed evidence.")
