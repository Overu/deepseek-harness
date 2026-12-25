import { LockKeyhole } from 'lucide-react'
import { NodeToolbar, Position } from '@xyflow/react'
import { memberColor, memberName } from './people'
import type { Decimal } from './protocol'
import './collaboration-presence.css'

export function NodeOccupancy({ userId, displayName, owned }: { userId: Decimal | null; displayName?: string; owned: boolean }) {
  if (!userId || owned) return null
  const label = `${memberName(userId, displayName)} 编辑中`
  return (
    <NodeToolbar isVisible position={Position.Top} align='start' offset={8} className='collab-occupancy-toolbar'>
      <span className='collab-node-owner' role='status' style={{ backgroundColor: memberColor(userId) }} title={label}>
        <LockKeyhole size={12} aria-hidden />
        <span>{label}</span>
      </span>
    </NodeToolbar>
  )
}
