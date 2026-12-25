import { useQuery } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import type { Node } from '@xyflow/react'
import { useRef, useState, useSyncExternalStore } from 'react'
import { collaborationMessage } from './error-message'
import { CollaborationWorkflowRunControls } from './RunControls'
import type { CollaborationView } from './view'

/** A selected group exposes the active task even when the group hides its start button. */
export function GroupRunControls({ view, node }: { view: CollaborationView; node: Node }) {
  const state = useSyncExternalStore(view.subscribe, view.getState, view.getState)
  const api = view.groupRuns
  const [stopping, setStopping] = useState(false)
  const [failure, setFailure] = useState('')
  const inFlight = useRef(false)
  const query = useQuery({
    queryKey: ['canvas-group-run', api?.canvasId, state.actorUserId, node.id],
    queryFn: () => api!.read(node.id),
    enabled: !!api && state.connected,
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) => {
      const error = state.error
      if (error && 'code' in error && ['FORBIDDEN', 'UNAUTHENTICATED', 'NOT_FOUND'].includes(String(error.code))) return false
      return error ? 5000 : 3000
    },
  })
  if (!api || !state.connected) return <span role='status'>等待连接</span>
  if (query.isError) return <button type='button' className='whitespace-nowrap px-2 text-sm'
    title={collaborationMessage(query.error)} onClick={() => void query.refetch()}>重新查询组任务</button>
  if (!query.isSuccess) return <span role='status'>正在查询组任务</span>
  const run = query.data
  if (!run) return 'showRunButton' in node && node.showRunButton === false ? null : <CollaborationWorkflowRunControls view={view} nodes={[node]} />
  if (stopping || run.status === 'STOPPING') return <span role='status'>正在中断</span>
  if (!run.canInterrupt || node.data.interruptible === false)
    return <span role='status' className='flex h-8 items-center gap-1.5 px-2 text-sm text-muted-foreground'><LoaderCircle size={14} className='animate-spin' aria-hidden />执行中</span>

  const interrupt = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setFailure('')
    setStopping(true)
    try {
      await api.interrupt(node.id, run.taskId)
    } catch (error) {
      setFailure(collaborationMessage(error))
    } finally {
      await query.refetch()
      inFlight.current = false
      setStopping(false)
    }
  }
  return <>
    <button type='button' className='h-8 whitespace-nowrap rounded-lg px-2 text-sm hover:bg-white/10'
      onClick={() => void interrupt()}><span className='icon-termination iconfont text-lg' aria-hidden />中断执行</button>
    {failure && <span role='alert' className='max-w-48 text-xs'>{failure}</span>}
  </>
}
