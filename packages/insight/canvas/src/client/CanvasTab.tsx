import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { useEffect, useRef, useMemo, useCallback, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { usePageView, type InsightPageView } from '@insight-ai/desktop-integration/client'
import { canvasIdFromAddress } from '../shared/protocol.ts'
import { attachCanvasReferenceReceiver, type CanvasNodeReferences } from './canvas-node-references.ts'
import type { CanvasOpenReceipt } from '../shared/canvas-process-protocol.ts'
import { canvasNavigationNodeId } from '../shared/canvas-view-navigation.ts'
import { createCanvasViewNavigation } from './canvas-view-navigation.ts'
import { failedInvitationContext, closeFailedInvitationContext } from './canvas-invitation-reopen.ts'
import type { CanvasServiceRuntimeBase } from '../shared/canvas-service-runtime.ts'
import { invitationNS } from './CanvasInvitationDialog.tsx'

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightResourceParamsMap { canvas: { nodeId?: string
    selectNode?: boolean
    navigationId?: string
    invitationId?: string } }
}

/** The view owns its reference subscription; the native composer retains ownership of its draft. */
export function CanvasTab({ useTabInfo, references, referenceSessionId, onCanvasNavigation, reportPageView, t }: PropsLocale<typeof invitationNS> & PropsRuntime<'sidebar.right.pane.tab'> & {
  references: CanvasNodeReferences
  referenceSessionId: string
  onCanvasNavigation?: (id: string, status: CanvasOpenReceipt['focus']) => void
  reportPageView?: (view: InsightPageView) => void
}) {
  const { tab } = useTabInfo()
  const id = canvasIdFromAddress(tab.contentId)
  usePageView(reportPageView, tab.visible && id ? {
    page_name: 'canvas', surface: 'right_tab', entry: 'unknown', target_id: id,
  } : undefined, id)
  const frame = useRef<HTMLIFrameElement | null>(null)
  const [viewGeneration, setViewGeneration] = useState(0)
  const [reopenFailure, setReopenFailure] = useState(false)
  const [reopening, setReopening] = useState<{ canvasId: string; contextId: string; runtime: CanvasServiceRuntimeBase }>()
  const invitationId = (tab.navigation.params as { invitationId?: string } | undefined)?.invitationId
  const viewId = useMemo(() => randomUUID(), [id, viewGeneration])
  useEffect(() => { setReopening(undefined); setReopenFailure(false) }, [id])
  useEffect(() => {
    if (!id || !invitationId) return
    let active = true
    let unsubscribe = () => {}
    const handle = window.__INSIGHT_CANVAS_RUNTIME_V1__
    if (!handle) setReopenFailure(true)
    if (handle) void handle.ready.then((runtime) => {
      if (!active) return
      const initial = runtime.getContextInfo(id)
      if (!initial) return
      let settled = false
      const inspect = () => {
        if (!active || settled) return
        const current = runtime.getContextInfo(id)
        if (current?.contextId === initial.contextId && current.readiness.phase === 'loading') return
        settled = true
        unsubscribe()
        const context = current?.contextId === initial.contextId && failedInvitationContext(current)
        if (context) { setReopenFailure(false); setReopening({ canvasId: id, contextId: context.contextId, runtime }) }
      }
      if (initial.readiness.phase === 'loading') {
        unsubscribe = runtime.subscribeReadiness(id, inspect)
        if (settled) unsubscribe()
        else inspect()
      } else inspect()
    }).catch(() => { if (active) setReopenFailure(true) })
    return () => { active = false; unsubscribe() }
  }, [id, invitationId])
  useEffect(() => {
    if (!reopening || reopening.canvasId !== id) return
    let active = true
    // The iframe is removed before this effect, releasing its view registration.
    void closeFailedInvitationContext(reopening.runtime, reopening.canvasId, reopening.contextId)
      .then((closed) => {
        if (active && !closed && failedInvitationContext(reopening.runtime.getContextInfo(
          reopening.canvasId))?.contextId === reopening.contextId) setReopenFailure(true)
      })
      .catch(() => { if (active) setReopenFailure(true) })
      .finally(() => {
        if (active) { setViewGeneration(value => value + 1); setReopening(undefined) }
      })
    return () => { active = false }
  }, [id, reopening])
  const navigation = useRef<ReturnType<typeof createCanvasViewNavigation> | undefined>(undefined)
  const referenceReceiver = useRef<ReturnType<typeof attachCanvasReferenceReceiver> | undefined>(undefined)
  const navigationId = (tab.navigation.params as { navigationId?: string } | undefined)?.navigationId
  const navigationCallback = useRef({ navigationId, onCanvasNavigation }); navigationCallback.current = {
    navigationId, onCanvasNavigation }
  const [navigationNotice, setNavigationNotice] = useState('')
  const nodeId = canvasNavigationNodeId(tab.navigation.params)
  const selectNode = (tab.navigation.params as { selectNode?: boolean
    navigationId?: string } | undefined)?.selectNode === true
  const releaseView = useRef<(() => void) | undefined>(undefined)
  const registerFrame = useCallback((node: HTMLIFrameElement | null) => {
    releaseView.current?.(); releaseView.current = undefined; frame.current = node
    if (id && node) releaseView.current = window.__INSIGHT_CANVAS_RUNTIME_V1__?.registerView({ canvasId: id, viewId, frame: node })
  }, [id, viewId])

  useEffect(() => {
    if (!id) return
    const controller = createCanvasViewNavigation({
      identity: { canvasId: id, viewId }, origin: location.origin, receiveTarget: window,
      getFrame: () => frame.current?.contentWindow,
      onResult: (status) => { const current = navigationCallback.current
        if (current.navigationId) current.onCanvasNavigation?.(current.navigationId,
          status === 'cleared' ? 'not_requested' : status)
        setNavigationNotice(status === 'node_missing' ? '来源节点已不存在，已为你打开画布。' : status === 'view_unavailable' ? '画布已打开，暂时无法定位节点，请稍后再试。' : '') },
    })
    navigation.current = controller
    return () => { navigation.current = undefined; controller.dispose() }
  }, [id, viewId])
  useEffect(() => {
    setNavigationNotice('')
    navigation.current?.navigate(tab.navigation.revision, nodeId, selectNode)
  }, [id, viewId, tab.navigation.revision, nodeId, selectNode])
  useEffect(() => {
    if (!navigationNotice) return
    const timer = setTimeout(() =>{  setNavigationNotice('') }, 4000)
    return () =>{  clearTimeout(timer) }
  }, [navigationNotice])

  useEffect(() => {
    if (!id) return
    const receiver = attachCanvasReferenceReceiver({ references, sessionId: referenceSessionId, canvasId: id, viewId,
      origin: location.origin, receiveTarget: window, getFrame: () => frame.current?.contentWindow })
    referenceReceiver.current = receiver
    return () => { referenceReceiver.current = undefined; receiver.dispose() }
  }, [id, viewId, references, referenceSessionId])

  if (!id) return <div>无效的画布地址</div>
  return <div style={{ position: 'relative', width: '100%', height: '100%' }}>
    {reopenFailure && <div role='alert' style={{ position: 'absolute', zIndex: 11, top: 12, left: 12, right: 12,
      padding: 10, borderRadius: 8, color: '#fff', background: '#25272b' }}>
      {t('reopenFailed')}
      <button type='button' onClick={() => {
        const handle = window.__INSIGHT_CANVAS_RUNTIME_V1__
        if (!handle) return
        void handle.ready.then((runtime) => {
          const context = failedInvitationContext(runtime.getContextInfo(id))
          if (context) { setReopenFailure(false); setReopening({ canvasId: id, contextId: context.contextId, runtime }) }
          else setReopenFailure(false)
        }).catch(() => { setReopenFailure(true) })
      }}>{t('reopenRetry')}</button>
    </div>}
    {navigationNotice && <div role="status" style={{ position: 'absolute', zIndex: 10, pointerEvents: 'none', top: 12,
      left: 12, right: 12, padding: 10, borderRadius: 8, color: '#fff', background: '#25272b' }}>{navigationNotice}</div>}
    {(!reopening || reopening.canvasId !== id) && <iframe
      ref={registerFrame}
      title={`画布 ${id}`}
      onLoad={() => { navigation.current?.frameLoaded(); referenceReceiver.current?.hello() }}
      src={`/desktop-canvas/view?id=${encodeURIComponent(id)}&viewId=${encodeURIComponent(viewId)}`}
      style={{ display: 'block', width: '100%', height: '100%', border: 0, background: '#111318' }}
    />}
  </div>
}
