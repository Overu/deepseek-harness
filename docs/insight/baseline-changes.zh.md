# Insight 基线集成记录

[English](baseline-changes.md) | 中文

## 范围

本记录标明私有 Insight 源码接入与 Desktop 集成修改的既有 DSH 文件，不重复列出未变更上游源码或新增私有包内部实现。官方 Desktop 保持为默认产品，并保留既有启动、profile、账号、窗口和更新行为；Insight 路径在 Electron 读取产品状态前通过显式选择启用。

## 既有文件变化

| 文件 | 目的 | 保留条件 |
| --- | --- | --- |
| `apps/desktop/src/main.ts` 与 `tests/main-startup.spec.ts`（安装确认） | macOS 必要提示使用更新窗口；Insight 安装按钮对精确目标版本的授权可在无活动任务时免去重复确认 | 用户授权的 Main 接入。Windows 或更新窗口关闭后保留原宿主。直接/官方入口、目标变化、活动任务和强更仍需确认；任务检查、锁定、新任务出现时中止及关停不变。Insight 授权仅存在于一次协调器安装尝试，所有结束路径均清除。上游确认组件或任务流程变化时复核 |
| `packages/client/ui-conversation/src/client/contract/slots.ts`、`skeleton/EmptyHero.tsx` 及其测试 | 提供内联单 occupant 插槽 `conversation.hero.headline`；Insight 提供八种语言的欢迎语且不显示预览标签 | 显式 `headline` 优先；卸载 Insight occupant 后恢复官方标题与预览标签。共享词典和 CSS 保持上游内容 |
| `apps/desktop-host/package.json`、`apps/desktop/package.json` | 让私有 Insight 包进入既有递归运行时与 Main 进程依赖闭包 | Insight 组件随桌面运行时交付期间保留 |
| `apps/desktop/src/main.ts` 及其测试 | 在 `userData` 前选择产品，要求 Insight 登录先于 Host 启动，把一个账号 Home 与凭据回调绑定到 Host，暴露渲染器安全账号操作，应用品牌，并且只在账号关停后重启 | 保持 Insight 生命周期分支显式，同时让官方路径不变 |
| `apps/desktop/src/product.ts`、`insight-startup.ts`、`insight-account-exit.ts`、`insight-native-brand.ts` 及其测试 | 在上游 Main 流程外负责经校验的产品/运行时标识、隔离认证、隐藏的已保存登录态恢复、native Home 准入、有序账号拆除与产品原生标签 | 保持为产品模块，避免把 Insight 状态分散到通用 Desktop 服务中 |
| `apps/desktop/src/main.ts` 及 Host 进程测试 | 通过上游 Host channel 扩展注册由 Insight 持有的凭据通道 | 为每个 Host 消费方保留令牌隔离、当前子进程校验与拆除取消 |
| `apps/desktop/src/preload-app.ts`、`preload-insight-login.ts`、`client/insight-login.tsx`、其测试与 `tsdown.config.ts` | 构建登录渲染器桥接，并且只向已认证顶层 Insight 工作区暴露账号摘要与退出；通过仓库源码 alias 解析渲染器工作区导入 | 让两个渲染器上下文都无法获得令牌或不受限 Main IPC，并使冷 Desktop 构建不依赖预构建工作区 `lib/` 输出 |
| `apps/desktop/src/project-manager.ts`、`fatal-recovery.ts` 及其测试 | 在 profile 锁内分别于初始化前和 Host 启动前执行产品准备。初始化和恢复时保留必需的 bundle，仅在登录后启用账号范围恢复 | 绝不让认证前恢复打开官方 Home 或其他账号 Home |
| `apps/desktop/scripts/dev.ts`、`development-app.ts`、`electron-builder-config.mjs`、其声明及测试 | 应用 Insight 应用 id、名称、图标、与 Shell 兼容的开发 userData、包元数据和产品/运行时版本拆分 | 保持构建标识为条件行为，让官方制品和签名输入不变 |
| `apps/desktop/scripts/installer.nsh`、`apps/desktop/installer/path.nsh` 及定向安装器测试 | 仅 Insight appId 在相同 HKCU 已登记目录内识别旧 Windows 程序名，并在替换前检查新旧完整程序路径 | 保留路径校验、当前用户安装、appId/GUID、旧安装目录及未登记非空目录拒绝；不终止进程，不增加全局安装支持 |
| `apps/desktop/scripts/package-target.ts` 及其测试 | 在桌面闭包选择前打入精确私有组件，并把 Insight 产品版本与 DSH 运行时版本分别记录 | 保持私有桌面打包和发布标识与公开发布成员独立 |
| `apps/desktop/electron-builder.config.d.mts`、`apps/desktop/scripts/smoke-packaged-runtime.ts`、其测试与 `scripts/run-gates.ts` | 校验产品专属打包元数据，在 built-smoke 清单中运行 Integration 真实 Loader 测试，并按产品决定对受门控的 Insight Windows 包跳过官方 Authenticode 检查 | 保持打包检查与 Insight 产品制品及私有 bundle 运行时入口一致；产品豁免仅适用于 Authenticode，仍须保留 Ed25519 更新文档验签以及 payload 大小和 SHA-512 绑定 |
| `apps/desktop/tsconfig.host.json`、`tsconfig.client.json` | 从 Desktop 构建引用可移植 Integration Host 与 Client 编译面 | 保持 Electron 导入属于 Desktop 适配层，并显式区分可移植包编译面 |
| `apps/desktop/src/insight-permissions.ts`、`main.ts`、`product.ts` 及其测试 | 执行已批准的 Insight 专属剪贴板、全屏及主 frame 音频权限矩阵；接入原生重启、日志、缩放和全屏菜单；在登录 shell 解析后向 Insight 持有的必需 bundle 与 Host 环境策略提供原生路径和账号值 | 保留官方产品路径；每次同步基线复核两类权限回调、原生 frame 所有权、OS 音频授权、primary-runtime 布局和产品资源路径 |
| `apps/desktop/src/insight-update-coordinator.ts` 及其测试 | 将 Insight 产品协调器适配到 Electron、原生更新事件和上游协调器 | 保留独立下载与安装授权、陈旧确认拒绝、监听器清理，以及候选在清除或下载前的所有权 |
| `apps/desktop/src/main.ts`、`insight-updates.ts`、`insight-update-provider.ts`、`insight-update-window.ts`、`preload-insight-update.ts`、Insight 更新渲染器、`tsdown.config.ts` 及其测试 | 在登录前创建 Insight 更新拥有者，将同一个协调器交接给已认证工作区，通过 electron-updater 公开 custom-provider API 适配已验证元数据，并构建隔离更新窗口与 preload | 正式版应用只检查正式版，预发布应用仅在没有正式版更新时继续检查内测版；保留显式内测操作的原生确认，移除更新子窗口菜单；渲染器输入不含 URL 和可信身份，官方 Desktop 更新路径不变 |
| `apps/desktop/scripts/{desktop-package-environment,electron-builder-config}.mjs`、`package-macos.ts`、`package-target.ts`、`insight-packaging.mjs`、其声明及测试 | 在复用 DSH macOS 签名、公证、打包校验和目标编排时，选择 Insight 应用名称、产物前缀、产品版本、固定更新资源与 generic updater 配置 | 保持产品选择显式；绝不让 Insight 包满足官方发布器完成记录或改变官方 COS 与强更输入；Windows Authenticode 豁免只作用于 Insight 产品 |
| `apps/desktop/scripts/electron-builder-config.mjs`、`apps/desktop/scripts/prepare-windows-installer.ps1`、`apps/desktop/installer/extract-report.h` 及其测试 | 只为 Insight 包传入专用安装器资源目录，在既有 NSIS 转义前把 locale 字符串中固定的 `DeepSeek Harness` 替换为已解析产品名；PowerShell 准备脚本接受该可选目录，并把产品名注入 `Compose` 报告首行 | 官方资源、locale 字符串和解压报告标题保持 DSH 默认值；不修改 locale helper API、应用 id、GUID、per-user 安装、许可文本、解压或安装逻辑、C++ 调用方或 DSH/NSIS 执行路径 |
| `apps/desktop/scripts/electron-builder-config.mjs`、`smoke-packaged-runtime.ts`、`insight-packaging.mjs`、其声明与测试 | 为 Insight 选择 `win.executableName=insight-desktop`，runtime smoke 定位同一个 Windows 主程序；assisted NSIS 通过既有产品文件名机制推导新装默认目录 | 保留显示名称、macOS 应用名称、应用 id、GUID、既有安装目录发现和官方产品主程序，不增加安装路径覆盖逻辑 |
| `apps/desktop/scripts/verify-macos-signature.mjs` 与 `apps/desktop/tests/macos-disk-image-signature.spec.ts` | 仅当同一个公证后 DMG 只读 `stapler validate` 失败同时包含 status 68、`NSURLErrorDomain`、精确 `Code=-1005` 和 `api.apple-cloudkit.com` 时重试；总计最多三次，间隔 2 秒和 5 秒 | 精确恢复默认作用于所有产品，但不重新签名、重新提交公证、staple、重试 App 验证或 `spctl`，不新增命令 timeout，也不放宽最终检查；耗尽后保留最后一次验证错误 |
| `apps/desktop/package.json`、`pnpm-lock.yaml` | 将 `@electron/notarize` 从 `2.5.0` 升级到 `3.1.2`，使用包含 [PR 306](https://github.com/electron/notarize/pull/306) staple 重试修复的上游版本。上游流程只提交一次，对同一 artifact 先执行 staple，并为所有产品最多重试三次；不增加私有 hook，也不修改 notary executor | 持续覆盖自定义 notarytool path、单次提交、staple 最多四次、非 staple 失败行为、cleanup 与原验证顺序。保留既有签名、提交、完整 `codesign`、`stapler validate`、`spctl`、ZIP 与审计顺序；平台验证由打包工作流负责 |
| `.github/workflows/insight-package.yml`、`.github/workflows/insight-publish.yml`、`scripts/insight-release/`、根发布工具依赖及锁文件 | 分离已签名 GitHub Release 构建与绑定来源的 OSS 发布；隔离发布器运行时依赖和私有签名材料；先发布不可变对象，再在单发布者串行约束下核对、替换并回读渠道指针 | 端到端绑定源码提交、仓库、工作流运行、目标、版本、摘要和签名身份；调试包不得发布，结果未知的写入必须先核对，不能覆盖重试 |
| `packages/boot/plugin-manager/src/{index,types,tools,diagnostic}.ts`、测试及包元数据 | 将默认空的必需 bundle 配置与可信产品策略合并，在执行端拒绝停用、移除、更新和替换，并检查安装别名与归档 | 保留执行端校验、manifest 事务恢复、有界归档解析及用户 registry；基线提供等价保护后才移除本地策略 |
| `packages/client/ui-plugin-manager/src/client/{presentation,locales}.ts` 及组件测试 | 为产品必需组件解释已有只读状态 | 展示状态从 Host 策略派生，保留组件内部功能开关 |
| `packages/client/ui-conversation/src/client/contract/input.ts`、`input/facade.ts`、`input/selected-skills.ts`、README 及强类型 Client 测试消费者 | 在实时编辑器文本上恢复已批准的 `toggleSkill`，派生 `selectedSkills`，不扫描引用、Quote 或命令内容 | 保留可见草稿语义、Session 所有权、忙碌/释放保护与局部编辑回归；同步基线后复核编辑器投影与动作签名 |
| `packages/client/ui-chat/src/client/{contract/slots.ts,chat/MessageItem.tsx,chat/register-node-renderers.ts,index.ts}`、局部测试及生成的 Client 目录 | 提供完整的 session-scoped `conversation.chat.user.message` Factory，供原生及 Canvas user/steering 行复用；既有来源装饰 chain 由 Factory 拥有 | 复用原生正文及消息操作，保持 steering、pending/echo 和记录数据语义；上游消息渲染变化后重跑真实注册的 Canvas 历史回归 |
| `pnpm-workspace.yaml`、`pnpm-lock.yaml` | 在根依赖锁和构建策略下解析 iframe 及其保留的 Motion 依赖边 | iframe 有其他明确受支持的构建拥有者后再调整 |
| `tsconfig.base.json`、`tsconfig.host.json`、`tsconfig.client.json`、`apps/web/tsconfig.json` | 将保留的插件名与 Integration Client 入口解析到源码，显式编译各面；Canvas 记录会话 Web 测试只归属 Host 程序 | 这些标识仍不属于生成的 DSH alias 时保留 |
| `scripts/check-workspace-constraints.ts` 及测试 | 强制精确私有标识、根版本、发布元数据和唯一拥有者 | 仅在上游提供同等严格产品输入规则后替换 |
| `scripts/package-dependency-policy.ts` 及其测试 | 精确分类 Host 值导出、保留工具共享 peer，并拒绝未审查的导出 | 保留共享服务 peer，不扩大为整包安全声明 |
| `scripts/npm-baseline-packages.ts` 及测试 | 从公开 npm 基线精确排除私有输入 | 发现方式变化时仍需保留发布拒绝 |
| `scripts/product-package-policy.ts`、`scripts/verify-product-use.ts` 及测试 | 标明 Insight 必需组件，不挂载到官方默认 profile | 实际产品可达性覆盖该声明后才能移除 |
| `.gitattributes` | 在 Git 暂存与检出时保留两份上游 Canvas HTML 的原始字节 | 防止换行转换破坏源码回放 |
| `package.json`、`.gitignore` | 提供源码回放和 `dev:insight` 快捷入口，保留公开画布路由配置、iframe 的真实 `legacy/src/lib` 源码，并忽略生成输出 | 在这些产品入口和生成输出仍被使用期间保留 |
| `scripts/verify-application-entrypoints.ts` | 按原有归属分类保留的 Memory 数据同步 worker 与技能辅助脚本 | 对应脚本退役时再移除分类 |
| `scripts/persistence-schema.ts` 及其测试 | 保留引用 Host 项目的 TypeScript 声明根，不把允许引入的 JS 当成 TypeScript 根文件 | 引用包可能包含 JS Host 输入时保留 |
| `docs/config-catalog*`、`docs/event-producer-consumer*`、Client 插槽目录及组合参考包清单 | 为私有输入重新生成声明和参考 | 从源码生成，不手改生成内容 |
| `docs/persistence-catalog*`、`docs/persistence-schema.json` | 描述两个仅含信息的画布消息来源新增 | 保留新增确认记录，不改接受的历史记录与写入版本 |
| `packages/README.md` 及配对文档、`docs/subsystems/README.md` 及配对文档 | 链接新组并说明私有产品归属 | 随包组一起维护 |
| `scripts/translation-pairing.manifest.json`、`scripts/verify-repository-references.ts` 及其测试 | 仅冻结的 `docs/insight/history/` 保留原始语言和提交证据；相邻目录及组织 URL 限制继续检查 | 用户明确批准的 P6 文档接入；现行文档仍双语维护，目录只存历史，原始及迁入摘要记录在导入清单中 |
| `scripts/verify-package-paths.ts`、`scripts/verify-concrete-terms.ts` 及其测试 | 仅已封存的 Shell 快照保留旧仓路径和原始字段名，不将历史证据当作当前 DSH 源码 | 用户单独批准的补充；相邻目录和现行文档继续检查，快照文件集合与字节由引用门禁验证 |

## 新增集成的拥有者

`apps/desktop/src/insight-updates.ts` 和 `insight-update-fetch.ts` 均为 Insight 新增文件，不存在于导入的官方基线。Electron 适配仅在禁止重定向时补齐响应缺失的 URL；共用更新读取器及其校验保持不变。接线测试和真实 Electron 本地服务回归用于后续 Electron 升级验证，不增加官方 Main/coordinator API 改动。

Insight 包负责凭据通道、必需 bundle 清单、Host 环境策略、更新状态机、候选元数据和更新状态转换。Desktop 注册该通道，并将产品协调器适配到唯一 updater 实例和上游原生事件。官方 Host 进程和更新协调器保持不变。

精确私有包清单位于 [insight-package-policy.ts](../../scripts/insight-package-policy.ts)。[Insight 产品集成](architecture.zh.md) 说明运行时归属、源码快照与平台技能。[Desktop Integration 包](../../packages/insight/desktop-integration/README.zh.md) 负责认证与账号进程行为。每个固定业务包的 `upstream.json` 和 `patches/insight` 下可回放差异记录引入源码及本地适配。

Desktop Integration 包也负责已签名更新发现、本地投放状态、内测确认和渲染器安全更新操作。Desktop Main 拥有唯一的 electron-updater 实例和原生窗口适配器。[Insight 发布脚本](../../scripts/insight-release/README.zh.md)负责产物 manifest、GitHub 来源验证、签名、单一发布者的写前核对与写后回读，以及相互独立的正式版和内测版发布格式。

Insight 技能中心拥有平台技能安装和展示。它在每个账号本地存储已提交的安装版本，不再向产品加入根同步技能目录。

[画布来源确认记录](../persistence-changes/2026-12-14-insight-canvas-attribution.zh.md) 记录读者兼容性，不改变 Session 写入版本，也不迁移用户数据。 [旧基线记录](../persistence-changes/insight-v0.2.2/2026-10-28-insight-canvas-attribution.zh.md)和同目录的两份原图字段变更记录保留了 0.2.2 分支的声明及完整类型快照。

<a id="baseline-synchronization"></a>
## 基线同步

DSH 运行时基线为 [`dsh-v0.3.0-rc.2`](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.2)。七个私有工作区包跟随 DSH 运行时版本，Insight 安装包使用独立的产品版本。

逐项对照引入的基线，只有替代实现保留表中的产品选择、登录顺序、账号隔离、凭据限制、发布标识与发布保证后才删除本地改动。既有官方文件变化时更新本记录，私有包内部改动由包文档、来源记录和 Git 历史追踪。

解决冲突后，运行 `pnpm run insight:upstream-diff --base <同步前的本地版本>`。脚本通过共同祖先计算上次差异，默认使用根包版本对应的官方标签，可以用 `--upstream` 指定其他版本。`current` 列出修改或删除的官方文件，`added` 和 `removed` 分别列出新增和退出清单的路径。目录迁移可能同时出现在两组中。加上 `--check` 后，出现新增路径时命令会以非零状态退出。

`scripts/insight-package-policy.ts` 集中定义产品包、Host 依赖和文档目录。`apps/desktop/scripts/insight-package-target.ts` 选择打包版本与开发选项。[Insight Desktop 集成](../../packages/insight/desktop-integration/README.zh.md)负责迁移前备份和 YAML 别名隔离。App Boot 在加载和导出配置时为自动电脑操作保留延迟求值和各 profile 的开关。Config Editor 将未由 Home 指定的开关写回当前 profile，避免影响共用 Home 的其他 profile。

Insight Desktop bundle patch 为图片归一化设置 4096² 像素和 50 MiB 上限，`dev:insight` 也使用该配置。Host 启动前，持锁的 profile 准备过程补齐已保存的 profile 和账号 Home 覆盖中缺失的字段，保留显式值和 YAML 语义；没有覆盖时继承 bundle 默认值。独立官方 Web 和 CLI profile 使用上游默认值。配置约定见 [Desktop Integration](../../packages/insight/desktop-integration/README.zh.md)。Insight 打开账号既有的 `harness` 目录。[产品组件清单](../../scripts/insight-package-policy.ts)列出随客户端更新的七个受保护 bundle。升级前请备份账号数据。旧版读取器拒绝新版的 [side](../persistence-changes/2026-11-20-side-session-origin.zh.md) 和 [rewind](../persistence-changes/2026-12-03-session-origin-rewind.zh.md) Session 来源，因此回退后不能保证读取这些来源创建的会话。

## Host 值依赖分类

`createUserMessage`、`BlockAssembler` 和 `domainTable` 是精确的安全 Host 导出，返回结构值或持有调用方局部状态，不要求消费者共享服务构造器或模块状态。Canvas 与 Prompt 声明对应的运行时依赖边，`defineTool` 保持共享 peer，因为它的参数失败必须保留 Host pipeline 识别的错误类身份；这些 provider 的其他导出保留现有分类。包含这些新增项的 PR 必须按 `scripts/package-dependency-policy.ts` 要求，在醒目的 Host 依赖分类专节披露。

托管网关共享 `dsh-llm` 的 `LlmAdapter`、`LlmError` 和 `resolveImageAttachmentAccess`，`dsh-llm-deepseek` 的 `resolveAdapterOptions`，以及 `dsh-llm-pi-ai` 的 `PiAiAdapter`。网关使用公开 Pi AI API 构建提供方配置，并通过账号服务获取每次请求的凭据。

## 必要性与实现选择

产品要求已经确认，具体实现仍是维护取舍。下表区分必须保留的行为和当前共享扩展。固定比较与逐文件提交证据保留在[进入 P6 前的审阅清单](history/shell/analysis/2026-11-02-dsh-insight-p6-preflight-review.md)，当前文件变化仍以实际 Git diff 为准。

| 要求 | 原有扩展点为什么不够 | 决定及代价 |
| --- | --- | --- |
| 业务 Host 前登录并复用旧账号 Home | Host 插件无法控制 Host 启动前的 Electron 生命周期，也不能拥有原生加密凭据 | 保留 Main/Host 接入，不另建 launcher 或客户端。Main 接线是实际同步后再评估的维护成本，不据此提前建立框架 |
| 托管模型认证 | 上游 Pi AI 包未公开 profile 和认证 helper | 使用公开 API 构建 Insight 提供方配置，通过账号服务获取每次请求的凭据 |
| 必需组件 | 默认安装或界面禁用无法阻止 Host/工具/API 删除和替换，旧 profile 配置可能覆盖普通 bundle config | 保留执行端保护和 Insight 持有的产品清单。当前拒绝无法识别包身份的安装来源，包括超限本地归档，属于需单独取舍的产品限制 |
| 与 Shell 一致的技能选择 | 整段替换草稿会丢失原子引用、引文或摘录，既有公开动作无法安全切换任意位置技能 token | 保留已批准的 toggleSkill/selectedSkills 扩展；代价是共享输入 API 引入技能概念，上游改变编辑器投影时需复核 |
| Canvas 历史节点引用 | 来源装饰链只能增加呈现，无法在保留完整原生消息行的同时替换带标签的正文 | 保留完整消息 Factory，避免 Canvas 复制原生消息行。来源链拥有者变化属于共享语义变化，需要回归覆盖 |
| 签名 OSS 发现与唯一 updater | 内置来源选择无法将 Insight 已验证 metadata 和渠道决定绑定到现有更新候选 | 在串行协调器中保留 custom provider 和目标绑定，保持下载/安装分别授权及生命周期归属 |
| 品牌、平台技能与旧安装连续性 | 产品身份、账号本地平台技能存储、运行时闭包和 NSIS 路径检查由 Desktop 打包与产品服务拥有 | 保留产品输入和当前用户兼容，不恢复全局安装支持或已删除的 qualification 阶段 |
| macOS 构建稳定性 | 实际遇到的 staple 与公证后 ticket 验证失败属于不同阶段 | 保留已验证的依赖升级和有界只读验证重试。两者不属于 Insight 业务功能，也会影响官方构建 |

## 基线更新的影响

产品开关只能限制运行行为，不能消除源码、依赖或语义耦合。上游改变 Main、Host 启停、更新协调、消息 Factory、编辑器投影、插件安装或打包布局时，需要人工复核。Git 合并无冲突不等于验收通过。

公证依赖从 2.5.0 到 3.1.2 属于 SemVer 跨主版本升级，应按共享构建依赖升级处理，不能只称为补丁维护。它处理 staple 重试，本地 CloudKit 规则处理更晚的 DMG 只读验证；替代能力保留对应阶段行为后，才移除各自本地差异。

合并基线前保留已知可用的提交点。阅读上游对相关所有者的变化，用包管理器协调锁文件，从源码重新生成目录。按受影响消费者执行定向行为和记录会话检查；运行时布局或安装器变化时使用真实制品验证。

[后续事项](follow-ups.zh.md)保留插件来源策略、平台反馈和历史检查债务。必要行为的证据继续保留；上游替代及其实际消费者验证后，再移除本地接入和专属测试。

## 开发备注

无。
