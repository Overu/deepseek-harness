---
description: "Install, update, and repair the Insight plugin center for one desktop account using the Harness recommendation for the running DSH kernel."
kind: "package-reference"
---

# @insight-ai/plugin-center

English | [中文](README.zh.md)

## Summary

Insight Desktop installs the plugin center for the signed-in account after the Host is ready. Harness selects a release for the running DSH kernel. Users can check for upgrades in the center and retry a failed installation in Insight settings, even when the center page cannot open. Desktop ships the updater. Harness distributes the center itself as `dsh-insight-plugin-center`.

## Table of Contents

- [Use this package](#use-this-package)
  - [Connect the account Host and Client](#connect-the-account-host-and-client)
  - [Verify the integration](#verify-the-integration)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The [Desktop integration bundle](../desktop-integration/README.md#business-services) imports this private library. Its existing Cordis scope owns the updater for the lifetime of the account. The library needs no separate profile entry or bundle declaration.

<a id="connect-the-account-host-and-client"></a>
### Connect the account Host and Client

The [Host entry](../desktop-integration/src/host/index.ts) supplies the account service and fixed Harness addresses for `test` and `production`. The scope provides `appReady`, `profileContext`, `pluginManager`, and `webServer`.

```text
import { mountCenterUpdate } from '@insight-ai/plugin-center'

await mountCenterUpdate(scope, { account, serviceBaseUrls })
```

[Registration](src/host/center-routes.ts) reads the DSH version from the profile's installation manifest. Installation runs after readiness, so awaiting registration does not wait for a download. If the center is missing, including after removal, the next account startup installs the recommended package. A disabled center stays disabled. The Host leaves the installation alone when it cannot determine its state.

The [Client entry](src/client/index.ts) exports `watchCenterHealth` and `CenterRecovery` through `@insight-ai/plugin-center/client`. Call `watchCenterHealth(ctx)` when the account Client starts and render `<CenterRecovery />` in account settings. The separately installed center supplies the plugin catalog and the controls for checking and applying upgrades.

<a id="verify-the-integration"></a>
### Verify the integration

Run these commands in PowerShell from the desktop repository root after `pnpm run build:artifacts`. The [Loader test](../desktop-integration/tests/real-loader.built.e2e.ts) skips when the built bundles are missing or `DSH_EXAMPLE_MODE` differs from `lib`. Check that the tests actually ran.

```powershell
pnpm exec vitest run packages/insight/plugin-center/tests
$env:DSH_EXAMPLE_MODE = 'lib'
pnpm exec vitest run --config vitest.e2e.config.ts packages/insight/desktop-integration/tests/real-loader.built.e2e.ts
$env:TSX_TSCONFIG_PATH = 'packages/insight/plugin-center/tsconfig.json'
node --import tsx/esm packages/insight/plugin-center/tests/center-install-smoke.mjs
```

The [smoke test](tests/center-install-smoke.mjs) reads the center source from `../insight-plugin/dsh-insight-plugin-center` or `CENTER_SOURCE`. Its `engines.dsh` must match the built kernel. Place `dsh-insight-plugin-center-<version>.tgz` in the source directory's parent, using the version in `package.json`. The test uses a temporary account, the real plugin manager, and local fixtures for Harness, OSS, and page loading. It verifies installation, upgrade, rollback after failed activation, reinstallation after removal, and completion after restart without HMR.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The account Host owns accepted work, so closing the center page or replacing its bundle leaves the operation running. The [local protocol](src/shared/center-update.ts) uses `/insight/center-update` and `protocolVersion: 1`. Only the authenticated owner can call these routes. The center submits the `candidateId` returned by a check. Account credentials and download URLs stay in the Host.

The updater accepts compressed `dsh-insight-plugin-center` archives up to and including 100 MiB for installation, updates, and recovery. Recommendations and recovery records use the same size limit. The Host stops a download if it exceeds the declared size and verifies the exact byte count and SHA-256 before staging the archive. The independently distributed center enforces its own limits for plugins in its catalog.

| Source | Responsibility |
| --- | --- |
| [Harness client](src/host/plugin-center-api.ts) | Resolve the authorized `INSIGHT` recommendation, recheck its identity before download, and verify the TGZ size and SHA-256 digest. |
| [Update lifecycle](src/host/center-update.ts) | Coordinate center and business plugin changes. Offer upgrades only for newer versions and require a verified recovery archive before replacing a healthy installation. |
| [Bundle operations](src/host/center-bundle.ts) | Inspect the active bundle and ask the DSH plugin manager to apply the verified local archive. |
| [Installation journal](src/host/center-state.ts) | Keep verified archives and pending changes under `$DSH_HOME/plugin-data/insight-center-update`, separated by kernel. |
| [Health observer](src/client/center-health.ts) and [recovery UI](src/client/CenterRecovery.tsx) | Report confirmed import and tab rendering failures. Display status and retry controls independently of the center page. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Desktop integration](../desktop-integration/README.md) covers account selection and credential access.
- [Plugin manager](../../boot/plugin-manager/README.md) explains bundle operations.
- [HMR](../../boot/hmr/README.md) covers live activation and restart requirements.

-----

<a id="model-experience"></a>
## Model Experience

### Plugin center operations

#### What the model sees

The Host handles `/insight/center-update` outside the agent loop. Installation status appears only in the workspace.

#### Token effect

Center operations add no messages or tools to model requests.

#### KV Cache effect

Installing or repairing the center leaves the model request prefix unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Availability.** Recovery requires a running account Host. Downloading a package requires network access and an authorized recommendation for the active kernel. A network outage leaves the existing installation in place.
- **Repeated failures.** Two recorded failures for the same account, kernel, version, and digest pause automatic repair for that package. Retry in Insight settings or wait for a different recommendation.
- **Restart.** When DSH cannot activate a change immediately, restart Insight Desktop to finish the pending operation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
