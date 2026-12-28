---
description: "按当前 DSH 内核的 Harness 推荐版本，为桌面登录账号安装、更新和修复因赛插件中心。"
kind: "package-reference"
---

# @insight-ai/plugin-center

[English](README.md) | 中文

## 概述

Host 就绪后，因赛 AI 桌面端为当前登录账号安装插件中心。Harness 根据正在运行的 DSH 内核选择推荐版本。用户可以在中心内检查更新，即使中心页面无法打开，也能在因赛 AI 设置中重试安装。桌面端随应用交付更新服务。Harness 以 `dsh-insight-plugin-center` 包名独立分发中心本体。

## 目录

- [使用本包](#use-this-package)
  - [接入账号 Host 和 Client](#connect-the-account-host-and-client)
  - [验证接入](#verify-the-integration)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

[桌面集成 bundle](../desktop-integration/README.zh.md#business-services) 引入本私有库。更新服务随该 bundle 的 Cordis 作用域启动和释放，生命周期与账号一致。本库无需单独的 profile 条目或 bundle 声明。

<a id="connect-the-account-host-and-client"></a>
### 接入账号 Host 和 Client

[Host 入口](../desktop-integration/src/host/index.ts) 提供账号服务和 `test`、`production` 两个环境的固定 Harness 地址。作用域提供 `appReady`、`profileContext`、`pluginManager` 和 `webServer`。

```text
import { mountCenterUpdate } from '@insight-ai/plugin-center'

await mountCenterUpdate(scope, { account, serviceBaseUrls })
```

[注册服务](src/host/center-routes.ts)时从 profile 的安装清单读取 DSH 版本。注册完成即可返回，Host 就绪后才开始安装。中心尚未安装或已被用户卸载时，下次启动该账号的 Host 会安装推荐包。已停用的中心保持停用。Host 无法判断安装状态时也保留现状。

[Client 入口](src/client/index.ts)导出 `watchCenterHealth` 和 `CenterRecovery`，调用方从 `@insight-ai/plugin-center/client` 引入。账号 Client 启动时调用 `watchCenterHealth(ctx)`，在账号设置中渲染 `<CenterRecovery />`。独立安装的插件中心负责展示插件目录，提供检查更新和确认升级的入口。

<a id="verify-the-integration"></a>
### 验证接入

完成 `pnpm run build:artifacts` 后，在桌面仓库根目录用 PowerShell 执行以下命令。如果缺少已构建的 bundle，或 `DSH_EXAMPLE_MODE` 未设为 `lib`，[Loader 测试](../desktop-integration/tests/real-loader.built.e2e.ts) 会跳过。请确认测试实际执行。

```powershell
pnpm exec vitest run packages/insight/plugin-center/tests
$env:DSH_EXAMPLE_MODE = 'lib'
pnpm exec vitest run --config vitest.e2e.config.ts packages/insight/desktop-integration/tests/real-loader.built.e2e.ts
$env:TSX_TSCONFIG_PATH = 'packages/insight/plugin-center/tsconfig.json'
node --import tsx/esm packages/insight/plugin-center/tests/center-install-smoke.mjs
```

[安装烟测](tests/center-install-smoke.mjs) 从 `../insight-plugin/dsh-insight-plugin-center` 或 `CENTER_SOURCE` 指定的目录读取中心源码。其 `engines.dsh` 必须与已构建的内核版本一致。将 `dsh-insight-plugin-center-<version>.tgz` 放在源码目录的上一级，版本号取自 `package.json`。烟测使用临时账号和真实插件管理器，在本地模拟 Harness、OSS 和页面加载信号，验证首次安装、升级、激活失败回退、卸载后补装，以及未启用 HMR 时重启完成安装。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

账号 Host 负责执行已受理的任务，关闭中心页面或替换中心 bundle 后任务继续运行。[本机协议](src/shared/center-update.ts) 使用 `/insight/center-update` 和 `protocolVersion: 1`，仅允许通过认证的所有者访问。中心提交检查更新时返回的 `candidateId`。账号凭据和下载地址仅由 Host 处理。

安装、更新和恢复 `dsh-insight-plugin-center` 时，压缩包大小上限为 100 MiB（含）。推荐版本和恢复记录使用同一上限。下载超过声明大小时，Host 会停止接收，并且只有实际字节数与 SHA-256 均匹配才会缓存安装包。独立分发的插件中心自行限制目录中业务插件的安装包大小。

| 源码 | 职责 |
| --- | --- |
| [Harness 客户端](src/host/plugin-center-api.ts) | 获取当前账号有权下载的 `INSIGHT` 推荐包，下载前复核版本身份，校验 TGZ 的大小和 SHA-256 摘要。 |
| [更新流程](src/host/center-update.ts) | 协调中心和业务插件的变更。仅提示升级到更高版本，替换正常运行的中心前必须有经过验证的恢复包。 |
| [Bundle 操作](src/host/center-bundle.ts) | 检查生效的 bundle，由 DSH 插件管理器应用已验证的本地安装包。 |
| [安装记录](src/host/center-state.ts) | 在 `$DSH_HOME/plugin-data/insight-center-update` 下按内核分别保存已验证的安装包和待完成变更。 |
| [健康监测](src/client/center-health.ts)和[恢复界面](src/client/CenterRecovery.tsx) | 上报已确认的模块导入失败和页签渲染失败。独立于中心页面展示状态和重试入口。 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [桌面集成](../desktop-integration/README.zh.md)介绍账号选择和凭据访问。
- [插件管理器](../../boot/plugin-manager/README.zh.md)介绍 bundle 操作。
- [HMR](../../boot/hmr/README.zh.md)介绍热加载和重启条件。

-----

<a id="model-experience"></a>
## 模型体验

### 插件中心操作

#### 模型看到什么

Host 在 Agent 循环之外处理 `/insight/center-update`。安装状态仅在工作区显示。

#### Token 影响

插件中心操作不会向模型请求添加消息或工具。

#### KV Cache 影响

安装或修复插件中心不会改变模型请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **服务可用性。** 修复依赖运行中的账号 Host。下载安装包需要网络连接，且当前账号有权获取对应内核的推荐版本。网络中断时保留现有安装。
- **重复失败。** 同一账号、内核、版本和摘要累计两次失败记录后，暂停该包的自动修复。可在因赛 AI 设置中手动重试，或等待后台推荐其他包。
- **重启。** 如果 DSH 无法立即激活变更，需重启因赛 AI 桌面端完成待处理的操作。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
