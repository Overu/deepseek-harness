# 画布能力对照与同步策略

2026-12-23 · 第一阶段调查记录 · 同步方向为 insight-base-platform → DSH 客户端。本文记录调查时两个仓库的源码版本和测试结果，供产品与工程评审。第二阶段已确认迁移范围，见[跨版本数据验证与协同接入方案](2026-12-23-canvas-compatibility.md)。本次未迁移代码。

## 摘要

**接入基线多人协同是迁移核心目标。** 窗口同时对照基线个人画布和协同画布，保留客户端宿主工具、常驻服务、旧调用和旧对话。用户打开侧栏后应看到 Agent 刚才编辑的同一张图，关闭侧栏后已提交的任务仍有明确归属。每项改进都要回答两个问题：用户在窗口里能做什么，宿主 Agent 能否安全地读取、修改和继续执行。

最先要确认的是数据兼容性。基线把部分卡片和连线另存，客户端目前只从普通节点和连线恢复画布。即使不引入品牌助手，也要验证客户端保存后这些内容是否仍在。第二阶段已用隔离样本核对两端保存请求。真实后端的字段保留策略仍需联调。

## 目录

- [调查范围与共同起点](#scope)
- [两端各自的演进](#evolution)
- [窗口能力与取舍](#ui)
- [宿主工具与基线助手](#agent)
- [同步中最容易破坏的行为](#risks)
- [分批同步与验收](#plan)
- [本次验证与待决策事项](#evidence)

<a id="scope"></a>
## 调查范围与共同起点

本次比较已提交的源码。基线采用本地检出的集成分支，未推定它就是线上版本。文中以 `src/` 开头的基线路径相对基线仓库根目录，客户端链接指向本仓库。源码登记、页面可见、账号可用、后端执行成功是四种不同的证据。

| 对象 | 固定版本 | 调查范围 |
| --- | --- | --- |
| 共同起点 | `28a2df99725b204f8f8d9fc5e240d7d368525d01` | 2026-09-23 的 Web 画布入口及静态依赖，已确认该提交是本次基线的祖先 |
| 基线画布 | `insight-base-platform` · `brand/2.1.0/merge` · `5d657882783eca47b31378eb4feeb117fa267614` | 主站工作流画布、品牌应用复用它的方式及协作分支。独立 Fabric 编辑器只考察接入画布的部分 |
| 独立插件 | `desktop-canvas-plugin` · `0.3.0-alpha.31` · `6a2f8c2fb5ed0a2bb4798ba6c07b48cc88a71e11` | DSH 的插件导入版本。独立阶段依据迁入记录、历史验收和导入时的代码，未逐提交还原独立仓库 |
| 客户端画布 | `deepseek-harness` · `feat/canvas-upgrade-part.2` · `d3244583c73c4b45abaa168eeb12fa44c034f90b` | Insight Desktop 配置下的[画布插件](../../../packages/insight/canvas/README.zh.md)、独立页面、宿主工具、会话和结果 |

[迁入记录](../../../packages/insight/canvas/canvas-app/PORTING-MANIFEST.md)使用当时的仓库名 `insight-web-platform`。在当前基线仓库中读取共同起点的 Git 文件，按[来源清单](../../../packages/insight/canvas/canvas-app/SOURCE-FILES.sha256)逐一计算 SHA-256，536 项全部相符。其中文件路径以 `src/` 开头的有 526 项，对应客户端 `packages/insight/canvas/canvas-app/legacy/src/`。其余 10 项为公共资源及配置。

| 比较范围 | 两端相同 | 仅基线修改 | 仅客户端修改 | 双方修改 | 客户端缺少原路径 | 基线新增 | 客户端新增 | 合计 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 迁入清单中的原始 src 文件 | 189 | 274 | 5 | 53 | 5 | — | — | 526 |
| 三个版本的 components/canvasFlow 路径并集 | 42 | 115 | 0 | 30 | 5 | 58 | 1 | 251 |

两行有重叠，不能相加。第一行以原清单为分母，不计后来新增的文件。第二行包含共同起点存在但未被复制的 5 个路径，如画布 README。按同路径文件内容比较，格式差异也计入，未自动识别重命名。上述数字不覆盖宿主工具、新增页面服务和基线目录外新增依赖。

- 第一行缺少的 5 个旧路径均属上传模块。客户端已将同名的常量、错误、校验策略、类型和 URL 工具放入[共享上传模块](../../../packages/insight/canvas/src/shared/upload/)，[页面上传实现](../../../packages/insight/canvas/canvas-app/legacy/src/services/upload/uploadFile.ts)也引用它们。恢复旧路径可能让页面和宿主各自维护一套规则。
- 53 个双方改动的文件中，30 个在画布组件目录，另外 23 个分布在 API、通用组件、上传、钩子、版本协调、状态和工具函数。优先查 `hooks.ts`、`index.tsx`、`setting.ts`、`toolUtil.ts`、`flowStore.ts` 和 `canvasVersionBarrier.ts` 的调用链。仅基线改动的文件也可能依赖已被客户端替换的模块。

<a id="evolution"></a>
## 两端各自的演进

共同起点已注册四种普通节点、分组及 15 种工具节点。此后，基线扩展了工作流、产品入口和数据格式。客户端把画布变成了宿主在没有可见页面时也能调用的服务。以下提交用于定位代表性变化，同一行不表示两个实现互相等价。

| 时期 | 基线画布 | 客户端画布 |
| --- | --- | --- |
| 迁入至 10 月 | 以 `src/routes/Canvas.tsx` 的依赖为原始比较范围 | [独立插件 alpha.21 记录](shell/discussions/canvas-harness-scheme-b/implementation/2026-10-16-alpha21-batch-integration.md)已描述无窗口批量编辑、原生保存队列、生成任务与回执。DSH 于 `413ce141be` 导入 alpha.31，`ff40a73591` 接入桌面账号和宿主 |
| 11 月 | 数值参数与条件显隐 `73d9d9c4`、剪辑工程保存 `7b67e274`、拖入文档 `c182ad4f`、协作协议 `646ef27d`、3D 导演台 `277e89e6` | 后台会话保留绑定 `621dd85d05`、文本生成 `a8e8894540`、空媒体连线决定模式 `8a2599c0fc`、回复中的画布链接 `fce128d353`、模型参数与打包 `551d8bea41`、积分显示 `65e4ae267f` |
| 12 月至调查日 | 分层和 PSD 资产 `9467bf27`、卡片与编辑保护 `b6ec5254`、视频处理 `8ccb9b85`、提示词刷新与个人画布助手 `7622c829`、`4538c1c0`、后台上传 `fc1aa6cf`、文档导入优化 `88bbe19b` | 旧会话历史与受保护路由适配 `786ae0ad4b`，服务请求归入 Insight HTTP 客户端 `409f06a06c` |

同步时需分别记录 Web 共同起点和插件导入版本。[upstream.json](../../../packages/insight/canvas/upstream.json)与[插件补丁](../../../patches/insight/canvas.patch)描述从独立插件恢复 DSH 源码的过程。以后每批改动要保留这项[重放检查](../../../scripts/verify-insight-source-patch.ts)，另记已吸收的基线提交、功能范围和有意排除项。部分同步后不能把整张画布标记为已经跟到基线最新版本。

<a id="ui"></a>
## 窗口能力与取舍

主站的 `src/routes/Canvas.tsx` 直接进入工作流画布。品牌应用的 `src/form-app/routes/BrandReplicaCanvas.tsx` 在相同画布外组合助手、业务卡片渲染器和生成进度。客户端的[桌面入口](../../../packages/insight/canvas/canvas-app/src/desktop-canvas.tsx)使用独立 iframe，把可见视图绑定到常驻上下文。三者的外层能力需要分开判断。

**同步**表示可优先复用独立的交互改进，**适配**表示要替换产品依赖，**融合**表示两侧有必须同时满足的行为，**保留**表示沿用客户端实现，**排除**表示本次不引入，**必需**表示已确认纳入迁移。所有决定均针对行为，不能据此整文件覆盖。

### 编辑和浏览

| 场景 | 基线画布 | 客户端画布 | 建议与验收重点 |
| --- | --- | --- | --- |
| 打开与定位 | 主站按路由 ID 加载，个人画布有标签页占用检查 | 侧栏打开，支持从回复链接或节点引用定位，服务可先于窗口存在 | 保留。打开同一张图复用状态，定位不引起选中、写入或生成 |
| 平移、缩放与选择 | 框选、多选、拖动对齐、快捷键、小地图、适应视图 | 同源 React Flow 交互，嵌在宿主侧栏中 | 同步。窄窗口、输入框焦点、拖动和快捷键不误触宿主 |
| 复制、分组与布局 | 复制粘贴、分组、组内排版、组运行入口显隐 | 支持分组及布局，宿主也可横排、竖排和宫格排版 | 融合。核对组内成员、位置、父子关系和工具回执的实际影响范围 |
| 撤销与重做 | 个人画布用本地快照，协作画布依据服务端回执生成逆向操作 | 用户操作有本地历史，保存和宿主写入共享队列 | 融合。交替编辑后撤销，核对重开结果、版本和任务产物，明确哪些 Agent 操作进入历史 |
| 节点或画布只读 | 画布只读之外还有节点级 `editable: false`，组可设 `showRunButton: false` | 有画布只读和编辑忙保护，未发现同等的节点级策略 | 融合。分别验证标题、内容、参数、移动、删改和运行，按钮隐藏不能代替权限判断 |
| 头部、分享与账户 | 主站有分享、社区发布和条件式成员管理，独立分享页可复制画布 | [桌面标题栏](../../../packages/insight/canvas/canvas-app/src/desktop-canvas-header.tsx)显示分享、名称和积分，登录由宿主处理 | 保留桌面入口。排除主站登录、会员、社区和品牌会话页面。分享链接和复制失败反馈需实测 |
| 工具入口 | 侧栏按权限过滤，节点快捷操作还取决于素材类型和强制显示配置 | 节点、工具、历史素材、模板四组入口，也受权限约束 | 适配。用不同权限账号分别查可见、禁用和可提交状态。两端入口均未挂载旧引导按钮 |

### 节点、连线和专用工具

对照基线 `src/components/canvasFlow/index.tsx` 和[客户端注册表](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/index.tsx)中的 `CANVAS_NODE_TYPES`，基线注册 25 个类型键，客户端注册 20 个。差集为 2 个卡片键和 3 个工具键。两个卡片键复用同一渲染器。宫格裁切 `gridCrop` 属于菜单动作，工具数量不含它。

| 节点或动作 | 两端共同能力及差异 | 建议与依赖 |
| --- | --- | --- |
| 文本、图片、视频、音频、分组 | 两端均可呈现。普通节点添加菜单有四种类型，分组由画布操作产生 | 融合。保留节点类型名、ID、正文、提示词、连接顺序和组成员 |
| 姿势生成、多视角、图片对口型、姿势迁移、扩图、局部重绘、文字重绘、全景 | 两端均有这 8 种工具的渲染器，参数与模型可用性仍需逐项比对 | 适配。按工具核对输入限制、报价、结果节点、帮助素材和旧参数 |
| 图片高清、视频高清、图像编辑、图像分层 | 两端均有这 4 种工具。基线扩展了分层选区、图层提示、PSD 封面与资产回填 | 融合。区分图片预览、PSD 原文件和真实生成输入，保留客户端专用处理的来源关联与任务回执 |
| 音频裁切、视频裁切、分镜 | 两端均有这 3 种工具。基线扩展分镜拖放和关联交互 | 适配。核对裁切结果、分镜模式允许的输入、来源边及重复拖入 |
| `videoProcessTool` | 基线新增视频编辑和延长，客户端无该类型注册 | 必需。先核对模型、视频输入句柄、估价、任务输出和旧客户端重开 |
| `videoEditorTool` | 基线新增剪辑工程，区别于已有的视频裁切 | 必需。依赖 `@insight/video-editor`、工程读写、媒体访问与导出回填 |
| `directorDeskTool` | 基线新增 3D 导演台，客户端无该类型注册 | 必需。依赖 `@insight/director-desk`、工程保存、预览与导出，单独验证桌面加载和资源释放 |
| `card`、`readOnlyForm` | 基线有通用卡片、摘要回退和品牌专属视图，客户端未注册 | 融合数据兼容，排除品牌视图。无法无损保存时优先提供只读提示 |
| 新建、改接、删除、排序连线 | 两端以节点类型和句柄判断连接。客户端还向 Agent 公开端口和真实边 ID | 融合。检查旧句柄、方向、数量、环路、来源顺序和工具托管的输出边，禁止把新增渲染器自动视为可写节点 |

关键定位包括基线 `src/components/canvasFlow/settings/setting.ts`、`components/leftOperation/ToolList.tsx`、`components/nodeControl/NodeOperation.tsx`（后两者相对于画布目录）、客户端[工具配置](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/settings/toolListConfig.tsx)和[连线规则](../../../packages/insight/canvas/canvas-app/src/agent-edge-policy.ts)。

### 素材与生成

| 场景 | 基线画布 | 客户端画布 | 建议与验收重点 |
| --- | --- | --- | --- |
| 素材与模板 | 资产历史、模板、拖放、预览、来源参数和上传进度 | 同源入口，增加对话素材、工作区文件和节点引用 | 适配。保留来源、账号隔离、名称和缩略图，分别核对保存节点与登记资产的结果 |
| 文档导入 | 空白区投放或文本节点导入，上传后解析为 Markdown | 可写文本正文，未接入同一文档解析链 | 适配。先核对解析服务权限、取消语义、失败后原文本和撤销。文件不能直接当正文写入 |
| 上传与后台回填 | 后台进度、校验、任务与目标节点关联 | 通过宿主获取上传凭据，页面和工具共享上传规则 | 融合。切画布、切账号、删除目标或关闭窗口后，迟到结果不能写到另一张图 |
| 提示词与文本正文 | 提示词编辑器消费外部刷新通知，文本可来自文档 | `changes.prompt` 是生成指令，`changes.text` 写 `data.value`，生成正文通过 Job 输出 | 保留两字段语义。空闲时更新可见值，输入中不覆盖草稿，刷新不重复保存 |
| 模型与参数 | 动态模型、权限、数值、条件显隐、音色及报价 | 页面和工具均有参数规则，图片与视频按当前模型判断可编辑项，音频另有音色和模式校验 | 融合。切模型或格式后重读字段，隐藏字段不阻塞，未知类型保留原值，空媒体连线只能影响模式 |
| 运行与结果 | 单点或组运行、估价、状态、轮询、中断和积分 | 窗口沿用原生工作流，宿主另有预检、批次、Job、结果卡和后台追踪 | 融合。分别核对任务受理、成功、失败、未知和停止跟踪，文本结果不变成媒体卡片 |

<a id="agent"></a>
## 宿主工具与基线助手

品牌应用的 `CanvasReplicaAgent` 负责会话恢复、分屏和浮窗，消费聊天流中的 `personal_canvas_edit` 事件。事件类型见基线 `src/form-app/api/chat.ts`，实际写入见 `src/form-app/components/chat/personalCanvasEdit.ts`。这些产品入口和事件处理建议排除。外部写入后的面板刷新、当前画布校验、连线合法性和任务进度仍是两端共同需要的能力。

客户端由[宿主注册工具](../../../packages/insight/canvas/src/host/index.ts)，通过[会话桥](../../../packages/insight/canvas/src/host/canvas-bridge.ts)找到已绑定的 Client。需要图状态的操作进入[常驻画布服务](../../../packages/insight/canvas/canvas-app/src/canvas-service.ts)和[操作适配器](../../../packages/insight/canvas/canvas-app/src/agent-adapter.ts)。每个画布 ID 对应独立的[上下文](../../../packages/insight/canvas/canvas-app/src/canvas-context.ts)，可见页面通过[状态绑定](../../../packages/insight/canvas/canvas-app/legacy/src/store/flowStore.ts)使用同一份数据。没有打开侧栏时仍可操作图，前提是目标会话有可用的 Client。

### 13 个工具对应哪些行为

迁移必须兼容现有 13 个工具及旧调用方式，并保留旧对话的引用、结果和导航。部分早期单项参数在迁移前已无法直接执行，具体样本与适配要求见[旧调用与历史对话](2026-12-23-canvas-compatibility.md#legacy)。

下表按用户目的对照[宿主工具定义](../../../packages/insight/canvas/src/shared/canvas-tool-contracts.ts)。基线事件一栏仅指个人画布助手的编辑事件。没有相应事件时，基线仍可能有窗口操作或其他业务接口。

| 用户目的 | 基线相关操作 | 客户端工具 | 同步后必须保留 |
| --- | --- | --- | --- |
| 找到、创建、打开画布 | 页面列表、创建与路由 | `canvas_list`、`canvas_create`、`canvas_open` | 查询和创建可不打开窗口。区分已创建但服务未就绪、创建结果未知、已打开、内容就绪和定位结果 |
| 读图和检查输入 | 页面加载、读取 Store | `canvas_get` | 摘要不授予写入版本。节点和图读取只在 `confirmed` 时提供可用版本。图分页固定首屏版本，冲突后重新读取 |
| 创建或改写节点 | `add_empty_draft`、`add_generation_node`、`add_generation_batch`、`update_prompt`、`delete_node` | `canvas_node_edit` | 新增仅限四类普通节点。先校验，逐项保存并传递新版本，失败或未知即停。保留已完成项和停止位置 |
| 组织依赖和布局 | `add_edge`、`delete_edge`、窗口布局 | `canvas_edges`、`canvas_layout` | 使用真实句柄，改接保留边 ID，重排覆盖目标全部入边，布局报告同组受影响成员 |
| 选模型或专用处理 | 窗口模型、音色、权限与任务参数 | `canvas_models`、`canvas_capabilities` | 区分模型默认选项、当前节点可编辑字段和账号可调用的处理能力。查询无写入副作用 |
| 使用对话中的素材 | 生成节点可带上传输入 | `canvas_assets`、`canvas_asset_import` | 查询限定当前会话。导入只接收可信附件、对话产物、授权节点或工作区文件，独立报告入库结果，不自动连线和生成 |
| 提交生成 | `run_generation` 或修改提示词后请求运行 | `canvas_run` | 对依赖就绪的普通节点预检，批次与 Job 关联，容量不足报告暂停位置，保留数量确认和逐节点结果 |
| 处理现有素材 | 窗口专用工具 | `canvas_process` | 仅图片高清、视频高清、图像分层、自动抠图。保留来源与关联结果，通过 Job 查询终态 |

例如，品牌助手一次事件可以包含修改参数并运行的意图。客户端需要先确认修改已保存，再以新版本完成预检和提交。若只保存了一部分，先核对已完成项，不能把整批重发。新增一个可视化节点也不自动扩展 Agent 的新增类型、连线权限或运行权限。

### 客户端独有的会话行为

- 选择节点后可把引用带入对话。[引用消息处理](../../../packages/insight/canvas/src/host/canvas-reference-message.ts)和历史消息显示保留缩略图、预览与导航。已有消息中的未知标签仍需可见，回复里的画布链接应回到当前对话侧栏。
- 切换对话时，原会话的 Agent、待处理消息、画布 Job 或已提交的运行仍有工作，Host 会保留其有效绑定。界面焦点变化不能把原任务交给新会话。关闭视图、释放上下文、撤销连接和退出账号需要分别验证。
- [请求适配器](../../../packages/insight/canvas/canvas-app/src/request.ts)通过同源受保护路由发送业务请求。宿主提供账号凭据，[连接准入](../../../packages/insight/canvas/src/host/browser-auth.ts)、[通信来源与注册校验](../../../packages/insight/canvas/src/host/bridge-route.ts)、[业务路径限制](../../../packages/insight/canvas/src/host/gateway-route.ts)均需保留。避免随组件迁入整站登录、浏览器 Token 存储或任意 URL 转发。

<a id="risks"></a>
## 同步中最容易破坏的行为

以下四项按影响范围排序。每项先确定可观察的结果，再决定复用哪一端的实现。

### 1. 含新字段的画布能否安全往返

基线 `src/components/canvasFlow/utils/virtualGraph.ts` 将 `virtualNodes`、`virtualEdges` 合入显示图，保存时分开，执行和估价只取真实图。品牌页面注入需求卡片视图。客户端 [flowStoreCore.ts](../../../packages/insight/canvas/canvas-app/legacy/src/store/flowStoreCore.ts) 初始化取 `nodes` 和 `edges`，[整图保存](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/utils/toolUtil.ts)也只把这两项序列化进画布数据。撤销和重做会经过整图保存。**客户端存在未携带虚拟图字段的写入路径，后端是否保留原字段尚未验证。**

本次用一份内存样本调用基线的恢复、保存和执行函数。样本含 2 个普通节点、1 张虚拟卡片、1 条普通边和 1 条虚拟边。显示图恢复出 3 个节点、2 条边，重新序列化后与输入一致，执行图只包含普通节点和普通边，重复节点 ID 会被拒绝。另从客户端源码单独提取 `saveCanvas`，用模拟的 `saveFlow` 接收请求。传入普通节点和普通边后，请求的画布数据只有 `nodes` 和 `edges`。实验未经过完整客户端或后端。

建议用隔离副本分别测试增量写入与整图写入。保留原始响应，依次比较客户端加载、用户改名、Agent 修改普通节点、撤销重做和基线重新打开后的节点、边、ID、句柄、保护字段、卡片和资产引用。再检查一次生成请求，确保展示卡片不参与生成或报价。任一写路径无法保证保留时，先限制该类画布写入并明确告知原因，避免在用户原图上试错。

### 2. 提示词刷新和用户草稿如何共存

基线在外部保存后调用 `bumpPromptUiSync`，由 `src/components/canvasFlow/hooks.ts` 的编辑面板消费通知。客户端的[提示词钩子](../../../packages/insight/canvas/canvas-app/legacy/src/components/canvasFlow/hooks.ts)、[编辑保护](../../../packages/insight/canvas/canvas-app/src/agent-edit-guard.ts)和[延迟提交](../../../packages/insight/canvas/canvas-app/src/agent-editor-debounce.ts)已处理空闲同步、编辑中互斥及视图卸载。先验证客户端现有行为，仅补缺失的刷新条件，避免两套通知同时回写。

| 操作顺序 | 应能观察到的结果 |
| --- | --- |
| 用户选中空闲节点，Agent 保存新提示词 | 同一节点展示已保存值，其他节点不变，不触发第二次保存 |
| 用户输入尚未保存，Agent 尝试写入 | 草稿保留，冲突操作有明确的未发送回执。待用户保存后，Agent 重新读取版本 |
| 输入后立即关闭侧栏，再重新打开 | 原编辑器的延迟提交只生效一次，不写入另一张图，新视图读到最终状态 |
| 轮询返回旧状态，随后切换节点 | 旧响应不能覆盖新输入或新选中节点，正文和提示词分别核对 |

### 3. 版本、协作和任务回执如何协调

基线个人画布使用版本屏障和写入队列。协作入口受 `VITE_CANVAS_P0_ENABLED` 与服务端快照共同影响，`src/features/collaboration/NativeCollaborationCanvas.tsx` 决定实际运行模式。协作另有修订号、锁、增量命令、重连与 `nativeHistory.ts` 的逆向操作。客户端的画布所有权、会话绑定和编辑保护解决的是同一客户端的状态归属。同步必须覆盖多人协同。先识别画布的写入协议，再让窗口与宿主 Agent 共享同一协同会话、租约和回执状态。

客户端提交前还会等待现有写入和媒体尺寸保存，核对版本与生成数量。必须区分 `not_sent`、`rejected`、`sent_unknown` 和已受理的 `submitted`。未知结果先查询权威状态，不能自动重提。Job 停止本地跟踪也不能向用户宣称云端已取消。历史结果、下载和积分刷新分别验证，不能用请求成功代替生成完成。

### 4. 界面依赖能否在桌面中工作

基线 `src/components/canvasFlow/utils/importDocument.ts` 调用上传和 `src/api/documentParse.ts`，后者访问 `document-parser-server/api/documents/parse`。客户端现有网关允许的路径前缀不含该服务。若选中文档导入，先确认账号权限和服务端可用性，再设计受限接入，覆盖上传成功但解析失败、取消、目标删除与切换画布。

剪辑和导演台使用的两个独立依赖也未在[客户端页面清单](../../../packages/insight/canvas/canvas-app/package.json)声明。对现有工具，基线部分帮助媒体使用协议相对地址，客户端本地页面需要保留 HTTPS 处理。窗口试迁需同时检查 iframe 的资源访问、焦点、剪贴板和卸载行为。

<a id="plan"></a>
## 分批同步与验收

第二阶段将协同编辑提前到核心读写链路，三个新工具均纳入范围。具体顺序和放行条件见[实施顺序与联调验收](2026-12-23-canvas-compatibility.md#acceptance)。每批都需分别检查窗口操作、关闭侧栏后的工具操作、用户与 Agent 交替操作及切换会话。

### 必须保留的跨场景回归

| 场景 | 可核验结果 | 可复用的测试入口 |
| --- | --- | --- |
| 无窗口读写、打开、关闭、重开 | 同一画布版本连续，关闭视图不丢在途写入，其他画布互不污染 | [运行时](../../../packages/insight/canvas/canvas-app/test/agent-runtime-complete.test.ts)、[常驻服务](../../../packages/insight/canvas/canvas-app/test/agent-service.test.ts) |
| 本地输入与外部更新 | 空闲可同步，草稿受保护，旧编辑器只提交一次 | [提示词](../../../packages/insight/canvas/canvas-app/test/agent-owned-prompt.test.ts)、[原生编辑器](../../../packages/insight/canvas/canvas-app/test/agent-native-editors.test.ts) |
| 版本过期、批量中途失败、回执未知 | 已保存项不丢失，可识别停止位置，过期请求不写入，未知操作不重发 | [保存回执](../../../packages/insight/canvas/canvas-app/test/agent-save-receipt.test.ts)、[图编辑](../../../packages/insight/canvas/test/canvas-graph-tools.test.mjs) |
| 运行中切换会话、断开、停止跟踪 | 任务不串会话，重连后可核对状态，停止本地跟踪不误报云端取消 | [会话绑定](../../../packages/insight/canvas/test/canvas-session-binding.test.mjs)、[后台恢复](../../../packages/insight/canvas/canvas-app/test/agent-background-recovery.test.ts)、[运行工具](../../../packages/insight/canvas/test/canvas-run-tools.test.mjs) |
| 旧对话、节点引用与结果 | 旧引用仍可预览和跳转，文本与媒体分开显示，下载和来源一致 | [节点引用](../../../packages/insight/canvas/test/canvas-node-references.test.mjs)、[历史渲染](../../../packages/insight/canvas/tests/history-references.client.spec.tsx) |
| 权限失效或其他连接访问 | 未获授权的页面、桥和业务请求被拒绝。失效后不继续使用旧账号数据 | [请求准入](../../../packages/insight/canvas/test/webserver-admission.test.mjs)、[网关](../../../packages/insight/canvas/test/gateway-route.test.mjs) |

<a id="evidence"></a>
## 本次验证与待决策事项

本次运行了部分已有测试，未改动测试、业务代码或依赖清单。上表列出可复用的入口，实际运行范围如下。后续同步应以相同测试输入作比较，单独复跑的结果不累加。

| 范围 | 本次结果 | 解释 |
| --- | --- | --- |
| 客户端宿主，Node 测试 | 8 个文件，107 项通过 | 覆盖工具定义、会话绑定、桥、节点引用、管理、图编辑、运行与专用处理 |
| 客户端页面，Vitest | 9 个文件，118 项通过、2 项失败，另报 1 个未处理的 Promise 拒绝 | 范围为常驻服务、提示词、保存回执、后台恢复、连线规则、媒体参数、原生文本、专用处理和运行追踪 |
| 单独复跑保存回执 | 26 项中 24 项通过，复现相同 2 项失败和未处理拒绝 | 两项都在真正调用模拟传输之前停止，目标断言未得到验证 |
| 基线品牌画布，Vitest | `canvasRuntime.test.ts` 的 19 项通过。其余两个文件没有执行测试 | `BrandReplicaCanvas.test.tsx`、`CanvasReplicaAgent.test.tsx` 在加载时无法解析本地依赖 `@insight/director-desk`。这是测试环境限制 |

两项失败涉及传输失败回执和任务受理后解除编辑锁。[测试输入](../../../packages/insight/canvas/canvas-app/test/agent-save-receipt.test.ts)使用文本节点，但批准数量仅含 `images: 0` 和 `videos: 0`。[文本预检](../../../packages/insight/canvas/canvas-app/src/agent-node-policy.ts)计算 `texts: 1`，[数量比较](../../../packages/insight/canvas/src/shared/canvas-generation-counts.ts)把缺失的文本数当作零，最终得到 `COUNT_CHANGED` 和 `not_sent`。建议在后续独立修正测试输入并保留数量不符的拒绝用例，再确认两项原断言。当前证据不足以判定生产传输或解锁逻辑发生故障。

尚未进行真实桌面、浏览器或后端联调。账号权限、云生成、计费、跨版本保存重开、多人协作、媒体处理、剪贴板及全屏都需要实际验证。独立插件历史验收不能替代本次结果。

### 已确认范围与待决策事项

个人画布和协同画布都需要支持。视频处理、音视频剪辑和 3D 导演台是必需能力。每个新增节点是否需要扩展宿主的直接生成接口，仍需按参数、权限、费用与回执单独评估。文档解析服务的接入可独立决定。

[第二阶段验证](2026-12-23-canvas-compatibility.md)记录了跨版本重开、节点保护、协同命令和旧调用的实测结果，以及需要真实后端确认的条件。
