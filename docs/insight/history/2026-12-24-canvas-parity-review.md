# 画布能力复核与后续同步建议

2026-12-24 · 第十三阶段 · 对照基线画布、DSH 客户端工作区和本地后端源码。本文记录复核时的行为与证据，接续[第一阶段能力清单](2026-12-23-canvas-sync.md)、[第二阶段跨版本验证](2026-12-23-canvas-compatibility.md)和[第三阶段协同设计](2026-12-23-canvas-collaboration-design.md)。

## 结论

**建议先处理可能造成误写、额外上传和工程覆盖的问题，再扩大协同工具的可用范围。** 同一张画布切换写入协议后，真人和宿主 Agent 能做的操作会变化。协同窗口已支持常用图编辑、生成和三个专用编辑器，宿主在协同模式仍主要支持读取、普通文本修改及普通生成。个人画布保留了更多原有工具，但没有接通三个新编辑器，读取虚拟图也不完整。

有三项结论会改变后续安排。

- **先保护现有数据。** 个人画布仍会对受保护节点发出修改或删除请求。旧剪辑工程可能通过格式检查后被还原为空工程。协同素材导入在明确不支持写入的情况下仍可能先上传文件。三条路径均有隔离复现，未据此判断线上已有数据受损。
- **旧调用的格式兼容已有进展。** 第二阶段失败的三种单项调用现在有通过样本，但同一份合法参数发送到协同画布，仍可能在执行时被拒绝。旧对话能显示、能定位、能继续操作和能安全重试需要分别验收。
- **同步范围取决于入口。** 基线注册 25 个节点类型键，客户端注册 23 个，缺少 `card` 和旧名 `readOnlyForm`。两端都有 18 个工具类型键，客户端协同模式只为其中 3 个挂载了专用编辑器。不能用注册数量估算完成度。

## 目录

- [复核范围与判据](#scope)
- [窗口与节点能力](#window)
- [协同、权限与执行](#collaboration)
- [13 个宿主工具与旧对话](#agent)
- [跨版本读写与失败样本](#data)
- [必须保留的客户端差异](#keep)
- [优先级、实施顺序和验收](#plan)
- [验证记录与证据限制](#evidence)

<a id="scope"></a>
## 复核范围与判据

| 对象 | 对照范围 |
| --- | --- |
| 基线 | `insight-base-platform` 的 `brand/2.1.0/merge`，`5d657882`。重点检查 `src/components/canvasFlow/`、`src/features/collaboration/`、`src/api/`。品牌应用只用于分辨内嵌 Agent 的依赖 |
| 客户端 | `deepseek-harness` 的 `feat/canvas-upgrade-part.2`，`d3244583c7` 加前十二阶段未提交的工作区文件。单独检出该提交不能复现本报告。[画布插件](../../../packages/insight/canvas/README.zh.md)包括页面、常驻服务、Host 与会话展示 |
| 后端 | `game-ai-editor-center` 的 `a7c9d270`。源码用于解释写入、排序和锁过期规则。未核验部署版本与环境配置 |
| 历史起点 | [迁入清单](../../../packages/insight/canvas/canvas-app/SOURCE-FILES.sha256)中的 526 个原始 `src` 路径按内容重新比较。189 个均未变、265 个仅基线改动、5 个仅客户端改动、62 个双方改动、5 个客户端原路径已迁走。此统计不含新增目录、改名识别和功能等价判断 |

本文按服务端 `writeProtocol` 区分个人路径 `LEGACY` 和协同路径 `COLLAB`。后端 `CanvasCollaborationReadService` 在拥有者没有协作者且没有活跃编辑会话时返回前者。移除成员后也可能暂时使用后者。客户端由[上下文初始化](../../../packages/insight/canvas/canvas-app/src/canvas-context.ts)选择路径。在线人数、拥有者身份和侧栏开关都不能单独决定写入协议。

“已接入”表示入口能走到相应操作，验收范围见末节。“部分”表示有明确的模式、操作或恢复限制。“缺口”表示找到缺失入口、明确拒绝分支或失败样本。“保留”表示客户端需要独立实现。未运行的场景单列，避免将未验证等同于未实现。

<a id="window"></a>
## 窗口与节点能力

| 能力 | 对照结果 | 客户端剩余工作 |
| --- | --- | --- |
| 文本、图片、视频、音频和分组 | 已接入。个人窗口沿用原生组件。协同窗口支持文本原位编辑和展开、素材选择与替换、参数编辑、节点操作及分组 | 对照工具栏、条件参数、来源顺序、音色和快捷键。协同窗口部分操作使用单独的参数面板，功能可达不代表交互完全一致 |
| 移动、尺寸、复制、删除、连线 | 部分。协同支持单选和多选移动、按类型调尺寸、复制入边和组内节点、新建及删除连线 | [图操作](../../../packages/insight/canvas/canvas-app/src/collaboration/graphActions.ts)拒绝复制图像编辑、视频处理、剪辑、导演台和带 PSD 封面引用的节点。改接、按输入顺序重排没有与宿主个人模式等价的协同操作入口。先保留拒绝，再补独立工程复制和引用重映射 |
| 批量、分组、工作流 | 部分。已有组合、解组、重命名、排列、选区和分组执行、进度与中断控制 | [执行候选](../../../packages/insight/canvas/canvas-app/src/collaboration/generation.ts)按普通可生成节点筛选，不能据此认定工具链可自动执行。基线分组素材打包下载在协同替代栏中缺失 |
| 素材与文本导入 | 部分。窗口已有素材库、上传、替换、媒体拖放与粘贴。协同侧栏仅显示添加节点和工具，[个人窗口的素材历史与模板入口](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/components/leftOperation/SideOperations.tsx)不随之开放。节点上的素材选择器仍能使用 | 基线 `customNode/text/TextDocumentUpload.tsx` 与文档解析链未完整接入。补空白区和文本节点两种投放、取消、失败保留原文、撤销。模板在协同模式下需处理 ID、工程、素材和整批回滚。宿主素材导入另有下文的副作用问题 |
| 卡片和旧表单 | 缺口。基线两种类型复用只读卡片及未知视图回退，客户端未注册 | 先实现通用标题、正文或摘要回退，保留原始字段和虚拟归属。品牌业务组件可留在基线 |
| 顶栏与项目入口 | 部分。个人窗口提供快照分享。协同窗口隐藏这个分享按钮，展示协作入口、在线人数、同步状态和余额 | 分享快照不授予协作权限。成员治理、备份见下节。基线社区发布、共享项目列表和品牌导航需要单独判断是否属于桌面产品范围 |

### 18 种工具节点的实际入口

基线入口见 `src/components/canvasFlow/index.tsx` 和 `customNode/tool/`。客户端先看[注册表](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/index.tsx)，再看[协同节点包装器](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/components/nodeControl/withReadOnlyNodeGuard.tsx)与[替代工具栏](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/CollaborationGraphActions.tsx)。协同包装器会把原工具组件替换成[通用预览](../../../packages/insight/canvas/canvas-app/src/collaboration/AdvancedToolNode.tsx)。账号是否允许创建、节点能否编辑、能否执行还需分别判断。

| 类型 | 个人路径 | 协同路径及待补项 |
| --- | --- | --- |
| 图片高清、视频高清、图像分层、图像编辑（4） | 保留原组件 | 预览和通用操作。优先对照基线 `imageUpscaleRuns.ts`、`SharedImageLayoutTool.tsx`、`editorImageInputs.ts`，补选区、输入校验、PSD 原件与封面、输出回填及失败恢复 |
| 姿势生成、多视角、图片对口型、姿势迁移（4） | 保留原组件 | 缺专用参数、预览交互或独立执行入口。分开验收素材类型、输入数量和输出来源 |
| 扩图、局部重绘、文字重绘、全景（4） | 保留原组件 | 缺原工具专用操作。核对遮罩、坐标、全景换材、报价和结果，不应直接解除协同只读保护 |
| 音频裁切、视频裁切（2） | 保留原组件 | 缺原裁切编辑、产物关联和回填。多轨剪辑不能代替这两个节点 |
| 分镜（1） | 保留原分镜组件 | 当时的通用工具参数面板（第十七阶段已改为[节点内分镜编辑](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/customNode/tool/storyboard/CollaborativeStoryboardTool.tsx)）支持表格编辑，明确限制单元格上传和拖出素材。还需核对脚本、逐行批量生成与原输入关联 |
| `videoProcessTool`（1） | 注册预览，缺专用入口 | [视频处理](../../../packages/insight/canvas/canvas-app/src/collaboration/videoProcessing.ts)已接参数、试算、确认、原任务查询与恢复。真实计费和产物回填待验证 |
| `videoEditorTool`（1） | 注册预览，缺专用入口 | 已接原版剪辑、工程读取与保存、素材和导出回填。旧工程识别、丢锁恢复、真实工程写回待补 |
| `directorDeskTool`（1） | 注册预览，缺专用入口 | 已接原版场景、节点内保存和图片或视频输出。需补长时间编辑、失锁恢复及真实导出验收 |

上表的“保留原组件”只确认原入口和代码仍在。基线各工具的每个模型、账号授权、报价和执行结果尚未逐项比完。三个新工具只在 `collaborativeGraph` 成立时挂载专用按钮；应分别提供个人保存适配和协同命令适配，共用编辑器与字段转换，避免把协同锁参数伪造给个人路径。

<a id="collaboration"></a>
## 协同、权限与执行

| 能力 | 复核结果 | 证据与剩余差异 |
| --- | --- | --- |
| 登录、权限与状态来源 | 已接入，保留桌面适配 | [Host 网关](../../../packages/insight/canvas/src/host/gateway-route.ts)和[连接](../../../packages/insight/canvas/src/host/collaboration-socket.ts)绑定桌面账号与环境。窗口和 Agent 使用同一画布上下文。读取、编辑、执行、备份分权，不能用成员在线代替授权 |
| 顶栏、成员和锁 | 基础交互已接入 | [协同控件](../../../packages/insight/canvas/canvas-app/src/collaboration/NativeCollaborationControls.tsx)显示在线成员、同步状态和节点占用。拥有者可邀请、设邀请额度和备份权限、查看列表。[成员 API](../../../packages/insight/canvas/canvas-app/src/collaboration/members.ts)缺移出成员、主动退出及逐人调额，在线面板也未接退出回调。基线另有 `MembershipActions`、`MembersDialog`、`UsageDialog` |
| 项目和备份 | 缺口 | 读取 `canBackup` 和设置邀请权限不等于可执行备份。基线 `CopyDialog` 能复制到个人空间并查询原备份；客户端未接对应请求、存储占用提示和结果恢复。分享、复制节点和整图备份需要分开授权 |
| 版本、保存与恢复 | 基本已接入 | [模型](../../../packages/insight/canvas/canvas-app/src/collaboration/model.ts)、[命令记录](../../../packages/insight/canvas/canvas-app/src/collaboration/journal.ts)和[恢复逻辑](../../../packages/insight/canvas/canvas-app/src/collaboration/recovery.ts)保留十进制版本、对象修订号、原命令与回执。版本断档需重读。撤销按本窗口已确认操作和当前修订执行，恢复连线顺序存在下节问题 |
| 连接、侧栏和编辑租约 | 基本已接入，专用工具活动有缺口 | 后台心跳由 Host 维持，窗口关闭释放选中锁。心跳存活不保证节点持续有编辑活动。[运行时](../../../packages/insight/canvas/canvas-app/src/collaboration/runtime.ts)打开工具时设置活动标记，[工具租约](../../../packages/insight/canvas/canvas-app/src/collaboration/specialty.ts)没有持续活动回调。基线剪辑和导演台会调用 `recordNodeActivity` |
| 断线草稿 | 部分 | 普通文本已有本地草稿、重连与冲突处理。剪辑器在输入节点移动后仍可保存，但失去原租约会卸载。导演台和视频处理参数也要分别验证未保存内容。不能将文本恢复结论推广到独立工程 |
| 普通生成、工作流 | 已有实现和隔离测试 | [普通生成](../../../packages/insight/canvas/canvas-app/src/collaboration/generation.ts)、[任务记录](../../../packages/insight/canvas/canvas-app/src/collaboration/runs.ts)和[组任务](../../../packages/insight/canvas/canvas-app/src/collaboration/groupRuns.ts)处理报价、确认、版本与锁校验、结果追踪、恢复。基线 `seedanceFormal.ts` 的草稿转正式、专用工具批量执行仍需单列对照 |
| 外部任务与本地导出 | 部分 | [视频处理任务](../../../packages/insight/canvas/canvas-app/src/collaboration/toolRuns.ts)持久化命令并核对原任务。[剪辑及导演台导出](../../../packages/insight/canvas/canvas-app/src/collaboration/localEditors.ts)在同一实例内可复用摘要、上传地址、登记结果及固定 ID。实例关闭或进程退出后，内存记录不能完整恢复上传和登记步骤 |
| 同账号多端冲突 | 保留安全限制 | [会话模块](../../../packages/insight/canvas/canvas-app/src/collaboration/sessions.ts)存在接管协议，未向宿主 Agent 提供主动接管入口。若增加桌面接管，应由真人看见冲突并明确确认，旧窗口的写入继续被拒绝 |

后端 `CanvasLeaseService` 的源码默认空闲上限为 300 秒，续约时只有 `editActivity=true` 才更新最后编辑时间。剪辑工程 PUT 校验节点锁，没有替代活动上报。持续编辑仍可能按空闲处理。这里依据双方源码和后端默认值推断，尚未做超过该阈值的实机计时，也未确认部署侧的覆盖值。

<a id="agent"></a>
## 13 个宿主工具与旧对话

[工具定义](../../../packages/insight/canvas/src/shared/canvas-tool-contracts.ts)和[宿主注册](../../../packages/insight/canvas/src/host/index.ts)仍有 13 个名字。判断能否使用时，先确认工具在 Host、窗口还是常驻服务执行，再检查[协同分派](../../../packages/insight/canvas/canvas-app/src/agent-adapter.ts)。侧栏关闭后仍需有绑定原会话且可用的 Client。下面按工具逐项列出，未做全部参数组合的端到端回放。

| 工具 | 个人路径或宿主职责 | 协同路径及兼容结论 |
| --- | --- | --- |
| `canvas_create` | Host 新建画布 | 保留。新建成功不授予其他账号协作权，后续按返回的目标画布重新读取 |
| `canvas_list` | Host 按账号列出、搜索和分页 | 保留。不能由此推断已覆盖基线「与我共享」的全部入口和筛选 |
| `canvas_open` | 在当前对话右侧打开或定位 | [窗口端点](../../../packages/insight/canvas/src/client/canvas-command-endpoint.ts)单独处理。需要区分窗口已打开、内容已就绪、节点已定位 |
| `canvas_get` | 摘要、节点详情、分页图 | 已接入。摘要不能授权写入。详情或图读取应在同一对话留下确认版本和目标。个人虚拟图漏读会使确认结果不完整 |
| `canvas_node_edit` | 新增、更新、配置、删除，保留单项和批量 | 部分。协同支持普通文本的标题、提示词、正文。新增、删除、媒体配置等不具备同等能力；旧单项更新仍返回原回执 |
| `canvas_edges` | 添加、删除、改接、排序 | 旧顶层 `action` 可解析。实测协同旧式添加在执行分支返回 `UNSUPPORTED_NODE`。窗口能连线不意味着此工具也能连线 |
| `canvas_models` | 模型、参数提示和音色 | 协同模型查询隔离复现被拒，音色走同一前置限制。应优先恢复按账号权限过滤的只读查询 |
| `canvas_capabilities` | 专用处理、参数和排版能力 | 协同查询隔离复现被拒。应能读到真实可用能力及限制，供旧对话决定下一步 |
| `canvas_layout` | 按原生规则横排、竖排或宫格排版 | 协同 Agent 分支未开放，窗口已有排列操作。补齐时要校验被组扩展影响的节点 |
| `canvas_assets` | 枚举当前对话附件、生成素材等可信来源 | 保留宿主查询和会话隔离。成功列出素材不授予目标图导入权限 |
| `canvas_asset_import` | 从对话、附件、画布节点或工作区导入 | 协同 `asset.add` 被拒。附件分支可先完成上传再失败，需在读取文件和上传前检查目标能力，并在回填前重新校验 |
| `canvas_run` | 单节点或多节点预检、确认和 Job | 已接普通节点。保留旧 `nodeId`、原调用去重及结果查询。协同生成需重新核对版本、执行权、付款方和锁，不含专用处理 |
| `canvas_process` | 图片高清、视频高清、图像分层、自动抠图 | 协同专用预检与执行未开放。此工具有独立操作集合，需与三个新编辑器分别验收 |

### 旧格式、历史显示和继续执行

| 核对项 | 已有证据 | 仍需验证 |
| --- | --- | --- |
| 旧格式 | [图工具测试](../../../packages/insight/canvas/test/canvas-graph-tools.test.mjs)覆盖节点、边的顶层 `action` 和单项回执。[生成测试](../../../packages/insight/canvas/test/canvas-run-tools.test.mjs)覆盖单个 `nodeId`。混用单项与批量会拒绝 | 按个人、协同分别跑每个旧动作，比较 `status`、受影响 ID、版本、错误码、部分完成位置和重试语义。不能把单项回执强制改成批量数组 |
| 旧消息和引用 | [引用测试](../../../packages/insight/canvas/test/canvas-reference-message.test.mjs)、[结果历史](../../../packages/insight/canvas/test/canvas-results-client.test.mjs)及 [Web 回放](../../../apps/web/tests/canvas-history.e2e.ts)覆盖旧引用、原生回复、打开画布、保留录制文件及历史读取。损坏或未知引用应保留可读原文 | 补真实脱敏旧会话中的已删节点、失效素材、账号切换、旧结果卡、媒体与文本混合消息。回看历史时上传、生成、计费和写入次数均应为零 |
| 继续对话 | [双端隔离测试](../../../packages/insight/canvas/canvas-app/test/agent-collaboration-loop.test.ts)覆盖关闭侧栏读写、旧格式文本修改、重复请求、另一会话无权沿用读取、真人和 Agent 争用普通生成节点 | 旧对话里保存的版本、权限、锁和报价均不能直接复用。切换协议、重启、账号切换后应重新读取；结果未知时先查询原请求，不能自动重放历史命令 |

<a id="data"></a>
## 跨版本读写与失败样本

下表的“复现”均指本地合成数据。工作流 API、上传、网络、账号和命令服务使用替身。模拟成功说明客户端放行并发送了请求，不能证明部署后端也接受。对有风险的工程没有执行真实保存。

| 编号与场景 | 复核观察 | 判定与处理建议 |
| --- | --- | --- |
| D1 个人图的虚拟卡片与边 | 输入 1 个普通文本、2 个虚拟节点 `card` 和 `readOnlyForm`、2 条虚拟边。窗口 Store 只有 1 个节点、0 条边。Agent 返回 `confirmed` 并把两张卡片列为缺失。模拟保留虚拟集合后重开仍为 1、0 | **漏读已复现。** [个人初始化](../../../packages/insight/canvas/canvas-app/src/canvas-initialization.ts)和 [Store](../../../packages/insight/canvas/canvas-app/legacy/src/store/flowStoreCore.ts)只消费普通集合。复用基线 `utils/virtualGraph.ts`，分开显示、执行和保存的图，记录元素原始归属 |
| D2 个人整图保存及未知字段 | 改标题、撤销、重做，两次[整图保存](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/utils/toolUtil.ts)仅含 `nodes`、`edges`。节点顶层哨兵和 `data.newOpt` 保留，图根 `futureTop` 未送出 | 后端 `CanvasGraphWriter.writeGraph` 对省略或 `null` 的虚拟集合回填旧值，显式空数组表示清空。根元数据按新请求重建，未提交的持久扩展有丢失风险。基线四数组序列化也需单独验证根扩展。勿将所有图根键无条件回传 |
| D3 混合分组与参数冲突 | 合成图中普通子节点的父组仅在虚拟集合，初始化后父子均不可见。另一个节点同时有 `times=2`、`gen_count=5` 和未知选项，读后 `gen_count=2`，未知选项保留 | [过滤与旧参数迁移](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/utils/util.ts)先检查父组存在性并改写旧键。混合分组线上是否合法待核。先完整读图，无法解释的结构阻止整图覆盖；新旧键冲突时记录差异并明确优先级 |
| D4 受保护文本 | 个人图中同一合成节点带 `editable=false`、`deletable=false`。在独立上下文执行 Agent 正文修改、删除，两次各发 1 个更新请求，模拟返回 `saved` | **客户端未拦截已复现。** 协同有[文本保护](../../../packages/insight/canvas/canvas-app/src/collaboration/nativeGraph.ts)、[删除检查](../../../packages/insight/canvas/canvas-app/src/collaboration/graphActions.ts)和[分组限制](../../../packages/insight/canvas/canvas-app/src/collaboration/groupActions.ts)。个人窗口和工具应共用保护检查，覆盖被连带删除的边、子节点和空组 |
| D5 协同的四组数据 | 协同快照与提交事件保留普通、虚拟归属，Store 合并投影。隔离样本中 `canvas_get` 能读出普通和虚拟文本。已有虚拟元素历史测试 | **基础读写已接入。** 虚拟文本能读取不代表卡片能渲染或可编辑。普通生成按真实节点和边选取候选与输入，[视频处理](../../../packages/insight/canvas/canvas-app/src/collaboration/videoProcessing.ts)却从合并集合提取来源。应分别验证虚拟边是否影响输入、报价和结果，防止展示专用数据进入执行请求 |
| D6 撤销恢复输入连线 | 实际协同模型初始输入为 `[a,b]`，删除 a，收到恢复 a 且 `sortOrder=0` 的事件，当前顺序成为 `[b,a]`。后端 `CanvasGraphMutations.restoreEdge` 保留原顺序 | 两端的 `model.ts` 均按新增边追加，[撤销规划](../../../packages/insight/canvas/canvas-app/src/collaboration/nativeHistory.ts)未补此次重排。建议保存服务端排序信息或恢复后重读，再校验多图、首尾帧、分镜的输入顺序 |
| D7 剪辑工程被误认成可写空工程 | 合成 `schemaVersion=1`、非空 `clips`、无两种 `scenes` 的文档。执行[桥接校验](../../../packages/insight/canvas/canvas-app/src/collaboration/videoEditor/bridge.ts)得到接受，执行原包 `documentToProject` 得到 `null` | **还原失败已复现，云端覆盖是条件性风险。** 原包 `src/host/host-project-persist.ts` 会创建空工程，退出或自动保存可能写回。只在明确无工程时新建。已有工程无法还原、未知版本或数据不完整时保留原文档、禁止 PUT，并提供只读或迁移入口 |
| D8 剪辑断线和导出中断 | [剪辑控件](../../../packages/insight/canvas/canvas-app/src/collaboration/videoEditor/VideoEditorControl.tsx)在租约失效时卸载。原包按约 10 秒节流写回，重开时用宿主工程重建本地工程。导出待确认记录主要在编辑器实例中 | 静态风险。输入节点位移误关已修复，丢锁、断网、关闭侧栏和重启仍需测试。按环境、账号、画布、节点和工程版本隔离本地副本，重获锁后对比并让用户决定恢复，禁止直接覆盖远端 |
| D9 宿主先上传再拒绝写入 | 使用已绑定的协同会话、版本 8、模拟附件及真实工具注册和分派。相同调用执行两次，共调用模拟上传 1 次、素材登记 0 次、图提交 0 次。回执相同，含 `asset.status=uploaded` 和 `UNSUPPORTED_NODE` | [导入流程](../../../packages/insight/canvas/src/host/canvas-asset-tools.ts)检查通用编辑资格及版本后才上传，但下游不支持 `asset.add`。通过去重只能避免第二次上传。应先检查具体操作是否支持，未开放时在读取来源、上传和登记前拒绝 |

### 往返验收还要覆盖的字段

- 个人增量、整图历史、[分享](../../../packages/insight/canvas/canvas-app/src/desktop-canvas-header.tsx)、[个人工作流](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/components/personalWorkflow/CreatePersonalWorkflowDialog.tsx)分别捕获请求。校验集合缺省、`null`、空数组、跨集合重复 ID、虚拟端点、删除和重开。普通旧图不要求凭空生成虚拟内容。
- 分开验证保留原节点和创建副本。[复制规划](../../../packages/insight/canvas/canvas-app/src/collaboration/graphActions.ts)按白名单选取字段。检查 `parentId`、`editable`、`deletable`、`data.ungroupable`、`showRunButton`、`interruptible`、分镜表格、`psdCoverAssetRef`、`params.__psd`、`layerOutput`、`imageFileChange`。新副本不能沿用原节点的锁、任务、临时文件或导出登记凭证。
- 在基线写入后用客户端读取、做一次无关修改、保存、重开并回到基线核对，再反向执行。逐项比较 ID、类型、父子关系、端口、入边顺序、持久字段、独立工程和实际生成输入，不能只比较数量。大版本号和修订号保持十进制字符串。

<a id="keep"></a>
## 必须保留的客户端差异

| 保留内容 | 实施约束 |
| --- | --- |
| 宿主 Agent 与桌面会话 | 保留[会话桥](../../../packages/insight/canvas/src/host/canvas-bridge.ts)、[常驻服务](../../../packages/insight/canvas/canvas-app/src/canvas-service.ts)、每画布上下文和按原对话路由的结果。关闭窗口释放视图与锁，已提交任务继续被追踪；新对话不能沿用旧对话的读取资格 |
| 工具参数和回执 | 保留 13 个名字、旧参数、批次顺序、原请求 ID、部分完成及结果未知语义。`changes.text` 写正文，`changes.prompt` 写生成要求。文本结果不强制变成媒体卡片 |
| 桌面资源与账号 | 保留桌面登录、Host 代理、账号与环境隔离、工作区和附件访问、对话素材引用、节点定位及旧消息渲染。复用基线组件时把权限、保存、报价和上传交给现有服务 |
| 基线内嵌助手 | 不迁入 `CanvasReplicaAgent`、品牌聊天流、浮窗和 `personal_canvas_edit` 的直接写入路径。需要复用的行为包括外部更新后刷新、版本冲突提示及输入校验 |
| 构建与部署 | 保留[本地依赖声明](../../../packages/insight/canvas/canvas-app/package.json)中剪辑器 0.2.7 和导演台 0.1.1 的压缩包引用、锁文件完整性及[资源加载适配](../../../packages/insight/canvas/canvas-app/build/canvas-editors.ts)。升级时分别验证旧工程、新工程、WASM、模型资源与离线安装 |

<a id="plan"></a>
## 优先级、实施顺序和验收

以下优先级表示建议实施顺序。P0 在继续扩大写入范围前处理，P1 补齐核心流程，P2 补产品覆盖。建议把下一阶段限制在 P0，先把隔离复现变成可长期运行的回归用例。

| 顺序 | 工作范围 | 通过条件 |
| --- | --- | --- |
| P0.1 阻止错误副作用 | D4、D7、D9。统一窗口与宿主的目标操作预检，区分空工程和不兼容工程 | 受保护节点修改和删除均零请求；不支持导入时零文件读取、零上传、零登记、零提交；不兼容工程打开、关闭、自动保存均零 PUT。正常可编辑样本仍能保存 |
| P0.2 完整读取，限制有损保存 | D1–D3。个人图先保留四组归属和持久元数据。完整迁移前先对无法解释的图限制整图写入 | 同一张图在基线、个人窗口、协同窗口和 Agent 读取时能解释每个 ID。普通改名、撤销、重做、分享和重开后只出现预期差异。不会把未读内容当成删除 |
| P0.3 防止未保存内容丢失 | D8。专用工具上报真实操作活动，丢锁后保留只读副本，重开先比较工程 | 持续编辑跨过服务端空闲阈值仍持锁；真正空闲按期释放；在自动保存前断线、切账号或关侧栏后，旧租约零写入，原账号可恢复，其他账号不可见 |
| P1.1 输入顺序和执行恢复 | D5、D6、D8。修正恢复边的顺序，把未确认导出纳入可恢复记录 | 两端即时状态和重开状态的有序输入相同。分别在上传、登记、图提交后中断并重开，已确认步骤不重做，未知状态只查询原结果 |
| P1.2 恢复宿主工具可用性 | 先开放模型、音色、能力查询，再逐个接节点、连线、排版、素材和专用处理。复用现有命令、权限、租约和费用校验 | 13 个工具按协议、身份、侧栏状态逐项执行旧格式与当前格式。支持项回执兼容，拒绝项零副作用，同一次重试只执行一次。对话历史回看不触发执行 |
| P1.3 补个人编辑器和协作管理 | 为三种专用工具接个人保存路径。补成员退出、移除、个人限额、费用明细和备份 | 个人与协同互转后工程可重开。撤权后旧窗口、旧连接和宿主工具都不能继续写入。备份非授权不可用，结果未知只查原请求 |
| P2 工具和桌面体验 | 先补高清、分层、图像编辑和裁切，再补其他工具、分镜、文档导入、模板、组下载、共享项目入口。社区发布及同账号主动接管单独评估 | 每种工具按创建、连线、编辑、报价或本地处理、结果回填、重开、失败恢复验收；发布或接管需有明确的桌面使用场景和真人确认 |

**下一轮实机建议。** 先用本地替身覆盖旧工程写回、真实文件上传前的拒绝和未知提交恢复。双端 0 赛点复验只做临时节点、长时间编辑、丢锁、重连、拒绝路径和报价取消。测试前重新记录当前图和引用，结束后只清理本轮对象，核对双方版本、原 ID、位置、连线顺序和引用。需要真实工程写入、导出或付费执行时，应另用可清理的隔离工程和明确额度，不在原有画布上试验覆盖。

<a id="evidence"></a>
## 验证记录与证据限制

| 证据范围 | 本轮结果 | 不能据此推断 |
| --- | --- | --- |
| 画布应用 | [隔离测试](../../../packages/insight/canvas/canvas-app/test/) 85 个文件、847 项通过，覆盖普通操作、协同、任务、编辑器和恢复分支 | 所有入口在不同协议均可达，或部署服务接受所有请求 |
| 宿主 | [宿主测试](../../../packages/insight/canvas/test/) 470 项通过，含工具、桥接、身份、结果、套接字与历史引用 | 13 个工具的所有动作均已开放协同执行 |
| 旧会话 | [媒体参数](../../../snapshots/session/canvas-media-schema/session.v4.jsonl)与[文本生成](../../../snapshots/session/canvas-text-run/session.v4.jsonl)两项定向快照通过。Web 历史套件 3 项通过，其中一项直接覆盖画布历史渲染和打开 | 全部历史用户数据、多代会话、跨账号授权和所有旧任务均已回放 |
| 临时隔离复核 | 在[初始化夹具](../../../packages/insight/canvas/canvas-app/test/agent-context-initialization.test.ts)和[双端夹具](../../../packages/insight/canvas/canvas-app/test/agent-collaboration-loop.test.ts)上临时加载 4 组样本，得到 D1–D4、D9 和三项协同工具拒绝结果。另用实际模型及工程转换函数复现 D6、D7 | 这些样本尚未进入仓库测试集，复现缺陷不算功能验收通过。子 Agent 重跑的子集未重复计数 |
| 第十二阶段既有实机记录 | 画布 102395 当轮从版本 240 到 248。视频处理参数、导演台场景保存重开，剪辑器真实读取和界面加载，网页端持锁与清理均有观察。结束时原 12 个节点、7 条连线、位置和「图片1」引用已核对，0 赛点 | 该轮用临时构建阻止剪辑工程写入。未实测真实剪辑 PUT、云端导出及收费任务。上述状态只是当轮清理记录，不是下次恢复依据 |

本轮未操作在线画布，未调用真实上传或生成服务，未更改业务代码和测试夹具。复核结论以本地工作区为准；未确认部署侧工程格式分布、租约配置和所有账号的工具授权。
