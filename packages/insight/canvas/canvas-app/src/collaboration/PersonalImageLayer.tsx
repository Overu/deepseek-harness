import { useEffect, useRef, useState } from 'react'
import type { Node } from '@xyflow/react'
import { toast } from 'sonner'
import { uploadFile } from '@/services/upload/uploadFile'
import { isToolUsable } from '@/components/canvasFlow/utils/modelPermission'
import { useFlowStore } from '@/store/flowStore'
import { getCanvasViewBinding, type CanvasViewBinding } from '../canvas-service-binding'
import { readDesktopIdentity } from '../desktop-identity'
import { isDesktopProcessOwned } from '../process-ownership'
import { isNodeEditProtected } from '../canvas-node-protection'
import { CollaborationError, type JsonObject } from './protocol'
import { collaborationMessage } from './error-message'
import { CollaborativeImageLayer } from './imageLayer'
import { imageLayerDocument, matchesLayerInput } from './imageLayerInput'
import { serializeImageLayeringPrompt } from './imageLayerControls/imageLayoutParams'
import { ImageLayeringTaskController, type ImageLayeringUiState } from './PersonalImageLayerTaskController'

type Actor = Awaited<ReturnType<typeof readDesktopIdentity>>
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const changed = () => new CollaborationError('VERSION_CONFLICT', '画布、输入图片或编辑权限已变化，请重新选择节点')

function currentInput(binding: CanvasViewBinding, id: string, layer: unknown) {
  if (!object(layer) || typeof layer.sourceImage !== 'string') return false
  const { nodes, edges } = binding.store.getState()
  const links = edges.filter(edge => edge.target === id && edge.targetHandle === 'image_target')
  const edge = links[0]
  if (links.length !== 1) return false
  const source = nodes.find(node => node.id === edge.source && node.type === 'image')
  if (!source || typeof source.data.value !== 'string') return false
  const params = source.data.params
  const change = object(params) && object(params.imageFileChange) ? params.imageFileChange.id : undefined
  const connection = edge.data?.imageLayerInputId
  return matchesLayerInput(layer, source.id, edge.id, source.data.value,
    typeof connection === 'string' ? connection : undefined, typeof change === 'string' ? change : undefined)
}

function writable(binding: CanvasViewBinding, id: string) {
  const state = binding.store.getState()
  if (getCanvasViewBinding() !== binding || binding.collaboration || state.canvasId !== binding.canvasId ||
      state.readOnly || state.versionConflict || isDesktopProcessOwned(id) || !isToolUsable(state.toolNodePermission, 'imageLayoutTool')) return
  return state.nodes.find(item => item.id === id && item.type === 'imageLayoutTool' && !isNodeEditProtected(item))
}

/** Save the prompt under its original account and check the current input before submitting a paid task. */
export function PersonalImageLayer({ node, disabled, prepareNodes, onTryConnect }: {
  node: Node
  disabled: boolean
  prepareNodes(count: number): Node[]
  onTryConnect(): void
}) {
  const { id } = node
  const binding = getCanvasViewBinding()
  const readOnly = useFlowStore(state => state.readOnly || state.versionConflict)
  const owned = isDesktopProcessOwned(id)
  const [ui, setUi] = useState<ImageLayeringUiState>({ busy: false })
  const [attempt, setAttempt] = useState(0)
  const [actor, setActor] = useState<Actor>()
  const controller = useRef<ImageLayeringTaskController | undefined>(undefined)
  const prepare = useRef(prepareNodes)
  prepare.current = prepareNodes
  const save = useRef<Promise<void> | undefined>(undefined)
  const [failedPrompt, setFailedPrompt] = useState<JsonObject>()
  const sending = useRef(false)
  const running = ui.busy || (object(node.data.taskInfo) && node.data.taskInfo.status === 'running')
  const delivery = object(node.data.params) ? node.data.params.layerDelivery : undefined
  const needsRecovery = object(delivery) && delivery.phase !== 'complete' && delivery.phase !== 'failed'
  const [activated, setActivated] = useState(false)
  useEffect(() => {
    if (node.selected || running || needsRecovery) setActivated(true)
  }, [node.selected, running, needsRecovery])
  useEffect(() => {
    if (!activated || !binding || binding.collaboration || readOnly || owned) return
    let disposed = false
    const start = async () => {
      const identity = await readDesktopIdentity()
      if (disposed || getCanvasViewBinding() !== binding) return
      const instance = new ImageLayeringTaskController({
        nodeId: id, canvasId: binding.canvasId, actorUserId: identity.userId, environment: identity.environment,
        prepareNodes: count => prepare.current(count),
        canRun: (image) => {
          const params = writable(binding, id)?.data.params
          return !disposed && object(params) && object(params.layerPrompt) &&
            params.layerPrompt.sourceImage === image && currentInput(binding, id, params.layerPrompt)
        },
        setUi: (next) => { if (!disposed) setUi(next) },
      })
      controller.current = instance
      setUi({ busy: false })
      setActor(identity)
      await instance.resume()
    }
    void start().catch((error) => {
      if (!disposed) setUi({ busy: false, message: collaborationMessage(error), canRetry: true })
    })
    return () => {
      disposed = true
      controller.current?.dispose()
      controller.current = undefined
      setActor(undefined)
    }
  }, [activated, binding, id, readOnly, owned, attempt])

  const active = () => !!binding && !!actor && !!controller.current && !!writable(binding, id)
  const change = ({ layerPrompt }: JsonObject) => {
    if (!binding || !actor || !active() || !currentInput(binding, id, layerPrompt)) return false
    const state = binding.store.getState()
    const current = writable(binding, id)!
    const params = { ...(object(current.data.params) ? current.data.params : {}), layerPrompt }
    state.actions.updateNodeData(id, { ...current.data, params }, true, false)
    const pending = state.actions.partialUpdate(binding.canvasId, () => {
      const latest = writable(binding, id)
      if (!latest || !currentInput(binding, id, layerPrompt)) throw changed()
      const latestParams = object(latest.data.params) ? latest.data.params : {}
      return { updateNodes: [{ id, data: { params: { ...latestParams, layerPrompt } } }] }
    }, undefined, actor.userId, actor.environment).then(() => {})
    setFailedPrompt(undefined)
    save.current = pending
    void pending.catch((error) => {
      if (save.current === pending && active()) {
        setFailedPrompt({ layerPrompt })
        toast.error(collaborationMessage(error))
      }
    })
    return true
  }
  return <>
    <CollaborativeImageLayer node={node} editable={!disabled && !running && !ui.canRetry && active()}
      onTryConnect={onTryConnect} change={change} personal={{
        actor, active, running,
        async upload(file) {
          if (!actor || !active()) throw changed()
          return (await uploadFile(file, { actorUserId: actor.userId, actorEnvironment: actor.environment })).url
        },
        async run(snapshot, prompt) {
          if (sending.current) return
          sending.current = true
          const task = controller.current
          const pending = save.current
          try {
            await pending
            if (!binding || !task || task !== controller.current || save.current !== pending) throw changed()
            const params = writable(binding, id)?.data.params
            const layer = object(params) ? params.layerPrompt : undefined
            const doc = object(layer) && imageLayerDocument(layer.doc)
            if (!doc || !object(layer) || layer.sourceImage !== snapshot.sourceImage ||
                !currentInput(binding, id, layer) || serializeImageLayeringPrompt(doc) !== prompt) throw changed()
            await task.start({ snapshot, prompt })
          } finally { sending.current = false }
        },
      }} />
    {failedPrompt && binding && active() && currentInput(binding, id, failedPrompt.layerPrompt) &&
      <div role='alert' className='nodrag absolute inset-x-0 top-full z-20 rounded-md bg-popover p-2 text-sm'>
        分层提示词尚未保存 <button type='button' className='underline' onClick={() => change(failedPrompt)}>重试保存</button>
      </div>}
    {ui.message && <div role='status' className='nodrag absolute inset-x-0 top-full z-20 rounded-md bg-popover p-2 text-sm'>
      {ui.message}
      {ui.canRetry && <button type='button' className='ml-2 underline' onClick={() => {
        const task = controller.current
        setUi({ busy: true })
        if (!task) {
          setAttempt(value => value + 1)
          return
        }
        void task.resume().catch((error) => {
          if (task === controller.current) setUi({ busy: false, message: collaborationMessage(error), canRetry: true })
        })
      }}>重试</button>}
    </div>}
  </>
}
