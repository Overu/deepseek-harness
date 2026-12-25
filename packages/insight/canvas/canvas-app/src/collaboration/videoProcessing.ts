import util from '@/components/canvasFlow/utils/util'
import { conflict } from './nativeGraph'
import { canonicalJson, CollaborationError, type CanvasSnapshot, type JsonObject } from './protocol'
import { trackToolResults, type ToolResident } from './toolRecovery'
import type { ToolLease } from './specialty'
import { toolPending, toolFinished, type CanvasToolRuns, type ToolQuote, type ToolRecord } from './toolRuns'
import { buildVideoProcessTask } from './videoProcess/buildTask'
import { planVideoProcessOutput } from './videoProcess/output'
import type { VideoProcessSession, VideoProcessState } from './videoProcess/VideoProcessControl'

function operands(snapshot: CanvasSnapshot, id: string) {
  const { nodes, edges } = snapshot.graph
  const { videos, mediaByTypeCounts, mediaInputs } = util.getSourceMap(nodes, edges, id)
  const params = nodes.find(node => node.id === id)?.data.params
  return {
    params: params && typeof params === 'object' && !Array.isArray(params) ? params : {},
    mediaInputs,
    videoUrl: typeof videos[0]?.value === 'string' ? videos[0].value.trim() : '',
    single: mediaByTypeCounts.videos === 1 && videos.length === 1,
  }
}

function taskStatus(record?: ToolRecord) {
  if (!record || record.cancelled) return
  if (!record.accepted) return '任务提交结果待确认'
  if (!record.task || ['ACCEPTED', 'RUNNING'].includes(record.task.status)) return '视频处理中'
  if (record.projectionPending) return '等待同步视频处理结果'
  if (!toolFinished(record)) return '等待赛点结算'
  return { SUCCEEDED: '视频处理完成', CANCELLED: '任务已取消', FAILED: '视频处理失败' }[record.task.status as 'SUCCEEDED' | 'CANCELLED' | 'FAILED']
}

/** Keep recovery independent of editor lifetime. Never resubmit a request whose outcome is unknown. */
export function createVideoProcessing(api: CanvasToolRuns | undefined, resident: ToolResident) {
  const submitting = new Set<string>()
  const records = () => api?.records().filter(record => record.intent.payload.type === 'VIDEO_PROCESS') ?? []
  const pending = (id: string) => records().some(record => record.intent.payload.nodeId === id && toolPending(record))
  const refresh = trackToolResults(api, resident, records, submitting)
  function open(lease: ToolLease): VideoProcessSession {
    if (!api) throw new CollaborationError('READ_ONLY', '当前连接不支持视频处理')
    const manager = api
    const { id, snapshot } = lease
    let closed = false
    let approved: ToolQuote | undefined
    let cached: VideoProcessState | undefined
    const assertActive = () => {
      if (closed) throw conflict()
      lease.assertActive()
    }
    const check = (version: string) => {
      assertActive()
      if (snapshot().collaborationVersion !== version || !snapshot().permissions.canExecute ||
          !snapshot().graph.nodes.some(node => node.id === id && node.type === 'videoProcessTool')) throw conflict()
    }
    const task = () => {
      const current = operands(snapshot(), id)
      return buildVideoProcessTask(id, current, current.params)
    }
    const busy = () => submitting.has(id) || pending(id)
    const version = () => snapshot().collaborationVersion
    return {
      recordActivity: () => { if (!closed) lease.recordActivity() },
      subscribe: lease.subscribe,
      reportError: lease.reportError,
      getState() {
        try {
          assertActive()
          const status = taskStatus(records().filter(item => item.intent.payload.nodeId === id).at(-1))
          const canEdit = !busy()
          const current = { active: true, canEdit, canExecute: canEdit && snapshot().permissions.canExecute &&
              snapshot().graph.nodes.some(node => node.id === id && node.type === 'videoProcessTool'),
          version: version(), ...operands(snapshot(), id), status }
          if (!cached || JSON.stringify(cached) !== JSON.stringify(current)) cached = structuredClone(current)
        } catch (error) {
          if (!cached || cached.active) cached = {
            version: '', params: {}, single: false, videoUrl: '', ...cached, active: false, canEdit: false, canExecute: false,
            status: error instanceof CollaborationError ? error.message : '无法确认工具状态，请重新打开',
          }
        }
        return cached
      },
      async save(params: JsonObject) {
        assertActive()
        if (busy()) throw conflict()
        approved = undefined
        const data: JsonObject = {}
        for (const field of ['algorithmTaskType', 'modelId', 'resolution', 'duration', 'prompt', 'aspectRatio']) {
          if (Object.hasOwn(params, field)) data[field] = params[field]
        }
        await lease.commit([{ type: 'patchNode', nodeId: id, nodeRevision: snapshot().nodeRevisions[id], patch: { data: { params: data } }, removePaths: [] }])
      },
      async quote() {
        const current = version()
        approved = undefined
        check(current)
        if (busy()) throw conflict()
        const quote = await manager.quote({ ...task(), expectedCanvasVersion: current })
        check(current)
        approved = structuredClone(quote)
        return quote
      },
      async submit(quote) {
        if (!approved?.can_submit || canonicalJson(quote) !== canonicalJson(approved) || busy()) throw conflict()
        const limit = approved
        approved = undefined
        check(limit.canvas_version)
        const input = task()
        const outputId = crypto.randomUUID()
        const edgeId = crypto.randomUUID()
        const plan = planVideoProcessOutput(snapshot(), id, outputId, edgeId, lease.catalog())
        let record: ToolRecord | undefined
        let outputVersion: string | undefined
        submitting.add(id)
        try {
          await lease.commit(plan.operations)
          outputVersion = version()
          const expectedCanvasVersion = outputVersion
          const current = snapshot()
          const output = current.graph.nodes.find(node => node.id === outputId)
          if (!output || output.data.type !== 'tool' || output.data.value || !current.graph.edges.some(edge => edge.id === edgeId &&
            edge.source === id && edge.target === outputId) || canonicalJson(task()) !== canonicalJson(input)) throw conflict()
          const ids = [id, outputId, ...current.graph.edges.filter(edge => edge.target === id &&
            current.graph.nodes.some(node => node.id === edge.source)).map(edge => edge.source)]
          await lease.execute(ids, () => check(expectedCanvasVersion), async (verify) => {
            verify()
            const payload = { ...input, expectedCanvasVersion, data: { ...input.data, childNodeIds: plan.ids } }
            const final = await manager.quote(payload)
            verify()
            if (!final.can_submit || final.billing_account_id !== limit.billing_account_id ||
                final.discounted_points > limit.discounted_points)
              throw new CollaborationError('PRICE_CHANGED', '费用或付款账号已变化，请重新试算')
            record = await manager.prepare(payload, final)
            const accepted = await manager.send(record, lease.session, verify)
            if (!accepted.accepted) throw conflict()
          })
          await resident.recover()
          resident.balance()
        } catch (error) {
          // Never delete an output after an uncertain dispatch, or one modified by another editor.
          const settled = record && await manager.resolve(record, true).catch(() => null)
          if (settled?.accepted) { await resident.recover(); resident.balance(); return }
          if ((!record || settled?.cancelled) && outputVersion && version() === outputVersion &&
              snapshot().nodeRevisions[outputId] === '0' && snapshot().edgeRevisions[edgeId] &&
              snapshot().graph.nodes.some(node => node.id === outputId && node.data.type === 'tool' && !node.data.value)) {
            await lease.commit([{ type: 'deleteNode', nodeId: outputId, nodeRevision: '0',
              expectedEdgeRevisions: { [edgeId]: snapshot().edgeRevisions[edgeId] } }])
          }
          throw error
        } finally { submitting.delete(id); resident.notify() }
      },
      refresh,
      async close() { closed = true; approved = undefined },
    }
  }
  return { open, refresh }
}
