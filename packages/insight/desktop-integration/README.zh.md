---
description: "供私有桌面发行版维护者使用的 Insight Desktop 认证、账号隔离 DSH Home 选择、安全 Main-to-Host 凭据、工作区品牌与退出生命周期。"
kind: "package-bundle"
---

# @insight-ai/desktop-integration

[English](README.md) | 中文

## 概述

Insight Desktop 使用此私有 bundle 提供产品品牌、Host 启动前认证、逐账号 DSH Home、仅 Host 可用的凭据服务、托管模型网关、已登录账号设置和已签名更新策略。Insight profile 在启动和 profile 升级时加入本 bundle，并在插件恢复时保留。官方 Desktop profile 不包含本包。Insight 应用负责此私有 bundle 的版本和初始激活。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [业务服务](#business-services)
  - [升级 DSH 内核时的模型权限检查](#model-permission-checks-for-dsh-upgrades)
- [桌面更新](#desktop-updates)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 产品自有激活

Insight 应用在认证选出安全 Home 后，将 `@insight-ai/desktop-integration` 加入账号 profile。Profile 准备会给已有账号 profile 补上缺失声明，插件恢复则在禁用其他第三方 bundle 时保留本 bundle。本包为私有包，没有独立安装路径；官方 Desktop 组合保持不变。

当 Desktop profile 选择或依赖旧版自动电脑操作组合包时，Insight 会在初始化前将原始 `package.json` 和 `cordis.patch.yml` 保存到该账号 Desktop profile 的私有文件 `.insight-cua-profile-backup.json`。只有原先选中的组合包才会迁移启用状态。迁移会隔离共享的 YAML 锚点，并将 `!!js` 留到加载时求值。迁移不改写账号 Home 的自动电脑操作配置。Home 未指定开关时，各 profile 继承自己的开关，显式关闭会保留。

首次备份仅保存在本地，可能包含凭据。旧版引用仍存在时，备份失败或已有备份无效会中止准备。恢复时先退出 Desktop，另存当前文件，再将解码后的 `manifest` 和 `patch` 字符串分别写回原文件。`patch` 为 `null` 表示原先没有该文件，应移除当前 patch。恢复配置不会恢复 Session 或已安装的依赖。不再需要时可删除备份。

已打包的 Insight 在认证前从经过校验的应用元数据选择业务环境。隔离的[测试安装包](../../../apps/desktop/packaging/README.zh.md#configuration-and-local-builds)使用测试网关和持久化的测试认证分区；普通安装包使用生产环境。开发版使用测试网关及非持久化分区。

### 你得到什么

在 Host 存在之前，原生登录窗口保留 Insight 品牌面板、交互点阵和短信/密码表单，并提供协议链接、凭据恢复和逐账号 Home 选择。窗口在恢复已保存凭据期间保持隐藏；认证及 Home 准备成功后直接进入工作区，凭据不可用或 Home 准入失败时才显示现有登录或恢复页面。Desktop Main 在已打包构建中把凭据保存在 Electron 加密存储中，只暴露渲染器安全的登录状态。 随包服务协议和隐私政策在登录窗口内打开，标题与页脚控件固定、正文独立滚动，支持 Escape 关闭并恢复焦点。阅读或关闭协议不会自动同意协议或提交登录。

工作区打开后，本 bundle 使用 Insight 图稿填充侧边栏和会话首屏品牌 occupant，在侧边栏页脚加入头像与账号菜单，提供学习中心、使用手册、设置和退出操作，并在 Host 中挂载 `ctx.insightAccount`。学习中心位于使用手册上方；两者均在新窗口打开页面并关闭菜单。可信 Host 插件可通过有界且可取消的子进程 IPC 请求当前访问令牌。浏览器接收显示名、脱敏手机号、头像 URL、可用时的账号标识、产品/运行时信息和退出操作，绝不接收访问令牌。

在 macOS 和 Windows 上，Insight Desktop 默认会在任务完成、执行失败或等待审批，且你没有正在查看对应会话时请求系统通知。Host 会跳过已取消的任务和子智能体的执行结果。应用仅向操作系统提供标题和正文，不包含会话内容。会话 ID 保留在本机内存中，供点击通知时跳转。打开对应会话或退出登录后，应用会清除提醒。在系统设置中关闭通知不影响应用内的任务执行和审批。

受信任的 Host 插件可从 `@insight-ai/desktop-integration/host` 引入事件类型，再调用 `ctx.emit('insight/notification', { sessionId, title, body })`。请提供适合在锁屏上显示的单行文案。标题和正文的长度上限分别为 128 和 512 个 UTF-16 代码单元。同一会话的新通知会替换旧通知。工作区仅上报审批标识和状态，由 Insight 插件提供审批文案。

侧边栏、会话首屏、登录和更新窗口共用 `src/client/assets/brand-mark.svg`：圆角蓝底上的白色 Insight 标志，在浅深主题中保持固定颜色和留白。`resources/branding/` 中的桌面应用图标使用同一图稿。专家技能入口复用 Shell 的四芒星描边标志。账号入口保留已有头像；未提供头像时使用蓝底首字，取去除两端空白后的显示名首字符，空值回退为“因”。侧边栏收起时仍提供同一账号菜单。

左侧栏“更多”菜单提供插件创建，“插件”入口打开插件管理。会话视图菜单保留折叠视图和插件操作。右侧栏开始页不显示插件管理菜单。

设置统一从账号菜单进入。`settings.launcher` occupant 只把请求转发给既有设置面板，不渲染独立的侧边栏按钮。Insight 隐藏官方模型 API 的 Session 日志上传开关，将 `session-log-deepseek.enabled` 默认为 `false`，并禁用官方 Desktop 远程配置服务。

原生更新窗口与后台计划采用相同的常规检查策略：正式版应用检查已签名正式版，预发布应用在没有可用正式版更新时继续检查内测版。在三秒内连续点击 Insight 标志五次会打开原生风险确认，批准后执行一次显式内测检查。发现更新不会下载，下载也不授权安装。

-----

`@insight-ai/desktop-integration/client` 入口导出 `usePageView`，供 Insight 组件按共享的[产品分析策略](../product-analytics/README.zh.md#use-this-package)观测已提交的可见状态。调用方提供已有打开或活动页签状态，以及可选的私有对象标识；hook 负责曝光去重和文档可见性监听。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Desktop Main 在 Electron 读取 `userData` 前选择 Insight 产品，完成登录、校验账号 Home，再以不可变账号上下文启动一个 Host。独立登录界面导出为 `@insight-ai/desktop-integration/client/login`，其样式表导出在 `@insight-ai/desktop-integration/client/*.css` 下；两者都保持在 Client 编译面。Bundle patch 只在 Insight profile 中禁用上游账号界面、通知和官方品牌 occupant。官方产品仍以其既有 profile 和账号组合启动。

本包既是被选中的 profile bundle，也是其 Host 插件的所有者。`cordis.patch.yml` 必须以 `./lib/index.js` 挂载该插件；bundle patch 解析会把相对路径锚定到 patch 文件旁。DSH 运行时包查找会排除被选中的 bundle 包本身，因此该条目绝不能使用自身包名 `@insight-ai/desktop-integration`。这是包解析要求，不是 Loader 排序要求。

Main 通过登录环境解析器选择服务环境，在登录前启动遥测，并在启动 Host 时传入环境和产品版本。本包负责必需 bundle 清单，并在解析登录 shell 环境后准备产品专属 Host 环境；Desktop 提供原生路径和账号值。桌面登录和 Canvas Host 从同一份[服务配置](src/shared/service-environment.ts)解析网关地址。

配置 `DSH_INSIGHT_ANALYTICS_OTLP_URL` 和 `DSH_INSIGHT_ANALYTICS_AUTHORIZATION` 后，Main 记录应用启动、发起更新下载和确认安装。它采样 Main 进程 RSS，并记录工作区窗口首次显示、Renderer 和子进程的意外退出，以及已确认不存在的上一 Main 进程。只有 `crashed` 和 `oom` 增加崩溃计数；其他意外终止生成分类为未知的运行记录。退出原因描述观察到的进程结果，并不一定是应用故障原因。启动记录在可获取时包含产品和运行时版本。窗口关闭时使用销毁前保留的引用解绑监听。发送器配置和导出行为由[产品分析](../product-analytics/README.zh.md)负责。

`DSH_INSIGHT_ANALYTICS_MAIN_MAX_PENDING` 设置 Main 在发送器启动期间等待的观测数量上限，必须为正整数，默认为 2048。缓冲区已满时会丢弃后续观测。Main 按进程保存运行标记，将已不存在的上一进程记为原因未知的非正常退出。多个实例可能重复报告同一次退出，PID 复用可能导致未能检出。正常清理在异步关闭发送器之前删除本次运行标记。现有同步 Desktop 清理不会等待导出，因此尾部观测可能丢失。Main 尝试将观测加入发送队列后就会删除对应的已恢复标记。

Host 服务校验请求与响应字段、通过同一条 IPC 通道提供令牌和已认证账号资料、限制并发请求、应用截止时间，并在调用方取消或 IPC 通道关闭时取消待处理请求。Insight 凭据通道通过最小 IPC 接口实现上游 Desktop Host channel，只接受当前 Host 子进程的请求，关停或替换后丢弃迟到响应。退出会撤销新的账号访问、隐藏工作区、停止账号自有资源、清除认证，并且只在关停完成后重启回登录门。

每次模型尝试都会发送随机的 `traceid` 请求头，供网关日志关联请求。除取消和模型权限拒绝外，失败诊断也会保留同一个 `traceId`。

未取消的 Gateway 失败会在既有、可被 Session 查看的 LLM 失败消息中保留脱敏诊断。该诊断区分 Main 账号令牌获取失败与模型请求或流失败，并且只在可得时包含结构化的 source、错误码、errno、syscall 或 HTTP 状态；不包含凭据、请求头、提示词、请求和响应正文、URL 或 Session 标识。PiAi 可能丢弃上游原因，因此通用传输失败不一定能进一步定位。

更新发现先校验 Ed25519 签名的投放指针、release 或目标 manifest、updater 元数据、目标身份、版本、大小和 SHA-512，然后 Desktop 适配器才创建 electron-updater custom provider。Desktop Main 在登录与工作区启动期间始终拥有唯一 updater 实例。渲染器只接收状态和固定操作，不接收 feed URL、本地路径、签名密钥或可信产物身份。

Bundle patch 为 Insight Desktop profile（包括 `dev:insight`）设置 4096² 像素和 50 MiB 的图片归一化上限。Host 启动前，Desktop profile 准备过程持有原有锁，由 `InsightImageConfiguration` 为 profile 和账号 Home patch 中保存的 `attachment-local` 覆盖补齐缺失的归一化字段。显式值、JavaScript 表达式、注释和别名行为保持不变，更新通过原子写入持久化；没有覆盖时继承 bundle 默认值。独立官方 Web 和 CLI profile 保留上游默认值。

Insight Client 注册 `conversation.hero.headline`，提供八种语言的欢迎语且不显示预览标签。显式 `headline` 属性优先；卸载该 occupant 后恢复官方标题和标签。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | 仅 Insight 使用的 Host 与 Client 组合变化 |
| [`src/desktop.ts`](src/desktop.ts) | Main 进程认证、凭据通道、账号 scope、Home 准备、必需组件清单与 Host 环境导出 |
| [`src/protocol.ts`](src/protocol.ts) | 渲染器安全 Desktop API 与经校验的父进程/Host IPC 消息 |
| [`src/host/`](src/host/) | 仅 Host 使用的 `ctx.insightAccount` 提供方与托管网关适配器 |
| [`src/client/`](src/client/) | 工作区品牌与账号页脚 occupant |
| [`src/desktop/update/`](src/desktop/update/) | 已签名投放校验、候选和产物身份、串行产品更新状态、元数据与状态转换，以及持久化本地选择 |
| [`src/client/update/`](src/client/update/) | 渲染器安全的原生更新窗口呈现 |

</details>

-----

<a id="business-services"></a>
## 业务服务

[`InsightHttpClient`](src/shared/http-client.ts) 为每个服务绑定固定的 HTTPS 基础地址。客户端为每次请求读取当前账号的令牌。Insight 请求不携带 `X-insight-Biz-Line`。登录时可以没有令牌。服务可通过 `prepareHeaders` 改写默认的 `token` 请求头。模型 SDK 使用同一令牌来源，自行处理鉴权。OSS 直传和 CDN 下载不携带这些请求头。

客户端拒绝重定向，且不自动重试。`InsightRequestNotSentError` 表示请求在发送前失败。请求发出后，由各服务判断操作成功、失败或结果未知。

Host 账号服务提供 Desktop Main 选定账号 Home 的非凭据哈希。图像分层任务将该范围绑定到 Session 记录，账号切换后拒绝恢复；哈希不暴露令牌或原始账号 ID。

使用输入框的模型选择器或 `/model` 命令切换当前会话的模型。工作区启动时，Host 使用已登录账号获取 `/v1/models`；保留同时支持工具和流式响应的已保存偏好，否则选择列表中第一个同时支持这两项能力的模型。获取失败或目录中没有符合条件的模型时工作区无法启动；请检查账号和网络后重试。[模型选择器](../../client/ui-model-selection/README.zh.md)

Gateway 支持 `openai-completions`、`openai-responses` 和 `anthropic-messages`，发布模型目录前会校验各协议声明的兼容设置。Gateway 的 `imageOffloadCountQuantum` 允许设置为 1–50 的整数。旧版配置缺少该字段时沿用 Bundle 默认值 10，保留原配置文件和已选模型。Gateway 提供每个模型的 ID、名称、别名、上下文窗口、输出 token 上限、输入和输出类型、推理强度、API、兼容设置、工具和流式支持及模拟状态。选择器隐藏别名，并为模拟模型名称添加 `[Mock]`。使用别名的请求发送对应的当前模型 ID。Host 限制输出 token，并拒绝模型不支持的流式或工具请求。所有模型共用桌面端的请求图片预算。各模型单独声明的图片数量上限由 Gateway 在收到请求后处理。

每个模型可声明 `default_reasoning_effort`，其值必须属于该模型的 `reasoning_efforts`。选择器显示该等级而不提供 `Default`，未显式指定推理等级的请求采用该值。省略此字段时保留提供方的默认行为，并为有推理等级的模型保留 `Default` 选项。非法默认值会导致目录被拒绝，最近一次成功获取的目录保持可用。

模型选择器与 `/model` 共用当前账号的模型目录，顺序由网关决定。Host 在登录后加载目录，收到明确的模型权限拒绝时立即刷新。在 `cordis.patch.yml` 中通过 `modelCatalogRefreshSeconds` 设置定时刷新间隔，单位为秒，取值为 1 至 2147483 的整数，默认 300 秒。仅保存了旧字段 `modelCatalogRefreshMs` 的账号使用默认间隔。刷新失败时保留上次成功加载的目录，并隐藏已确认失权的模型。新会话优先使用仍可用的模型和推理档位，否则暂用第一个支持工具和流式输出的模型，保留原偏好。已有会话仅在用户手动选择后切换模型。

网关在每次实际调用时鉴权。当前模型不在目录时，Host 先识别旧别名，必要时通过 `POST /v1/models/check-access` 核实权限。只有带 `X-Insight-Model-Access: denied` 的 403 表示模型失权。确认失权后，输入框保留未发送的草稿和附件，用户仍可重选模型。若消息已经入队，权限拒绝会保留已提交的会话历史。请重选模型后手动继续，Host 不自动重发或回填草稿。

子代理显式指定模型或接收图片时，DSH 可能在入队前检查模型。已因权限拒绝而结束且队列为空的子代理可以直接重选模型。若未活跃的子代理仍有未处理的队列消息，DSH 会先保留队列并拒绝切换（`CONTINUATION_UNAVAILABLE`）。需先恢复执行、处理队列后再切换，插件不会自动唤醒子代理或清空队列。

<a id="model-permission-checks-for-dsh-upgrades"></a>
### 升级 DSH 内核时的模型权限检查

合并上游版本时，对照下表检查原生接口和 Insight 调用点。网关负责每次请求的授权判定。桌面端依赖以下接口同步可选模型、提示用户重选并保留会话内容。

| DSH 原生入口 | Insight 调用点 | 升级后核对 | 回归测试 |
| --- | --- | --- | --- |
| [`PiAiAdapter`](../../llm/llm-pi-ai/src/adapter.ts) 的 `streamSimple`、`onResponse` | [`trackGatewayResponse`](src/host/gateway-response.ts) | 保留原回调，按请求读取最后一次响应的状态码和响应头。三种协议都只将带 `X-Insight-Model-Access: denied` 的 403 判为失权，普通 403 不隐藏模型。 | [并发与重试](tests/gateway-response.spec.ts)、[协议与拒绝判定](tests/model-gateway.spec.ts) |
| [`llm/models-updated` 事件转发](../../api/remotes/src/remote-events.ts)与[客户端订阅](../../client/ui-model-selection/src/client/service.ts) | [`notifyAccessChange`](src/host/model-gateway.ts) | 目录变化后，选择器与 `/model` 都要更新。确认失权后立即隐藏模型及其别名，先前发出的目录请求即使晚返回也不能恢复它们。 | [Host 刷新](tests/model-gateway.spec.ts)、[选择器刷新](../../client/ui-model-selection/tests/browser-plugin.client.spec.ts) |
| [`modelDirectories.directoryFor`](../../client/ui-model-selection/src/client/service.ts) 和[目录状态](../../client/ui-model-selection/src/client/directory.ts) | [`syncSelection`](src/client/model-access.ts) | 仅当 `status` 为 `ready` 且 `routable` 为 `false` 时，向 Host 核实 `current` 指向的网关模型。加载中、旧别名或查询失败都不能直接判为失权。 | [目录与别名](tests/model-access.client.spec.ts) |
| [`connection.rpc.handle` 与 `call`](../../client/connection/src/rpc.ts) | [Host 注册](src/host/index.ts)、[客户端查询](src/client/model-access.ts)、[通道定义](src/shared/model-access.ts) | `/insight-models` 的 `access` 仅允许工作区所有者调用。仅成功返回 `denied` 时阻止发送。切换模型或关闭会话后，忽略已取消查询的迟到结果。 | [调用身份](tests/model-gateway.spec.ts)、[取消与迟到响应](tests/model-access.client.spec.ts) |
| [`conversation.blocks`](../../client/ui-conversation/src/client/input/blocks.ts) | [`syncBlock`](src/client/model-access.ts) | 按会话阻止发送，保留草稿、附件和模型选择入口。重选可用模型或恢复授权时，只解除本插件设置的限制。 | [输入框与会话隔离](tests/model-access.client.spec.ts) |
| [`PreparedAdapterCall`](../../llm/llm/src/index.ts) 与 [Agent 循环](../../core/agent-loop/src/agent.ts) | [`prepare` 与 `streamWithLifetime`](src/host/model-gateway.ts) | 核对 `prepareCall`、写入 `user/message`、调用 `stream` 的顺序。已入队消息的权限拒绝应在流中结束，过早抛错可能丢失消息和图片。重选模型不自动重发。 | [带图会话与手动继续](tests/model-access-session.spec.ts) |

**桌面端联调。** 上表的测试使用模拟网关或模拟事件。在测试环境中，用同一账号分别打开 Astra 和 DeepSeek 会话，在 Astra 会话中保留带图草稿。撤销该账号的 Astra 权限，等目录刷新后，确认两边的列表都隐藏 Astra，只有 Astra 会话提示重选。切换到 DeepSeek 后，确认草稿和图片仍在，手动发送前没有新的推理请求。

**目录刷新前发送。** 恢复授权并等 Astra 重新出现在列表中。选中 Astra，再次撤权后立即发送带图消息。若消息已入队，确认收到 `MODEL_ACCESS_DENIED` 后模型立即从列表消失，历史中只保留一份消息和图片。再用显式指定模型及继承父会话模型的子代理验证入队前拒绝与入队后失败。未活跃子代理有待处理消息时，参照[子代理恢复测试](../../subagent/subagent/tests/continuation.spec.ts)核对切换限制。

### 企业搜索与技能代理

Host 通过 DSH 的公开 Web 注册表挂载 Insight 企业搜索提供方。每次搜索均将当前 Insight 账号令牌通过 `Authorization: Bearer` 和 `x-api-key` 发送至企业 Gateway 的 `/messages` 端点。提供方的 `authorize` 回调仅接受配置的 Gateway 端点，并将本次搜索的取消信号传给令牌请求。停机时先注销提供方，再中止并等待已接收工作结束，最后才释放账号服务。

已安装的平台技能通过 `$DSH_HOME/skill-proxy/connection.json` 中账号隔离的回环代理描述文件调用服务。该描述文件带有单次启动能力令牌，不包含账号令牌。代理仅接受携带能力令牌的 JSON POST 请求，只能转发到固定的 Insight 技能服务路由，以背压方式流式转发 NDJSON，并且停机时只删除自身创建的描述文件。它使用 Desktop Main 选定的主运行时内置 Node 二进制文件；准入上限为 8 个活动请求、16 MiB 请求体缓冲和 1,250 秒请求截止时间。转发后的传输或流失败会报告为结果未知，绝不自动重试。


-----

<a id="desktop-updates"></a>
## 桌面更新

Insight 使用产品版本 `1.0.9` 作为迁移基线。产品版本与内嵌 DSH 运行时版本相互独立。Candidate 和 Stable 是渠道：两者均通过 Shell 兼容的 V2 格式接受 final 版本；Candidate 额外通过 V3 接受 prerelease 版本。已发布 Shell 读取器拒绝 rc 版本。

打包应用内含固定 HTTPS 分发源和 Ed25519 公钥。正式版发现会校验包含全部三个目标的一份已签名索引，当前源码中的内测版发现认证 V2 和 V3 两个目标指针，选择最高版本并校验对应目标专属 manifest。只有 HTTP 404 表示指针不存在；无效指针或已撤回的最高版本不会触发回退到较旧版本。两条路径都会先把 updater 元数据绑定到一个 payload 文件名、字节大小和 SHA-512 摘要，原生协调器之后才能检查或下载。首次原生交付关闭差分下载，避免 blockmap 命名把已认证完整 payload 重定向到其他内容。`1.0.11-rc.1` 已包含双协议读取器；已发布客户端的兼容关系见[操作手册](../../../docs/insight/operations.zh.md#current-delivery-state)。

Desktop Main 提供 Electron fetch 适配，在 `redirect: error` 下仅补齐未发生重定向响应的空 URL。读取器仍拒绝非预期 URL、重定向、无效签名及不匹配的 payload 元数据。

常规检查优先正式版。预发布应用只有在正式版没有更新时才检查内测版；正式版应用不会自动检查内测版。五击内测操作经原生确认后保存用户选择，但只执行这一次手动检查。跳过的可选版本在后续自动检查中会被抑制；强制正式版会阻止内测检查。Insight 产品协调器负责串行检查、候选身份、元数据与状态转换，以及分离的下载和安装授权。Desktop 适配器将它接到上游协调器、原生更新事件和唯一 Electron updater。Insight 不提供官方 Desktop 渠道选择器。

更新窗口内依次显示下载进度和“安装并重启”操作。该按钮仅授权本次安装的选定版本，尝试结束或失败后即清除授权。没有活动任务时不再弹出普通二次确认；有任务时仍需确认停止任务，直接协调器入口、目标版本变化和强制更新保留确认。任务检查、锁定、新任务出现时中止及安全关停均保留。macOS 需要确认时使用同一个仍存活的更新窗口，窗口已关闭则回退到工作区。Windows 原生标题栏遮罩适配暂缓，保留原确认宿主。仅下载完成不代表安装授权。

未打包的源码开发模式不检查、下载或安装客户端更新。打开更新入口时显示原生信息提示，引导开发者使用已安装的发布版本；打包应用仍保留更新来源校验。

投放历史、内测 opt-in 和跳过版本选择属于安装级 Desktop 状态。内测协议共享 `candidate/<target>` 历史；此前的 `candidate-v3/<target>` 历史继续作为只读兼容输入。它们在账号登录前即可使用，不属于账号 Home 或 Session 历史。

GitHub Release 构建和 OSS 发布是相互独立的操作，详见 [Insight 发布脚本](../../../scripts/insight-release/README.zh.md)。本包不读取发布凭据、Apple 签名材料或更新签名私钥。

-----

<a id="further-exploration"></a>
## 进一步探索

- [Insight 架构](../../../docs/insight/architecture.zh.md) — 产品标识、启动顺序、账号存储、进程数据流和阶段边界。
- [Insight 基线集成记录](../../../docs/insight/baseline-changes.zh.md) — 私有发行版修改的官方 DSH 文件。
- [Insight 包索引](../README.zh.md) — 相邻私有产品组件及其激活状态。
- [Desktop 应用架构](../../../docs/architecture.zh.md) — 上游 Desktop profile、Host 与 Client 组合。

-----

<a id="model-experience"></a>
## 模型体验

### 账号凭据

#### 模型看到什么

没有直接内容。`insightAccount` 服务只向可信 Host 消费方提供访问令牌，不增加提示词章节、工具 schema、消息或 Session 事件。

#### Token 影响

所选 Gateway 模型按常规 Agent 请求消耗 token。账号服务不增加提示词文字。产品统一管理模型凭据，并禁用模型设置页。

#### KV Cache 影响

没有直接影响。账号呈现与认证状态不进入模型请求。

### 工具参数恢复

#### 模型看到什么

当 Gateway 返回的完整工具参数无法解析为 JSON 时，Host 在同一个 Agent 步骤内重新请求模型一次。Session 记录纠错上下文，诊断可用时包含工具名和解析错误。若再次解析失败，该步骤结束，两次失败响应中的工具都不会执行。轨迹显示被拒绝的工具名和未执行状态。 发往 Gateway 的请求在 SDK 序列化后为 `canvas_node_edit` 标记 `strict: true`，并保留其参数 schema 和其他工具声明。Gateway 和上游决定是否接受该 schema；Host 不将其转换为兼容严格模式的 schema。

##### 纠错提示

```markdown
The previous tool call arguments could not be parsed as JSON. Tool call "{name}": {parser diagnostic}. No tools ran in that attempt. Regenerate valid JSON according to the tool schema.
```

#### Token 影响

恢复会额外请求模型一次，并附上一条简短的上下文消息。

#### KV Cache 影响

重试在既有请求历史之后追加运行时上下文。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **账号 Home 复用而不由选择逻辑转换**——Insight 从账号既有的 `harness` 目录启动 Host，之后正常 DSH profile、storage 和 Session 写入仍在该目录进行。仅有 `harness-native` 而没有 `harness` 时会报告 `pre-release-data`，不创建空的后备 Home，需由产品维护人员决定恢复方式。
- **Insight 产品界面仅支持中文**——登录、账号页脚、更新窗口和 Insight 原生标签不提供语言选择或翻译。
- **随包 DSH CLI 不属于 Insight 产品界面**——Insight 不支持、不适配也不提供随包 `dsh` 安装或命令入口的兼容性。这不移除既有产品集成使用的 Host、Agent shell、Memory 外部 CLI、专家技能脚本或随包 Node 运行时。
- **发布与迁移证据范围有限**——`1.0.11-rc.1` 已完成三平台 CI、macOS 签名/公证及 Candidate 发布。已发布的 `1.0.10` reader 与当前 reader 均已验证三个 CDN 目标。原生升级和数据连续性反馈仍见[后续事项](../../../docs/insight/follow-ups.zh.md#user-and-platform-feedback)。Insight Windows 包按决定不使用 Authenticode，更新文档与 payload 身份仍须经过 Ed25519 验签、大小和 SHA-512 校验。
- **Host 凭据服务没有浏览器或 Remote API**——只有同进程 Host 插件可以使用它，并且它们获得结构化失败原因，而不是 Main 进程诊断信息。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
