# 画布最终功能缺口与实施建议

2026-12-24 · 第二十阶段 · 基线画布与 DSH 客户端工作区复核。本文接续[能力对照](2026-12-23-canvas-sync.md)、[跨版本验证](2026-12-23-canvas-compatibility.md)、[协同设计](2026-12-23-canvas-collaboration-design.md)和[第十三阶段复核](2026-12-24-canvas-parity-review.md)。

## 结论

**建议下一阶段先保护已有工程和受限参数，同时解决重复导出与任务结果未刷新的问题。** 随后优先恢复宿主 Agent 在协同画布上的工具能力。客户端的核心用法是由宿主 Agent 操作画布。现在用户可以在窗口中完成连线、排版、素材选择和多种工具执行，但 Agent 在同一张协同画布上仍会遇到明确拒绝。

| 使用者关心的问题 | 当前结论 | 下一步 |
| --- | --- | --- |
| 打开画布能否按基线操作 | 四类基础节点已用原生工具栏和提示词面板。协同路径的 18 种工具都有具体操作入口，但部分工具只覆盖基线的一部分 | 补个人画布三个专用编辑器、只读卡片、分镜、视频草稿转正式和协作管理 |
| 关掉侧栏还能否继续旧对话 | 只要原会话仍有可用的桌面 Client，常驻服务可读取、修改普通文本、执行普通生成。13 个工具名保留，多类旧调用在协同分支仍受限 | 先打通查询，再用同一套操作和权限检查逐项开放写入 |
| 断线后数据是否安全 | 图命令、文本、参数和部分工程已有恢复机制。不同工具在上传、登记、收到终态和应用结果之间仍有差异 | 优先处理下表 R1–R6，每个阶段分别注入中断 |
| 能否认定迁移完成 | 已有测试能证明若干关键路径，仍缺真实收费回填、跨端工程写回、完整旧会话继续操作等证据 | 按协议、入口和结果验收，不按文件或组件数量估算完成率 |

## 目录

- [复核基准](#scope)
- [数据与恢复风险](#risk)
- [窗口与工具执行对照](#window)
- [宿主工具与旧对话](#agent)
- [第十三阶段问题回查](#recheck)
- [保留差异与实施顺序](#plan)
- [验证记录与证据限制](#evidence)

<a id="scope"></a>
## 复核基准

基线为 `insight-base-platform` 的 `brand/2.1.0/merge`（`5d657882`），客户端为 `deepseek-harness` 的 `feat/canvas-upgrade-part.2`（`d3244583c7` **加本地未提交文件**）。后端参考 `game-ai-editor-center`（`a7c9d270`）本地源码。分支名和提交用于定位当日对照范围，未核实线上部署版本。下文基线组件名相对 `src/components/canvasFlow/` 或 `src/features/collaboration/`，后端类名相对 `com.gdinsight.gameai`。

[迁入清单](../../../packages/insight/canvas/canvas-app/SOURCE-FILES.sha256)的 526 个原始 `src` 路径中，184 个双方内容未变，224 个仅基线变更，10 个仅客户端变更，103 个双方变更，5 个客户端原路径已迁走。这个对比不计新增实现。实际检查从[节点注册](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/index.tsx)追到[协同分流](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/components/nodeControl/withReadOnlyNodeGuard.tsx)、[工具界面](../../../packages/insight/canvas/canvas-app/src/collaboration/AdvancedToolNode.tsx)、[常驻运行时](../../../packages/insight/canvas/canvas-app/src/collaboration/runtime.ts)与[宿主分派](../../../packages/insight/canvas/canvas-app/src/agent-adapter.ts)。基线 25 个注册键、客户端 23 个，差异为 `card` 和 `readOnlyForm`，两端均含 18 个工具键。

个人与协同按服务端 `writeProtocol` 的 `LEGACY`、`COLLAB` 区分。[上下文](../../../packages/insight/canvas/canvas-app/src/canvas-context.ts)负责切换。拥有者、在线人数和侧栏可见性都不能代替协议判断。以下“复现”指隔离样本中实际观察到的行为，“源码”指读到明确分支，“待验”指尚未观察到的最终效果。P0 建议在扩展写入前处理，P1 影响核心使用，P2 主要影响交互覆盖。优先级为本轮建议。

<a id="risk"></a>
## 数据与恢复风险

| 编号 | 场景与证据 | 影响及修复验收 |
| --- | --- | --- |
| R1 · P0 | **模型参数只读标记未生效。** 基线四类普通节点的 `ModelParamControls` 识别 `data.modelParamsReadOnly`，图像和视频还保护自动切模。客户端[参数规划](../../../packages/insight/canvas/canvas-app/src/collaboration/nativeParameters.ts)只检查整节点等限制。在[换模样本](../../../packages/insight/canvas/canvas-app/test/agent-native-parameters.test.ts)加入该标记，文本、图片、视频、音频四种仍生成切到新模型的补丁 | 已复现至命令规划，未向服务端写入。按字段约束窗口、级联、自动切模与 Agent，允许基线仍可编辑的提示词和正文。验证手动和自动改参均零写入，复制后策略不放宽。后端 `CanvasGraphMutations.isCreationDisplayField` 仅为文本、图片、视频接受该创建字段，音频需另核对 |
| R2 · P0 | **导演台可能覆盖无法解释的动画曲线。** [工程读取](../../../packages/insight/canvas/canvas-app/src/collaboration/localEditors.ts)接受内容结构合法但曲线编码未知的工程。安装包 `@insight/director-desk` 0.1.1 的 `FCurveSet` 对非空 `compact-v2` 样本解析失败，按编辑器异常分支重新序列化为空的 `compact-v1`。另以合成的缺字段保存结果调用[工程规划](../../../packages/insight/canvas/canvas-app/src/collaboration/directorDesk/operations.ts)，`removePaths` 包含原曲线关键帧和未知工程字段 | 两段隔离验证，未验证真实云端覆盖。风险发生在解析失败后继续编辑，再保存标准化后的工程。单纯打开未证实会写。两端复用同包，需共同防护。遇未知编码、坏曲线或不支持的工程版本应保留原件并只读。手动保存、[自动保存](../../../packages/insight/canvas/canvas-app/src/collaboration/directorDesk/DirectorDeskControl.tsx)、退出和导出都要验证零覆盖，另测合法曲线往返 |
| R3 · P1 | **重开再次导出可能重复上传。** [图片编辑、姿势生成、音频裁切](../../../packages/insight/canvas/canvas-app/src/collaboration/localToolExport.ts)首次上传和素材登记成功后模拟图提交失败，同一实例拦截重试。重建会话后手动保存同一文件，三类均观察到上传和登记各 2 次，结果节点 ID 也改变。[剪辑和导演台](../../../packages/insight/canvas/canvas-app/src/collaboration/localEditors.ts)的导出记录同样主要保存在实例内，后两类待分别复现 | 用户再次操作触发，未见自动重放。提取[视频裁切恢复](../../../packages/insight/canvas/canvas-app/src/collaboration/videoClipRecovery.ts)的阶段记录、原输入和稳定 ID。已登记只续交图，结果未知先核对，已存在的匹配结果直接确认。换账号、换图、输入变化和并发恢复均不得串用记录。工程草稿与导出记录分开保存 |
| R4 · P1 | **视频处理终态已到，画布刷新失败后跳过重试。** [视频处理](../../../packages/insight/canvas/canvas-app/src/collaboration/videoProcessing.ts)先由[任务记录](../../../packages/insight/canvas/canvas-app/src/collaboration/toolRuns.ts)保存 `SUCCEEDED`，再重读画布。模拟这次重读失败，随后分别调用会话和服务刷新，累计重读仍为 1 次，余额刷新 0 次 | 结果可能延迟到另一次整图刷新，未证实服务端结果丢失。复用[通用任务恢复](../../../packages/insight/canvas/canvas-app/src/collaboration/toolRecovery.ts)，区分“任务已结束”和“结果已应用”。一个任务失败不阻塞其他任务，重启后能对账，成功和失败终态都不重新提交 |
| R5 · P1 | **旧文字识别结果可能套到新图。** [重绘输入](../../../packages/insight/canvas/canvas-app/src/collaboration/textRedrawInput.ts)在有 `sourceImageUrl` 时拒绝换图，缺该字段时，合成旧记录换图后仍构造出新 URL 与旧替换文字的组合。后端 `CanvasToolRuntimeService` 对新协同识别补来源，`editOcrTexts` 核对原任务 ID，生成策略接收编辑结果 | 复现到入参构造，未提交扣费，不能据此认定线上必接受。保留旧结果可读，输入变更时失效，来源不可核实时引导核对或重新识别。试算前、二次确认前均验证来源；不得在打开旧图时自动识别 |
| R6 · P1 | **图片临时文件混入持久数据。** 个人路径[整图与增量保存](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/utils/toolUtil.ts)传入真实 `File`，两种模拟请求中 `data.tempFile` 均成为 `{}`。[图片节点](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/customNode/image/index.tsx)会以其真值决定是否走临时上传显示分支。基线已有 `imageNodePersistence.stripImageNodeTempFile` | 请求体已复现，线上重开表现待验。只从持久化副本移除临时文件，兼容已存空对象，保留现有 URL 和运行时文件。补上传中撤销、重开、分享、普通和虚拟新增，确保不重复上传 |
| R7 · P1 | **副本只保留部分扩展。** [协同复制](../../../packages/insight/canvas/canvas-app/src/collaboration/graphActions.ts)按字段白名单重建，样本中 `params.futureParam` 和连线 `data` 保留，节点顶层、自定义 `data` 键及连线顶层未知键缺失。后端 `copyFrom` 只从源补部分结果字段。组的 `showRunButton` 有专门处理，`data.ungroupable` 和 `data.interruptible` 不在复制名单 | 对象留在原图与创建副本是两种承诺。区分应继承、重算、禁止携带、未知需阻止的字段。保护标记不得因复制消失，锁、任务和导出凭证不得照抄。独立工程及 PSD 引用在完成重映射前继续拒绝复制 |
| R8 · P1 | **根扩展的反向保存仍有风险。** 个人客户端能保留 `graphMetadata`，基线 `toolUtil.saveCanvas` 只从节点、边构造四组数组。后端 `CanvasGraphWriter.writeGraph` 按请求重建根元数据 | 源码风险，尚未在真实基线整图写回后证明缺失。双向测试持久根字段、无关编辑和撤销，分别覆盖字段缺省、`null` 和显式清空。两端确认持久键及删除语义，避免盲目回传运行时状态 |

<a id="window"></a>
## 窗口与工具执行对照

### 操作入口

| 编号 | 已能完成 | 剩余差异与优先级 |
| --- | --- | --- |
| W1 · 基础节点 | 文本原位与放大编辑、标题样式、四类节点原生 Toolbar 和 Prompt、模型与音色参数、[输入顺序和移除](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/components/promptControl/InputParams.tsx)、媒体候选结果切换、预览、宫格裁切及快捷建点已有入口 | P0 先落实 R1。P1 补基线 `customNode/video/SeedanceFormalAction.tsx` 的 Draft 标识、从所选草稿生成正式视频、报价及旧正式节点续跑，区分 `draft_task_id` 与 `seedanceDraftSource`。P2 对照 `CombinedParamSelection` 的通用数值滑块、条件参数和不同模型的可见性。已有时长滑块 |
| W2 · 图编辑与批量 | 移动、部分类型调尺寸、复制、删除、建线、删线、部分节点的输入排序、组合、解组、排列、撤销、重做及组执行已接入 | P1 完善 R7，核对改接已有连线和多输入重排，避免删后重建丢顺序。P2 补协同组工具栏打包下载。现有[协同选区操作](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/CollaborationGraphActions.tsx)和个人 `GroupToolbar` 的按钮集合不同 |
| W3 · 资产与导入 | 节点内上传、选择已有素材和替换、拖放、粘贴图片和纯文本已接入。宫格会分片上传，再提交节点和连线 | P1 补基线 `TextDocumentUpload` 和空白区文档解析、取消与失败保留原文。协同[侧栏](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/components/leftOperation/SideOperations.tsx)仅保留新增与工具，补素材历史和模板前先处理批量 ID 重映射、来源授权和中断后残留。撤销节点不代表删除已上传文件 |
| W4 · 跨版本卡片 | 个人及协同读图能保留虚拟集合 | P1 补基线 `customNode/card/index.tsx`，让 `card` 与旧名 `readOnlyForm` 共用只读展示。未知视图回退到标题、摘要或原始内容提示，不把未识别类型当作可编辑文本。品牌定制卡片单独决策 |
| W5 · 成员与备份 | 顶栏显示在线成员、同步状态、锁和余额。可邀请、设置邀请额度与备份权限、查看成员列表 | P1 对照 `MembershipActions`、`MembersDialog`、`UsageDialog` 和 `CopyDialog`，补退出、移除、逐人调额、费用明细、备份到个人空间及原请求查询。[成员 API](../../../packages/insight/canvas/canvas-app/src/collaboration/members.ts)中的 `canBackup` 只说明权限。共享项目列表与筛选还需对照 `SharedCanvases` |
| W6 · 窗口与会话 | [桌面顶栏](../../../packages/insight/canvas/canvas-app/src/desktop-canvas-header.tsx)保留桌面账号与协作入口，个人路径可分享快照 | P2 协同窗口隐藏快照分享，未接基线重命名和显式接管。对照 `NativeCollaborationControls`，已有[会话方法](../../../packages/insight/canvas/canvas-app/src/collaboration/sessions.ts)仍需接入视图，明确告知另一端将失去编辑权。分享、协作邀请、备份分别授权 |

### 18 种工具的执行与结果

协同路径分为十种通用远端工具、视频处理、分镜批次和六种本地处理或编辑器。文字识别与人物识别属于前置任务，宫格属于快捷动作，均不另计工具节点。个人路径中，除 E5、E8 的三种专用工具外，另外 15 种保留了原组件入口。以下按实际执行入口归类，入口可达不代表每种模型已获授权或完成真实计费。

| 编号与工具 | 协同执行与结果 | 差异和验收重点 |
| --- | --- | --- |
| E1 · 图片高清、视频高清、多视角、全景 | [通用任务](../../../packages/insight/canvas/canvas-app/src/collaboration/nativeToolRun.ts)确认后创建图片或视频结果与连线。全景按原节点回填 | P2 [全景](../../../packages/insight/canvas/canvas-app/src/collaboration/NativeImageTools.tsx)用静态预览打开全屏，输入排序只读。基线 `panorama/index.tsx` 有节点内全景和视角联动。复用已有 `reorderInputs` 时先核对模型实际允许的输入数 |
| E2 · 图像分层、局部重绘、扩图 | 分层支持区域提示、处理大图及回收服务端的图层和 PSD 信息。局部重绘确认后上传蒙版，扩图提交布局，保留与输入绑定的本地草稿 | [图像执行](../../../packages/insight/canvas/canvas-app/src/collaboration/pictureRun.ts)与[分层入参](../../../packages/insight/canvas/canvas-app/src/collaboration/imageLayerInput.ts)需继续覆盖换图、旧蒙版失效、部分结果、上传中断和 PSD 再打开。真实扣费产物待验 |
| E3 · 文字重绘、数字人对口型、姿势迁移 | OCR 与人物识别更新原节点。重绘生成图片，口型和迁移生成视频。[运动类入参](../../../packages/insight/canvas/canvas-app/src/collaboration/motionInput.ts)核对时长、模型、人物选择及输入。切换多人识别前需清空已有选角 | P1 解决 R5。验证重识别后文字或人物索引不会指向不同结果，校验音频裁切、视频时长和重连后的子节点唯一性 |
| E4 · 分镜 | [共享分镜](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/customNode/tool/storyboard/CollaborativeStoryboardTool.tsx)支持表格、行列、已有引用和勾选行批量生成图片，[批次](../../../packages/insight/canvas/canvas-app/src/collaboration/storyboardRuns.ts)跟踪原任务 | P1 缺基线脚本生成、视频理解、单元格上传与拖出素材，合成宫格和 Excel 导出也未开放。未知单元格字段继续只读。按行检查部分失败、行身份、已有引用和重新报价 |
| E5 · 视频处理 | 协同窗口可改模式、模型、提示词、分辨率和时长，试算后生成相连视频 | P1 个人窗口只有预览。协同[自建参数弹窗](../../../packages/insight/canvas/canvas-app/src/collaboration/videoProcess/VideoProcessEditor.tsx)缺基线 `VideoProcessPromptModel` 的输入展示，应复用原面板并补 R4。现有逻辑可透传已有图像、音频引用，不能据界面缺失推断保存必丢引用 |
| E6 · 姿势生成器、图像编辑器、音频裁切 | 分别支持手动调整关节、编辑图片和裁切音频。本地处理后上传、登记、提交预览与相连结果 | P1 解决 R3。图像编辑器重开从输入开始。共享姿势生成器明确未启用参考图自动识别，基线当前节点是否传入参考图待核，勿与 E3 的姿势迁移混淆 |
| E7 · 视频裁切 | [基线时间轴与本地裁切](../../../packages/insight/canvas/canvas-app/src/collaboration/videoClip.tsx)保存范围，素材确认登记后按原输出 ID 恢复。上传或登记未知时不自动再传 | 待验服务端对视频裁切 `product` 和撤销历史的处理。[客户端逆操作](../../../packages/insight/canvas/canvas-app/src/collaboration/nativeHistory.ts)和后端 `LOCAL_EXPORT_NODES` 未把它与音频裁切归在一起，普通 `value` 补丁仍允许，不能断言提交失败 |
| E8 · 音视频剪辑、3D 导演台 | 协同窗口已接编辑器。剪辑时间线通过独立工程读写并有[本机草稿](../../../packages/insight/canvas/canvas-app/src/collaboration/videoEditor/draft.ts)，导演台将场景存入节点。两者可导出媒体和连线 | 个人窗口两者均只显示预览，与 E5 一起属于 P1 功能缺口。[协同媒体组件](../../../packages/insight/canvas/canvas-app/src/collaboration/NativeMediaTools.tsx)有专用入口，无协同绑定时 `AdvancedToolNode` 走预览。先做 R2、R3，再分别接个人保存接口，禁止伪造协同会话 |

**批量执行范围。** [普通生成](../../../packages/insight/canvas/canvas-app/src/collaboration/generation.ts)与后端 `CanvasExecutionPreparationService` 均按可生成的文本、图片、视频、音频筛选，排除上传和工具结果。组内有高级工具并不保证会自动串行执行。将专用工具编排进工作流需要前后端明确依赖、计费、部分失败和中断语义。当前应显示实际执行、跳过及被阻止的节点。

<a id="agent"></a>
## 宿主工具与旧对话

[工具定义](../../../packages/insight/canvas/src/shared/canvas-tool-contracts.ts)仍有 13 个名字。窗口的 `nodeOperations`、`view.editors` 与[Agent 分派](../../../packages/insight/canvas/canvas-app/src/agent-adapter.ts)是不同入口。按协同目标看，六个工具有整类动作受阻，节点编辑只开放部分更新；Host 自身查询和导航另算。下表记录操作能力，账号授权、版本和素材可访问性仍逐次校验。

| 工具 | 个人路径或原有约定 | 协同画布当前结果 |
| --- | --- | --- |
| `canvas_create` | Host 创建 | 保留，返回目标后重新读取，不授予其他账号编辑权 |
| `canvas_list` | Host 列出、搜索和分页 | 保留，需另核对“与我共享”的范围 |
| `canvas_open` | Client 打开或定位 | 保留。已打开、内容就绪和定位成功分别判断 |
| `canvas_get` | 摘要、节点详情、分页图 | 已接。摘要没有可写版本。原会话在确认的详情或图读取后才能据此写入 |
| `canvas_node_edit` | 顶层 `action` 或批量，新增、更新、配置和删除 | 部分。支持普通文本标题、正文和提示词更新；创建、删除、媒体配置等仍受限 |
| `canvas_edges` | 添加、删除、改接、排序，兼容顶层 `action` | 受阻。旧式添加已复现 `UNSUPPORTED_NODE` |
| `canvas_models` | 模型、参数、音色 | 受阻。图片模型查询已复现拒绝，音色同受前置分支限制 |
| `canvas_capabilities` | 专用处理、参数及布局能力 | 受阻。图片高清能力查询已复现拒绝 |
| `canvas_layout` | 横排、竖排、宫格 | 受阻。窗口已能排列，Agent 尚未转接 |
| `canvas_assets` | Host 枚举原会话可用素材 | 保留。来源可见与目标图可导入需分别判断 |
| `canvas_asset_import` | 对话素材、附件、画布节点或工作区导入 | 受阻。已在读取附件及上传前拒绝，保留此保护至导入命令可用 |
| `canvas_run` | 单 `nodeId` 或多目标预检、确认、执行和结果跟踪 | 普通节点可用。专用处理不在这个入口，旧单项回执不能变成批量数组 |
| `canvas_process` | 图片高清、视频高清、图像分层和自动抠图 | 受阻。原有四类专用处理与新增三个专业编辑器须分别验收 |

**旧调用。** [图工具](../../../packages/insight/canvas/test/canvas-graph-tools.test.mjs)覆盖八种旧动作，[生成工具](../../../packages/insight/canvas/test/canvas-run-tools.test.mjs)覆盖单目标旧回执。[旧定义对照](../../../packages/insight/canvas/test/canvas-tool-contracts.test.mjs)固定了早期 7 个定义，尚无覆盖所有 13 个工具、每种历史参数与两种协议的端到端矩阵。混用单项与批量继续拒绝。保留 `changes.text` 写正文、`changes.prompt` 写生成要求、批次顺序、部分完成位置、错误码和同一请求去重。

**旧消息。** [历史回放](../../../apps/web/tests/canvas-history.e2e.ts)验证引用预览、复制、导航入口、破损标签和录制数据保留，测试替换了画布 iframe。实际定位、已删节点、过期素材、纯文本创建回执、跨账号拒绝和旧结果卡仍需脱敏样本。[创建链接](../../../packages/insight/canvas/src/client/canvas-created-links.ts)要求完整成功回执，缺少附加链接和正文丢失要分别判断。单纯打开历史不应产生写入、上传或扣费。

**继续对话。** [双端隔离](../../../packages/insight/canvas/canvas-app/test/agent-collaboration-loop.test.ts)覆盖侧栏关闭后的旧文本更新、重复请求只提交一次、另一会话不能继承读取和真人争用。[宿主桥](../../../packages/insight/canvas/src/host/canvas-bridge.ts)要求目标会话有唯一可用 Client。退出桌面进程、多个候选 Client、切换账号和关闭侧栏是不同状态。继续操作先重新读取权限、版本和目标，历史报价、租约及确认不能重新授权。结果未知先查原请求，不从历史消息重新执行。

<a id="recheck"></a>
## 第十三阶段问题回查

| 原编号 | 本轮结论 | 证据和余项 |
| --- | --- | --- |
| D1、D2、D3 · 个人图 | 旧失败样本已通过。1 个普通文本、2 个虚拟卡片、2 条虚拟边被完整读取，Agent 确认 3 个节点且没有缺失 ID。改名、撤销、重做后直接以捕获的保存体重开，仍为 3 节点、2 边。根、节点及 `data` 的扩展保留 | [个人图测试](../../../packages/insight/canvas/canvas-app/test/agent-personal-virtual-graph.test.ts)另含重复 ID、无效端点和父组环校验。虚拟父组与普通子节点均可读，`times=2` 与 `gen_count=5` 共存时保留 5。分享和派生工作流需独立定义复制范围。剩余看 W4、R6–R8 |
| D4 · 受保护文本 | 个人图同一节点设 `editable=false`、`deletable=false`，修改和删除分别返回 `READ_ONLY`，两次更新请求数均为 0 | [节点保护](../../../packages/insight/canvas/canvas-app/test/agent-node-protection.test.ts)仍需与模型字段只读、组限制和复制保护分别验收 |
| D5、D6 · 执行图与顺序 | 普通、虚拟数据合并显示，保留归属。[视频处理测试](../../../packages/insight/canvas/canvas-app/test/agent-video-processing-service.test.ts)验证同一端口只取真实视频。[恢复边测试](../../../packages/insight/canvas/canvas-app/test/agent-collaboration-edge-recovery.test.ts)对普通和虚拟边均按服务端快照恢复顺序 | 已覆盖恢复 `b` 后仍为 `[a,b,c]`。需在另一端和重开后核对首尾帧、多图及分镜的实际输入顺序。该结论限客户端路径 |
| D7 · 剪辑工程 | [工程桥](../../../packages/insight/canvas/canvas-app/src/collaboration/videoEditor/bridge.ts)拒绝未知文档版本、超出支持范围的序列化版本、缺有效场景或找不到当前场景的旧工程。明确无工程时才新建 | 原非空 `clips` 但没有场景的输入不再当可写空工程。仍需用真实历史工程验证加载、修改、保存、重开和导出，未知轨道元素不能单靠外层结构判断 |
| D8 · 丢锁、草稿和导出 | 部分解决。[剪辑界面](../../../packages/insight/canvas/canvas-app/src/collaboration/videoEditor/VideoEditorControl.tsx)有活动上报、失锁只读和恢复选择，[草稿测试](../../../packages/insight/canvas/canvas-app/test/agent-video-editor-draft.test.ts)覆盖新旧写入顺序和版本比较 | 未覆盖所有工具跨重启的导出阶段和草稿，见 R2–R4。真实长时间编辑、休眠、关侧栏、撤权后禁止旧租约继续保存仍要组合验证 |
| D9 · 先上传后拒绝 | [宿主导入](../../../packages/insight/canvas/src/host/canvas-asset-tools.ts)已加操作预检。相同旧调用两次均拒绝，回执相同，模拟上传、登记和图提交均为 0 | 双端夹具还断言未读附件。原副作用问题在该路径已解决，导入功能仍未向协同 Agent 开放 |

### 协同异常时的验收条件

- **掉线与占用。** 保留 [Host 心跳](../../../packages/insight/canvas/src/host/collaboration-socket.ts)、[重连恢复](../../../packages/insight/canvas/canvas-app/src/collaboration/recovery.ts)和服务端锁快照。唤醒后先追版本，再按需申请新锁。旧连接的迟到响应不能覆盖新会话。只读、失锁和撤权分别覆盖窗口、Agent、上传完成回调和已打开的编辑器。
- **命令结果未知。** [原命令记录](../../../packages/insight/canvas/canvas-app/src/collaboration/journal.ts)和回执恢复用于确认已提交或排除迟到提交。模拟“发出前断线、已收未回、已完成未应用、客户端重启”四种时刻。各阶段核对请求 ID、写入次数、收费次数、任务 ID、子节点与连线唯一性。清理占位前必须确认未受理且没有其他人修改。
- **草稿与并发。** 文本和参数草稿在原账号、原画布范围内恢复。Agent 只读已确认版本，不覆盖未提交的人工修改。多人改同一输入、断线中变更模型、撤销时他人已修改目标，均应拒绝旧操作并保留可核对内容。本人界面历史与 Agent 命令继续分开，重启后不能依赖内存撤销栈恢复工程。
- **费用与权限。** 读取、编辑、执行、备份分开授权。普通生成、工具和分镜分别核对试算、确认、重报价、额度不足、付款账号变化及并发去重。原任务查询、重连和恢复草稿不能触发第二次扣费。零赛点报价也要保留用户确认。

<a id="plan"></a>
## 保留差异与实施顺序

| 应保留的差异 | 后续迁移约束 |
| --- | --- |
| 宿主 Agent 是对话和工具的所有者 | 保留[常驻服务](../../../packages/insight/canvas/canvas-app/src/canvas-service.ts)、按画布创建的上下文、[旧结果展示](../../../packages/insight/canvas/test/canvas-results-client.test.mjs)和原会话路由。排除基线内嵌助手、品牌聊天浮窗及 `personal_canvas_edit` 直写路径。工具能力不能依赖用户先打开侧栏 |
| 桌面登录与资源访问 | 保留 [Host 网关](../../../packages/insight/canvas/src/host/gateway-route.ts)、账号与环境隔离、会话附件和工作区授权、画布深链与引用。成员邀请不替代桌面登录，窗口关闭不等于常驻服务退出 |
| 编辑、执行与冲突处理 | 直接复用基线组件、输入约束及编辑器。窗口和 Agent 通过同一套版本、权限、锁与费用检查写入。后台不自动接管同账号的其他会话，结果未知不自动重放，未知表格字段与不可复制的工程继续保护 |
| 构建及发布 | 保留[本地编辑器依赖](../../../packages/insight/canvas/canvas-app/package.json)、锁文件和[资源适配](../../../packages/insight/canvas/canvas-app/build/canvas-editors.ts)。剪辑器 0.2.7、导演台 0.1.1 升级时核对历史工程、WASM、模型资源和离线构建。无需把私有仓库凭证放进客户端或 CI |
| 另做产品决策 | 社区发布、品牌导航与专有卡片视图不作为通用画布同步完成条件。自动姿势识别先查基线真实入口。整条高级工具链自动执行需单独确定服务端支持范围 |

### 建议排期

| 顺序 | 实施范围 | 完成判据 |
| --- | --- | --- |
| 1 · 先保护数据 | P0 的 R1、R2。先把本轮样本固化成失败测试，统一模型参数策略，增加工程读取和写回保护。R6 可独立并行 | 不允许的改参、损坏工程自动保存与导出均零写入。可编辑字段、有效曲线和旧工程的正常修改不受损 |
| 2 · 统一恢复 | P1 的 R3–R5、R7、R8。视频裁切和通用任务已有可提取实现。分别验证已登记未提交、终态未应用、来源不明、复制保护和双向整图保存 | 中断重开后只有一个结果，没有重复上传、登记和任务；不确定的步骤有明确核对入口。两端比较字段、归属与有序输入，不能只数节点 |
| 3 · 恢复宿主能力 | P1。只读模型、音色和能力查询可与前两步并行。再接节点、连线、排版，最后接素材和专用处理。将窗口的图操作规划提取给常驻服务，避免模拟点按钮或绕过审批 | 13 个工具逐项覆盖个人与协同、侧栏开关、旧单项和当前批量。原对话重试只执行一次，其他会话不能沿用读取。拒绝路径不读文件、不上传、不扣费 |
| 4 · 补齐主要入口 | P1 的 E5、E8 个人路径和 E4、W1、W3–W5。三种专用工具共享编辑界面，按协议提供保存实现。成员撤权和备份与工具迁移可分开交付 | 同一工程在个人与协同切换后可重开。分镜和视频草稿能按原输入生成，模板或文档导入失败保持原图，撤权后旧入口停止写入 |
| 5 · 收尾与发布验证 | P2 的全景、组下载、细分参数、分享和同账号显式接管。补齐真实环境验证 | 使用可清理的独立工程核对权限、失败恢复和导出。真实扣费、持久工程覆盖及云端文件写入另行授权。保留原对话与跨版本样本作为回归集 |

<a id="evidence"></a>
## 验证记录与证据限制

| 本轮验证 | 观察结果 | 证据边界 |
| --- | --- | --- |
| [画布应用隔离测试](../../../packages/insight/canvas/canvas-app/test/) | 126 个文件、1,101 项通过 | 覆盖原生交互、锁、任务、恢复和工程分支。子 Agent 重跑的子集未重复计数 |
| [宿主测试](../../../packages/insight/canvas/test/) | 476 项通过 | 包含注册、桥接、保活、回执、素材和结果路由。未连接用户的生产服务 |
| [媒体参数](../../../snapshots/session/canvas-media-schema/session.v4.jsonl)、[文本生成](../../../snapshots/session/canvas-text-run/session.v4.jsonl)与 Web 历史套件 | 2 项定向快照、3 项 Web 用例通过 | 覆盖录制样本与历史交互，不能替代对脱敏真实旧会话和各历史版本的回放 |
| 临时隔离样本 | 基于 9 个现有测试文件在内存中加载 16 项定向样本，观察 R1–R7、D1–D4、D9 和三种协同工具拒绝。导演台曲线另用安装包转换函数核对 | 使用合成图、模拟服务和本机文件对象。部分样本专门观察异常行为，未写入仓库测试集。R2 的编辑器转换与补丁规划分开验证 |
| 第十九阶段已有实机证据 | 当轮画布 102395 最后观察到版本 353，17 个节点、9 条连线，两端同步。识别报价后取消，余额未变，口型提示词重开可读。另用隔离无声视频得到 3 秒裁切结果 | 历史观察只对应当轮。不能据此推断实际生成回填、云端上传和工程写入均通过，也不能拿该状态恢复未来的画布 |

本轮未打开或修改在线画布、未上传素材、未触发真实生成，未改业务代码或仓库测试。下一次跨端验证需重新记录当时的图和会话引用，保留协作者新增内容，只清理该次创建的对象。
