---
description: "Continuous account-bound Insight Session logs and product performance telemetry."
kind: "package-bundle"
---

# @insight-ai/product-analytics

English | [中文](README.zh.md)

## Summary

Insight Desktop sends approved product events, complete newly committed Session events and runtime observations through OTLP Logs, and performance measurements through OTLP Metrics. The Insight profile includes this bundle with collection disabled until a collector is configured. Messages, actual model reasoning, tool arguments/results and failed attempts retain their content after credential redaction. Bounded memory buffering, batching and finite retries prioritize client responsiveness; delivery may be lost and does not wait for feedback.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

**Settings → General → Data management → User experience improvement program** controls collection for the signed-in account on this device. Participation defaults to on. Only the Host owner can read or change the choice. Turning it off stops renderer sampling and Host capture, clears both senders’ queues, cancels retries and requests cancellation of in-flight exports. Main may still sample locally and maintain its process markers. The sender discards those observations before admission. Turning participation back on exports only new observations. Requests already transmitted cannot be recalled. Local Session history is unchanged.

The Host atomically stores the preference and a revision in `DSH_HOME/insight-analytics-preference.json`. It grants Main permission for the current Desktop process only. Main resolves the same account directory from Electron user data, environment and account ID. It checks the revision on admission and before each request. While active it holds a marker until it has discarded pending work and aborted the current export. The Host waits up to `timeoutMillis` for that marker to disappear before confirming opt-out. If confirmation fails, the saved opt-out remains in effect. Retry reads the current choice. Unreadable preferences pause collection.

The [bundle configuration](cordis.patch.yml) reads these deployment settings. Desktop supplies the product version; the [Desktop integration](../desktop-integration/README.md) owns Main-process sampling.

| Variable | Purpose |
| --- | --- |
| `DSH_INSIGHT_ANALYTICS_OTLP_URL` | Full HTTP(S) Logs URL, normally ending in `/v1/logs`. |
| `DSH_INSIGHT_ANALYTICS_METRICS_URL` | Optional Metrics URL; required when Logs uses a nonstandard path. |
| `DSH_INSIGHT_ANALYTICS_AUTHORIZATION` | Complete collector authorization header. |
| `INSIGHT_DESKTOP_VERSION` | Insight product version exported as `service.version`. |
| `DSH_HOME` | Account-isolated Host data directory used for lightweight runtime markers and existing Session storage. |

Logs and Metrics retain trusted `user_id` when available and business fields on each observation. Environment, product version, operating system and client type appear only in OTLP Resource attributes: `deployment.environment.name`, `service.version`, `os.type` and `app.platform=desktop`. The Host reads user identity, environment, product version and platform through the existing account IPC before creating the sender. Client-supplied values cannot override these fields.

The sender captures resource and account fields when each observation occurs and preserves them during retries. Main observers accept an instance-owned account callback through `bindAnalyticsAccount`; callers must return undefined immediately after account revocation. Main reads the product-selected `DSH_INSIGHT_SERVICE_ENVIRONMENT` before observations start. The bound account determines user attribution and which preference Main reads. Observations without a confirmed account and Host permission are dropped, including pre-login launches and unassigned interruption markers.

Collection requires user participation, an enabled deployment and nonempty Logs URL and authorization. Installed Insight builds use the [packaged pair](../../../scripts/insight-release/README.md) unless the launch environment defines the Logs URL, Metrics URL or authorization. Any such override selects runtime settings alone so the packaged credential cannot follow a different URL. To disable collection, launch Desktop with an empty authorization value. This leaves local Session history and any records already sent to the collector intact. Configured endpoints and product version validate at load; there is no fallback collector. Host configuration controls queue/request limits, batch size, retry count and delay, sampling, memory history and query page size. Main reads corresponding `DSH_INSIGHT_ANALYTICS_*` limits. Defaults allow 2048 queued observations within 16 MiB and at most three export attempts, including the initial attempt. Runtime/product query history retains a 2 MiB serialized-byte budget in memory for the configured retention period; this is not an exact JavaScript heap limit. `spoolDirectory` selects the Host runtime-marker location; it does not store telemetry payloads. Never commit collector credentials or include them in diagnostics.

Renderer FPS is sampled locally every `sampleIntervalMillis` (1000 ms by default). Only window P50 values strictly below `fpsThreshold` (30 FPS by default) are reported; normal windows do not make a metric RPC. Long-task counts are not collected.

The compatibility service forwards only the approved existing product events. `sidebar_menu_click` omits `position`; send and uninstall clicks are attempts, not successful outcomes. Host attribution comes from `insightAccount.getProfile()`, fixed for that account lifetime. Profile retrieval uses the same private IPC as token retrieval and does not request credentials. Client-supplied `user_id` is ignored. Collection cannot initialize without account facts; `includeUserId=false` omits automatic attribution.

Authenticated Host owners can use `recentSessions` for recent activity and genuine user-question turns, `sessionPage` for raw events or the current canonical surface, and `sessionErrors` for intermediate failures. These queries read existing account Session storage without exporting that history. Event payloads are redacted JSON strings; callers parse them as JSON. Pages report incomplete observations. Session continuation checks `capturedThroughSeq`; restart pagination if it changes. Runtime error history is limited to the current process and configured memory/time budgets, with `runtime-history-memory-only` reported. These are local account queries; deploying an OTLP collector alone does not create a remote warehouse or query service.

Approved surface displays use one `page_view` Logs event with `page_name`, `surface` and optional `entry`, `target_id`, `source` and `option_count`. The skill picker, skill center, skill detail and Canvas tab use the shared `usePageView` hook exported by Desktop Integration. It records once per displayed surface/object, ignores attribute refreshes, and records again after closing or changing the object. Hidden-document displays wait until foreground; returning to foreground does not repeat an existing display. Collection disabled or unavailable at the display time is not replayed. Displays do not imply successful content loading or an unobscured OS window. Unknown entry sources remain `unknown`, unloaded picker counts are omitted, and custom skill names and paths are not exported. Plugin-market and market-detail displays are not collected.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Insight composition disables upstream product and Session telemetry backends. Insight observes new committed Session events directly, without enumerating or replaying historical Sessions. It preserves sequence, format, inheritance and replacement metadata instead of concatenating message strings. Archive/unarchive observations compare committed workspace state; Agent creation/resume and runtime lifetimes use existing public notifications. No Session delete event is inferred from archive or disposal.

Insight-generated Session and runtime lifecycle records omit Body; their identifiers, source, outcome and `run_started_at` remain in LogAttributes. Lightweight local markers detect interrupted runs and are removed after the detection observation is attempted; they do not retain payloads awaiting delivery. Committed Session events retain their complete envelopes and content in Body, including user input, actual model reasoning/output and tool arguments/results, after credential redaction.

The sender redacts credentials before memory admission and batches observations for OTLP export. A full queue drops new observations; exhausted retries and shutdown may discard unsent observations. Export attempts retain the captured identity and record id, but duplicates are possible. Large bodies use ordered base64 JSON fragments with a digest, original identity and fragment-plan identifier. The collector groups fragments by original identity and plan, requires every index and verifies the digest before reconstructing a record; missing fragments remain incomplete. Metrics use OTLP histograms, gauges and counters; retries may repeat counter deltas. Export failures produce local warnings without delivery-health metrics. The sender does not read or modify existing telemetry queues, ACK indexes or payload history on disk.

</details>

<a id="model-experience"></a>
## Model Experience

None, as collection does not add model-visible messages.

#### KV Cache effect

None; collection does not change model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Policy loss stops Client sampling. Events before capture starts or during disconnection, capacity rejection, retry exhaustion, exit or crash can be lost. The sender does not recover or export Session history after restart. Normal shutdown attempts a bounded final export only while permission remains valid.
- Images, file bodies and their associations are omitted. Spill references are marked incomplete because referenced content is not recovered. Only actual model-returned reasoning is captured; committed stream records do not guarantee token-by-token remote visibility.
- Agent creation is an observed notification that may later roll back. Ordinary fork parents are known only for observed UI branch events. Initial archive state is a baseline; snapshots cannot reconstruct changes while the Host was stopped. Runtime markers may be skipped at capacity or miss a crash before their first write; cleanup has a time limit, and an unknown interruption is not a proven crash.
- Session-load timing covers only observed `loading → open`; main-window timing ends at first workspace show. Cached opens, failure timings, first-token latency and full native-crash causality are outside this coverage. Renderer metrics depend on available browser APIs.
- Queries are scoped to the local account corpus. List/error pages do not freeze a cross-page snapshot, and one very large event can still create a large response. Ordinary logs without a known Session association remain unassociated. Remote collection storage, indexing and dashboards require a separately deployed backend.

<a id="dev-note"></a>
### Dev Note

None.
