---
description: "Private Insight product components and fixed community sources used by the Insight desktop distribution."
kind: "package-group"
---

# insight/ — Insight desktop components

English | [中文](README.zh.md)

## Summary

This group keeps the private Insight Desktop components delivered with the Insight profile. Desktop loads the product bundles on startup and retains them through recovery. Each component owns its internal feature switches.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

The components belong to one Insight product distribution.

| Package | Role |
| --- | --- |
| [desktop-integration](desktop-integration/README.md) | Login, account-isolated Home, managed models, product settings, and workspace branding |
| [plugin-center](plugin-center/README.md) | Private library for installing, updating, and repairing the separately distributed Insight plugin center |
| [canvas](canvas/README.md) | Canvas tools, result presentation, and its embedded business page |
| [media-upload](media-upload/README.md) | Approved attachment uploads to OSS and authenticated image-layer generation tools |
| [session-share](session-share/README.md) | Session sharing confirmation, encrypted snapshots and a standalone viewer |
| [memory-evolve](memory-evolve/README.md) | Fixed memory, skills, and task-management source |
| [prompt-enhance](prompt-enhance/README.md) | Composer prompt enhancement |
| [product-analytics](product-analytics/README.md) | Product event policy, existing interaction adapters, and authenticated OTLP delivery |
| [skill-center](skill-center/README.md) | Account platform skill installation and discovery |
| [builtin-skill-extensions](builtin-skill-extensions/README.md) | Supplemental guidance for built-in Office workflows |

<a id="related-documentation"></a>
## Related documentation

- [Insight architecture](../../docs/insight/architecture.md) — product ownership and source synchronization
- [Baseline integration record](../../docs/insight/baseline-changes.md) — existing official file changes
- [Application architecture](../../docs/architecture.md) — profile and bundle composition

- [Generated account API](../../docs/subsystems/insight.md) — generator-owned service reference

<a id="dev-note"></a>
## Dev Note

None.
