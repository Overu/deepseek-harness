import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getAssetByFileUrl } from '@/api/asset'
import { parseSourceParam } from '@/components/Asset/AssetDetail/utils'
import { useFlowStore } from '@/store/flowStore'
import { getCanvasViewBinding } from '../canvas-service-binding'
import { formalChoices, type SharedSeedanceDraft } from './seedanceFormal'
import { CollaborationError } from './protocol'

/** Prepare a formal node in the personal graph. The node's normal controls own execution. */
export function PersonalSeedanceFormalControl({ nodeId, url }: { nodeId: string; url?: string }) {
  const node = useFlowStore(store => store.nodes.find(item => item.id === nodeId))
  const modelsMap = useFlowStore(store => store.modelsMap)
  const modelNodePermission = useFlowStore(store => store.modelNodePermission)
  const readOnly = useFlowStore(store => store.readOnly)
  const canvasId = useFlowStore(store => store.canvasId)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reviewPending, setReviewPending] = useState(false)
  const params = node?.data.params as Record<string, unknown> | undefined
  const modes = modelsMap.video as Array<{ value: string; params: Array<{ value: string; taskType?: string }> }> | undefined
  const draftModel = modes?.find(mode => mode.value === params?.modelType)?.params.find(model => model.value === params?.model)
  const lookup = !!url && !params?.draft_task_id && url !== params?.excludedDraftUrl &&
    (draftModel?.taskType === 'async_video_draft_create' || params?.lookupDraftAsset === true)
  const draft = useQuery({
    queryKey: ['seedanceDraftAsset', canvasId, url], enabled: !!lookup, retry: false,
    queryFn: async () => {
      const response = await getAssetByFileUrl({ fileUrl: url! })
      const parsed = typeof response.data?.sourceParam === 'string' ? parseSourceParam(response.data.sourceParam) : null
      const old = parsed?.params
      if (!old || old.modelType !== 'async_video_draft_create' || typeof old.draft_task_id !== 'string' || !old.draft_task_id ||
          typeof old.model !== 'string' || typeof old.draft_input_mode !== 'string') return null
      const expiresAt = typeof old.draft_created_at === 'number' ? old.draft_created_at + 14 * 86400000 : null
      return { old, input: parsed?.input, expiresAt }
    },
  })
  if (!draft.data || !node || !url) return null
  const asset = draft.data
  const expired = asset.expiresAt !== null && Date.now() >= asset.expiresAt
  const info: SharedSeedanceDraft = { resultUrl: url, expiresAt: asset.expiresAt ?? Number.MAX_SAFE_INTEGER,
    model: String(asset.old.model), inputMode: String(asset.old.draft_input_mode) }
  const choices = formalChoices({ modelsMap, modelNodePermission }, info)
  const key = `dsh:personal-formal:${canvasId}:${nodeId}`
  async function create(resolution: string, label: string) {
    if (busy || readOnly || expired || getCanvasViewBinding()?.collaboration) return
    setBusy(true); setError('')
    try {
      if (!navigator.locks) throw new CollaborationError('READ_ONLY', '当前环境无法安全核对重复操作，请更新客户端')
      await navigator.locks.request(key, async () => {
        const binding = getCanvasViewBinding()
        if (!binding || binding.collaboration) throw new CollaborationError('READ_ONLY', '画布会话已关闭，请重新打开')
        await binding.guard.run(async () => {
          const before = useFlowStore.getState()
          const source = before.nodes.find(item => item.id === nodeId)
          if (before.canvasId !== canvasId || before.readOnly || !source || source.data.value !== url || getCanvasViewBinding()?.collaboration) throw new CollaborationError('VERSION_CONFLICT', '画布或样片已变化，请重新打开')
          if (localStorage.getItem(key)) throw new CollaborationError('SUBMISSION_UNKNOWN', '上次保存结果尚未确认，请先核对画布中的正片节点')
          if (before.nodes.some((item) => {
            const target = item.data.params as Record<string, unknown> | undefined
            return !item.data.value && target?.draft_task_id === asset.old.draft_task_id && target?.resolution === resolution &&
            before.edges.some(edge => edge.source === nodeId && edge.target === item.id)
          })) throw new CollaborationError('TOOL_PENDING', '已有相同分辨率的正片节点，请选择该节点继续生成')
          const id = crypto.randomUUID(), edgeId = crypto.randomUUID()
          localStorage.setItem(key, JSON.stringify({ id, edgeId }))
          const width = source.measured?.width || source.width || 400
          const initialSource = JSON.stringify({ position: source.position, parentId: source.parentId, data: source.data })
          const verify = () => {
            binding.guard.assertOperationActive()
            const current = useFlowStore.getState()
            const actual = current.nodes.find(item => item.id === nodeId)
            if (getCanvasViewBinding() !== binding || current.canvasId !== canvasId || current.readOnly || actual?.data.value !== url ||
              JSON.stringify({ position: actual?.position, parentId: actual?.parentId, data: actual?.data }) !== initialSource)
              throw new CollaborationError('VERSION_CONFLICT', '画布或样片已变化，请重新打开')
          }
          await before.actions.dragAddNode({ id, type: 'video', position: { x: source.position.x + width + 100, y: source.position.y },
            parentId: source.parentId, data: { title: `正片 ${label}: ${String(source.data.title ?? '')}`, value: '', product: [],
              taskInfo: { status: 'idle' }, params: { ...asset.old, modelType: info.inputMode, resolution }, ...(asset.input ? { input: asset.input } : {}) } },
          { id: edgeId, source: nodeId, target: id, sourceHandle: 'video_source', targetHandle: 'video_target', type: 'default' }, { beforeCreate: verify })
          const current = useFlowStore.getState()
          if (
            current.canvasId !== canvasId ||
              !current.nodes.some(item => item.id === id) ||
              !current.edges.some(edge => edge.id === edgeId)
          )
            throw new CollaborationError('SUBMISSION_UNKNOWN', '正片节点保存结果尚未确认，请核对画布后再操作')
          localStorage.removeItem(key)
        }, () => beforeMutationsIdle(binding))
      })
      setOpen(false)
    } catch (failure) { setError(failure instanceof Error ? failure.message : '无法创建正片节点') }
    finally { setBusy(false) }
  }
  return <>
    <div className='nodrag absolute left-2 top-2 rounded bg-black/70 px-2 py-1 text-xs text-white'>Draft</div>
    <button type='button' disabled={readOnly || expired || busy} onClick={() => { setError(''); setOpen(true) }}
      className='nodrag absolute right-2 top-2 rounded bg-black/70 px-2 py-1 text-xs text-white disabled:opacity-50'>{expired ? '样片已过期' : '生成正片'}</button>
    <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next) }}><DialogContent className='max-w-md'>
      <DialogTitle>准备正片节点</DialogTitle><DialogDescription>选择分辨率后，将创建正片节点。请在节点中核对报价并确认生成。</DialogDescription>
      {choices.length === 0 && <p>暂无可用分辨率</p>}
      <div className='flex flex-wrap gap-2'>{choices.map(choice => <button key={choice.value} type='button' disabled={busy || expired}
        onClick={() => void create(choice.value, choice.label)} className='rounded px-3 py-2 text-sm hover:bg-white/10 disabled:opacity-50'>{choice.label}</button>)}</div>
      {error && <p role='alert'>{error}</p>}
      {error.includes('尚未确认') && <div className='space-y-2'>
        {!reviewPending ? <button type='button' onClick={() => setReviewPending(true)}>我已核对画布</button> : <>
          <p>请确认画布中没有上次创建的正片节点。清除记录后可再次创建。</p>
          <button type='button' onClick={() => void (async () => {
            if (!navigator.locks) return
            await navigator.locks.request(key, () => localStorage.removeItem(key))
            setReviewPending(false); setError('')
          })()}>确认清除待核对记录</button>
        </>}
      </div>}
    </DialogContent></Dialog>
  </>
}

function beforeMutationsIdle(binding: NonNullable<ReturnType<typeof getCanvasViewBinding>>) {
  return binding.store.getState().actions.awaitMutationsIdle()
}
