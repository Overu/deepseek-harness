import { useMemo } from 'react'
import type { Node } from '@xyflow/react'
import { useFlowStore } from '@/store/flowStore'
import ToolModal from '../../../components/promptControl/ToolModal'
import util from '../../../utils/util'
import { NativeToolRunControl } from '../../../../../../../src/collaboration/NativeToolRunControl'
import type { CollaborationView } from '../../../../../../../src/collaboration/view'
import type { JsonObject } from '../../../../../../../src/collaboration/protocol'
import StoryboardPromptModel from './StoryboardPromptModel'
import type { StoryboardMode } from './types'

/** Use the baseline script panel with resident quote, lock and recovery handling. */
export function CollaborativeStoryboardPrompt({ node, editable, change, view }: {
  node: Node
  editable: boolean
  change(patch: JsonObject): void
  view: CollaborationView
}) {
  const nodes = useFlowStore(state => state.nodes)
  const edges = useFlowStore(state => state.edges)
  const input = useMemo(() => util.getSourceMap(nodes, edges, node.id), [nodes, edges, node.id])
  const params = node.data.params && typeof node.data.params === 'object' && !Array.isArray(node.data.params) ? node.data.params as Record<string, unknown> : {}
  const mode: StoryboardMode = params.mode === 'gen_script' || params.mode === 'video_understand' ? params.mode : 'custom'
  const prompt = typeof params.prompt === 'string' ? params.prompt : ''
  const inputConnections = { hasText: edges.some(edge => edge.target === node.id && edge.targetHandle === 'text_target'),
    hasImage: edges.some(edge => edge.target === node.id && edge.targetHandle === 'image_target'),
    hasVideo: edges.some(edge => edge.target === node.id && edge.targetHandle === 'video_target') }
  return <ToolModal id={node.id} radius='large'>
    <p className='px-4 pt-3 text-xs text-white/65'>生成脚本会替换当前表格，请先保存需要保留的内容</p>
    <StoryboardPromptModel nodeId={node.id} readOnly={!editable} isExcute={!editable} status={editable ? 'success' : 'running'} mode={mode}
      data={{ params: { prompt } }} inputConnections={inputConnections} textMap={input.texts} imageMap={input.images}
      videoMap={input.videos} mediaInputs={input.mediaInputs} caculatePoint={0}
      onChangePrompt={value => change({ prompt: value })} onSelectChange={(_key, value) => change({ mode: value })} onSend={() => {}}
      generateControl={(enabled, flush) => <NativeToolRunControl
        disabled={!enabled || !editable || !view.editors || view.getState().canExecute === false}
        open={async () => {
          flush()
          await view.graph?.flushParameters?.(node.id)
          if (!view.editors) throw new Error('工具执行暂不可用')
          return view.editors.nativeTool(node.id)
        }} />}
    />
  </ToolModal>
}
