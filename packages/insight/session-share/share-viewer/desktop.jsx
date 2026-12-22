/** A single archive supplies the Session controller's read-only event window. */
import { Context } from '@deepseek-ai/cordis'
import { useCallback, useState } from 'react'
import * as renderer from '@deepseek-ai/dsh-client-ui-renderer/client'
import * as locale from '@deepseek-ai/dsh-client-locale/client'
import * as theme from '@deepseek-ai/dsh-client-ui-theme/client'
import * as session from '@deepseek-ai/dsh-client-ui-session/client'
import * as conversation from '@deepseek-ai/dsh-client-ui-conversation/client'
import * as chat from '@deepseek-ai/dsh-client-ui-chat/client'
import * as trajectory from '@deepseek-ai/dsh-client-ui-trajectory/client'
import * as tools from '@deepseek-ai/dsh-client-ui-tool/client'
import * as attachments from '@deepseek-ai/dsh-client-ui-attachment/client'
import * as fileDrag from '@deepseek-ai/dsh-client-ui-file-drag/client'
import { ArchiveImages, archiveImageResolver } from './chat-images.jsx'

const fixed = value => ({ getSnapshot: () => value, subscribe: () => () => {} })
const unavailable = fixed(undefined)
const denied = fixed(false)

function sessionReference(ctx, log, images, urls) {
  const { header, events } = log
  const id = header.id
  const entries = events.map(event => ({ type: 'event', event }))
  const binding = {
    ctx, sessionId: id,
    eventSource: fixed({ entries, hasMore: false, revision: 1, change: { kind: 'replace' } }),
    session: {
      ...fixed({
        sessionId: id, openState: 'open', openError: null, running: false, blank: false, removed: false,
        hasMore: false, historyLoadStatus: 'start', loadingOlder: false, pendingSubmissions: [], subagent: null,
      }),
      sessionId: id,
      projections: { faceOf: () => unavailable },
      async readAttachment(ref) {
        const image = images.get(ref.attachmentId)
        if (!image || image.type !== ref.mediaType) return { ok: false, error: { code: 'NOT_FOUND', message: '图片不可用' } }
        return { ok: true, value: { attachment: ref, data: new Uint8Array(await image.arrayBuffer()) } }
      },
      async loadOlder() {},
      consumeOlder: () => false,
      async loadThrough() { return true },
    },
  }
  const title = events.findLast(event => event.type === 'session/title')?.data.title
  const lookupImage = archiveImageResolver(log, images, urls)
  return { sessionId: id, binding, lookupImage, title: typeof title === 'string' && title.trim() ? title : id }
}

function archiveSessions(ctx, archive) {
  const urls = new Map()
  ctx.effect(() => () => {
    for (const url of urls.values()) URL.revokeObjectURL(url)
    urls.clear()
  }, 'session-share: archive image URLs')
  const logs = [archive, ...archive.subagents.values()]
  const references = new Map(logs.map(log => [log.header.id, sessionReference(ctx, log, archive.images, urls)]))
  const retention = fixed({ retainedBy: {}, retainedFacets: { conversation: 1 } })
  const byId = Object.fromEntries(logs.map(({ header }) => [header.id, {
    id: header.id, cwd: header.cwd ?? '/', retainedBy: {},
  }]))
  return {
    references,
    list: fixed({ byId, projectionsBySession: {} }),
    binding: key => references.get(key)?.binding,
    retainInfo: () => retention,
    scope: key => references.has(key) ? ctx : undefined,
  }
}

function Reader({ renderSlot, SessionProvider, references, rootId, activate }) {
  const [id, setId] = useState(rootId)
  const current = references.get(id)
  const [view, setView] = useState('chat')
  const [request, setRequest] = useState(null)
  const openView = useCallback((name, focus) => {
    activate(id, name)
    setRequest(focus ? { view: name, focus } : null)
    setView(name)
  }, [activate, id])
  const inspectCall = useCallback(callId => openView('trajectory', { kind: 'tool-call', callId }), [openView])
  const inspectRequest = useCallback((turn, step) => openView('trajectory', { kind: 'request', turn, step }), [openView])
  const completeViewRequest = useCallback(() => setRequest(null), [])
  return <>
    <header className="viewer-header">
      {references.size === 1
        ? <span className="viewer-title" title={current.title}>{current.title}</span>
        : <select className="viewer-title" aria-label="选择会话" value={id} onChange={event => {
          const next = event.target.value
          activate(next, view)
          setRequest(null)
          setId(next)
        }}>
          {[...references.values()].map(ref => <option key={ref.sessionId} value={ref.sessionId}>
            {ref.sessionId === rootId ? '主会话' : '子会话'} · {ref.title}
          </option>)}
        </select>}
      <nav aria-label="会话视图">
        <button aria-pressed={view === 'chat'} onClick={() => openView('chat')}>对话</button>
        <button aria-pressed={view === 'trajectory'} onClick={() => openView('trajectory')}>轨迹</button>
      </nav>
    </header>
    <div className="viewer-body">
      <SessionProvider key={id} session={current}>
        <ArchiveImages.Provider value={current.lookupImage}>
          {renderSlot('conversation.view', {
            inspectCall, inspectRequest, viewRequest: request, openView, completeViewRequest,
          }, { only: view })}
        </ArchiveImages.Provider>
      </SessionProvider>
    </div>
  </>
}

/**
 * Mount the native transcript and trajectory without a gateway, workspace or composer.
 * @param container - Viewer element owned by this selection.
 * @param archive - Validated session logs and attachments.
 * @param signal - Aborted when the selection changes.
 * @returns A disposer for the React tree and its Cordis context.
 */
export async function mountDesktop(container, archive, signal) {
  const ctx = new Context()
  const sessions = archiveSessions(ctx, archive)
  const id = archive.header.id
  const settings = { locale: { preference: 'zh' }, 'ui-chat': { transcriptView: 'standard' } }
  try {
    ctx.provide('sessions', sessions)
    ctx.provide('modules', { subscribeModules: () => () => {}, activeRecords: () => [] })
    ctx.provide('configForms', { get: key => fixed({ value: settings[key] }), developerTools: { enabled: fixed(true) } })
    ctx.provide('remoteAccess', { source: () => denied })
    ctx.provide('connection', { state: fixed({ status: 'connected' }) })
    ctx.provide('remote', {
      $host: { home: '' },
      // The raw tool value exists only on a live Host. The recorded result stays in the event window.
      $stream: () => ({ async *[Symbol.asyncIterator]() {}, async dispose() {} }),
    })
    ctx.provide('sidebarRight', { openResource() { throw new Error('当前文件无法在只读会话中打开') } })
    ctx.provide('uiWorkspace', {})
    for (const { apply, inject } of [renderer, locale, theme, session, fileDrag, conversation, chat, trajectory, tools, attachments]) {
      signal.throwIfAborted()
      // These services belong to the composer, workspace or live Host, all absent in the two read-only slots.
      const services = inject.filter(key => !['remote.session', 'remote.toolResults', 'fileUpload', 'uiSession.sessionStatus', 'uiResponsive'].includes(key))
      await ctx.plugin({ apply, inject: services }, { maxConcurrentFileUploads: fixed(1) }).await()
    }
    const slots = ctx.get('slots')
    const activate = (key, target) => ctx.get('uiConversation').binding(key).activate(target)
    slots.provideRoot({ props: { useContextMenu: () => ({ getTriggerProps: () => ({}) }) } })
    slots.register({
      name: 'root',
      children: { 'conversation.view': { kind: 'list', scope: 'session' } },
      inject: () => ({ rootId: id, references: sessions.references, activate }),
    }, Reader)
    activate(id, 'chat')
    signal.throwIfAborted()
    const unmount = ctx.get('uiRenderer').mount(container)
    return async () => {
      try { unmount() } finally { await ctx.fiber.dispose() }
    }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}
