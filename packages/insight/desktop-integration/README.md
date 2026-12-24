---
description: "Insight Desktop authentication, account-isolated DSH Home selection, safe Main-to-Host credentials, workspace branding, and sign-out lifecycle for maintainers of the private desktop distribution."
kind: "package-bundle"
---

# @insight-ai/desktop-integration

English | [中文](README.zh.md)

## Summary

Insight Desktop uses this private bundle for product branding, authentication before Host startup, one account-scoped DSH Home, a Host-only credential service, a managed model gateway, signed-in account settings, and signed update policy. The Insight profile adds it during startup and profile upgrade, and restores it during plugin recovery. The official Desktop profile does not include it. The Insight application owns this private bundle's version and initial activation.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Business services](#business-services)
  - [Model permission checks for DSH upgrades](#model-permission-checks-for-dsh-upgrades)
- [Desktop updates](#desktop-updates)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### Product-owned activation

The Insight application adds `@insight-ai/desktop-integration` to its account profile after authentication selects a safe Home. Profile preparation adds a missing declaration to an existing account profile, and plugin recovery retains the bundle while disabling other third-party bundles. The package is private and has no standalone installation path; the official Desktop composition remains unchanged.

When a Desktop profile selects or depends on the retired Computer Use bundle, Insight saves the original `package.json` and `cordis.patch.yml` in a private `.insight-cua-profile-backup.json` in that account’s Desktop profile before initialization. Only a selected bundle migrates the enable switch. The migration isolates shared YAML anchors and defers `!!js` evaluation until load. Migration leaves the account’s Home preferences for Computer Use intact. A missing Home switch inherits each profile’s own setting, including an explicit opt-out.

The first backup stays local and may contain credentials. Backup failure or an invalid backup stops preparation while the legacy reference remains. To restore the settings, quit Desktop, save the current files separately, then write the decoded `manifest` and `patch` strings back to their respective files. A `null` patch means the file was absent. Remove the patch in that case. Restoring configuration does not restore Sessions or installed dependencies. Delete the backup when recovery is no longer needed.

Packaged Insight selects its service environment from validated application metadata before authentication. The isolated [test installer](../../../apps/desktop/packaging/README.md#configuration-and-local-builds) uses the test gateway and persistent test authentication partition; the ordinary package uses production. Development uses the test gateway with a nonpersistent partition.

### What you get

Before a Host exists, the native login window retains the Insight brand panel, interactive dot field, and SMS/password forms, with consent links, credential restoration, and account-scoped Home selection. The window stays hidden while saved credentials are restored; successful authentication and Home preparation enter the workspace directly, while unavailable credentials or Home admission failures show the existing login or recovery surface. Desktop Main keeps the credential in encrypted Electron storage for packaged builds and exposes only renderer-safe login state. Bundled service and privacy documents open inside the login window with fixed header and footer controls, a scrolling reading area, Escape dismissal, and focus restoration. Reading or closing a document does not accept it or submit authentication.

After the workspace opens, the bundle fills the sidebar and conversation hero brand occupants with Insight artwork, adds the avatar and account menu with learning center, handbook, settings, and sign-out actions to the sidebar footer, and mounts `ctx.insightAccount` in the Host. Learning center appears above the handbook; both open their pages in a new window and close the menu. Trusted Host plugins can request the current access token through bounded, cancellable child-process IPC. The browser receives the display name, masked phone, avatar URL, account identifier when available, product/runtime information, and sign-out operation; it never receives the access token.

By default, Insight Desktop on macOS and Windows requests a system notification when a task finishes, fails, or needs approval outside the focused conversation. The Host skips cancelled turns and subagent results. Only the title and body go to the operating system. The app keeps the session ID locally in memory for click navigation and clears the reminder when you open the session or sign out. These notices omit conversation content. Disabling notifications in system settings leaves tasks and approvals available in the app.

Trusted Host plugins can import the event types from `@insight-ai/desktop-integration/host` and call `ctx.emit('insight/notification', { sessionId, title, body })`. Supply single-line text suitable for the lock screen. The title and body accept up to 128 and 512 UTF-16 code units respectively. A new reminder replaces the previous one for that session. The workspace reports only approval identities and status so the Insight plugin controls their display text.

The sidebar, conversation hero, login, and update windows share `src/client/assets/brand-mark.svg`: a white Insight mark on a rounded blue tile with fixed color and spacing in both themes. Desktop application icons in `resources/branding/` use the same artwork. The expert-skill control uses the Shell four-point outline mark. Account entries keep a provided avatar image; otherwise they show the first trimmed display-name character on a blue badge, falling back to “因”. The collapsed sidebar keeps the same account menu.

The sidebar More menu offers plugin creation; the Plugins entry opens plugin management. The conversation View menu retains folded Views and plugin actions. The right-sidebar Start page has no plugin-management menu.

Settings opens only from the account menu. The `settings.launcher` occupant forwards requests to the existing settings shell without rendering a separate sidebar button. Insight hides the official model API Session-log upload control, defaults `session-log-deepseek.enabled` to `false`, and disables the official Desktop remote configuration service.

The native update window uses the same regular checks as the background schedule: stable applications check signed stable releases; prerelease applications also check candidates when no stable update is available. Clicking its Insight mark five times within three seconds opens a native risk confirmation and, after approval, performs one explicit candidate check. Discovery does not download, and download does not authorize installation.

-----

The `@insight-ai/desktop-integration/client` entry exports `usePageView` for Insight components to observe committed visibility through the shared [product analytics policy](../product-analytics/README.md#use-this-package). Callers supply their existing open or active-tab state and an optional private object identity; the hook owns display deduplication and document-visibility listeners.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Desktop Main selects the Insight product before Electron reads `userData`, completes login, validates the account Home, and then starts one Host with an immutable account context. The standalone login surface is exported as `@insight-ai/desktop-integration/client/login`, and its stylesheet is exported under `@insight-ai/desktop-integration/client/*.css`; both stay on the Client compiler face. The bundle patch disables the upstream account UI and notifications and the official brand occupants only in the Insight profile. The official product starts with its existing profile and account composition.

This package is both the selected profile bundle and the owner of its Host plugin. Its `cordis.patch.yml` must mount that plugin as `./lib/index.js`; bundle patch parsing anchors the relative path beside the patch file. DSH runtime package lookup excludes a selected bundle package itself, so the row must never use the self-package name `@insight-ai/desktop-integration`. This is a package-resolution requirement, not a Loader ordering requirement.

Main uses the login environment resolver to select the service environment, starts telemetry before login, and passes the environment and product version to the Host at startup. This package owns the required bundle roster and prepares the product-specific Host environment after login-shell resolution; Desktop supplies the native paths and account values. Desktop login and Canvas Host resolve their gateway origin from the same [service configuration](src/shared/service-environment.ts).

When `DSH_INSIGHT_ANALYTICS_OTLP_URL` and `DSH_INSIGHT_ANALYTICS_AUTHORIZATION` are configured, Main records app launch, update download initiation, and installation confirmation. It samples Main process RSS and records the first workspace window display, unexpected Renderer and child-process exits, and a prior Main run whose process is confirmed absent. Only `crashed` and `oom` increment the crash count; other unexpected terminations produce a runtime record with unknown classification. Exit reasons describe the observed process result, not necessarily the application cause. Product and runtime version are included at launch when available. Window subscriptions are detached when the window closes, using references retained before native window destruction. Sender settings and export behavior belong to [product analytics](../product-analytics/README.md).

`DSH_INSIGHT_ANALYTICS_MAIN_MAX_PENDING` sets the positive integer limit for Main observations awaiting sender startup; its default is 2048. A full buffer drops further observations. Main keeps per-process running markers and reports a missing prior process as an unclean exit with unknown cause. Concurrent instances can report the same prior exit, and PID reuse can prevent its detection. Normal disposal removes its own running marker before asynchronous sender shutdown. The existing synchronous Desktop disposal does not wait for export, so tail observations may be lost. Main removes a recovered marker after attempting to enqueue its observation.

The Host service validates request and response fields, provides tokens and authenticated account facts through the same IPC channel, limits concurrent requests, applies a deadline, and cancels pending requests when the caller aborts or the IPC channel closes. The Insight credential channel implements the upstream Desktop Host channel through a minimal IPC interface and accepts requests only from the current Host child; shutdown or replacement discards late responses. Sign-out revokes new account access, hides the workspace, stops account-owned resources, clears authentication, and relaunches into the login gate only after shutdown completes.

Each model attempt sends a fresh random `traceid` request header. Diagnostics retain the same `traceId` for failed attempts except cancellation and model access denials. The Gateway can correlate each attempt using its request header.

Non-cancelled Gateway failures retain a redacted diagnostic in their existing Session-visible LLM failure message. It distinguishes Main account-token retrieval from model request or stream failures and includes only structured source, code, errno, syscall, or HTTP-status facts when available. It excludes credentials, headers, prompts, request and response bodies, URLs, and Session identifiers. PiAi may discard an upstream cause, so a generic transport failure cannot always be narrowed further.

Update discovery verifies an Ed25519-signed rollout, release or target manifest, updater metadata, target identity, version, size, and SHA-512 before the Desktop adapter creates an electron-updater custom provider. Desktop Main owns the only updater instance across login and workspace startup. The renderer receives status and fixed actions, but no feed URL, local path, signing key, or trusted artifact identity.

The bundle patch sets image normalization limits to 4096² pixels and 50 MiB for the Insight Desktop profile, including `dev:insight`. Before Host startup, Desktop profile preparation holds its existing lock while `InsightImageConfiguration` fills missing normalization fields in saved `attachment-local` overrides in the profile and account Home patches. Explicit values, JavaScript expressions, comments, and alias behavior are preserved, and updates are written atomically; absent overrides inherit the bundle defaults. Independent official Web and CLI profiles retain upstream defaults.

The Insight client registers `conversation.hero.headline` with eight localized headlines and no preview badge. An explicit `headline` prop takes precedence; unloading the occupant restores the official headline and badge.

### Source map

| File | Role |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | Insight-only Host and Client composition changes |
| [`src/desktop.ts`](src/desktop.ts) | Main-process authentication, credential channel, account scope, Home preparation, required bundles, and Host environment exports |
| [`src/protocol.ts`](src/protocol.ts) | Renderer-safe Desktop APIs and validated parent/Host IPC messages |
| [`src/host/`](src/host/) | Host-only `ctx.insightAccount` provider and managed Gateway adapter |
| [`src/client/`](src/client/) | Workspace brand and account-footer occupants |
| [`src/desktop/update/`](src/desktop/update/) | Signed rollout verification, candidate and asset identity, serialized product update state, metadata and state conversion, and durable local choices |
| [`src/client/update/`](src/client/update/) | Renderer-safe native update-window presentation |

</details>

-----

<a id="business-services"></a>
## Business services

[`InsightHttpClient`](src/shared/http-client.ts) binds each service to its HTTPS base URL. It reads the current account token for each request. Insight requests omit `X-insight-Biz-Line`. Login can proceed without a token. A service can adapt the default `token` header through `prepareHeaders`. The model SDK handles its own authentication with the same token source. Direct OSS transfers and CDN downloads omit these headers.

The client rejects redirects and never retries a request. `InsightRequestNotSentError` identifies failures before dispatch. After dispatch, each service determines whether the operation succeeded, failed or has an unknown outcome.

The Host account service exposes a noncredential hash of the Main-selected account Home. Image-layering tasks bind this scope to their Session record and refuse recovery after an account switch; it does not expose a token or raw account ID.

Use the model picker in the composer or the `/model` command to choose a Session model. At workspace startup, the Host fetches `/v1/models` with the signed-in account and keeps a saved preference that supports tools and streaming, or selects the first model with both capabilities. A failed directory request or a directory without such a model prevents the workspace from starting; check the account and network, then retry. [Model picker](../../client/ui-model-selection/README.md)

The Gateway supports `openai-completions`, `openai-responses`, and `anthropic-messages`; it validates the declared compatibility settings for each protocol before publishing the model directory. The Gateway accepts integers from 1 to 50 for `imageOffloadCountQuantum`. Saved profiles that omit this field use the bundle default of 10 without rewriting the profile or changing the selected model. The Gateway supplies each model's ID, name, aliases, context window, output-token limit, input and output modalities, reasoning efforts, API, compatibility settings, tool and streaming support, and mock status. The picker hides aliases and marks mock models with `[Mock]`. Requests using an alias send its current model ID. The Host caps output tokens and rejects requests requiring unsupported streaming or tools. All models share the desktop request image budget. The Gateway applies any model-specific image count limit after it receives the request.

Each model may declare `default_reasoning_effort`, which must belong to its `reasoning_efforts`. The picker displays that level instead of `Default`, and requests without an explicit effort use it. Omission preserves provider-default behavior and the `Default` choice for models with reasoning levels. An invalid default rejects the directory without replacing the last successful directory.

The picker and `/model` share the signed-in account's directory in Gateway order. The Host loads the directory at sign-in and refreshes it immediately on a confirmed access denial. Set `modelCatalogRefreshSeconds` in `cordis.patch.yml` to a whole number of seconds from 1 to 2147483. The default is 300 seconds. Profiles with only the old `modelCatalogRefreshMs` field use this default. A failed refresh preserves the last valid directory with denied models removed. A new Session uses the saved model and effort while available, otherwise the first tool-capable streaming model. The saved preference remains intact. A recorded Session selection stays fixed until the user chooses another model.

The Gateway checks each actual request. For a selection missing from the directory, the Host resolves historical aliases and uses `POST /v1/models/check-access` when needed. Only a 403 marked `X-Insight-Model-Access: denied` confirms a model permission denial. The composer keeps unsent drafts and attachments while the user picks another model. If the prompt was already admitted, the conversation retains the submitted history. Select another model and continue manually. The Host never resends the prompt or recreates the draft automatically.

DSH may check an explicit subagent model or image capability before queuing input. After a denied turn, an inactive subagent with an empty inbox can switch models directly. If unprocessed input is still queued, DSH preserves it and rejects the switch with `CONTINUATION_UNAVAILABLE`. Resume the subagent to process pending input before switching. The plugin never wakes the subagent or clears its inbox automatically.

<a id="model-permission-checks-for-dsh-upgrades"></a>
### Model permission checks for DSH upgrades

When merging an upstream release, compare each DSH interface with its Insight caller. The Gateway authorizes each request. The desktop relies on these interfaces to update available models, prompt for a new selection, and preserve conversation content.

| DSH entry point | Insight caller | What to verify after an upgrade | Regression tests |
| --- | --- | --- | --- |
| `streamSimple` and `onResponse` in [`PiAiAdapter`](../../llm/llm-pi-ai/src/adapter.ts) | [`trackGatewayResponse`](src/host/gateway-response.ts) | Preserve the original callback and read the final status and headers separately for each request. Across all three protocols, only a 403 marked `X-Insight-Model-Access: denied` signals lost access. An ordinary 403 must leave the model visible. | [Concurrency and retries](tests/gateway-response.spec.ts), [protocols and denials](tests/model-gateway.spec.ts) |
| [`llm/models-updated` forwarding](../../api/remotes/src/remote-events.ts) and [client subscription](../../client/ui-model-selection/src/client/service.ts) | [`notifyAccessChange`](src/host/model-gateway.ts) | Both the picker and `/model` must reflect catalog changes. A confirmed denial immediately removes the model and its aliases. A late response from an earlier poll must not restore them. | [Host refresh](tests/model-gateway.spec.ts), [picker refresh](../../client/ui-model-selection/tests/browser-plugin.client.spec.ts) |
| [`modelDirectories.directoryFor`](../../client/ui-model-selection/src/client/service.ts) and [directory state](../../client/ui-model-selection/src/client/directory.ts) | [`syncSelection`](src/client/model-access.ts) | Ask the Host about the Gateway model in `current` only when `status` is `ready` and `routable` is `false`. A loading directory, historical alias, or failed lookup alone cannot establish denial. | [Directory and aliases](tests/model-access.client.spec.ts) |
| [`connection.rpc.handle` and `call`](../../client/connection/src/rpc.ts) | [Host registration](src/host/index.ts), [client query](src/client/model-access.ts), [channel constants](src/shared/model-access.ts) | Only the workspace owner may call `access` on `/insight-models`. Block sending only on a successful RPC result of `denied`. Ignore late replies to cancelled checks after a model switch or Session close. | [Caller identity](tests/model-gateway.spec.ts), [cancellation and late replies](tests/model-access.client.spec.ts) |
| [`conversation.blocks`](../../client/ui-conversation/src/client/input/blocks.ts) | [`syncBlock`](src/client/model-access.ts) | Block sending per Session while keeping the draft, attachments, and picker available. When access returns or the user selects an available model, clear only the block this plugin set. | [Composer and Session isolation](tests/model-access.client.spec.ts) |
| [`PreparedAdapterCall`](../../llm/llm/src/index.ts) and the [Agent loop](../../core/agent-loop/src/agent.ts) | [`prepare` and `streamWithLifetime`](src/host/model-gateway.ts) | Verify that `prepareCall` runs before the loop records `user/message` and calls `stream`. Return a denial for queued input through the stream. Throwing earlier can lose the message and image. Changing models must not resend the prompt. | [Image history and manual continuation](tests/model-access-session.spec.ts) |

**Desktop integration check.** The tests above simulate the Gateway or remote events. In the test environment, open an Astra Session and a DeepSeek Session with the same account. Leave a draft with an image in the Astra Session. Revoke Astra access for that account. After the catalog refreshes, verify that both lists hide Astra and only the Astra Session prompts for a new model. Select DeepSeek and confirm that the draft and image remain and no new inference request starts until the user sends the message.

**Send before the catalog refreshes.** Restore access and wait for Astra to reappear. Select Astra, revoke access again, and immediately send a message with an image. If the message entered the queue, verify that `MODEL_ACCESS_DENIED` immediately removes Astra from the list and that history contains the message and image exactly once. Check subagents with explicit and inherited models, distinguishing rejection before admission from failure after admission. For an inactive subagent with pending input, check the switching restriction against the [subagent continuation tests](../../subagent/subagent/tests/continuation.spec.ts).

### Enterprise search and skill proxy

The Host mounts an Insight enterprise search provider through DSH's public Web registry. Each search sends the current Insight account token as `Authorization: Bearer` and `x-api-key` to the enterprise Gateway's `/messages` endpoint. The provider’s `authorize` callback accepts only the configured Gateway endpoint and forwards the search cancellation signal to the token request. Shutdown unregisters the provider, aborts admitted work, and waits for it before the account service is released.

Installed platform skills call a loopback proxy through an account-local descriptor at `$DSH_HOME/skill-proxy/connection.json`. The descriptor has a one-launch capability and contains no account token. The proxy accepts only capability-authenticated JSON POST requests, forwards only the fixed Insight skill service route, streams NDJSON with backpressure, and removes only the descriptor it owns during shutdown. It uses the bundled primary-runtime Node binary selected by Desktop Main. Admission bounds are eight active requests, 16 MiB buffered request bodies, and a 1,250-second request deadline. A transport or stream failure after forwarding is reported as an unknown outcome and is never retried automatically.


-----

<a id="desktop-updates"></a>
## Desktop updates

Insight uses product version `1.0.9` as its migration baseline. Product versions remain independent from the embedded DSH runtime version. Candidate and Stable are channels: both accept final versions through the Shell-compatible V2 format; Candidate additionally accepts prerelease versions through V3. The released Shell reader rejects rc versions.

The packaged application contains a fixed HTTPS distribution origin and an Ed25519 public key. Stable discovery verifies one signed index containing all three targets. Candidate discovery in the current source authenticates both V2 and V3 target pointers, selects the highest version, and verifies its target-specific manifest. Only HTTP 404 means a pointer is absent; an invalid pointer or a withdrawn highest version cannot trigger fallback to an older release. Both paths bind updater metadata to one payload filename, byte size, and SHA-512 digest before the native coordinator checks or downloads it. The first native delivery disables differential download so blockmap naming cannot redirect the authenticated full payload. The dual-protocol reader is included in `1.0.11-rc.1`; [operations](../../../docs/insight/operations.md#current-delivery-state) records the published client compatibility.

Desktop Main supplies an Electron fetch adapter that fills only a missing, nonredirected response URL under `redirect: error`. The resolver still rejects unexpected URLs, redirects, invalid signatures, and mismatched payload metadata.

Regular checks prefer a stable release. A prerelease application checks candidates only after the stable check reports no update; stable applications do not check candidates automatically. The five-click candidate action stores the user's opt-in after native confirmation but performs only that one manual check. A skipped optional version is suppressed during later automatic checks. A required stable release prevents candidate checks. The Insight product coordinator owns serialized checks, candidate identity, metadata and state conversion, and separate download and install authorization. The Desktop adapter binds it to the upstream coordinator, native update events, and the sole Electron updater. The official Desktop channel selector is unavailable in Insight.

The update window keeps download progress and the explicit install-and-restart action in one place. That click approves only the selected target for the current installation attempt; approval clears on every completion or failure. With no active tasks, installation proceeds without a second ordinary confirmation. Active tasks still require approval to stop; direct coordinator entries, target changes, and mandatory policy retain their confirmations. Task inspection, locking, rejection of newly started tasks, and clean shutdown remain in force. On macOS, any required confirmation uses the same live update window, falling back to the workspace if it has closed. Windows retains the original confirmation owner while native-frame overlay adaptation is deferred. Download completion alone never authorizes installation.

Unpackaged source development does not check, download, or install client updates. Opening its update entry shows a native information prompt directing developers to an installed release; packaged applications retain update-source validation.

Rollout history, candidate opt-in, and skipped-version choices are installation-level Desktop state. Candidate protocols share the `candidate/<target>` history; the earlier `candidate-v3/<target>` history remains a read-only compatibility input. They are available before account login and do not belong to an account Home or Session history.

Release construction and OSS publication are separate operations documented by the [Insight release scripts](../../../scripts/insight-release/README.md). The package does not read publishing credentials, Apple signing material, or the update signing private key.

-----

<a id="further-exploration"></a>
## Further Exploration

- [Insight architecture](../../../docs/insight/architecture.md) — product identity, startup ordering, account storage, process data flow, and stage boundaries.
- [Insight baseline integration record](../../../docs/insight/baseline-changes.md) — official DSH files changed for the private distribution.
- [Insight package map](../README.md) — adjacent private product components and their activation status.
- [Desktop application architecture](../../../docs/architecture.md) — upstream Desktop profile, Host, and Client composition.

-----

<a id="model-experience"></a>
## Model Experience

### Account credential

#### What the model sees

Nothing directly. The `insightAccount` service supplies an access token only to trusted Host consumers and adds no prompt section, tool schema, message, or Session event.

#### Token effect

The selected Gateway model uses normal Agent request tokens. The account service adds no prompt text. The product manages model credentials and disables the Models settings page.

#### KV Cache effect

No direct effect. Account presentation and authentication state stay outside model requests.

### Tool argument recovery

#### What the model sees

When the Gateway returns completed tool arguments that fail JSON parsing, the Host retries the model request once in the same Agent step. The Session records the retry context with the tool name and parser diagnostic when available. A second parse failure ends the step before any tool from either failed attempt runs. Trajectory names the rejected tool and shows that it did not run. The outgoing Gateway request marks `canvas_node_edit` with `strict: true` after SDK serialization and preserves its parameter schema and other tool declarations. The Gateway and upstream determine whether that schema is accepted; the Host does not convert it to a strict-compatible schema.

##### Retry prompt

```markdown
The previous tool call arguments could not be parsed as JSON. Tool call "{name}": {parser diagnostic}. No tools ran in that attempt. Regenerate valid JSON according to the tool schema.
```

#### Token effect

Recovery uses one additional model request with a short context message.

#### KV Cache effect

The retry appends runtime context after the existing request history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Account Homes are reused, not transformed by selection** — Insight starts the Host from the account's existing `harness` directory, where normal DSH profile, storage, and Session writes continue. A `harness-native` directory without `harness` reports `pre-release-data`, does not create an empty fallback Home, and requires product maintenance to decide recovery.
- **Insight product UI is Chinese-only** — the login, account footer, update window, and Insight native labels do not provide locale selection or translations.
- **The bundled DSH CLI is outside the Insight product surface** — Insight does not support, adapt, or provide compatibility for bundled `dsh` installation or command entry points. This does not remove the Host, Agent shell, Memory external CLI, expert-skill scripts, or bundled Node runtime used by their existing product integrations.
- **Release and migration evidence has a limited scope** — `1.0.11-rc.1` completed three-platform CI, macOS signing/notarization, and Candidate publication. Both the published `1.0.10` reader and current reader verified its three CDN targets. Native upgrade and data-continuity feedback remains in [follow-ups](../../../docs/insight/follow-ups.md#user-and-platform-feedback). Insight Windows packages intentionally omit Authenticode; update documents and payload identity still require Ed25519 verification, size, and SHA-512 checks.
- **The Host credential service has no browser or Remote API** — only same-process Host plugins can consume it, and they receive structured failure reasons rather than Main-process diagnostics.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
