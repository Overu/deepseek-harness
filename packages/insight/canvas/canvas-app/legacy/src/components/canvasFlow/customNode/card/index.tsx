import { memo, useContext } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { CanvasCardRenderersContext } from './renderer'

function CanvasCard({ id, data, isConnectable }: NodeProps) {
  const renderers = useContext(CanvasCardRenderersContext)
  const params = data.params
  const viewKey = params && typeof params === 'object' && 'viewKey' in params ? params.viewKey : undefined
  const Renderer = typeof viewKey === 'string' && Object.hasOwn(renderers, viewKey) ? renderers[viewKey] : undefined
  return (
    <div className='nowheel relative h-full w-full'>
      {Renderer ? (
        <Renderer id={id} data={data} readOnly />
      ) : (
        <section className='nowheel h-full min-w-48 overflow-auto rounded-xl border border-border bg-card p-4 text-card-foreground'>
          <h3 className='font-medium'>{typeof data.title === 'string' && data.title ? data.title : '卡片'}</h3>
          {typeof data.value === 'string' && data.value && <p className='mt-2 whitespace-pre-wrap break-words text-sm'>{data.value}</p>}
        </section>
      )}
      <Handle type='source' position={Position.Right} id='text_source' isConnectable={isConnectable} />
    </div>
  )
}

export default memo(CanvasCard)
