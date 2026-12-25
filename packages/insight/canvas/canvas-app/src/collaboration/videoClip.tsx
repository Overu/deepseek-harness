import { useEffect, useRef, useState } from 'react'
import { NodeToolbar, Position, type Node } from '@xyflow/react'
import { toast } from 'sonner'
import { useFlowStore } from '@/store/flowStore'
import util from '@/components/canvasFlow/utils/util'
import ToolContent from '@/components/canvasFlow/components/nodeControl/ToolContent'
import VideoPlayer from '@/components/common/fileControl/VideoPlayer'
import { VideoClipBar, MIN_CLIP_DURATION } from '@/components/canvasFlow/components/toolControl/VideoClip'
import { getVideoDurationFromUrl } from '@/utils/mediaDuration'
import { clipVideo, getClipFileExtension, getClipMimeType } from '@/utils/videoClip'
import { collaborationMessage } from './error-message'
import type { JsonObject } from './protocol'
import type { CollaborationView } from './view'

/** Edit and export a video clip against the selected collaboration lease. */
export function CollaborativeVideoClip({ node, editable, change, view, onTryConnect }: {
  node: Node
  editable: boolean
  change(patch: JsonObject): void
  view: CollaborationView
  onTryConnect(): void
}) {
  const nodes = useFlowStore(state => state.nodes)
  const edges = useFlowStore(state => state.edges)
  const source = util.getSourceMap(nodes, edges, node.id).videos[0]?.value || ''
  const params = node.data.params && typeof node.data.params === 'object' && !Array.isArray(node.data.params) ? node.data.params as Record<string, unknown> : {}
  const [reset, setReset] = useState(0)
  const [duration, setDuration] = useState(0)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Awaited<ReturnType<NonNullable<CollaborationView['editors']>['videoExport']>>>()
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [checking, setChecking] = useState(false)
  const inFlight = useRef(false)
  const generation = useRef(0)
  useEffect(() => {
    const current = ++generation.current
    setPending(undefined); setConfirmDiscard(false); setChecking(false)
    if (!node.selected || !editable || !view.editors) return
    setChecking(true)
    void view.editors.videoExport(node.id).then((session) => {
      if (generation.current === current && session.pending && session.isCurrent()) setPending(session)
    }).catch((error: unknown) => {
      if (generation.current === current) toast.error(collaborationMessage(error))
    }).finally(() => { if (generation.current === current) setChecking(false) })
    return () => { generation.current++ }
  }, [node.id, node.selected, editable, source, view])
  useEffect(() => {
    let active = true
    setDuration(0)
    if (source)
      void getVideoDurationFromUrl(source)
        .then((value) => {
          if (active) setDuration(value || 0)
        })
        .catch(() => {
          if (active) setDuration(0)
        })
    return () => { active = false }
  }, [source])
  const save = async (start: number, end: number) => {
    if (
      inFlight.current ||
      checking ||
      pending ||
      !editable ||
      !source ||
      !view.editors ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end - start < MIN_CLIP_DURATION ||
      end > duration
    )
      return
    inFlight.current = true; setBusy(true)
    try {
      await view.graph?.flushParameters?.(node.id)
      const previous = await view.editors.videoExport(node.id)
      if (previous.pending) { setPending(previous); return }
      change({ videoStartSecond: start, videoEndSecond: end })
      await view.graph?.flushParameters?.(node.id)
      const session = await view.editors.videoExport(node.id)
      if (session.pending) { setPending(session); return }
      if (!session.isCurrent() || !session.matches(source, start, end)) throw new Error('视频输入或裁切范围已变化，请重新选择')
      const blob = await clipVideo(source, start, end)
      if (!session.isCurrent()) throw new Error('视频输入或节点编辑权已变化')
      try {
        await session.save(new File([blob], `clip-${Date.now()}.${getClipFileExtension()}`, { type: getClipMimeType() }))
      } finally {
        if (session.pending && session.isCurrent()) setPending(session)
      }
    } catch (error) { toast.error(collaborationMessage(error)) }
    finally { inFlight.current = false; setBusy(false) }
  }
  const value = typeof node.data.value === 'string' ? node.data.value : ''
  return <>
    <div className='relative h-full min-h-64 w-full overflow-hidden rounded-2xl border border-white/25 bg-[#1f1f1f]'>
      {value || source ? <VideoPlayer url={value || source} /> : <ToolContent type='videoClipTool' sourceNodeIds={[]} onTryConnect={onTryConnect} />}
    </div>
    {node.selected && (source || pending) && <NodeToolbar isVisible position={Position.Bottom} align='center' offset={44}>
      <div className='nodrag nopan rounded-lg border border-white/10 bg-[#262626] p-2 text-white'>
        {pending && <div role='status'>
          <p>上次导出尚未完成。请先核对素材库与画布。</p>
          <button type='button' disabled={busy} onClick={() => {
            setBusy(true)
            void pending
              .resume()
              .then(() => setPending(undefined))
              .catch((error: unknown) => toast.error(collaborationMessage(error)))
              .finally(() => setBusy(false))
          }}>继续恢复</button>
          {!confirmDiscard ? <button type='button' disabled={busy} onClick={() => setConfirmDiscard(true)}>放弃恢复</button> : <>
            <p>放弃只清除本机恢复记录，不删除云端文件。请先核对素材库和画布。</p>
            <button type='button' disabled={busy} onClick={() => { try { pending.discard(); setPending(undefined); setConfirmDiscard(false) } catch (error) { toast.error(collaborationMessage(error)) } }}>确认放弃</button>
            <button type='button' disabled={busy} onClick={() => setConfirmDiscard(false)}>取消</button>
          </>}
        </div>}
        {source && <VideoClipBar
          key={JSON.stringify([source, reset])}
          videoUrl={source}
          minDuration={MIN_CLIP_DURATION}
          maxDuration={duration || 9999}
          startSecond={typeof params.videoStartSecond === 'number' ? params.videoStartSecond : 0}
          endSecond={typeof params.videoEndSecond === 'number' && params.videoEndSecond > 0 ? params.videoEndSecond : duration}
          confirmLoading={busy || checking}
          permissionDisabled={!editable || !duration || !!pending || checking}
          onSave={save}
          onCancel={() => setReset(value => value + 1)}
        />}
      </div>
    </NodeToolbar>}
  </>
}
