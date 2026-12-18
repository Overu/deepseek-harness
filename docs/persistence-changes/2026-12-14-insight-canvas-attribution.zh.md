---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-14-insight-canvas-attribution

[English](2026-12-14-insight-canvas-attribution.md) | 中文

## 概述

在 DSH 0.3.0-rc.1 的消息类型基础上记录 canvas-run 和 canvas-process 两个来源标记。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-14-insight-canvas-attribution
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-25-latest-reminder-source"
    after: "940e48c4fa4d5502d3712a9ef2883725db1595752de0e6aaaf9c273c896dfaf8"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "a27e5c3eb8214ad3e1b2c44dda15deb9ccd09c3f35c0e4867920c657e611463c"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-latest-reminder-source"
    after: "04e1f422878048fbfda7ea2ecf48b5e3cc3496d848a7909edac1d9ec43be01b6"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "415c61ce7f156259a021fcfb7685c835d6ccc4f7c493eeff63d83e05fce3ba4f"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

两个标记只说明消息内容由谁生成，不授予权限，回放无需加载对应插件。v4 读取器接受这两个来源名称并保留元数据。Insight 和上游已有消息的来源选项均保留，写入版本仍为 v4。单独保存的 0.2.2 记录包含此前的画布声明及可选原图字段的引入和移除。本次变更不会恢复该字段，也不保证旧版读取器能够识别新版会话分支。

<a id="verification"></a>
## 验证

v3 到 v4 的来源迁移测试和 JSONL 来源校验测试均通过。Chromium 画布历史回放测试展示了已记录的引用，仅复制消息正文，并在导航后验证原有事件序列保持不变。

<a id="dev-note"></a>
## 开发备注

无。
