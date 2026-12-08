---
description: "将因赛 Desktop 产品事件发送到配置的 OTLP 采集服务。"
kind: "package-bundle"
---

# @insight-ai/product-analytics

[English](README.md) | 中文

## 概述

因赛 Desktop 可以将已批准的产品事件发送到配置的 OTLP/HTTP 采集服务。Insight Profile 包含此组合，默认关闭采集。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

[组合配置](cordis.patch.yml)在启动时读取以下环境变量。Desktop 从 `desktopProduct.productVersion` 提供 `INSIGHT_DESKTOP_VERSION`。

| 变量 | 用途 |
| --- | --- |
| `DSH_INSIGHT_ANALYTICS_OTLP_URL` | 完整的 HTTP(S) Logs 地址，包含 `/v1/logs`。 |
| `DSH_INSIGHT_ANALYTICS_AUTHORIZATION` | 完整的 HTTP 认证值，例如 Basic 认证头。 |
| `INSIGHT_DESKTOP_VERSION` | 作为 `service.version` 上报的因赛产品版本。 |

组合包仅在 `DSH_INSIGHT_ANALYTICS_OTLP_URL` 和 `DSH_INSIGHT_ANALYTICS_AUTHORIZATION` 均非空时开启采集。任一变量未设置或为空时，采集关闭且不创建导出器。两者均已提供时，接收地址、认证值和产品版本必须在加载时通过校验。插件不会回退到上游采集地址。凭据通过本地部署环境注入，不得提交到代码或写入日志。

Host 和 Client 插件可以注入 `insightAnalytics`，提交已批准事件，并可指定 Unix 毫秒时间戳：

```text
ctx.insightAnalytics.track('model_switch', { switch_from: 'provider/model-a', switch_to: 'provider/model-b' })
```

事件类型从 `@insight-ai/product-analytics/types` 导出。`InsightEventMap` 支持声明合并；变更 Remote 事件集合时还必须重新生成校验器和描述符。Client 兼容服务接收已有 `productAnalytics` 调用，只转发 `model_switch`。Insight Profile 保持上游账号与埋点服务关闭。

事件创建时生成 `log.record.uid`，并附加 `schema_version=1`。Client 读取一次现有账号摘要，有 `userId` 时自动附加为 `user_id`。Host 调用方可在事件属性中提供 `user_id`。`config.includeUserId` 默认为 `true`；设为 `false` 时，所有导出记录都省略 `user_id`。调用方不得包含消息内容、凭据及其他敏感值。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

Client 通过已认证的 Remote 发送已批准事件。Host 再次检查动态采集策略，并在首次接受事件时通过共享 OTel 服务创建独立普通事件通道。其他自动采集点可以在本组合内订阅现有能力事件。

</details>

<a id="model-experience"></a>
## 模型体验

无，因为本组合仅导出获准的产品埋点。

#### KV Cache 影响

无；埋点不会改变模型请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- 关闭采集后不再接受新事件。策略连接不可用时 Client 停止采集，重连后不回放事件。已入队事件仍可能发出。
- 账号信息缺失或查询失败时，Client 无法自动补充用户归属，但会保留调用方显式提供的 `user_id` 并继续提交。账号摘要绑定当前 Desktop 账号生命周期，登出或切换账号会结束该生命周期。
- 投递异步且尽力而为。队列仅在内存中，网络故障、队列溢出、进程退出或默认两秒关闭期限都可能导致事件丢失。提交不代表采集服务已接受或数仓已入库。
- 本组合不自动采集 Skill 加载和回合结果，也不提供持久队列。

<a id="dev-note"></a>
### 开发备注

无。
