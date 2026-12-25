import type { ReactNode, SyntheticEvent } from 'react'
import { cn } from '@/lib/utils'

interface ModelParamControlsProps {
  readOnly: boolean
  className?: string
  children: ReactNode
}

function blockInteraction(event: SyntheticEvent) {
  event.preventDefault()
  event.stopPropagation()
}

/** data.modelParamsReadOnly 仅锁定模型控件；提示词编辑器和执行按钮独立保留。 */
export default function ModelParamControls({ readOnly, className, children }: ModelParamControlsProps) {
  if (!readOnly) return className ? <div className={className}>{children}</div> : <>{children}</>

  // fieldset 禁用原生表单控件，捕获事件同时覆盖自定义开关与滑块。
  return (
    <fieldset
      disabled
      aria-label='模型参数只读'
      title='模型参数只读'
      className={cn(className ?? 'contents', '[&>*]:opacity-70 [&_*]:!cursor-default')}
      onPointerDownCapture={blockInteraction}
      onClickCapture={blockInteraction}
      onKeyDownCapture={(event) => {
        if (event.key !== 'Tab') blockInteraction(event)
      }}
    >
      {children}
    </fieldset>
  )
}
