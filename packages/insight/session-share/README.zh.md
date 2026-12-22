---
description: "Insight Desktop 内置的会话分享插件和独立静态阅读页。"
kind: "package-bundle"
---

# @insight-ai/session-share

[English](README.md) | 中文

## 概述

Insight Desktop 在启动和恢复时加载内置插件 `@insight-ai/session-share`。Host 根据 `DSH_INSIGHT_SERVICE_ENVIRONMENT` 选择 `test` 或 `production`。每次上传 OSS 都单独申请仅限本次加密快照的 STS 临时凭证。静态阅读页独立部署。

## 目录

- [本机运行](#run-locally)
- [部署到 OSS](#deploy-to-oss)
- [数据与期限](#data-and-expiry)
- [验证](#verify)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="run-locally"></a>
## 本机运行

在仓库根目录执行 `pnpm run dev:desktop`，登录测试环境。[测试预设](src/config/test.json) 使用已部署的阅读页并将密文上传到 OSS，请使用虚构会话。

仅写入本机时，在第一个终端构建并启动离线阅读页。

```sh
node packages/insight/session-share/scripts/build-viewer.mjs
DSH_INSIGHT_SHARE_LOCAL=1 python3 packages/insight/session-share/scripts/serve.py
```

在第二个终端执行 `DSH_INSIGHT_SHARE_LOCAL=1 pnpm run dev:desktop`。离线阅读页仅监听 `http://127.0.0.1:4173/`。macOS 和 Linux 写入 `/tmp/insight-share/site-root/sessions/v1/`，Windows 使用系统临时目录下的同名子目录。系统可能清理临时文件。OSS 失败时不会自动切换到本机。

打开已完成的会话，点「分享」阅读风险提示，再点「确认分享」。取消或按 Esc 不会发布。确认框打开期间会话发生变化时，需要重新发起。成功后链接自动复制，剪贴板不可用时可以手动复制。每次分享都生成独立快照，后续对话不会改变旧链接。

<a id="deploy-to-oss"></a>
## 部署到 OSS

在仓库根目录运行 `node packages/insight/session-share/scripts/deploy-viewer.mjs`。按提示输入阅读页的 Bucket、地域、目标目录（默认 `share/`）、AccessKey ID 和 AccessKey Secret。两项凭证均隐藏输入，仅用于此次部署。确认后脚本构建并上传 6 个静态文件，覆盖同名文件，保留其他对象。部署目标不会改写桌面端的生产预设。

桌面端使用当前登录账号，无需配置长期 AccessKey。每次分享都将登录令牌放在 `Token` 请求头中发给对应环境的上传中心。测试接口为 `POST https://gapi-test.insight-aigc.com/game-ai-editor-center/upload/sts/token`。JSON 包含 `libraryId: "1002"`、`type: 1`、`fileType: "file"` 和 `fileName`（16 字节随机数经无填充 Base64URL 编码后加 `.bin`）。生产网关需要提供相同接口。

| 配置 | 值 |
|---|---|
| `siteBaseUrl` | 阅读页的 HTTPS 目录，保留末尾斜杠，例如 `https://viewer.example.com/view/`。构建桌面端前填写[生产预设](src/config/production.json)。 |
| `dataBaseUrl` | 数据公开读取目录，例如 `https://data.example.com/share/`。留空时使用阅读页目录。此处不包含 `expectedDataPath`。 |
| `expectedDataPath` | 拼接到数据地址的相对目录，默认 `sessions/v1/` |

1. 每份 STS 凭证仅允许对申请的文件执行 [PutObject](https://help.aliyun.com/zh/oss/developer-reference/putobject/)。桶和地域由 STS 返回。Host 校验桶名和地域格式、对应的 OSS 端点、目录 `share/sessions/v1/` 和原始文件名后，用返回的凭证对 `dir + fileName` 签名。凭证有效期为 900 秒，剩余时间不足时在上传前重新申请一次。PUT 设置 `application/octet-stream` 和 `x-oss-forbid-overwrite: true`。
2. 将 `dist/viewer/` 部署到阅读页站点。使用 [OSS 静态托管](https://help.aliyun.com/zh/oss/user-guide/hosting-static-websites) 时绑定自定义 HTTPS 域名，按需开启子目录首页。[OSS 默认域名会强制下载 HTML](https://help.aliyun.com/zh/oss/user-guide/0048-00000001)。阅读页站点的 `share-config.json` 需返回最新的 HTTP Date 和 `Cache-Control: no-store`。
3. 数据桶允许匿名读取密文。跨域时需[配置跨域规则](https://help.aliyun.com/zh/oss/user-guide/configure-cross-origin-resource-sharing)，仅放行来自阅读页源的 `GET`。来源示例为 `https://viewer.example.com`，不带路径。若使用 CDN，需透传 `Origin` 和 `Access-Control-Allow-Origin`。两个站点均应避免重定向。Host 回读密文并检查跨域权限，验证通过才会生成链接。
4. 分享虚构会话，在未登录的浏览器打开链接。再次分享，检查两次生成的对象是否独立。

<a id="data-and-expiry"></a>
## 数据与期限

- Host 在确认后读取当前分支全部可见文字问答，包括继承历史。图片和附件用占位文字代替。思考、工具数据和系统消息不导出。超过 10,000 条消息或 8 MiB 时整次拒绝。插件会清理常见本地路径和 URL 参数，检测部分凭据，无法识别所有敏感信息。
- Host 使用 AES-256-GCM 加密并核对站点回读的密文。链接片段包含密钥，持有完整链接的人都能读取并转发。插件不保存链接记录，不支持撤销。
- 阅读页以站点 `Date` 为准，满 7 天停止展示。到期检查只约束阅读页，无法阻止拿到密钥和密文的人自行解密。到期或卸载均不删除文件。关闭 DSH 后仍可访问，前提是静态服务和文件仍可用。
- 修改 `dataBaseUrl` 或 `expectedDataPath` 后需重新构建桌面端和阅读页。只更换 STS 返回的桶或地域时，确保原读取地址映射到新对象即可。离线测试使用 `dist/viewer-local/`，测试 OSS 使用 `dist/viewer-test/`，生产部署使用 `dist/viewer/`。阅读页仅包含公开读取配置，通过 CSP 限制连接目标。

<a id="verify"></a>
## 验证

浏览器测试需要已构建的 Web 资源和 Playwright Chromium。完成打包后，在另一个终端执行 `DSH_INSIGHT_SHARE_LOCAL=1 python3 packages/insight/session-share/scripts/serve.py`，再运行浏览器测试。

```sh
pnpm --filter @insight-ai/session-share run typecheck
pnpm --filter @insight-ai/session-share run bundle
node_modules/.bin/vitest run packages/insight/session-share/tests
node_modules/.bin/vitest run --config packages/insight/session-share/vitest.browser.config.ts
```

<a id="model-experience"></a>
## 模型体验

### 会话快照

#### 模型看到的内容

用户确认后，客户端调用 `POST /api/insight/session-share/publish`。插件不向模型发送快照、链接或密钥。

#### Token 影响

分享不调用模型，不增加请求 Token。

#### KV Cache 影响

分享仅读取会话，不改变模型请求的缓存前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- OSS 回读失败可能留下没有分享链接的密文。桌面端不会自动重试 PUT。
- 阅读页只控制展示期限，无法收回访问者保存的数据。

<a id="dev-note"></a>
### 开发备注

OSS 测试使用已安装的 SDK 签名，在内存中拦截 HTTP 请求。浏览器测试覆盖本机文件和两套预设下的模拟跨域读取。
