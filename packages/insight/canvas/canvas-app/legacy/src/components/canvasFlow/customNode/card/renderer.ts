import { createContext, type ComponentType } from 'react'
import type { NodeProps } from '@xyflow/react'

export interface CanvasCardProps {
  id: string
  data: Readonly<NodeProps['data']>
  readOnly: boolean
}

/** 同一画布可按节点的 data.params.viewKey 注册多种卡片视图。 */
export const CanvasCardRenderersContext = createContext<Readonly<Record<string, ComponentType<CanvasCardProps>>>>({})

/** readOnlyForm 是早期画布快照中的旧类型。新卡片统一写入 card。 */
export const isCanvasCardType = (type?: string) => type === 'card' || type === 'readOnlyForm'
