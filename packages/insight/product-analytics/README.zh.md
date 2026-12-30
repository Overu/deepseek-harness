---
description: "持续采集账号绑定的 Insight 会话日志、产品事件与性能指标。"
kind: "package-bundle"
---

# @insight-ai/product-analytics

[English](README.md) | 中文

## 概述

因赛 Desktop 通过 OTLP Logs 发送获准的产品事件、完整的新提交会话事件与运行记录，通过 OTLP Metrics 发送性能指标。Insight Profile 内置此组合，配置采集服务前保持关闭。消息、模型实际返回的思考、工具参数与结果、失败尝试在凭据脱敏后保留完整内容。有界内存缓冲、批量发送和有限重试优先保障客户端响应；投递允许丢失，不等待用户反馈。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

**设置 → 通用设置 → 数据管理 → 用户体验改善计划** 控制本机当前账号的数据采集，默认开启。仅 Host 所有者可以查看和修改偏好。关闭后，渲染端停止采样，Host 停止采集，两个发送器清空待发队列、停止重试并尝试取消在途请求。Main 仍可在本地采样和维护进程标记，发送器会在入队前丢弃这些观测。重新开启后只发送新观测。已发出的请求无法撤回，本地会话历史保持不变。

Host 将偏好和修订标识原子写入 `DSH_HOME/insight-analytics-preference.json`，只允许当前桌面进程发送数据。Main 根据 Electron 用户数据目录、环境和账号定位同一目录，在入队和每次请求前核对修订标识。Main 发送器启用期间持有运行标记，丢弃待发数据并中止在途请求后才会释放。Host 最多等待 `timeoutMillis` 毫秒，在标记释放后确认关闭。若确认超时，已保存的关闭设置仍然有效，重试可读取当前状态。偏好无法读取时暂停采集。

[组合配置](cordis.patch.yml)读取以下部署设置。Desktop 提供产品版本；[Desktop 集成](../desktop-integration/README.zh.md)负责 Main 进程采样。

| 变量 | 用途 |
| --- | --- |
| `DSH_INSIGHT_ANALYTICS_OTLP_URL` | 完整 HTTP(S) Logs 地址，通常以 `/v1/logs` 结尾。 |
| `DSH_INSIGHT_ANALYTICS_METRICS_URL` | 可选 Metrics 地址；Logs 使用非标准路径时必填。 |
| `DSH_INSIGHT_ANALYTICS_AUTHORIZATION` | 完整的采集服务认证头。 |
| `INSIGHT_DESKTOP_VERSION` | 作为 `service.version` 导出的因赛产品版本。 |
| `DSH_HOME` | 账号隔离的 Host 数据目录，用于轻量运行标记及原有 Session 存储。 |

Logs 和 Metrics 在每条观测中保留可信的 `user_id`（可用时）和业务字段。环境、产品版本、操作系统和客户端类型仅写入 OTLP Resource 属性：`deployment.environment.name`、`service.version`、`os.type` 和 `app.platform=desktop`。Host 在创建发送器前通过现有账号 IPC 读取用户身份、环境、产品版本和平台。Client 传入的值不能覆盖这些字段。

发送器在观测发生时捕获资源和账号字段，重试保留原值。Main 观察器通过 `bindAnalyticsAccount` 接受实例持有的账号回调；调用方必须在账号撤销后立即返回 undefined。Main 在开始观测前读取产品选定的 `DSH_INSIGHT_SERVICE_ENVIRONMENT`。绑定的账号决定用户归属以及 Main 读取哪个账号的偏好。缺少已确认账号或 Host 许可时丢弃观测，包括登录前的启动事件和没有账号归属的中断标记。

采集要求用户开启计划、部署允许采集，且 Logs 地址和认证值均非空。安装后的 Insight 默认使用[构建时写入的配置](../../../scripts/insight-release/README.zh.md)。若启动环境设置了 Logs 地址、Metrics 地址或认证值中的任一项，则仅使用运行时配置，防止内置凭据发往其他地址。要关闭采集，请在启动时将认证值显式设为空字符串。关闭采集不会删除本地会话历史或已发送到采集服务的记录。已配置的地址和产品版本在加载时校验，不使用备用采集服务。Host 配置控制队列和请求限制、批量大小、重试次数和间隔、采样、内存历史和查询分页大小。Main 读取对应的 `DSH_INSIGHT_ANALYTICS_*` 限制。默认队列最多接纳 2048 条观测且不超过 16 MiB，每条最多尝试导出三次（含首次）。运行和产品记录的查询历史在配置的保留期限内，按序列化字节量保留最多 2 MiB；这不是精确的 JavaScript 堆内存上限。`spoolDirectory` 选择 Host 运行标记位置，不存储遥测载荷。不得提交采集凭据或将其写入诊断日志。

渲染 FPS 按 `sampleIntervalMillis` 在本地采样（默认 1000 毫秒），仅当周期 P50 严格低于 `fpsThreshold`（默认 30 FPS）时上报；正常周期不发指标 RPC。不采集长任务次数。

兼容服务只转发获准的已有产品事件。`sidebar_menu_click` 不含 `position`；发送和卸载点击表示尝试，不表示成功结果。Host 从 `insightAccount.getProfile()` 获取身份，并在账号生命周期内固定使用。资料读取复用令牌读取的私有 IPC，但不请求凭据。Client 传入的 `user_id` 会被忽略。账号资料不可用时采集无法初始化；`includeUserId=false` 关闭自动用户归属。

已认证的 Host 所有者可通过 `recentSessions` 查询近期活动与真实用户提问轮数，通过 `sessionPage` 读取原始事件或当前有效会话视图，通过 `sessionErrors` 查询中间失败。这些查询读取原有账号 Session 存储，不会将历史内容补传。事件正文是脱敏后的 JSON 字符串，调用方需按 JSON 解析。分页结果说明不完整信息。会话续页会检查 `capturedThroughSeq`，变化后需重新分页。运行错误历史只保留在当前进程内，受内存和时间预算限制，并返回 `runtime-history-memory-only`。这些是账号本地查询；部署 OTLP Collector 本身不会创建远端数仓或查询服务。

获准的界面曝光统一使用 `page_view` Logs 事件，包含 `page_name`、`surface`，以及可选的 `entry`、`target_id`、`source`、`option_count`。技能选择器、技能中心、技能详情和画布页签复用 Desktop Integration 导出的 `usePageView`。每次界面或对象显示记录一次，属性刷新不重复，关闭重开或切换对象产生新曝光。后台文档中的首次展示延后到前台，切回前台不重复已有曝光。展示时采集关闭或不可用的记录不补报。曝光不代表内容加载成功或操作系统窗口未被遮挡。无法识别的入口保持 `unknown`，未加载的技能数量省略，自定义技能名称和路径不上传。插件市场及市场详情曝光不采集。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

Insight 组合关闭上游产品与会话遥测后端。Insight 直接观察新提交的会话事件，不枚举或重放历史会话。记录保留序号、格式、继承和替换元数据，不通过拼接正文还原会话。归档和取消归档通过已提交的工作区状态差分观测；Agent 创建、恢复与运行生命周期使用现有公开通知。不会从归档或对象释放推断会话删除。

Insight 合成的会话与运行生命周期记录省略 Body，标识、来源、结果和 `run_started_at` 保留在 LogAttributes。本地轻量标记用于检测中断运行，尝试生成本次检测观测后即删除，不保留等待投递的载荷。已提交会话事件在凭据脱敏后，在 Body 保留完整信封与内容，包括用户输入、模型实际返回的思考和输出、工具参数和结果。

发送器在接纳到内存前脱敏凭据，并批量导出 OTLP 观测。队列满时丢弃新观测；重试耗尽和关闭时允许丢弃未发送观测。重试保留发生时身份和记录 ID，但可能重复投递。大正文以有序 base64 JSON 分片承载，附摘要、原记录标识和分片方案标识。Collector 按原记录标识和方案分组，收齐所有序号并校验摘要后重组；缺片保持不完整。Metrics 使用 OTLP 直方图、仪表值和计数器；重试可能重复计数器增量。导出失败仅记录本地警告，不生成投递健康指标。发送器不读取或修改已有磁盘遥测队列、ACK 索引或载荷历史。

</details>

<a id="model-experience"></a>
## 模型体验

无；采集不增加模型可见消息。

#### KV Cache 影响

无；采集不改变模型请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- 策略连接丢失会停止 Client 采样。采集开始前、断连、容量拒收、重试耗尽、退出或崩溃均可能造成丢失。发送器不在重启后恢复或导出 Session 历史。正常退出时仅在仍获许可的情况下限时尝试发送队列中的观测。
- 忽略图片、文件本体及其关联。Spill 引用标记为不完整，尚不取回引用正文。只采集模型实际返回的思考；已提交的流记录不保证逐 token 远端可见。
- Agent 创建是可能随后回滚的已观察通知。普通分支的父会话只在观察到界面分支事件时已知。初始归档状态作为基线，快照不能还原 Host 停止期间的状态变更。运行标记容量耗尽时可跳过，首次写入前崩溃可能漏报；清理有时间上限，未知中断不表示已证实崩溃。
- 会话加载耗时只覆盖观察到的 `loading → open`；主窗口耗时截止于工作区首次显示。不覆盖缓存打开、失败耗时、首 token 延迟和完整原生崩溃因果。渲染指标依赖浏览器 API 可用性。
- 查询限定在账号本地数据集。列表和错误分页不冻结跨页快照，单个超大事件仍可能形成大响应。没有已知会话关联的普通日志保持未关联。远端采集存储、索引与仪表盘需要单独部署后端。

<a id="dev-note"></a>
### 开发备注

无。
