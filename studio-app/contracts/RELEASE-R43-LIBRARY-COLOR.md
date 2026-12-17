# R43：图库整理、迁移与预览一致性契约

日期：2026-11-29。适用于本机网页版本。阶段2–3的增量，阶段4未开始。验收结果以 [R43交付记录](../verification/R43-DELIVERY.md) 和其证据索引为准。

## 图库与双模式

专业工作室的左侧图库提供相册新建、重命名、归档，以及选集中照片的旗标、色标、标签和相册成员整理；顶部筛选与真实缩略图联动。Ctrl多选、Shift连续选择；筛选后保留选集，提交时冻结照片ID和整理版本。轻松创作共享照片与相册筛选，隐藏专业批量整理面板。整理不生成修图历史、不修改原图和配方。

标签与相册成员通过增量添加/移除修改，保留每张照片自身的差异。未选中的旗标/色标保持原值。相册归档必须确认，只移除该相册关系，不删除照片和编辑版本；当前不支持从界面恢复已归档相册。项目相册不等于磁盘文件夹同步，界面明确说明后者未接入。

## 数据库 v4

迁移入口为 `database/migrations/004_library_organization.sql`，由 Java 数据层负责写入。已有 v1→v2→v3→v4 顺序升级，迁移前备份、失败事务回滚；对真实v1结构、错误SQL/外键和迁移中子进程异常退出的验证在隔离数据库进行。没有对用户正式data执行迁移，也不等于物理断电验收。

| 对象 | 内容与约束 |
|---|---|
| photo_organization | 新增 flag：NONE/PICK/REJECT；color_label：NONE/RED/YELLOW/GREEN/BLUE/PURPLE；共用独立整理版本 |
| photo_tag | 每照片最多30个标签，每标签1–40字；去空白并拒绝控制字符；照片与标签联合主键 |
| library_album | 项目内相册、名称1–100字、版本、创建/归档时间；活动相册名使用SQLite NOCASE唯一约束 |
| album_photo | 同项目组合外键；每照片最多50个活动相册 |

数据库版本与配方schemaVersion分别管理；本迁移没有改变渲染配方格式。SQLite NOCASE的名称比较不应承诺完整Unicode大小写折叠。

## 接口

所有写接口沿用本机会话nonce校验；过期版本返回409，不自动重放有冲突的业务操作。

| 方法 | 路径（均以 /api/v1 开头） | 语义 |
|---|---|---|
| GET/POST | /projects/{projectId}/albums | 列出活动相册 / 新建，body为name |
| PATCH | /projects/{projectId}/albums/{albumId} | If-Match相册版本；每次name重命名或archived=true二选一 |
| PATCH | /photos/{photoId}/organization | If-Match照片整理版本；保留收藏/星级，新增旗标/色标/标签/相册 |
| POST | /projects/{projectId}/organization-batches | targets数组，每项photoId和version；patch为增量修改；1–100张，同项目、无重复 |
| GET | /projects/{projectId}/photos | 新增flag、colorLabel、tag、albumId筛选；游标签名绑定所有筛选 |

patch可含favorite、rating、flag、colorLabel、addTags、removeTags、addAlbumIds、removeAlbumIds。同一项不能同时添加和移除。批次先检查全部目标，任意版本冲突或非法成员使整个事务失败；不允许部分保存。前端409后刷新，要求用户重新操作，不覆盖另一窗口的修改。

## 透明裁剪预览

FAST通常先缩小输入再编辑。对于**原图存在透明像素且启用裁剪**的预览，改为保留完整工作分辨率，再缩小成预览，防止整数裁剪造成透明边界偏移。原图全不透明的RGBA以及未裁剪透明图仍可使用快速路径。RAW、超分、进阶调色、图片背景的既有精确路径保留。

内部metrics根据实际执行路径记录requestedPreviewQuality与effectivePreviewQuality。网页质量选择表示用户请求，说明文字明确透明裁剪会保留原尺寸；当前公共Jobs DTO没有透出该effective字段。FAST缓存增加 `sampling=alpha-crop-v2`，防止复用旧结果；EXACT缓存键保持。

冻结的数值规范见 [A16 v2](R43-A16-COLOR-TOLERANCES-v2.json)。v1、失败报告和修正原因均保留，没有放宽数值阈值。参考图由完整PNG导出独立缩小，ICC比较只忽略创建时间。此规范覆盖声明的有限素材，不代表显示器校准、广色域或所有视觉质量通过。

## 筛片与安全

闭眼提示结合左右眼信号，拒绝非有限系数；低信号表述为“未见明显闭眼信号，需看原图”。模型提示不会自动替换人工保留/淘汰，重查不清除人工决定。专业模式保留逐脸/双眼测量，轻松模式只展示通俗提醒。有限开发集仍有漏报，不作为独立准确率结论。

Host、Origin、路径歧义、nonce、worker授权、上传限制继续以真实HTTP和隔离存储边界验证。无需云账号和GPU即可运行本轮已实现的CPU能力；未接入的AI工具仍明确标注。

## 网页构建选择

`releases/current-web-build.json`记录当前JAR的项目内相对路径、SHA-256、数据库版本和构建证据。完整网页启动与运行环境检查读取同一清单，路径越界、哈希变化和版本不一致时拒绝启动。仅后端开发保持使用backend/target；后续完整build成功后更新选择。

R43验证构建放入releases/r43-web，保留R42主构建与冻结R39 ZIP。没有生成新的桌面安装器或R43 ZIP。正式启动按README执行；本轮验收只使用独立.run目录和隐藏服务。
