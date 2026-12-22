---
description: "Built-in session sharing for Insight Desktop and its independently deployed static viewer."
kind: "package-bundle"
---

# @insight-ai/session-share

English | [中文](README.zh.md)

## Summary

Insight Desktop includes `@insight-ai/session-share` at startup and recovery. The host selects `test` or `production` from `DSH_INSIGHT_SERVICE_ENVIRONMENT`. Each OSS upload uses a temporary STS grant for a single encrypted snapshot. The static viewer deploys independently.

## Table of Contents

- [Run locally](#run-locally)
- [Deploy to OSS](#deploy-to-oss)
- [Data and expiry](#data-and-expiry)
- [Verify](#verify)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="run-locally"></a>
## Run locally

Run `pnpm run dev:desktop` at the repository root and sign in to the test environment. The [test preset](src/config/test.json) uses the deployed viewer and uploads ciphertext to OSS. Use synthetic conversations.

For local files only, build and start the offline viewer in one terminal.

```sh
node packages/insight/session-share/scripts/build-viewer.mjs
DSH_INSIGHT_SHARE_LOCAL=1 python3 packages/insight/session-share/scripts/serve.py
```

Run `DSH_INSIGHT_SHARE_LOCAL=1 pnpm run dev:desktop` in a second terminal. The offline viewer listens only on `http://127.0.0.1:4173/`. Snapshots go to `/tmp/insight-share/site-root/sessions/v1/` on macOS and Linux or the equivalent Windows temporary directory. The OS may remove them. An OSS error never switches to local files.

Open a completed conversation and select **Share**. Review the disclosure and choose **Confirm sharing**. Cancel or Escape abandons the confirmation. If the session changes, start again. Copy the link manually if the clipboard is unavailable. Each publication freezes a new snapshot. Later turns leave earlier links unchanged.

<a id="deploy-to-oss"></a>
## Deploy to OSS

Run `node packages/insight/session-share/scripts/deploy-viewer.mjs` from the repository root. Enter the viewer bucket, region, destination directory (default `share/`), AccessKey ID and AccessKey secret. Both credential prompts hide input. Credentials apply only to this deployment. After confirmation the script builds and uploads six static files, replacing matching names and preserving other objects. The deployment leaves the Desktop production preset unchanged.

Desktop uses the signed-in account and needs no long-lived AccessKey. For each share it sends the current login token in the `Token` header to the selected upload center. The test endpoint is `POST https://gapi-test.insight-aigc.com/game-ai-editor-center/upload/sts/token`. The JSON fields are `libraryId: "1002"`, `type: 1`, `fileType: "file"` and `fileName` (16 random bytes encoded as unpadded Base64URL plus `.bin`). Production requires the same API on the production gateway.

| Setting | Value |
|---|---|
| `siteBaseUrl` | Public HTTPS viewer directory including the trailing slash, for example `https://viewer.example.com/view/`. Set in the [production preset](src/config/production.json) before building Desktop. |
| `dataBaseUrl` | Public HTTPS data directory, for example `https://data.example.com/share/`. Leave empty to use the viewer directory. Exclude `expectedDataPath`. |
| `expectedDataPath` | Relative directory appended to the data URL, default `sessions/v1/` |

1. Restrict each STS grant to one [PutObject](https://help.aliyun.com/zh/oss/developer-reference/putobject/) for the requested filename. STS supplies the bucket and region. The host validates their format, the corresponding OSS endpoint, the exact `share/sessions/v1/` directory and filename, then signs `dir + fileName` with the returned credentials. A 900-second grant with insufficient time left is refreshed once before upload. The PUT uses `application/octet-stream` and `x-oss-forbid-overwrite: true`.
2. Deploy `dist/viewer/` to the viewer origin. For [OSS static hosting](https://help.aliyun.com/zh/oss/user-guide/hosting-static-websites), use a custom HTTPS domain with a subdirectory index when necessary. The [default OSS domain forces HTML downloads](https://help.aliyun.com/zh/oss/user-guide/0048-00000001). Serve `share-config.json` on the viewer origin with a fresh HTTP Date and `Cache-Control: no-store`.
3. Allow anonymous reads of ciphertext. For separate origins, [configure CORS](https://help.aliyun.com/zh/oss/user-guide/configure-cross-origin-resource-sharing) for `GET` from the viewer origin only, for example `https://viewer.example.com` without a path. Forward `Origin` and `Access-Control-Allow-Origin` through any CDN. Keep both sites free of redirects. The host verifies the returned bytes and cross-origin permission before issuing a link.
4. Share a synthetic conversation, then open the link in a signed-out browser. Repeat to check that each share creates a separate object.

<a id="data-and-expiry"></a>
## Data and expiry

- After confirmation the host exports all visible user and assistant text on the branch, including inherited history. It substitutes placeholders for images and attachments and omits reasoning, tool payloads and system messages. The limits are 10,000 messages and 8 MiB. Common local paths and URL parameters are removed. Credential checks cannot detect every secret.
- The host verifies the published AES-256-GCM ciphertext before releasing the link. Anyone with the full link can read and forward it. The URL fragment carries the key. The plugin keeps no link history and offers no revocation.
- The viewer checks the site’s HTTP Date and stops displaying content after seven days. Anyone retaining the key and ciphertext can still decrypt the data independently. Expiry and uninstall leave files in place. The viewer remains available after DSH exits while the site and data remain accessible.
- Rebuild Desktop and the viewer after changing `dataBaseUrl` or `expectedDataPath`. Changing the STS bucket or region alone requires only that the existing read URL resolve to the new objects. The build produces `dist/viewer-local/` for offline tests, `dist/viewer-test/` for test OSS and `dist/viewer/` for production. The viewer receives only public read settings and limits connections through CSP.

<a id="verify"></a>
## Verify

Browser tests require built Web assets and Playwright Chromium. After bundling, run `DSH_INSIGHT_SHARE_LOCAL=1 python3 packages/insight/session-share/scripts/serve.py` in another terminal before starting the browser tests.

```sh
pnpm --filter @insight-ai/session-share run typecheck
pnpm --filter @insight-ai/session-share run bundle
node_modules/.bin/vitest run packages/insight/session-share/tests
node_modules/.bin/vitest run --config packages/insight/session-share/vitest.browser.config.ts
```

<a id="model-experience"></a>
## Model Experience

### Session snapshot

#### What the model sees

After confirmation the client calls `POST /api/insight/session-share/publish`. The plugin sends no snapshots, links or keys to the model.

#### Token effect

Sharing makes no model requests and adds no tokens.

#### KV Cache effect

Sharing reads the conversation without changing the cached model request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A failed OSS verification can leave an encrypted object without a link. Desktop never retries the PUT automatically.
- Viewer expiry cannot retract data a recipient saved.

<a id="dev-note"></a>
### Dev Note

The OSS tests use the installed SDK to sign requests and intercept HTTP in memory. Browser tests cover local files and simulated cross-origin reads for both presets.
