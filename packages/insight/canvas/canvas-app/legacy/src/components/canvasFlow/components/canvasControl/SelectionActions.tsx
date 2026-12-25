import type { MouseEventHandler } from 'react'
import type { Node } from '@xyflow/react'
import { Copy, Trash2 } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import GroupDownload from '../../customNode/group/GroupDownload'
import type { LayoutMode } from '../../utils/autoLayout'
import LayoutMenu from './LayoutMenu'

export const selectionToolbarClass = 'flex items-center gap-1 border-2 rounded-[10px] p-1 bg-popover border-outline-default dark:border-border text-foreground'

interface SelectionActionsProps {
  nodes: Node[]
  disabled?: boolean
  onGroup?: () => void
  onUngroup?: () => void
  onLayout?: (mode: LayoutMode) => void
  onCopy?: () => void
  onDelete?: MouseEventHandler
}

/** Group and multi-selection share the same actions. Only the owner supplies mutations. */
export function SelectionActions({ nodes, disabled, onGroup, onUngroup, onLayout, onCopy, onDelete }: SelectionActionsProps) {
  const groupLabel = onGroup ? '组合' : '解组'
  const actions = [
    { label: '复制', icon: Copy, onClick: onCopy, color: 'hover:bg-fill' },
    { label: '删除', icon: Trash2, onClick: onDelete, color: 'text-red-400 hover:bg-red-500/20' },
  ]
  return <>
    {(onGroup || onUngroup) && <button type="button" aria-label={groupLabel} disabled={disabled}
      className="text-sm w-11 h-8 leading-8 text-center cursor-pointer rounded-lg hover:bg-fill disabled:opacity-50"
      onClick={onGroup ?? onUngroup}>{groupLabel}</button>}
    <LayoutMenu nodes={nodes} disabled={disabled} onLayout={onLayout} />
    <TooltipProvider>
      <GroupDownload nodes={nodes} />
      {actions.map(({ label, onClick, icon: Icon, color }) => onClick && (
        <Tooltip key={label}>
          <TooltipTrigger asChild>
            <button type="button" aria-label={label} disabled={disabled} onClick={onClick}
              className={`flex items-center justify-center rounded-lg transition-colors h-8 w-8 cursor-pointer disabled:opacity-50 ${color}`}>
              <Icon size={20} />
            </button>
          </TooltipTrigger>
          <TooltipContent><p>{label}</p></TooltipContent>
        </Tooltip>
      ))}
    </TooltipProvider>
  </>
}
