import { type NodeProps, NodeToolbar, Position, useUpdateNodeInternals } from '@xyflow/react'
import NodeOperation from '../../components/nodeControl/NodeOperation'
import NodeTitle, { type titleStyleData } from '../../components/nodeControl/NodeTitle'
import StatusOverlay from '../../components/nodeControl/StatusOverlay'
import LimitHandler from '../../customHandler/LimitHandler'
import { memo, useRef, useState } from 'react'
import { useFlowStore } from '@/store/flowStore'
import { PersonalImageLayer } from '../../../../../../src/collaboration/PersonalImageLayer'
import setting from '../../settings/setting'
import hooks from '../../hooks'
import toolUtil from '../../utils/toolUtil'
import type { Handler } from '../../utils/type'

const nodeType = 'imageLayoutTool'
const { handlersMap } = setting
const { useImageNodeDimensions, useNodeOperations, useNodeResizeObserver,
  useToolPermissionDisabled, useToolOutputChildNodes, useTopNodeToolbarVisible } = hooks
const { defaultWidth, defaultHeight } = toolUtil
const handlers = handlersMap[nodeType]

const ImageLayoutTool = (props: NodeProps) => {
  const { id, selected, width, height, positionAbsoluteX, positionAbsoluteY } = props
  const node = useFlowStore(state => state.nodes.find(item => item.id === id))
  const isSelection = useFlowStore(state => state.isSelection)
  const image = useFlowStore((state) => {
    const edge = state.edges.find(item => item.target === id && item.targetHandle === 'image_target')
    const url = state.nodes.find(item => item.id === edge?.source)?.data.value
    return typeof url === 'string' ? url : ''
  })
  const [focus, setFocus] = useState(false)
  const nodeRef = useRef<HTMLDivElement>(null)
  const updateNodeInternals = useUpdateNodeInternals()
  const disabled = useToolPermissionDisabled(nodeType)
  const { prepareChildNodes } = useToolOutputChildNodes({
    toolNodeId: id, nodeWidth: width, sourceHandleId: 'image_source', childInitialStatus: 'success',
  })
  const { handleCopy, handleDelete, handleEdit, handleChangeTitleStyle, handleAddPrevNode } = useNodeOperations(id, props.data)
  const showToolbar = useTopNodeToolbarVisible(!focus && !isSelection && selected)
  useNodeResizeObserver(nodeRef, id, updateNodeInternals)
  useImageNodeDimensions(id, image, width ?? defaultWidth, height ?? defaultHeight)
  if (!node) return null
  const { title, titleStyle, taskInfo } = node.data
  const task = taskInfo as { status?: string; errorMsg?: string } | undefined
  return (
    <div ref={nodeRef} className='rounded-2xl relative hover:ring-2 ring-white/65 transition-all' style={{ width: width || defaultWidth, height: height || defaultHeight }}>
      {handlers.map((item: Handler) => <LimitHandler type={item.type} position={item.position}
        id={item.id} style={item.style} key={item.id} limit={item.limit} />)}
      <PersonalImageLayer node={{ ...node, selected: selected && !isSelection }} disabled={disabled}
        prepareNodes={count => prepareChildNodes({ count, layout: 'vertical', gapX: 120, useRandomOffset: false })}
        onTryConnect={() => handleAddPrevNode(nodeType, { x: positionAbsoluteX, y: positionAbsoluteY })} />
      <NodeTitle name={String(title ?? '')} nodeType={nodeType} selected={selected} titleStyle={titleStyle as titleStyleData | undefined}
        setTitleStyle={handleChangeTitleStyle} onEdit={handleEdit} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} />
      {task?.status === 'failure' && <StatusOverlay status={task.status} errorMsg={task.errorMsg} type={nodeType} id={id} />}
      <NodeToolbar isVisible={showToolbar} position={Position.Top} align='center' offset={36}>
        <NodeOperation type={nodeType} url={image} status={task?.status ?? ''} previewUrls={[image]} onCopy={handleCopy} onDelete={handleDelete} />
      </NodeToolbar>
    </div>
  )
}

export default memo(ImageLayoutTool)
