---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-14-insight-canvas-attribution

English | [中文](2026-12-14-insight-canvas-attribution.zh.md)

## Summary

Records the canvas-run and canvas-process source kinds on top of the DSH 0.3.0-rc.1 message types.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Both kinds identify the producer of existing message content. They grant no authority and require no plugin for replay. The v4 reader accepts these producer names and preserves the metadata. Existing Insight and upstream messages retain their source alternatives. The writer stays at v4. The separate 0.2.2 history retains the earlier Canvas declaration and the addition and retirement of the optional original-image field. This change does not restore that field or enable older readers to interpret newer Session branches.

<a id="verification"></a>
## Verification

The v3-to-v4 attribution and JSONL source admission tests passed. The Chromium Canvas history test displayed the recorded reference, copied only the message text and verified the original event prefix after navigation.

<a id="dev-note"></a>
## Dev Note

None.
