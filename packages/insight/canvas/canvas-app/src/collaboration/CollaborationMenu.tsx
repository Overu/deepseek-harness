import type { ReactNode } from 'react'
import { ChevronDown, UserPlus, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { canvasMembersCopy as copy } from '../locales'
import { collaborationButtonClass } from './headerStyles'

/** Baseline collaboration menu with the desktop-owned member panels. */
export function CollaborationMenu({ onSelect, disabled = false, shared = false, owner = true, backup = false, children }: {
  onSelect?: (section: 'members' | 'invite' | 'usage' | 'backup') => void
  disabled?: boolean
  shared?: boolean
  owner?: boolean
  backup?: boolean
  children?: ReactNode
}) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button type="button" variant={shared ? 'ghost' : 'outline'} aria-label={copy.menu} disabled={disabled}
        className={shared ? collaborationButtonClass : 'h-8 gap-2 rounded-lg border-white/20 bg-neutral-800 text-white hover:bg-neutral-700'}>
        <Users size={16} aria-hidden />{copy.menu}<ChevronDown size={12} aria-hidden />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="z-50 min-w-48 border-white/20 bg-neutral-800 text-white">
      {onSelect && <>
        {owner && <DropdownMenuItem onSelect={() => onSelect('members')}><Users size={14} aria-hidden />{copy.members}</DropdownMenuItem>}
        {owner && <DropdownMenuItem onSelect={() => onSelect('invite')}><UserPlus size={14} aria-hidden />{copy.invite}</DropdownMenuItem>}
        {shared && <DropdownMenuItem onSelect={() => onSelect('usage')}>{copy.usage}</DropdownMenuItem>}
        {shared && !owner && backup && <DropdownMenuItem onSelect={() => onSelect('backup')}>{copy.backup}</DropdownMenuItem>}
      </>}
      {children}
    </DropdownMenuContent>
  </DropdownMenu>
}
