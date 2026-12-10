---
description: "持续采集账号绑定的 Insight 会话日志、产品事件与性能指标。"
kind: "package-bundle"
---

# @insight-ai/product-analytics

[English](README.md) | 中文

## 概述

因赛 Desktop 通过 OTLP Logs 发送获准的产品事件、完整已提交会话事件与运行记录，通过 OTLP Metrics 发送性能指标。Insight Profile 内置此组合，配置采集服务前保持关闭。消息、模型实际返回的思考、工具参数与结果、失败尝试在凭据脱敏后保留。采集不等待用户反馈。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

[组合配置](cordis.patch.yml)读取以下部署设置。Desktop 提供产品版本；[Desktop 集成](../desktop-integration/README.zh.md)负责 Main 进程采样。

| 变量 | 用途 |
| --- | --- |
| `DSH_INSIGHT_ANALYTICS_OTLP_URL` | 完整 HTTP(S) Logs 地址，通常以 `/v1/logs` 结尾。 |
| `DSH_INSIGHT_ANALYTICS_METRICS_URL` | 可选 Metrics 地址；Logs 使用非标准路径时必填。 |
| `DSH_INSIGHT_ANALYTICS_AUTHORIZATION` | 由部署环境提供的完整采集服务认证头。 |
| `INSIGHT_DESKTOP_VERSION` | 作为 `service.version` 导出的因赛产品版本。 |
| `DSH_HOME` | 账号隔离的 Host 数据目录，包含遥测队列。 |

Logs 和 Metrics 在每条观测中保留可信的 `user_id`（可用时）和业务字段。环境、产品版本、操作系统和客户端类型仅写入 OTLP Resource 属性：`deployment.environment.name`、`service.version`、`os.type` 和 `app.platform=desktop`。Host 在创建发送器前通过现有账号 IPC 读取用户身份、环境、产品版本和平台。Client 传入的值不能覆盖这些字段。

发送器在持久化前捕获资源和账号字段，重试和重启补传保留原值。导出时会移除旧队列记录属性中重复的资源字段。Main 观察器通过 `bindAnalyticsAccount` 接受实例持有的账号回调；调用方必须在账号撤销后立即返回 undefined。Main 在开始观测前读取产品选定的 `DSH_INSIGHT_SERVICE_ENVIRONMENT`；账号绑定只控制用户归属。登录前的观测不关联用户，但保留该环境。未记录环境的旧 Main 恢复标记仍使用 `unknown`。旧队列记录保留已有用户 ID，但原始上下文不可用时，资源字段使用 unknown 并标记 `metadata.incomplete=true`。

采集地址和认证值均非空时组合包才开启采集。已配置的地址和产品版本必须在加载时通过校验，不使用备用采集服务。Host 配置可覆盖 `metricsEndpoint`、`spoolDirectory`、队列与请求字节限制、重试和补采间隔、采样间隔、历史保留期限和查询分页大小。Main 读取对应的 `DSH_INSIGHT_ANALYTICS_*` 限制。不得提交采集凭据或将其写入诊断日志。

渲染 FPS 按 `sampleIntervalMillis` 在本地采样（默认 1000 毫秒），仅当周期 P50 严格低于 `fpsThreshold`（默认 30 FPS）时上报；正常周期不发指标 RPC。不采集长任务次数。

兼容服务只转发获准的已有产品事件。`sidebar_menu_click` 不含 `position`；发送和卸载点击表示尝试，不表示成功结果。Host 从 `insightAccount.getProfile()` 获取身份，并在账号生命周期内固定使用。资料读取复用令牌读取的私有 IPC，但不请求凭据。Client 传入的 `user_id` 会被忽略。账号资料不可用时采集无法初始化；`includeUserId=false` 关闭自动用户归属。

已认证的 Host 所有者可通过 `recentSessions` 查询近期活动与真实用户提问轮数，通过 `sessionPage` 读取原始事件或当前有效会话视图，通过 `sessionErrors` 查询中间失败。事件正文是脱敏后的 JSON 字符串，调用方需按 JSON 解析。分页结果说明不完整信息。会话续页会检查 `capturedThroughSeq`，变化后需重新分页。运行时错误历史受保留期限与字节预算限制。这些是账号本地查询；部署 OTLP Collector 本身不会创建远端数仓或查询服务。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

Insight 组合关闭上游产品与会话遥测后端。单个 Insight 后端持续捕获已提交会话事件，并补采持久历史。记录保留序号、格式、继承和替换元数据，不通过拼接正文还原会话。归档和取消归档通过已提交的工作区状态差分观测；Agent 创建、恢复与运行生命周期使用现有公开通知。不会从归档或对象释放推断会话删除。

Insight 合成的会话与运行生命周期记录省略 Body，标识、来源、结果和 `run_started_at` 保留在 LogAttributes。本地运行标记仍用于异常恢复。已提交会话事件在凭据脱敏后，继续在 Body 保留完整信封与内容，包括用户输入、模型思考和输出、工具参数和结果。

发送器在写盘前脱敏凭据，对已接纳记录执行 fsync，并用稳定记录标识重试未确认的 HTTP 导出。大正文以有序 base64 JSON 分片承载，附摘要、原记录标识和分片方案标识。Collector 按原记录标识和方案分组，收齐所有序号并校验摘要后重组，再按原记录标识对完整记录去重。原始会话确认区间的元数据随会话来源和序号缺口增长；任意 ID 的去重受历史保留期限与字节预算限制，超出期限后重放可能重复投递。Metrics 使用 OTLP 直方图、仪表值和计数器；计数器增量重试可能重复计数。`whenDurable` 确认的是本地持久化，不是 Collector 或数仓入库。

</details>

<a id="model-experience"></a>
## 模型体验

无；采集不增加模型可见消息。

#### KV Cache 影响

无；采集不改变模型请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- 策略连接丢失会停止 Client 采样。已提交会话历史可以补采，断连期间的界面点击不能恢复。磁盘故障或容量拒收会告警，会话来源可重试，无法从原始数据恢复的点击可能丢失。同步接纳不等于持久化确认。
- 忽略图片、文件本体及其关联。Spill 引用标记为不完整，尚不取回引用正文。只采集模型实际返回的思考；已提交的流记录不保证逐 token 远端可见。
- Agent 创建是可能随后回滚的已观察通知。普通分支的父会话只在观察到界面分支事件时已知。初始归档状态作为基线，快照不能还原 Host 停止期间的状态变更。运行标记首次写入前崩溃可能漏报，未知中断不表示已证实崩溃。
- 会话加载耗时只覆盖观察到的 `loading → open`；主窗口耗时截止于工作区首次显示。不覆盖缓存打开、失败耗时、首 token 延迟和完整原生崩溃因果。渲染指标依赖浏览器 API 可用性。
- 查询限定在账号本地数据集。列表和错误分页不冻结跨页快照，单个超大事件仍可能形成大响应。没有已知会话关联的普通日志保持未关联。远端采集存储、索引与仪表盘需要单独部署后端。

<a id="dev-note"></a>
### 开发备注

无。
