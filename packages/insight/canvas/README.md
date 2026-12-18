---
description: "Canvas tools and its embedded business page for an Insight-authenticated desktop profile."
kind: "package-bundle"
---

# @insight-ai/desktop-canvas-plugin

English | [中文](README.zh.md)

## Summary

This package provides Canvas tools, conversation references, result cards, and an embedded Canvas page. It preserves the existing package identity and keeps the page's private browser dependencies separate from DSH's shared Client modules. The official Desktop profile does not activate this private component. Cloud actions use the signed-in Insight desktop account.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The package's [bundle patch](cordis.patch.yml) contributes the existing Host plugin. Its Client manifest declares the dynamic browser entry. Desktop build dependencies deliver the package without adding it to the official default profile.

Text nodes support two independent edits: `changes.prompt` updates the generation instruction, and `changes.text` writes the native `data.value` body. `canvas_run` generates text through the native workflow and returns the body in Job `outputs`; media result cards remain media-only.

Canvas uses connected media nodes to select generation modes even before those nodes produce content. Prompt references and generation inputs require actual media.

Click a Canvas link in an assistant reply to open the Canvas in the current conversation's right sidebar.

The Canvas header shows the signed-in account's remaining points as an icon and number, including purchased and gifted points. The balance refreshes when the page opens and after generation activity; click it to refresh manually. A failed refresh keeps the last successful balance and offers a retry; an unavailable initial balance is never shown as zero.

Image and video parameters follow the active model schema: choices use the allowed values, numeric inputs use their declared limits and steps, and `visible_when` controls which fields apply. Hidden fields do not block configuration. Unknown input types retain native defaults and remain read-only. After changing the output format, use `canvas_get` to read the currently editable fields.

The iframe builds from `canvas-app`; its guidance remains package-owned. [upstream.json](upstream.json) records the source input and retained identity.

When [product analytics](../product-analytics/README.md#use-this-package) permits collection, a visible Canvas sidebar tab reports `page_view` with the Canvas ID and an unknown entry source; iframe loading does not create another display.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The Host owns tools, local routes, bridge ownership, and result persistence. The Client owns Canvas navigation, references, and the resident page service. The existing page shares its Canvas context with the visible iframe. Both plugin halves use the official workspace compiler and Client bundler; the iframe retains its own Vite build under the root dependency lock. Shared upload names use DSH’s UUID helper, which remains available on plain-HTTP browser pages. The Host obtains credentials from `ctx.insightAccount`; it does not own another Desktop token IPC client.

Insight desktop packaging rebuilds the Canvas iframe before packing the plugin. For local page development, run `pnpm --dir packages/insight/canvas run build:web`; the root build does not rebuild this separate page.

Canvas uses the [Desktop Integration gateway configuration](../desktop-integration/README.md#understand-the-implementation) and owns its Web, matting, and model-parameter CDN addresses.

Authenticated bridge requests admit the exact `dsh-app://app` origin alongside existing Web origins. Connection authentication and Canvas ownership checks still apply. Canvas HTTP routes require the owner Peer admitted by WebServer. When that Peer is revoked, active responses and event streams close; unavailable authentication returns 503. Shutdown stops admission, cancels consumers, waits for dispatch and result writes, then drains OSS uploads before closing bridge and storage resources. Stopping local tracking does not promise cancellation of an accepted cloud operation.

The Client reports UI-requested Sessions separately from the Host's effective bindings. After the UI switches conversations, the Host keeps the original Client bound while that Session's Agent, inbox, Canvas Job, or submitted run can still issue Canvas work, then sends a revisioned binding snapshot when the Session becomes idle. The attach handshake requires the matching Host-session capability, so an outdated page must reload instead of accepting retention events it cannot interpret.

Historical user and steering messages parse the existing `<node-refs version="1">` protocol for node thumbnails, previews, and navigation. The Client sends the remaining display content through Chat’s complete `conversation.chat.user.message` Factory, preserving native message actions and source decoration without rewriting recorded content. Invalid or unknown tags remain visible. Concise assistant Canvas-ID answers add a clickable Canvas link in the existing reply footer. The plugin leaves assistant-message rendering to Chat, preserving native prose, reasoning, images, and presentation settings.

</details>

<a id="model-experience"></a>
## Model Experience

### Canvas tools and guidance

#### What the model sees

The mounted plugin contributes `canvas_get` and the other schemas in [canvas-tool-contracts.ts](src/shared/canvas-tool-contracts.ts) and package-owned Canvas guidance. Returned tool data describes the requested Canvas operation and its observed result.

#### Token effect

Tool schemas and enabled guidance contribute request tokens; operation results add retained conversation tokens.

#### KV Cache effect

An unchanged tool set and guidance preserve a stable request prefix. Changed schemas, guidance, or configuration can change that prefix; provider cache availability remains external.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Cloud generation, media processing, clipboard, and fullscreen need native desktop verification against their configured services; isolated tests do not establish backend or platform acceptance.

<a id="dev-note"></a>
### Dev Note

None.
