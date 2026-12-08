---
description: "Insight Desktop product events sent to a configured OTLP collector."
kind: "package-bundle"
---

# @insight-ai/product-analytics

English | [中文](README.zh.md)

## Summary

Insight Desktop can send approved product events to a configured OTLP/HTTP collector. The bundle is included in the Insight profile, with collection disabled by default.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

The [bundle configuration](cordis.patch.yml) reads these environment variables at startup. Desktop supplies `INSIGHT_DESKTOP_VERSION` from `desktopProduct.productVersion`.

| Variable | Purpose |
| --- | --- |
| `DSH_INSIGHT_ANALYTICS_OTLP_URL` | Full HTTP(S) logs URL, including `/v1/logs`. |
| `DSH_INSIGHT_ANALYTICS_AUTHORIZATION` | Complete HTTP authorization value, such as a Basic authorization header. |
| `INSIGHT_DESKTOP_VERSION` | Insight product version reported as `service.version`. |

The bundle enables collection only when both `DSH_INSIGHT_ANALYTICS_OTLP_URL` and `DSH_INSIGHT_ANALYTICS_AUTHORIZATION` are non-empty. If either is unset or empty, collection is disabled and no exporter is created. When both are supplied, the endpoint, authorization and product version must pass validation at load. There is no fallback to an upstream collector. Inject credentials through the local deployment environment and never commit them or place them in logs.

Host and Client plugins can inject `insightAnalytics` and submit an approved event with an optional Unix-millisecond timestamp:

```text
ctx.insightAnalytics.track('model_switch', { switch_from: 'provider/model-a', switch_to: 'provider/model-b' })
```

The event types are exported from `@insight-ai/product-analytics/types`. `InsightEventMap` can be extended through declaration merging; Remote validators and descriptors must also be regenerated when the wire event set changes. The Client compatibility service accepts existing `productAnalytics` calls and forwards only `model_switch`. The Insight profile keeps the upstream account and analytics services disabled.

Each event receives `log.record.uid` at creation and `schema_version=1`. The Client reads the existing account summary once and adds its `userId` as `user_id` when available. Host callers may supply `user_id` with their event attributes. `config.includeUserId` defaults to `true`; set it to `false` to omit `user_id` from all exported records. Callers must exclude message contents, credentials and other sensitive values.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Client sends approved events over the authenticated Remote. The Host checks the live policy again and creates an independent ordinary-event channel through the shared OTel service on first accepted submission. Additional automatic collection can subscribe to existing capability events inside this bundle.

</details>

<a id="model-experience"></a>
## Model Experience

None, as this bundle only exports approved analytics events.

#### KV Cache effect

None; analytics does not change model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Collection stops accepting new events when disabled. The Client fails closed while its policy connection is unavailable and does not replay events after reconnection. Already queued events can still be sent.
- Missing account information or a failed account lookup prevents automatic user attribution; events retain any explicitly supplied `user_id` and are still submitted. The account summary belongs to the current Desktop account lifetime, which ends on sign-out or account switching.
- Delivery is asynchronous and best effort. The queue is in memory, so network failure, overflow, process termination or the default two-second shutdown deadline can lose events. Submission does not acknowledge collector acceptance or warehouse insertion.
- Skill loading and turn outcomes have no automatic collection in this bundle. The bundle does not provide a persistent queue.

<a id="dev-note"></a>
### Dev Note

None.
