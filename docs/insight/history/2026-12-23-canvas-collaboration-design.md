# 客户端画布协同接入设计与协议验证

2026-12-23 · 第三阶段 · 迁移架构决策与接入设计。接续[画布能力对照与同步策略](2026-12-23-canvas-sync.md)和[跨版本数据验证](2026-12-23-canvas-compatibility.md)。本阶段只验证协议和设计接入方式，未修改业务代码。

## 结论

**同一账号在同一环境编辑同一张画布时，窗口和宿主 Agent 共用一个常驻画布上下文、一个云端编辑会话和一份已确认快照。** 用户草稿独立保留。宿主按 DSH 对话分配工具调用、确认和任务结果。侧栏关闭后，Agent 仍能读取和提交，重新打开时直接显示同一上下文。登录沿用 Insight Desktop，接入不依赖 CLI，也不引入基线内嵌助手。

**整个画布迁移以基线画布的业务行为为准。** 客户端保留宿主 Agent 能力、旧工具调用方式和旧对话。允许具体交互和执行细节随基线调整。连线改接采用[方案 B](#reconnect)，协同模式允许更换边 ID，并在回执中告知调用方。

**建议先实现双端文本编辑，暂不开放整套协同写入。** 本地后端已验证签票、握手、冲突与回执处理。部署环境只验证到未登录响应，仍需真实桌面登录与双账号联调。

## 目录

- [迁移架构决策与职责划分](#decision)
- [实测证据与限制](#evidence)
- [运行时与连接归属](#runtime)
- [协议选择、权限与切换](#mode)
- [从用户输入到 Agent 提交](#edit)
- [断线、回执与恢复](#recovery)
- [执行、计费与三个必需工具](#execution)
- [旧调用和旧对话](#legacy)
- [上线前验证与回退](#release)

<a id="decision"></a>
## 迁移架构决策与职责划分

这项决策适用于个人画布、协同画布和后续基线同步。窗口和 Agent 共用基线画布的业务实现。DSH 在工具入口转换参数、检查调用权限，在结果返回时关联对话和任务。若基线行为能满足同一操作意图，且不损害旧调用、历史对话、客户端核心能力、数据完整性、权限或计费安全，就直接采用基线行为。早期调查中要求复刻旧行为的建议以本节为准。

| 能力 | 直接复用基线 | 客户端独立保留或适配 |
| --- | --- | --- |
| 读图与刷新 | 完整快照、普通图与虚拟图、模式识别、状态投影和版本追平 | 常驻多画布上下文、无窗口读取、工具摘要和分页、对话读版本归属 |
| 编辑与历史 | 节点与连线操作、批量删除、空组和关联边处理、布局、分组、撤销与重做 | 将新旧调用转成相同操作，校验实际影响范围，阻止 Agent 提交或覆盖用户草稿 |
| 协同 | 成员权限、编辑会话协议、节点租约、实体修订、命令与事件处理 | 桌面认证和网络传输、前后台生命周期、用户与 Agent 本地互斥、接管确认 |
| 故障恢复 | 草稿、待确认命令、原命令查询、快照恢复和生成记录 | 环境与账号隔离、进程重启恢复、工具调用与命令、Job 和结果投递的关联 |
| 生成与工程 | 工作流与专用任务的报价、提交、追踪，以及视频处理、剪辑和导演台的工程与素材规则 | 宿主确认、工具准入、对话附件和工作区访问、Job 归属及媒体结果卡 |
| 工具与对话 | 复用画布操作和结果数据，排除基线内嵌助手 | 13 个工具的注册与旧参数适配、关键回执、历史事件展示和继续对话 |

每次引入客户端专用逻辑时，明确基线缺少的能力、受影响的调用或数据，以及验证差异的用例。旧坐标、提示文案、内部请求顺序和无调用方依赖的返回字段均可随基线调整。

<a id="evidence"></a>
## 实测证据与限制

固定版本为 DSH `d3244583c7`、`insight-base-platform` 的 `5d657882`、`game-ai-editor-center` 的 `a7c9d270e5bf3d1924b849dede157c249c960a45`。后端以下简写的 Java 类位于 `web/src/main/java/com/gdinsight/gameai/collaboration/`，另列路径的类除外。客户端链接均指向 DSH。检出的后端版本不代表网关已部署该版本。

| 证据 | 本次结果 | 能确认的范围 |
| --- | --- | --- |
| 测试网关 `gapi-test.insight-aigc.com` | 对测试画布的状态投影和全量快照各发一次无凭据 GET。两次均为 HTTP 401、`USER_SESSION_EXPIRED`，含 `code/message/traceId/data/error` 和 `error.retryable/details` | 确认未登录时的失败格式。认证可能先于路由发生，不能据此证明 v2 成功路径已部署。已有测试 CLI 授权尝试返回 `AUTH_REQUIRED`，未取得桌面登录态 |
| 后端仓库 13 个定向测试类 | 165 项通过，0 跳过。包含虚拟图与旧增量、媒体、邀请额度、报价、实时帧、投递和 HTTP 参数绑定 | 其中 `CanvasWebSocketOriginTest` 的 6 项使用本机 Tomcat、真实 HTTP 和 WebSocket。登录身份、业务依赖和 Redis 存储由测试提供 |
| 隔离副本中的临时 Spring MockMvc 用例 | 18 项通过，0 跳过。调用真实控制器、异常处理、权限、会话、租约、命令和图修改服务 | 固定数据库行，用替身提供 Mapper、读图数据及通知。可确认参数、返回值和业务分支，无法证明 SQL 事务、跨进程互斥或重启后持久化 |
| [DSH 网关测试](../../../packages/insight/canvas/test/gateway-route.test.mjs) | 11 项通过，0 跳过。测试环境配置下核对登录、转发来源、冲突响应和错误处理 | 上游为测试替身。尚未验证桌面实机的云端 WebSocket 和协同回执解析 |

本机 Docker 服务未运行，未连接共享数据库或使用真实成员身份写图。未运行依赖隔离 MySQL、Redis 的 `CanvasCollaborationSessionIntegrationTest` 和 `CanvasHttpRealtimeIntegrationTest`。没有创建云端编辑会话、接管他人会话、提交生成或扣费。

### 可复核的协议样本

在后端提交的临时副本用 JDK 17、Maven 离线编译并指定 Surefire 3.5.3 和 JUnit Platform。测试类均在 `web/src/test/java/com/gdinsight/gameai/`，除上述握手测试外，包含 `CanvasHttpBindingTest`、`CanvasInvitationQuotaTest`、`CanvasToolRunControllerTest`、`CanvasRealtimeFramesTest`、`CanvasOutboundDeliveryTest`、`CanvasRealtimeDeliveryTest`、`CanvasGraphMutationsMediaSourceTest`、`CanvasVirtualMutationsTest`、`CanvasPeopleTest`、`CanvasRunQuotePreparationTest`、`CanvasExecutionPreparationTest`、`CanvasLegacyGraphAdapterTest`。DSH 用 `DSH_INSIGHT_SERVICE_ENVIRONMENT=test node --import tsx/esm --test packages/insight/canvas/test/gateway-route.test.mjs` 复核。

以下为临时用例的输入与断言，便于后续固化为回归测试。每项独立初始化。使用合成画布 `"9007199254740993"`，个人版本 71，协同版本 `"8"`，文本节点 n 的修订 `"5"`，编辑会话代次 `"2"`，锁代次 `"3"`。图中放入一条从 n 指向虚拟节点的边。所有成功响应均核对业务码 `OK`。

| 操作或条件 | 观察结果 |
| --- | --- |
| 所有者无协作者，活动编辑者从 0 变为 1 | 投影从 `LEGACY` 变为 `COLLAB`。后者仍有 `collaborationActive=false`，无任务时出现 `personalHandoffReady=true` |
| 成员从 `INITIALIZING` 转为 `ACTIVE`，再用无成员资格的第三人读取 | 前者能编辑但不能执行，转为活动后可执行。第三人收到 403 `FORBIDDEN`。快照保留长 ID 字符串、修订和虚拟边 |
| 请求 `minVersion=9`，或同账号另开编辑会话 | 分别返回 409 `VERSION_NOT_READY` 且允许重查，以及 409 `TAKEOVER_REQUIRED` 并给出现有代次 |
| 带正确租约，以 `baseVersion="7"` 修改 n 的标题 | 200 `COMMITTED`，版本 `"9"`、节点修订 `"6"`，未知字段仍在，原租约未释放。改为提交原值时仍成功，版本 `"8"`、操作列表为空 |
| 分别改用超前基线 9、过期修订 4、旧锁代次 2、旧连接，或省略已持有的租约而临时重取 | 依次返回 409 `VERSION_CONFLICT`、`NODE_VERSION_CONFLICT`、`LOCK_EXPIRED`、`SESSION_REPLACED`、`NODE_LOCKED` |
| 已提交命令换连接重放、同 ID 改内容、其他成员查回执 | 同意图返回既有版本且未重新锁图，改内容为 409 `IDEMPOTENCY_CONFLICT`，其他成员为 403 `FORBIDDEN` |
| 查无记录再取消，模拟取消记录后迟到写入，取消已有提交，详情已过期 | 依次得到 `NOT_FOUND`、`CANCELLED`、409 `COMMAND_CANCELLED`、`COMMITTED`、`COMMITTED + RESULT_EXPIRED`。后两者均保留提交版本 |
| 发送 `reconnectEdge`，或带显式空端口对已有删除记录的 ID 发 `createEdge` | 分别返回 400 `INVALID_ARGUMENT`、409 `EDGE_ALREADY_EXISTS`。省略端口字段本身也会被拒绝 |

**修正第二阶段的风险判断。** 后端 `game-ai-service/.../canvas/service/CanvasGraphWriter.java` 的旧整图保存保留省略或为 `null` 的虚拟集合，显式 `[]` 才清空。`web/.../canvas/service/CanvasLegacyGraphAdapter.java` 也会在增量更新时保留省略的虚拟边。删除真实节点会清理关联边。旧增量行为有定向测试，整图逻辑仅核对源码。第二阶段模拟的整图覆盖和悬空边不能当作已发生的线上丢失。客户端漏读、误报完整状态、主动传空和误删扩展字段的风险仍在。

<a id="runtime"></a>
## 运行时与连接归属

沿用[现有画布服务](../../../packages/insight/canvas/README.zh.md#understand-the-implementation)的 Host 与 Client 分工。基线 `src/features/collaboration/` 下的 `model.ts`、`commands.ts`、`nativeGraph.ts` 和 `selection.ts` 共同处理窗口与 Agent 的操作。将 `nativeScope.ts` 的活动实例、`runtime.ts` 的页面生命周期和自动开编辑会话行为改为由每张图的上下文显式控制。

```text
宿主 Agent → Host 工具准入与对话归属 → 已绑定的 Client ─┐
                                                      ├→ CanvasContext → 同一条写入队列
可见窗口 → 选择、输入、草稿、撤销 ──────────────────────┘        │
                        ↑                                      ↓
                已确认图与本地草稿 ← 快照、回执和事件 ← Host 协同传输 ←→ 云端
```

| 持有者 | 独占的状态及职责 |
| --- | --- |
| [Host 桥](../../../packages/insight/canvas/src/host/canvas-bridge.ts) | 绑定已准入 Peer、Client、DSH Session、工具调用及 Job。以环境、当前账号和画布 ID 选定唯一写入上下文。另一个 Client 不得另建可写副本或收到原对话结果 |
| [常驻服务](../../../packages/insight/canvas/canvas-app/src/canvas-service.ts)与 [CanvasContext](../../../packages/insight/canvas/canvas-app/src/canvas-context.ts) | 现有按画布索引的实例增加账号及环境隔离和上下文代次。每图持有模式、编辑身份、节点租约、恢复进度、待确认命令及草稿。切换 DSH 对话只改变调用归属 |
| 协同模型与窗口 | 服务端已提交快照是共同读源。Zustand 只投影视图和本地草稿。窗口管理焦点、选择、输入法与拖拽，不直接调用旧保存或旧撤销。远端事件不经本地保存监听器再次提交 |
| [Agent 适配器](../../../packages/insight/canvas/canvas-app/src/agent-adapter.ts) | 将旧工具意图映射到同一调度器。从已确认图读取，无权读取未提交的用户文本。保留调用来源用于提示、撤销、审计和结果投递 |

云端识别登录用户，提交事件中的 `actorType=USER` 无法区分窗口与 Agent。Host 应用本地调用 ID 和命令 ID 区分二者。`sessionId` 在 DSH 对话与云端编辑协议里含义不同，桥内分字段传递。禁止用对话 ID 作为云端身份，禁止从旧对话恢复登录凭证。

### 为什么由 Host 建立云端连接

[现有网关](../../../packages/insight/canvas/src/host/gateway-route.ts)经 [canvasHttpClient](../../../packages/insight/canvas/src/host/service-environment.ts)主动写入所选环境的 `profile.web` 作为 HTTP Origin。测试值为 `https://dynsight-test.insight-aigc.com`。后端 `CanvasSubscriptionTickets` 只接受合法 HTTP(S) 来源或缺省来源，票据有效期 30 秒且只能兑换一次。回环测试证实签票与握手来源相同才成功，来源不一致返回 403，重复兑换返回 401。桌面页面的 `dsh-app://app` 或本地 iframe 来源不能直接代替签票来源。

**由 Host 同时负责签票与上游 WebSocket。** 凭据来自 `ctx.insightAccount`，两次请求都使用桌面环境固定的来源和网关。使用可显式配置 Origin 的宿主传输。Client 通过已认证的本地桥按上下文收发受限消息，Host 校验 Peer、画布、账号和代次，限制消息大小与积压。票据留在 Host，租约令牌只保存在受信运行时内存。两者都不能进入对话、持久化日志、URL 日志和工具结果。部署网关是否允许升级连接还需实机验证。

Host 向 Client 提供按画布绑定的读图、订阅、租约、命令和回执操作。桥接请求不能指定任意上游地址、账号或来源。给桥增加协同能力协商，旧页面缺少该能力时阻止协同写入并提示重新加载。现有 `canvas_get(summary)` 由 [Host 直接读旧接口](../../../packages/insight/canvas/src/host/canvas-tools.ts)，协同图需从同一已确认快照裁剪摘要。所有旧保存、生成和工程写入入口也要在派发处检查当前协议，避免绕过唯一写队列。

[旧请求解析器](../../../packages/insight/canvas/canvas-app/src/request.ts)识别 `SUCCESS`、200 和 0，可能把协同的 `HTTP 200 + OK` 判作失败。新增协同解析分支，按 HTTP 状态和 `code` 联合校验成功数据，分别保存业务错误、`error.retryable`、`error.details` 和脱敏追踪号。写请求遇到响应损坏或无法解释的成功体时先查原命令。旧个人协议保留原判断。

<a id="mode"></a>
## 协议选择、权限与切换

下表以 `/game-ai-editor-center/api/v2/canvases/{canvasId}` 为根。对应基线 `src/api/canvasCollaboration.ts` 与后端 `CanvasCollaborationController`、`CanvasCollaborationReadService`、`CanvasSessionService`。ID、版本及代次按十进制字符串无损传递，比较使用整数语义。

| 阶段 | 云端操作 | 客户端决策 |
| --- | --- | --- |
| 识别 | 首次直接完整 `GET`，后续按需 `GET ?projection=collaboration` | 沿用基线 `NativeCollaborationCanvas.tsx` 的入口判断。完整快照提供账号、`isOwner`、`permissions`、`writeProtocol`、`collaborationActive` 和图。仅所有者、无协作者且明确 `LEGACY` 时允许个人写入。其余有效协同状态走 `COLLAB`。轻量投影用于后续检查成员及协议变化，不能授权。缺字段或前后矛盾时停止写入并重读 |
| 只读 | `POST /subscriptions`，携 `clientId/requestId` | 读取和打开无需编辑会话。订阅 `/game-ai-editor-center/api/v2/ws/collaboration?ticket=…`，等 `room.ready` 后核对最新版本。用 `GET /presence` 和 `GET /locks` 补在线成员与锁。在线状态不能授权 |
| 首次编辑或执行 | `POST /sessions`，携 `clientId/requestId/clientType` | 沿用基线 `BROWSER`，用户和 Agent 共享返回的 `sessionId/sessionEpoch/connectionId`。替换只读通道时隔离旧事件并重新追平。同账号异端已编辑时，后台返回冲突。只有用户在可见入口确认后，才可用当前 `expectedSessionEpoch` 和 `takeover=true` 接管 |
| 个人转协同 | 成员变化、写协议变化、旧入口拒绝、恢复连接时重查 | 先停收新写，核对已发出的个人请求，保留未提交草稿。切代次、废弃个人读版本、取协同快照。原草稿由用户比较后重新提交。旧部分更新可能按最新图重放，不能假定后端提供严格的全图版本比较 |
| 协同转个人 | `POST /sessions/return-to-personal`，携当前身份、请求号和 `expectedCanvasVersion` | 仅所有者、无协作者、唯一活动编辑者、版本匹配且云端无在途任务。还需本地无草稿和未知写入。`personalHandoffReady` 只供提示。确认 `closed` 并重读到 `LEGACY` 后才启用个人保存。任何失败继续隔离两条写入路径 |

`collaborationMode` 表示存储状态，无法单独选择写协议。协同接口超时、旧客户端不识别该图、开关关闭或网关返回 404 时，均不允许自动尝试个人写入。对于确知遵循个人协议的现有环境，按环境配置保留原路径，不能凭一次失败推断环境能力。

协同模式继续接受 `canvas_get(refresh=true)`。通过基线 `CanvasRecovery.recover()` 重新读取权威快照并核对版本，保留常驻上下文和有效会话。按基线规则核对草稿与撤销记录，不因工具刷新而强制重载窗口、清空历史或提交用户输入。

### 用户与 Agent 的权限

最终允许的动作取当前账号权限、DSH 调用资格、节点约束和工具能力的交集。Host 校验对话与用户确认，Client 在入队、异步等待结束和实际提交前复核状态，后端在执行时重新授权。`CanvasAccessService` 对有效成员的判断采用成员状态。不能凭角色名称推断可写，也不能凭 `canEdit` 推断可执行。

| 动作 | 前置条件和拒绝处理 |
| --- | --- |
| 打开、读取、历史定位 | `canRead`。401 要求恢复桌面登录，403 表示当前身份无权操作。失去读取权时停止订阅、清除可见快照和读版本，不再展示新获取的数据 |
| 编辑、导入、布局、撤销 | `canEdit`、有效编辑身份、当前版本和所需锁。统一检查 `editable/deletable`、运行中节点、分组和连线规则。服务端通用 patch/delete 未提供完整的节点保护 |
| 提交任务 | `canExecute`、可执行模型、有效输入、锁与费用确认。`INITIALIZING` 允许编辑，`ACTIVE` 才能继续执行检查。成员额度和拥有者余额另验 |
| 备份、成员与额度管理 | 备份检查 `canBackup`。成员管理、授权、接管和回切分别按对应接口验证，管理操作保留显式用户入口。现有 Agent 工具不自动获得管理能力 |

撤权、切账号、Peer 被撤销或插件退出时立刻关闭旧写入口，废弃读凭据，阻断迟到响应对新上下文的更新。未确认操作只允许原账号和原调用归属恢复。侧栏关闭仅解绑视图，先接管延迟输入、保存和 Job。无活动消费者、草稿、锁或待确认工作时，释放租约并通过 `POST /sessions/close` 关闭空闲编辑会话。

<a id="edit"></a>
## 从用户输入到 Agent 提交

首版保留[本地编辑保护](../../../packages/insight/canvas/canvas-app/src/agent-edit-guard.ts)的整图互斥，只覆盖预检和短提交。它防止同一登录用户的两个入口互相覆盖。[浏览器所有权锁](../../../packages/insight/canvas/canvas-app/src/canvas-ownership-lock.ts)只协调本机同源文档。云端节点租约处理其他会话的冲突，三者职责不同。

1. 用户选中节点时通过 WebSocket `lock.acquire` 申请租约，按 `lock.renew` 续期，离开时 `lock.release`。选择变化时忽略过期申请的返回并释放多余租约。只读定位不申请锁。草稿记录开始时的修订号，远端覆盖或失锁时保留原文供比较。
2. Agent 调用 `canvas_get(view=nodes/graph)` 取得已确认版本。用户仍在输入、组合输入、拖动、延迟保存或处理冲突时，读只返回已提交数据，写返回 `EDITOR_BUSY`。基线 `persistNativeGraph` 可能调用 `runtime.flush()`，因此 Agent 必须在进入该路径前检查草稿，禁止代替用户提交。用户空闲且仍选中节点时，允许在本地互斥下复用该会话已持有的租约，不改变选中状态。
3. 窗口和 Agent 共用基线 `planNativeGraph` 计算最小变更。保留 `nodes/edges/virtualNodes/virtualEdges` 四组、额外字段和修订表。Agent 先把局部参数合并到已确认数据，只将明确清除的路径放入 `removePaths`。生成时再投影可执行图。按基线规则求出删除级联、空组、布局影响的组员、连线端点及重排输入，逐一检查保护和本地冲突。若调用会额外删除未获授权的内容，提交前停止。
4. 同一张图串行派发窗口和 Agent 的写意图。确认上下文未替换、调用仍归原对话、用户仍空闲且租约未换代。对 `POST /commands` 携带编辑身份、`commandId/baseVersion/operations`、需要的实体修订号和 `lockTokens`。提交前持久化原命令关联，不能先发后记。
5. HTTP 回执和 `canvas.committed` 事件可能任意先到。按画布、版本、命令和事件去重，确保同一变更只应用一次。匹配提交且本地追到至少 `committedVersion` 后返回保存结果。若其间已出现别人的新版本，原回执仍报告本次提交版本，后续写入按下述修订规则判断。无变更回执允许版本不变。

### 工具版本与协同冲突判断

**工具读写归属。** `expectedVersion` 仍为字符串，必须匹配原对话取得的确认版本。Host 为每个 DSH Session 和画布记录最近的可写凭据，绑定账号、环境、Client、上下文代次、写协议和确认版本。仅按原工具定义从可信创建、`nodes/graph` 的 `confirmed` 读取或确定保存结果更新。`summary`、旧消息里的数字、未完成追平的图均无写入资格。分页期间版本变化从第一页重取。切换协议、重建上下文或重启后，即使个人版本与协同版本都为 `"18"`，旧请求也要返回 `VERSION_CONFLICT/read_first`。取得新读凭据不能重新激活旧队列中的写入。

**协同编辑按相关实体判断冲突。** `CanvasCommandService.execute` 拒绝超前的 `baseVersion`。对于较旧的基线，窗口和 Agent 都沿用基线的修订检查。只有能从调用所依据的确认版本取得全部相关 `nodeRevision`、`edgeRevision` 和分组所需的 `expectedNodeRevisions`，且相关输入及成员关系未变时，才允许合并无关的远端更新。不得用提交时的最新修订替换调用方读到的旧修订。

例如 Agent 读到 A 的修订为 3，协作者仅修改了独立节点 B。若仍能核对 A 的原修订，Agent 可继续修改 A。若 A 已变或缺少原修订，返回 `VERSION_CONFLICT/read_first`。首版可只保留最近一次确认读取涉及的修订，证据不足时要求重读，无需保存历代全图或要求后端增加全图等值检查。涉及多个实体且服务端无法保护必要依赖的写操作暂不开放。分页、协议切换和生成报价仍分别执行各自的版本检查。

### 租约的实际范围

- 复用基线 `CanvasRuntime.commit` 收集已持有的租约，短编辑用 `ATOMIC_EPHEMERAL`，已有锁显式附上 `nodeId/token/lockEpoch`，关闭全量 `releaseAfterCommit`。成功后按 `releasedNodeIds` 处理新取得的临时锁和删除节点，保留原有选择锁。Agent 不调用窗口的 `selection.select()`。
- `CanvasCommandService` 对超过 16 个受影响节点的临时模式，在画布事务内检查其余节点没有活租约。普通命令允许 1 至 512 个操作。不能按 16 项拆开原本要求一起成功的操作，超出协议上限在发送前拒绝。
- `CanvasGraphMutations.affectedNodes` 对普通加边、删边和恢复边未自动纳入两端节点。客户端需校验端点、方向、端口、容量和环路，已知他人持锁时阻止影响其输入的操作。查询公开锁后仍有竞争，要求跨端强制保护的连线需后端在同一事务检查。

协同撤销与重做使用 `nativeHistory.ts` 的 `NativeGraphHistory`。只对本地已确认操作按当前修订发逆操作，发生冲突或原删除记录过期时停止。客户端不再用个人模式的整图快照覆盖协同图。

<a id="recovery"></a>
## 断线、回执与恢复

复用基线 `drafts.ts`、`journal.ts`、`commands.ts`、`recovery.ts` 和 `runJournal.ts` 管理草稿、待确认意图、回执、版本追平和生成记录。由画布运行时统一查询和处理原命令，Host 不再独立维护命令状态机。基线日志按用户和画布划分，桌面存储还需隔离环境和账号。

Host 只补足从 DSH Session、根调用、请求 ID 和批内序号到画布、`commandId`、已知任务 ID 与 Job 的关联。发送前必须能持久化原意图和调用关联，任一失败都不派发。基线日志确认后可按原规则清理，Host 的关联需保留到结果已可靠投递。若两者之间发生崩溃，按关联查询原命令或任务。关联记录不复制命令正文、媒体内容、登录凭据或锁令牌。

基线 `storage.ts` 的会话恢复依赖页面重载。桌面按环境、账号和画布保存原 `clientId`、云端 `sessionId/sessionEpoch`、到期提示和本次恢复的 `requestId`。重启先恢复桌面身份，查清原命令或标记待核对，再按需恢复编辑。仅允许仍有权限的原账号比较和恢复草稿。恢复标识不能充当登录或写入凭证。

| 事件 | 恢复动作 |
| --- | --- |
| 断线、休眠、心跳失效 | 暂停新写，保留草稿。读通道重新签票。未过期的编辑会话用原 `clientId`、会话、代次及恢复请求号调用 `POST /sessions/resume`。成功时后端更换连接并释放原锁。丢弃旧连接帧和令牌，追平后按需重新取锁 |
| 会话过期或被替换 | `SESSION_EXPIRED` 时保留待核对操作。有新编辑意图时再尝试不带接管的新会话。`SESSION_REPLACED` 或 `TAKEOVER_REQUIRED` 时在仍有读取权的前提下转为只读，禁止后台自动接管 |
| 发现跳号、未知操作、`RESYNC_REQUIRED` 或 `room.ready/heartbeat.ack` 版本领先 | 以已知最高版本请求 `GET ?minVersion=…`。`VERSION_NOT_READY` 有界退避。禁止用较旧快照覆盖新状态。重建图与修订、权限、锁和成员，逐条核对草稿后才恢复写入 |
| 请求已发，超时、响应损坏或进程重启后结果不明 | 返回 `SUBMISSION_UNKNOWN`，冻结依赖该结果的后续项。原账号按 `GET /commands/{commandId}` 查询。`NOT_FOUND` 仍可能有迟到提交，不能换 ID 重发。相同 ID 改意图会触发 `IDEMPOTENCY_CONFLICT`。仅关闭侧栏时由常驻服务继续跟踪 |
| 原命令 `COMMITTED` | 核对原操作者、目标、版本和结果。详情为 `RESULT_EXPIRED` 时，根据提交版本重读并提示核对，不能伪造旧结果。执行受理后继续跟踪任务 |
| 编辑命令查无记录或用户明确放弃未确认提交 | 对已不在发送中且归属可核实的编辑命令，沿用 `CanvasRuntime.settleIntent` 的处理。查到 `NOT_FOUND` 后用原摘要 `POST /commands/{commandId}/cancel` 核对最终状态。`CANCELLED` 阻止迟到命令，`COMMITTED` 表示已生效。生成任务按各自的确认和取消流程处理，不能由此自动中断已受理任务 |
| 查回执失权或无法取得最终结果 | 保留未知状态并停止自动重试。切换 DSH 对话后，结果仍投递到原 Session 和 Job。不能借新用户身份恢复旧操作 |

<a id="execution"></a>
## 执行、计费与三个必需工具

沿用 [Host 的生成确认与 Job](../../../packages/insight/canvas/src/host/canvas-run-tools.ts)。基线 `src/api/canvasCollaborationRuns.ts`、`canvasCollaborationTools.ts` 与后端 `CanvasRunCoordinator` 提供普通工作流及专用任务的协议。复用基线的报价、提交、原命令查询和任务追踪。Host 将进度和结果投递给原 Job，避免两个入口各提交一次。报价、受理、产出、入库、结算分别报告。协同生成要显示计费主体和成员额度，不能把桌面当前用户的余额当作拥有者可用余额。

1. 读取已确认输入。普通工作流请求 `POST /game-ai-editor-center/api/v2/workflow/invoke?canvasId=…&quote=true`，携 `expectedCanvasVersion/targetNodeIds/executeStrategy`。专用任务走同前缀的 `external-task` 报价。含草稿的预估只供展示。
2. 释放本地互斥后等待原调用方确认。提交前再查版本、目标、输入、权限、代次、锁、价格版本和数量。按确认结果提交 `expectedPricingVersion/maxPoints`、当前会话身份和唯一命令 ID。涨价或输入变化需重新报价与确认。额度不足则停止。
3. 进入云端执行后释放本地短互斥，Job 按真实任务 ID 跟踪。未知受理先查原命令。中断工作流走 `workflow/interrupt`，不能将关闭窗口或取消本地等待解释为云端取消。

| 必需能力 | 接入与验收条件 |
| --- | --- |
| `videoProcessTool` 视频处理 | 保留参数、媒体和输入顺序。按基线能力核实具体任务类型与报价，确认一次只生成一个对应提交。重开后可追踪原任务及结果 |
| `videoEditorTool` 音视频剪辑 | `src/api/editorProject.ts` 的工程读取和保存独立于图命令。保存需绑定画布、节点、工程、媒体、编辑身份和租约。工程已存而图回写失败时分开报告并核对，不能重复导出 |
| `directorDeskTool` 3D 导演台 | 保留 `params.directorProject`，复制后重绑 `document.pippitAssetId`。核对素材登记与 `localExportReceipt`，输出节点、源节点更新和边共同提交。重开核对工程归属及结果 |

三个工具都进入迁移范围。窗口能力与公开 Agent 调用分别验收。既有工具能表达的操作走原入口，新增调用能力经独立协议评审，禁止把未知节点当作普通可执行媒体节点。

<a id="legacy"></a>
## 旧调用和旧对话

保留[当前 13 个工具](../../../packages/insight/canvas/src/shared/canvas-tool-contracts.ts)。兼容检查分别覆盖注册参数、Host 归一化、原调用方读取结果以及旧消息展示。[第二阶段直接调用](2026-12-23-canvas-compatibility.md#legacy)已确认旧节点更新、加边和单目标运行均得到 `INVALID_ARGS`。[核心工具校验](../../../packages/core/tools/src/schema.ts)先于插件执行。只在画布适配器转换旧参数时，原始请求已被拒绝。

画布插件的注册参数同时声明两代字段。共用必填项保持不变，两代互斥字段由 Host 在派发前完整验证。混用 `ops` 和旧 `action`、单数和复数目标并存、缺失必填版本或带无关字段时明确拒绝。新旧输入归一后共用执行器，仅在输出时按调用格式适配必要字段。模型指导推荐当前格式，注册参数变化须更新工具快照，不能放松其他插件的全局校验。

| 工具 | 兼容要求 |
| --- | --- |
| `canvas_create/list/open/get` | 保留创建未知、列表分页、打开、就绪和定位的区别。定位不选中、不取锁。保留摘要、节点和图分页语义，虚拟图不能被静默截断后仍声称完整。`refresh` 使用[协同快照恢复](#mode) |
| `canvas_node_edit` | 旧 `add/update/configure/delete` 分别转新增、编辑、配置、删除。保留 `node`、`nodeId + changes`、`nodeId + configuration` 和多项 `nodeIds`。旧多删将完整集合交给基线批量删除逻辑，按实际影响范围返回结果。协同模式下同一次删除用一条命令，超过上限则在发送前拒绝 |
| `canvas_edges` | 支持旧 `add/delete/reconnect/reorder`。保留多项 `edgeIds`、端口和目标完整输入顺序。空端口显式传 `null`。旧 `action: reconnect` 和现行 `ops` 中的 `op: edit` 都用改接前的 `edgeId` 指定目标，按[同一规则](#reconnect)返回改接结果 |
| `canvas_layout/models/capabilities` | 布局复用基线 `layoutSelectedNodes` 和分组规则，检查并返回实际影响的节点，不保证旧版坐标。模型分页校验 `expectedCatalogVersion`，与画布版本分开。能力查询按当前账号、模式与实际支持范围返回 |
| `canvas_assets/asset_import` | 保留对话素材归属、路径与附件校验。先检查画布权限，再发起外部上传。节点保存、素材登记和上传结果分开返回，未知时先核对 |
| `canvas_run/process` | 旧单个 `nodeId` 映射为单目标运行。按当前模式调用基线执行路径，保留目标、生成数、确认状态、已知任务 ID 和 Job ID，明确区分拒绝、未知、受理及完成 |

### 统一执行结果与旧回执适配

[alpha.13 快照](../../../packages/insight/canvas/test/fixtures/canvas-tool-contracts.alpha13.json)仅覆盖七个工具。另核对独立插件 `desktop-canvas-plugin` 的 `7965b07` 中 `src/host/canvas-tools.ts`、`canvas-graph-tools.ts`、`canvas-app/src/agent-adapter.ts` 和 `agent-edge-policy.ts`，以及 `029c893` 的 `src/host/canvas-run-tools.ts`。历史格式用于识别调用方依赖，不要求逐字段复刻所有版本。

- 保存结果保留可识别的状态、请求标识、画布、确认版本及实际影响的节点和边。旧单次调用从统一结果提取必要的顶层字段。现行 `ops` 沿用[已有批次调度](../../../packages/insight/canvas/src/host/canvas-tools.ts)，先校验整批，再逐项调用同一执行器。失败或未知时保留 `completed` 和 `nextIndex`，不能将部分成功报成全部成功。
- 生成结果保留原调用方追踪任务所需的 `nodeId/taskId/jobId` 等已知字段。未取得的标识不能编造。历史消息按原事件展示，无需用新结果重建旧消息。提示文案、内部执行步骤和无调用方依赖的附加字段可以变化。

<a id="reconnect"></a>
### 协同改接允许更换边 ID（方案 B）

窗口与 Agent 沿用基线 `src/store/flowStore.ts` 的 `reconnect` 规则。个人模式直接更新原边。协同模式按 `src/features/collaboration/nativeGraph.ts` 将带原边修订号的 `deleteEdge` 和带新 ID 的 `createEdge` 放在同一条命令中提交。提交前检查删除权限、端点、端口、锁和输入顺序，按新端点确定虚拟属性。任一操作失败时整条命令回滚，结果未知时查询原命令，不能单独重发删除或创建。

工具说明和 Agent 指导需同步说明 ID 可能变化。改接成功后，在旧版顶层回执或现行批次对应项的 `receipt` 中返回 `previousEdgeId` 和 `edgeId`。例如 `edge-001` 改接为 `edge-002` 后，后续删除、重排或再次改接使用 `edge-002`。同批后续操作若引用旧 ID，可按本批已确认的改接结果更新引用。跨调用不维护永久别名。

旧对话中的调用参数和结果保持原文。继续操作时若只知道旧 ID，先用 `canvas_get(view=graph)` 读取当前图和版本。无法确认目标时停止并提示用户选择，不能凭相似端点猜测或改写历史记录。

### 历史展示与继续对话

- 展示时只用原始事件。按[节点引用解析器](../../../packages/insight/canvas/src/shared/canvas-node-references.ts)恢复 v1 标签，损坏标签保留原文。按 [CanvasResultSource](../../../packages/insight/canvas/src/shared/canvas-result-source.ts) 的 `schemaVersion: 1`、原 Session、根调用、序号和轮次匹配媒体卡。缺失元数据时显示已保存的文本。展示、复制和重放不提交工具、不请求编辑会话、不重新生成。
- 用户点击旧引用才按当前账号和权限定位。节点已删除、失权或模式已切换时保留历史内容并提示。继续写入须从当前上下文读取版本，旧定位结果、历史确认和旧额度不能复用。
- 沿用[会话修复逻辑](../../../packages/core/session/src/repair.ts)区分 `TOOL_NOT_STARTED` 与 `TOOL_OUTCOME_UNKNOWN`。后者按原调用、命令或 Job 查询。旧记录没有足够关联信息时保持未知并提示核对，不补发写入。
- 复用[现有错误类型](../../../packages/insight/canvas/src/shared/canvas-agent-protocol.ts)表达调用方需要采取的动作。锁占用映射 `NODE_BUSY`，修订冲突映射 `VERSION_CONFLICT`，需接管时提示用户决定。权限拒绝要说明受限操作，不能把所有 403 都解释为重新登录。保留程序依赖的错误码及重试指示，无需逐一复刻历史文案。

<a id="release"></a>
## 上线前验证与回退

以下均为待验条件。验收分两部分。相同账号权限、输入和画布模式下，对照基线检查编辑结果与协同状态。对照旧工具和历史样本检查原始调用能否执行、结果能否继续使用，以及历史内容能否安全展示。无需匹配旧版布局坐标、提示文案或内部请求顺序。

首批先打通读取、握手、单文本节点编辑、原命令查询和相关旧调用适配。以可丢弃混合画布、基线账号 A 和已登录桌面账号 B 做实机对照。首次测试不需要付费生成。

| 批次 | 执行步骤 | 通过标准 |
| --- | --- | --- |
| 1. 桌面真实链路 | B 关闭侧栏用 `canvas_get` 读图，记录首次完整快照、后续状态检查、Host 签票来源、握手和心跳。另用 B 在基线持有编辑会话再试 | 直接从完整快照判断模式，无需先请求轻量投影。读取不接管。来源一致，凭据不进入对话。角色、修订与基线一致，后台编辑遇到接管要求时停止 |
| 2. 双端文本与锁 | A 锁住 n，B 的 Agent 尝试修改。A 修改 n、保存并解锁，B 用原修订再试，随后显式重读提交。B 打开侧栏，两端重开 | 持锁时拒绝，目标修订改变时冲突。重读后仅一次有效提交，两端正文、节点修订和图版本一致。个人保存请求数为零，四组图和扩展字段完整 |
| 2. 无关更新与刷新 | B 读取 n 后，A 只修改无关节点。分别在能核对原修订和缺少原修订时让 B 修改 n。另在 B 有未提交草稿时调用 `refresh=true` | 具备完整修订依据时允许提交，保留 A 的修改。缺少依据时要求重读。刷新取得已确认数据，不代存或丢弃草稿，不强制重载窗口或清空撤销记录 |
| 3. 同账号与异常 | B 正在输入时让 Agent 写。再测试用户空闲持锁、两对话并发、丢回执、断网跳号、进程重启、撤权、切账号和同数字版本切换 | 草稿不被改写，已有锁不被抢走。迟到帧不污染新图。原命令最多产生一次效果，结果只投递原对话，未知状态不自动重发 |
| 3. 会话恢复 | 分别在会话到期前后重启，模拟旧连接迟到提交和同账号异端已接管 | 有效会话匹配原客户端后更换连接，旧令牌失效，重取租约后才可写。过期时按需新建会话，被接管时不抢回。原草稿和命令可核对 |
| 3. 回执与任务归属 | 模拟发送后断线、收到回执后投递前崩溃、关闭侧栏后切换对话。分别查到原命令已提交、已取消和暂时查无记录 | 画布运行时核对同一命令。Host 按原关联恢复 Job 和结果投递。暂时查无记录不会触发重新提交，未确认的生成不会重复扣费，结果不串对话 |
| 4. 连线改接 | 用旧 `reconnect` 和现行 `edit` 分别改接，两端重开核对后再按回执重排或删除。覆盖创建失败、丢回执及从旧对话继续操作 | 个人模式保留原 ID。协同模式改接后只有一条符合预期的连线，实际 ID 与回执一致。创建失败时原边仍在，丢回执不重复建边，失效引用不误改其他边 |
| 4. 批量删除、布局和撤销 | 用同一混合图对照基线和 Agent 的多删、空组清理、关联边、分组布局、撤销与重做。覆盖受保护节点、待保存输入和远端并发修改 | 已授权操作的实际影响范围与基线一致，回执列出受影响对象。越权时不提交，Agent 不代存草稿，撤销不覆盖其他成员的新修改 |
| 4. 图数据与三个必需工具 | 对照省略、`null` 和空数组保存，分别验证视频处理、音视频剪辑、3D 导演台的保存、复制、导出和重开。计费场景单独使用已授权测试额度 | 服务端与两端重开结果一致。工程、素材、计费主体、任务及输出可追踪。无掉字段、重复执行或错误扣费 |
| 每批回归 | 对本批涉及的工具直接提交原始新旧 JSON，最终覆盖全部 13 个工具。验证分页、部分成功、拒绝、未知和单目标生成。重放[历史会话](../../../snapshots/web/canvas-history/session.v4.jsonl)，补旧结果及跨模式继续对话样本 | 旧调用无需改参数，关键字段可供后续调用和任务查询。旧消息及结果不改写，展示时云端写入数为零。继续编辑遵循当前权限和版本。不能仅依赖会预先转换输入并解包结果的[测试辅助函数](../../../packages/insight/canvas/test/canvas-graph-tools.test.mjs) |

每次记录脱敏的环境和构建版本、操作来源、前后版本与修订、锁代次、HTTP 状态及业务码、同一命令的提交次数和两端重开差异。不能据本地用例宣称已通过双账号上线验收。

**回退策略。** 读、编辑、执行分别控制开放范围。若出现越权、丢字段、错投、重复任务或无法追平，立即停止相关新写，保留草稿、原命令查询和已受理任务跟踪。已有协同图或旧版不能完整表示的图保持只读。只有完成服务端交接且验证旧客户端可无损保存后才恢复个人写入。
