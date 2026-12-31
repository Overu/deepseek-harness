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

Paste a collaboration invitation into the Agent composer or click an invitation link in Chat. Review the inviter, canvas and permissions, then choose **Accept and open canvas**. Existing members can open it directly. The client renders the canvas locally in the current conversation's sidebar and adds its ID to the draft as a removable quote. Send your instructions with that quote so the agent can read the target and act within your permissions. The invitation token stays out of the draft. Cancelling leaves membership unchanged. You can still accept a declined invitation before it expires. The link must belong to the current account's service environment. Production accounts accept invitations from `dynsight.insight-aigc.com` and `www.dynsight.net`.

Owners can invite collaborators from **Collaboration**. New links default to a lifetime limit of zero points. Check the limit and backup permission before copying an existing link. Owners manage members, individual limits and usage. Collaborators can check their own usage, leave, or use **Back up canvas** in the toolbar to save a personal copy when permitted. Check the original backup request after a lost reply. An unconfirmed departure pauses editing. Taking over editing from another device on the same account requires confirmation. If this blocks adding a node, confirm takeover to complete the original action once. Once synced, owners can rename the canvas or share a snapshot. Snapshot links grant no edit rights.

Open the online count in the toolbar to see who is connected. **Synced** appears once the canvas has caught up and no draft, save, or unconfirmed command remains. The Agent can reuse the lock on the node you selected in the same editing session. Save local drafts first. A colored border marks a locked node. If another collaborator holds the lock, their name appears above it. You can view the estimate without requesting the lock. Editing controls stay hidden. Dragging a node keeps the sidebar open. Use **Collaboration → Retry connection** after a disconnection.

Personal canvases preserve ordinary and virtual nodes and edges in separate collections. Reopening a canvas with duplicate IDs, missing endpoints or invalid parent groups stops initialization to protect the saved graph. Editing and deleting honor each node's protection flags. Virtual objects stay out of quotes and execution.

Shared canvases use the signed-in Insight desktop account. Click an ordinary text node to acquire its lock. Double-click the body to edit in place or use **Expand editor** in the formatting toolbar. Canvas saves Markdown after a half-second pause and finishes saving before switching nodes or releasing the lock on a background click.

On a shared canvas, choose **Add node** or double-click empty space to create a text, image, video, or audio node. Select a node to request its lock. Use the toolbar above it to copy or delete it and the panel below it to edit the prompt, model, and settings. Changes save automatically. Uploaded media supports renaming and replacement. Double-click an image or use the media toolbar to preview a result. Expand an image or video node to preview alternatives. With the node lock, you can make a generated result primary. The preview shows it first and the server keeps the original result order.

On an empty media node, select the node before choosing a local file or a library item. A tool shortcut creates a linked node without running it. **Grid** uploads each crop to the shared library, then adds the group and its images in one command. If the lock or version changes, check the library before retrying. Undo removes the group from the canvas and keeps the uploaded files.

On uploaded media nodes, choose **Upload** and select a local file or a library asset to replace the current file. Generated results hide this action. Dropping one file on a matching node replaces its media. Pasting one file targets a single selected node of the same type. Other files create nodes in one ordered batch. Pasting plain text creates a text node. Editors handle their own paste and undo shortcuts. Shared canvases also support asset history, document import on empty text nodes or blank space, and public templates containing basic nodes, groups and internal edges. Unsafe references block the whole import.

Use **Undo** or **Redo**, or press Ctrl/Cmd+Z or Ctrl/Cmd+Shift+Z, to reverse or repeat your confirmed canvas edits. Conflicting edits to affected nodes or edges block restoration. If another client fills in missing dimensions on an older image or video after you undo a change, check the node before repeating the edit manually. The resident canvas keeps up to 50 steps until the service restarts. Host Agent commands stay out of this history.

Drag a selection around several nodes. Choose **Group** or press Ctrl/Cmd+G, edit a selected group’s title directly, or choose **Ungroup** to keep its children in the same canvas positions. **Arrange** offers grid, horizontal, and vertical layouts. Moving, copying, deleting, and arranging a selection use one shared command each. If a collaborator holds a required lock, the entire edit stops. Undo and redo use the same revision checks. Download media from the group or multi-selection toolbar.

Select a group or several nodes and choose **Start execution** to review a workflow quote. Only the confirmed selection is submitted. The service tracks the nodes returned in the receipt, including skipped or blocked steps. The owner and original runner can interrupt the active group task when the server allows it. Other collaborators see its status. Groups with `showRunButton: false` hide the start action.

Use **Tool nodes** to add tools available to your account. Select a node to acquire its lock and edit its title, style and parameters. On supported empty tools, click **Try** to create and connect the required inputs. Double-click a storyboard to edit cells. Adjust rows, columns and aspect ratio above the table. Tables with unsupported cell fields open read-only. Select rows with text and a model to estimate a batch. Existing reference images stay linked to their rows. Upload or pick assets in cells, drag them onto the canvas, generate scripts, analyze video, or export a spreadsheet or image grid.

Image and video upscaling, multiple views, panoramas, video processing, layer separation, inpainting, outpainting and storyboard batches support estimates. Video processing and layer separation update estimates automatically and run on send. You can adjust video settings before connecting a video. Quote errors appear above the send button. Retry from the price area with the same parameters. The service checks the locks, inputs, price and billing account again. If the connection drops, use **Check original task**. The resident service tracks the original receipt and retrieves results from the shared canvas, including the layers and PSD file or the storyboard images.

Select a layer node with a connected image. The canvas prepares the image automatically so you can mark regions in the prompt editor. Layer images retain their aspect ratio. When a PSD has no cover, the client tries to display a local thumbnail from its raw or RLE 8-bit RGB composite. If that fails, choose **Preview PSD** to inspect saved layers. Personal canvases save the prompt before running and recover the original task to deliver the returned layers and PSD file. For images with a short side above 4,320 pixels, the canvas automatically uploads a smaller copy. If preparation fails, choose **Retry image preparation**. Inpainting uploads the mask only after confirmation. The latest mask and outpainting layout stay on this device for the same account, canvas, node and input revision.

For text redraw, run **Text recognition** and edit the recognized text. For multi-person lip sync, run **Person recognition** and select the speakers. Clear the selection before identifying people again. Repeating recognition replaces previous results. Confirm the estimate to generate a connected image for text redraw or a video for lip sync or pose transfer. After a disconnect, check the original task before submitting another one.

Adjust pose joints manually or edit and export a picture. The picture editor reopens from its inputs. Audio and video trimming support export. Video trimming saves the range on the node and processes the clip locally. If the file was registered but the canvas update failed, select the node and resume with the same inputs. If upload or registration is uncertain, check the asset library and canvas first. Discarding recovery clears only the local record. The audio/video editor saves its timeline in a separate project and the 3D director desk saves the scene in the node. On personal and shared canvases, exporting either project uploads a file and adds a connected media node. If an input changes, save the timeline and reopen the editor.

Shared canvases query model and tool permissions with the canvas ID so both owners and collaborators see the owner's available tools. Uploads still use the signed-in actor's credentials. The upload service wraps files from the editor iframe in its own window before passing them to the storage SDK.

Personal exports use the upload acknowledgement and the original media URL. Shared exports verify the registered asset and the director desk also verifies its export receipt. If the SDK rejects a file before sending it, you can export again. If the upload outcome is unknown, check the asset library and canvas before retrying.

If saving fails, keep a local draft and close the editor. An unreadable timeline project blocks saving. If a lock expires, reopen the editor under the original account to check for a local draft. The editor skips drafts that already match the saved timeline and media. Restore only against the same cloud project version. A local file without a reusable media URL may need to be selected again. Unsupported director projects and curves block writes. Check the remote project after an unconfirmed personal save.

Select a supported text, image, video, or audio node. The prompt panel estimates the cost for the synchronized version. Choose **Send** to save the draft and request a fresh quote. A single generation runs immediately if permitted. A higher price or changed billing account requires another send after review. A changed version, lost lock, or disconnect requires a new quote. The Host Agent can run one or more nodes with the sidebar closed. The Agent asks for volume confirmation when one request accumulates more than 30 images or 6 videos. Routine charges require no separate confirmation. For a Seedance draft, shared canvases check the price before and after creating the final video node. Personal canvases create the node first. Confirm generation on that node separately. Check existing nodes after an uncertain write.

The [resident generation service](canvas-app/src/collaboration/generation.ts) checks permissions, drafts, input locks, and pending work for both callers. It reserves target locks until the task appears on the canvas. On reconnect it checks the original command and task without resubmitting. Choose **Check original task** if the outcome is unclear. Results come from the confirmed graph after settlement and must match the task ID. Undo does not cancel a task or reverse a charge.

The Host checks the desktop account before and after issuing upload credentials and registering the shared asset. The original session, lock, and node revision must still match to attach the file. If registration or attachment is uncertain, check the canvas and asset library before trying again. Undoing an edit or deleting a node leaves registered assets in the library.

Drag nodes to move them. Resize text, images, and videos using their handles. Images and videos keep their aspect ratio. For a single node, press Alt with an arrow key to move it or Shift+Alt with an arrow key to resize it where supported. Drag between ports to connect nodes. Hover over a removable connection for one second and click the scissors to cut it. Use the node toolbar to delete selected nodes and their incident edges. When only edges are selected, press Delete or Backspace to remove them. Copies retain incoming edges and the children of selected groups. Protected or running nodes and nodes with separate editor projects that cannot be copied prevent the entire group from being copied. Only the current window previews a drag. Other collaborators and the Host Agent see the new position after confirmation.

Closing the sidebar releases the lock. Drafts that have not been sent stay on this device when you close the sidebar or lose the connection. Open **Collaboration** to copy, save, or discard a draft after reconnecting. If another editor changed the node, copy the draft before discarding it. The Host Agent can read confirmed content while the sidebar is closed. Unsaved drafts block Agent writes.

Collaborators see their allowance for the shared canvas. Owners see their account balance, including purchased and gifted points. The balance refreshes when the page opens and after generation activity; click it to refresh manually. A failed refresh keeps the last successful balance and offers a retry; an unavailable initial balance is never shown as zero.

Image and video parameters follow the active model schema: choices use the allowed values, numeric inputs use their declared limits and steps, and `visible_when` controls which fields apply. Hidden fields do not block configuration. Unknown input types retain native defaults and remain read-only. After changing the output format, use `canvas_get` to read the currently editable fields. Read-only model settings still allow prompt edits. Cards and legacy forms open read-only.

The iframe builds from `canvas-app`; its guidance remains package-owned. [upstream.json](upstream.json) records the source input and retained identity.

When [product analytics](../product-analytics/README.md#use-this-package) permits collection, a visible Canvas sidebar tab reports `page_view` with the Canvas ID and an unknown entry source; iframe loading does not create another display.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [resident service](canvas-app/src/canvas-service.ts) shares [collaboration state](canvas-app/src/collaboration/runtime.ts) per canvas. The full v2 snapshot selects the write path through `writeProtocol`. The owner checks membership independently of graph versions. After the last collaborator leaves, the header returns to personal mode. The resident service waits for edits, locks and pending tasks to clear, closes its editing session through the server handoff if needed, and verifies personal access before enabling native writes. Personal canvases check the protocol before dispatching native mutations. Shared canvases subscribe on read, open an editing session on the first edit, and submit patches with node revisions and leases. The Host exchanges cloud tickets for single-use local handles and keeps credentials out of conversations. An unknown outcome blocks further writes until the original command is resolved. If the query finds no record, the client requests cancellation with the original ID and hash.

The [desktop Host](src/host/collaboration-socket.ts) sends a heartbeat every five seconds while the canvas runs in the background. The resident service checks the version and locks in each reply before renewing active leases. A missing reply closes the connection after three seconds. On reconnect, the client keeps local drafts and refreshes the canvas and lock list. Select the node again to request a new lock.

The [Store node operations](canvas-app/legacy/src/store/nodeOperations.ts) bind copy, delete and parameter edits to the active view. The resident service saves pending prompt changes under the original node lock and version. If a save goes unconfirmed, use **Collaboration** to copy the local parameter draft, check the server content, then discard the draft before editing again. Reopening never replays an old lock. Restoring a deleted edge reloads the authoritative ordering before another edit.

The protocol, model, sessions, selection locks, commands, and recovery come from the baseline canvas at `5d657882` under `src/features/collaboration`. Desktop adapts transport, storage, text patches, and Host tools. Each conversation must read a confirmed version of the target through the `nodes` or `graph` view of `canvas_get`. A summary grants no write access. Legacy `action` and single-node `nodeId` calls retain their original receipts and cannot mix with their batch equivalents.

The Host owns tools, local routes, bridge ownership, and result persistence. The Client owns Canvas navigation, references, and the resident page service. The existing page shares its Canvas context with the visible iframe. Both plugin halves use the official workspace compiler and Client bundler; the iframe retains its own Vite build under the root dependency lock. Shared upload names use DSH’s UUID helper, which remains available on plain-HTTP browser pages. The Host obtains credentials from `ctx.insightAccount`; it does not own another Desktop token IPC client.

Insight desktop packaging rebuilds the Canvas iframe before packing the plugin. For local page development, run `pnpm --dir packages/insight/canvas run build:web`; the root build does not rebuild this separate page. The iframe uses the original `@insight/video-editor` 0.2.7 and `@insight/director-desk` 0.1.1 archives in `canvas-app/archives/`. Keep those files with the workspace manifest and lockfile for CI. Updates require checking each archive against the baseline lockfile integrity before changing its local dependency.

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

- With the sidebar closed, the Host Agent can query models and voices, create and configure basic nodes, arrange nodes, add or remove edges, reorder inputs, import assets and start generation on shared canvases. Read the canvas again in the original conversation before editing. Legacy processing supports image and video upscaling and fixed-count layers. Automatic matting, dynamic PSD output and reconnecting an edge under its original ID remain unavailable. The Agent cannot take over another session. Pending tasks can recover after restart and remain in their original conversation.
- For live acceptance, use two editor accounts on an isolated canvas in the baseline browser and desktop app. Verify sign-in, lock contention and release, two-way saves, reconnect, tool writes with the sidebar closed, and content after reopening.
- Cloud generation, media processing, clipboard, and fullscreen need native desktop verification against their configured services; isolated tests do not establish backend or platform acceptance.

<a id="dev-note"></a>
### Dev Note

None.
