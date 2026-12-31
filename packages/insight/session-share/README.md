---
description: "Built-in session sharing for Insight Desktop and its independently deployed static viewer."
kind: "package-bundle"
---

# @insight-ai/session-share

English | [中文](README.zh.md)

## Summary

Insight Desktop includes `@insight-ai/session-share` at startup and recovery. The host selects `test` or `production` from `DSH_INSIGHT_SERVICE_ENVIRONMENT`. Each OSS upload uses a temporary STS grant for a single encrypted snapshot. The independently deployed viewer uses Desktop’s Chat, Trajectory and tool components to display read-only Session ZIPs. Desktop Share uploads an encrypted Session ZIP. Deploy the ZIP viewer before rolling out this client. Previous text-only `.bin` links cannot open here.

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

Build and start the local viewer from the repository root.

```sh
node packages/insight/session-share/scripts/build-viewer.mjs
DSH_INSIGHT_SHARE_LOCAL=1 python3 packages/insight/session-share/scripts/serve.py
```

Open the [local viewer](http://127.0.0.1:4173/) and choose **打开 Session** to read a ZIP from [Download Session log](../../session-query/session-log-export/README.md) or `/export`. The browser reads the file locally without uploading it. Switch between Chat and Trajectory, or select an included subagent from the title menu.

To test Desktop sharing, run `DSH_INSIGHT_SHARE_LOCAL=1 pnpm run dev:desktop` in a second terminal. The offline viewer listens only on `http://127.0.0.1:4173/`. Snapshots go to `/tmp/insight-share/site-root/sessions/v1/` on macOS and Linux or the equivalent Windows temporary directory. The OS may remove them. An OSS error never switches to local files.

Open a completed conversation and select the **Share** icon in the header. The default **Entire session** includes the original logs and files. Review the warning and choose **Share entire session** to publish it. Choose **Select turns** to open the list with the latest turn checked. Labels identify turns with images or attached files. Check individual turns or choose **Select all**, use **Expand** to review the text, then choose **Share selected**. Cancel or Escape abandons the confirmation. If the session changes, start again. The link is copied automatically. Choose **Copy** next to the link to copy it again. If clipboard access fails, copy the selected text manually. Each publication freezes a new snapshot. Later turns leave earlier links unchanged.

<a id="deploy-to-oss"></a>
## Deploy to OSS

Run `node packages/insight/session-share/scripts/deploy-viewer.mjs` from the repository root. Enter the viewer bucket, region, destination directory (default `share/`), AccessKey ID and AccessKey secret. Both credential prompts hide input. Credentials apply only to this deployment. After confirmation the script builds and uploads four static files, replacing matching names and preserving other objects. The deployment leaves the Desktop production preset unchanged.

Desktop uses the signed-in account and needs no long-lived AccessKey. For each share it sends the current login token in the `Token` header to the selected upload center. The test endpoint is `POST https://gapi-test.insight-aigc.com/game-ai-editor-center/upload/sts/token`. The JSON fields are `libraryId: "1002"`, `type: 1`, `fileType: "file"` and `fileName` (16 random bytes encoded as unpadded Base64URL plus `.zip`). Production requires the same API on the production gateway.

| Setting | Value |
|---|---|
| `siteBaseUrl` | Public HTTPS viewer directory including the trailing slash, for example `https://viewer.example.com/view/`. Set in the [production preset](src/config/production.json) before building Desktop. |
| `dataBaseUrl` | Public HTTPS data directory, for example `https://data.example.com/share/`. Leave empty to use the viewer directory. Exclude `expectedDataPath`. |
| `expectedDataPath` | Relative directory appended to the data URL, default `sessions/v1/` |

1. Restrict each STS grant to one [PutObject](https://help.aliyun.com/zh/oss/developer-reference/putobject/) for the requested filename. STS supplies the bucket and region. The host validates their format, the corresponding OSS endpoint, the exact `share/sessions/v1/` directory and filename, then signs `dir + fileName` with the returned credentials. A 900-second grant with insufficient time left is refreshed once before upload. The PUT uses `application/octet-stream` and `x-oss-forbid-overwrite: true`.
2. Deploy `dist/viewer/` to the viewer origin. For [OSS static hosting](https://help.aliyun.com/zh/oss/user-guide/hosting-static-websites), use a custom HTTPS domain with a subdirectory index when necessary. The [default OSS domain forces HTML downloads](https://help.aliyun.com/zh/oss/user-guide/0048-00000001). Serve `share-config.json` on the viewer origin with a fresh HTTP Date and `Cache-Control: no-store`.
3. Allow anonymous reads of ciphertext. For separate origins, [configure CORS](https://help.aliyun.com/zh/oss/user-guide/configure-cross-origin-resource-sharing) for `GET` from the viewer origin only, for example `https://viewer.example.com` without a path. Forward `Origin` and `Access-Control-Allow-Origin` through any CDN. Keep both sites free of redirects. The host verifies the returned bytes and cross-origin permission before issuing a link.
4. Share a synthetic conversation from Desktop and open its link in a signed-out browser.

<a id="data-and-expiry"></a>
## Data and expiry

- With no fragment the viewer accepts a local plaintext ZIP. With `#/v1/<timestamp>/<id>/<key>` it reads `<id>.zip` from the configured data directory. The v1 envelope contains byte 1, a 12-byte IV and AES-256-GCM ciphertext with its authentication tag. The additional authenticated data is `v1/<timestamp>/<id>`. The plaintext must be a ZIP. Renamed text snapshots and unencrypted OSS ZIPs fail validation.
- The viewer reads `session.v4.jsonl`, `subagents/<id>/session.v4.jsonl` and images under `media/`. Limits are 64 MiB per ZIP, 128 MiB expanded, 4,096 entries and 100,000 events overall. Review the complete log before publishing. Trajectory may reveal system messages, tool arguments and sensitive data.
- **Share selected** keeps the selected turns in conversation order, including intermediate replies, reasoning, tool inputs and results, images and attached files. The ZIP includes the referenced files even when the viewer only shows their names and sizes. A missing attachment prevents publication. Even **Select all** omits other sessions, system messages and the original session title. The host checks the exported logs and files for common credentials. Review the turns for private paths and quoted material from other turns.
- For **Share entire session**, the host calls the built-in Session ZIP export route in process with subagents enabled. It checks the root, subagent IDs and event counts against the confirmation and scans logs and attachments for common credentials. The original ZIP includes available referenced files, reasoning, local paths and URL parameters. Anyone with the link can extract even files the viewer does not display. The scan cannot detect every secret.
- The host verifies the published AES-256-GCM ciphertext before releasing the link. Anyone with the full link can read and forward it. The URL fragment carries the key. The plugin keeps no link history and offers no revocation.
- The viewer checks the site’s HTTP Date and stops displaying content after seven days. Anyone retaining the key and ciphertext can still decrypt the data independently. Expiry and uninstall leave files in place. The viewer remains available after DSH exits while the site and data remain accessible.
- Rebuild Desktop and the viewer after changing `dataBaseUrl` or `expectedDataPath`. Changing the STS bucket or region alone requires only that the existing read URL resolve to the new objects. The build produces `dist/viewer-local/` for offline tests, `dist/viewer-test/` for test OSS and `dist/viewer/` for production. The viewer receives only public read settings and limits connections through CSP.

<a id="verify"></a>
## Verify

Browser tests require built Web assets and Playwright Chromium. Build the viewer and plugin first, then run `DSH_INSIGHT_SHARE_LOCAL=1 python3 packages/insight/session-share/scripts/serve.py` in another terminal before starting the browser tests.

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

- Markdown images resolve from the session’s latest matching `read_image` result when its attachment is in the ZIP. The viewer has no workspace connection or tool execution. Live-only raw tool values, unbundled deliverables and resources requiring login remain unavailable.
- A failed OSS verification can leave an encrypted object without a link. Desktop never retries the PUT automatically.
- Viewer expiry cannot retract data a recipient saved.

<a id="dev-note"></a>
### Dev Note

The OSS tests use the installed SDK to sign requests and intercept HTTP in memory. Browser tests cover local files and simulated cross-origin reads for both presets.
