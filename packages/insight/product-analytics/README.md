---
description: "Continuous account-bound Insight Session logs and product performance telemetry."
kind: "package-bundle"
---

# @insight-ai/product-analytics

English | [中文](README.zh.md)

## Summary

Insight Desktop sends approved product events, complete committed Session events and runtime observations through OTLP Logs, and performance measurements through OTLP Metrics. The Insight profile includes this bundle with collection disabled until a collector is configured. Messages, actual model reasoning, tool arguments/results and failed attempts remain available after credential redaction. Collection does not wait for user feedback.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The [bundle configuration](cordis.patch.yml) reads these deployment settings. Desktop supplies the product version; the [Desktop integration](../desktop-integration/README.md) owns Main-process sampling.

| Variable | Purpose |
| --- | --- |
| `DSH_INSIGHT_ANALYTICS_OTLP_URL` | Full HTTP(S) Logs URL, normally ending in `/v1/logs`. |
| `DSH_INSIGHT_ANALYTICS_METRICS_URL` | Optional Metrics URL; required when Logs uses a nonstandard path. |
| `DSH_INSIGHT_ANALYTICS_AUTHORIZATION` | Complete collector authorization header; supplied by the deployment environment. |
| `INSIGHT_DESKTOP_VERSION` | Insight product version exported as `service.version`. |
| `DSH_HOME` | Account-isolated Host data directory containing the telemetry spool. |

Logs and Metrics retain trusted `user_id` when available and business fields on each observation. Environment, product version, operating system and client type appear only in OTLP Resource attributes: `deployment.environment.name`, `service.version`, `os.type` and `app.platform=desktop`. The Host reads user identity, environment, product version and platform through the existing account IPC before creating the sender. Client-supplied values cannot override these fields.

The sender captures resource and account fields before persistence and preserves them during retry and restart recovery. Export removes obsolete repeated resource fields from older queued record attributes. Main observers accept an instance-owned account callback through `bindAnalyticsAccount`; callers must return undefined immediately after account revocation. Main reads the product-selected `DSH_INSIGHT_SERVICE_ENVIRONMENT` before observations start; account binding controls only user attribution. Observations before login remain unattributed but retain that environment. Older recovered Main markers without an environment remain `unknown`. Legacy queue records retain an existing user ID but use unknown resource fields and `metadata.incomplete=true` when their original context is unavailable.

Both collector URL and authorization must be nonempty to enable the bundle. Configured endpoints and product version must validate at load; there is no fallback collector. Host configuration can override `metricsEndpoint`, `spoolDirectory`, queue/request byte limits, retry and reconciliation intervals, sampling interval, history retention and query page size. Main reads corresponding `DSH_INSIGHT_ANALYTICS_*` limits. Never commit collector credentials or include them in diagnostics.

Renderer FPS is sampled locally every `sampleIntervalMillis` (1000 ms by default). Only window P50 values strictly below `fpsThreshold` (30 FPS by default) are reported; normal windows do not make a metric RPC. Long-task counts are not collected.

The compatibility service forwards only the approved existing product events. `sidebar_menu_click` omits `position`; send and uninstall clicks are attempts, not successful outcomes. Host attribution comes from `insightAccount.getProfile()`, fixed for that account lifetime. Profile retrieval uses the same private IPC as token retrieval and does not request credentials. Client-supplied `user_id` is ignored. Collection cannot initialize without account facts; `includeUserId=false` omits automatic attribution.

Authenticated Host owners can use `recentSessions` for recent activity and genuine user-question turns, `sessionPage` for raw events or the current canonical surface, and `sessionErrors` for intermediate failures. Event payloads are redacted JSON strings; callers parse them as JSON. Pages report incomplete observations. Session continuation checks `capturedThroughSeq`; restart pagination if it changes. Runtime error history is bounded by configured retention and bytes. These are local account queries; deploying an OTLP collector alone does not create a remote warehouse or query service.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Insight composition disables upstream product and Session telemetry backends. One Insight backend continuously captures committed Session envelopes and reconciles persisted history. It preserves sequence, format, inheritance and replacement metadata instead of concatenating message strings. Archive/unarchive observations compare committed workspace state; Agent creation/resume and runtime lifetimes use existing public notifications. No Session delete event is inferred from archive or disposal.

Insight-generated Session and runtime lifecycle records omit Body; their identifiers, source, outcome and `run_started_at` remain in LogAttributes. Local running markers stay on disk for interruption recovery. Committed Session events retain their complete envelopes and content in Body, including user input, model reasoning/output and tool arguments/results, after credential redaction.

The sender redacts credentials before disk writes, fsyncs admitted records and retries unacknowledged HTTP exports with stable record identities. Large bodies use ordered base64 JSON fragments with a digest, original identity and a fragment-plan identifier. The collector groups fragments by original identity and plan, requires every index and verifies the digest before reconstructing a record, then deduplicates complete records by original identity. Canonical acknowledgement ranges grow with Session sources and sequence gaps; arbitrary-ID deduplication is bounded by history retention and bytes, so replay beyond that horizon may duplicate delivery. Metrics use OTLP histograms, gauges and counters; retried counter deltas may be counted more than once. `whenDurable` acknowledges local persistence, not collector or warehouse insertion.

</details>

<a id="model-experience"></a>
## Model Experience

None, as collection does not add model-visible messages.

#### KV Cache effect

None; collection does not change model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Policy loss stops Client sampling. Committed Session history can be reconciled; UI clicks during disconnection cannot be recovered. Disk failure or capacity rejection is reported, and Session sources retry; noncanonical clicks can be lost. Synchronous intake is not a durability acknowledgement.
- Images, file bodies and their associations are omitted. Spill references are marked incomplete because referenced content is not recovered. Only actual model-returned reasoning is captured; committed stream records do not guarantee token-by-token remote visibility.
- Agent creation is an observed notification that may later roll back. Ordinary fork parents are known only for observed UI branch events. Initial archive state is a baseline; snapshots cannot reconstruct changes while the Host was stopped. Runtime markers may miss a crash before their first write, and an unknown interruption is not a proven crash.
- Session-load timing covers only observed `loading → open`; main-window timing ends at first workspace show. Cached opens, failure timings, first-token latency and full native-crash causality are outside this coverage. Renderer metrics depend on available browser APIs.
- Queries are scoped to the local account corpus. List/error pages do not freeze a cross-page snapshot, and one very large event can still create a large response. Ordinary logs without a known Session association remain unassociated. Remote collection storage, indexing and dashboards require a separately deployed backend.

<a id="dev-note"></a>
### Dev Note

None.
