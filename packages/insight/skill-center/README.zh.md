---
description: "从侧边栏打开 Insight 技能中心。"
kind: "package-bundle"
---

# @insight-ai/skill-center

[English](README.md) | 中文

## 概述

点击 Insight 侧边栏中**插件**下面的**技能中心**，浏览官方技能和自定义技能。可以搜索当前标签页、查看技能详情，并为当前登录账号安装、更新或移除官方技能。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

页面默认打开**官方技能**，每次进入都会通过已登录账号重新请求桌面端官方技能目录接口。分类栏首项为代码生成的**全部**，后续按接口顺序展示 A 线启用分类。选择分类时，将配置中的场景和来源筛选与当前搜索词取交集。已安装但已不在目录中的技能仍可在**全部**下移除。分类读取失败时仍可浏览全部技能，并提供**重试**。页面预留滚动条空间，使长短列表切换时页头宽度和位置保持稳定。卡片根据当前账号的已安装版本显示**安装**、**已安装**或**更新**。详情弹窗在技能名称旁显示版本，并在“描述”中展示 `description` 的内容。卸载官方技能时，在详情中点击**移除**，再在弹窗中确认。安装和更新期间会显示带有**取消**操作的阻塞进度对话框。提交前取消或失败时，首次安装不留下内容，已安装版本保持不变。提交完成后即使取消请求稍后到达，仍报告成功。

**自定义技能**与专家技能选择器展示相同的用户安装项，来自账号 `$DSH_HOME/skills` 目录和共享 Agent 技能目录。点击卡片上的**详情**后可选择**删除技能**，确认后会删除该技能的安装目录或独立技能文件。删除通过符号链接安装的技能只会移除链接，保留目标文件。搜索按展示名称、技术名或简介筛选当前标签页，切换标签页时保留搜索词。读取失败时显示**重试**。此包提供中文和英文文案，其他语言使用语言注册表的回退机制。

Host 只接受 WebServer 已认证的所有者发起的目录和分类请求，撤销该连接身份时会取消未完成的请求。目录请求默认在 15 秒后超时，包含所有分页及其 JSON 正文读取。可在 `cordis.yml` 的插件配置中通过 `catalogRequestTimeoutMs` 修改这一正数毫秒预算；页面重新加载后生效。`catalogMaxResponseBytes` 限制 Host 缓冲的单个接口响应，默认 30 MiB。

搜索框后方的双手背景铺满顶部区域，并随其宽度变化重新绘制。指针扫过双手时，经过的点阵会亮起。启用减少动态效果后，双手保持静止，只有指针附近的点阵亮起。

Host 还会分别限制单个技能归档的请求时长、压缩字节数、归档条目数、解压字节数和可下载来源。默认允许从 Insight 更新桶 `https://insight-desktop-updates.oss-cn-guangzhou.aliyuncs.com` 和技能上传桶 `https://insight-gpt.oss-cn-shenzhen.aliyuncs.com` 下载。配置方式见 [config.ts](src/config.ts) 中的 `packageRequestTimeoutMs`、`packageMaxDownloadBytes`、`packageMaxEntries`、`packageMaxExtractedBytes` 和 `packageAllowedOrigins`。

移除技能会删除安装记录及该技能专属的内容目录，包括遗留版本。启动时也会清理废弃版本和空技能目录。账号共享存储目录会保留，供其他安装使用。清理失败会记录日志，并在下次启动时重试。

本包也负责输入框中的**专家技能**选择器。列表为空时，滚动区域内会显示“去技能中心”按钮，点击后关闭选择器并打开技能中心。平台预置分组包含已安装的平台技能、插件包自带技能和旧版内置技能。插件包自带和旧版条目不会归属到当前账号，也不会被技能中心修改。两个分组中具有相同可调用技术名的条目共用一个草稿引用和选择状态，加载时仍遵循现有技能优先级。

每次成功安装、更新或手动重装平台技能，都会将选中目录项的 `name` 和 `summary` 保存为安装内容中 `ui.json` 的 `displayName` 和 `shortDescription`，覆盖技能包自带的展示文案。控制字符会替换为空格，去除首尾空白，名称和简介分别最多保留 60 和 160 个 Unicode 码点；空简介会清空展示描述。选择器读取这些本地文案，不改变调用名称或模型指令。展示文案随安装一起提交；替换失败或取消时保留旧版本及其文案。已有安装在下次更新或重装时获取目录文案。

受信任的 Insight 插件可以将包内技能注册到“平台预置”，无须创建账号安装记录。同名账号安装版优先于插件版，插件版优先于旧目录副本。[媒体上传插件](../media-upload/README.zh.md)以此方式提供图像分层技能。

通过 `presetSkillIds` 配置技能技术名，可在账号界面就绪后安装默认技能。Insight 包在 [cordis.patch.yml](cordis.patch.yml) 中选择了十六个技能。自动安装在整个队列中保留一个可取消的阻塞进度浮层，结束时仅显示一次 toast；手动操作仍分别反馈结果。Host 每次账号启动只允许该队列执行一次，刷新页面不会重新尝试失败项。单个技能失败后跳过该技能并继续后续项，本轮不重试。取消或待安装列表读取失败会结束队列；未完成技能可在下次 Host 启动时补装，也可在技能中心手动安装。不会自动升级已有安装。成功安装和主动移除会记入 `$DSH_HOME/platform-skills/auto-install-history`，因此已移除的预设不会再次自动安装。从配置移除选择项不会卸载对应技能。

通过 `legacySkillDirs` 配置仍然存在的旧目录，Desktop 会自动提供原 `bundled-skills` 位置。同名调用优先使用账号安装或插件包自带的版本。旧文件仍为共享内容，应用更新依然可能移除它们；用户自行维护的技能应复制到 `$DSH_HOME/skills`，纳入账号存储。

安装、更新、移除和预置匹配均使用列表接口 `skillId` 中的技术名，并且必须与归档中的 `SKILL.md.name` 一致。接口目录标识 `id`、`skill_id` 和展示字段 `name` 不参与匹配。目录中的技术名必须唯一；技术名变化会被视为新技能。

安装记录位于 `$DSH_HOME/platform-skills/installed/<technical-name>.json`，包含 `id`（技术名）、`version` 和相对 `payload` 路径。移除历史位于 `auto-install-history/<technical-name>.json`，仅包含 `id`。内容在 `payloads/<technical-name>/` 下按版本 UUID 隔离。不迁移以 UUID 为键的开发阶段记录；重新安装前应备份并删除旧平台技能目录。

当[产品分析](../product-analytics/README.zh.md#use-this-package)允许采集时，技能中心、详情弹窗和专家技能选择器通过统一的 `page_view` 事件上报曝光。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

专家目录作为 Cordis 子插件运行，声明会话查询和工作目录依赖；其 Remote 方法与安装器读取同一个账号平台技能服务。

[包补丁](cordis.patch.yml)挂载 Host 配置和浏览器插件。[浏览器入口](src/client/index.ts)向现有侧边栏面板列表、带键主面板和专家技能输入选择器注册内容，并等待各插槽声明。侧边栏负责选中状态和折叠导航。插件注册可取消的 Client 资源提供方来读取目录接口。目录路由要求 owner Peer，Peer 被撤销时关闭活动响应，认证不可用时返回 503。Host 自行注册 `/insight-skill-center/api/skills` 和 `/insight-skill-center/api/skill-categories`，通过公共 `insightAccount` 服务获取凭证，并仅向桌面端选定的网关转发目录读取请求，以 `businessChannel=A` 和 `source=OFFICIAL` 请求 `GET /game-ai-editor-center/api/skills`，每页 50 条并获取全部分页，使用每条记录的 `skillId` 作为安装技术名，将 `summary`、`packageVersion`、`packageUrl` 和 `description` 映射到现有展示与安装字段；校验 JSON，仅保留已启用、技术名唯一且具有已发布安装包的记录，并按 `sort` 排序。分类通过 `GET /game-ai-editor-center/api/skill-categories?businessChannels=A` 读取，页面根据返回的 `filters` 和目录中的 `sceneCodes/source` 在本地筛选，始终保留官方来源限制。Host 记录每个账号已提交的平台技能版本，并在技能发现目录外准备下载内容；仅当全部文件及安装记录均已准备完成后才发布技能，更新会在替换版本提交前保留此前的已提交版本。页面通过已注册的 Client 服务读取目录与安装状态，搜索和选中状态由组件持有，并在取消操作完成后才关闭进度。输入框、按钮、弹窗行为和反馈使用 DSH 基础组件；语义主题变量跟随应用外观，包括通过 portal 渲染到 body 的浮层。Shell 浮层独立于页面承载临时反馈。卸载插件会释放注册和字典。布局根据主面板宽度适配，并避让 macOS 标题栏。

</details>

<a id="model-experience"></a>
## 模型体验

### 技能中心页面

#### 模型看到什么

在 `@insight-ai/skill-center` 中浏览或安装技能不会增加工具、模型请求或 Session 事件。安装后的技能会加入普通技能发现，并可在用户选择后加载到后续模型请求中。

#### Token 影响

打开页面不会增加模型输入 token。

#### KV Cache 影响

打开页面不会改变模型请求或缓存前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- 目录读取依赖网络、公共[账号服务](../desktop-integration/README.zh.md)提供的桌面端登录。技能名称和描述使用目录中的语言；切换应用语言只翻译控件。目录不可用时，之前安装的技能仍可按 ID 移除。
- 目录只提供技能标识和可用版本，不提供跨设备安装同步。每个账号的安装仅保留在当前设备。
- 安装记录在正常运行中以原子替换方式写入；共享原子写入器不执行 fsync，因此断电时不保证替换已持久化。下次启动会清理被中断的暂存内容。已安装元数据损坏会明确失败，需要手动修复。
- 此私有包随 Insight Desktop 分发；标准 DSH Web 配置不启用它。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护工作上下文——点击展开</summary>

没有额外的维护约束。

</details>
