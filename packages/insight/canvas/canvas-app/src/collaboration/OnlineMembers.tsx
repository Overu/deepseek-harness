// Baseline canvas 5d657882, adapted for the desktop-owned collaboration view.
import { ChevronDown, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { collaborationButtonClass } from './headerStyles'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { memberColor } from './people'
import type { CanvasPeopleSnapshot, CanvasPerson } from './people'
import { collaborationHeaderCopy as copy } from './headerCopy'

export function MemberAvatar({ person }: { person: Pick<CanvasPerson, 'userId' | 'displayName' | 'avatarUrl'> }) {
  return (
    <span className='collab-avatar' style={{ borderColor: memberColor(person.userId) }}>
      <span aria-hidden>{Array.from(person.displayName)[0] || copy.person}</span>
      {person.avatarUrl && (
        <img
          src={person.avatarUrl}
          alt=''
          loading='lazy'
          referrerPolicy='no-referrer'
          onLoad={(event) => {
            event.currentTarget.hidden = false
          }}
          onError={(event) => {
            event.currentTarget.hidden = true
          }}
        />
      )}
    </span>
  )
}

export function OnlineMembers({
  people,
  actor,
  connected,
  synchronized,
  onLeave,
}: {
  people: CanvasPeopleSnapshot
  actor: string
  connected: boolean
  synchronized: boolean
  onLeave?: () => void
}) {
  const available = connected && people.status === 'AVAILABLE'
  const label = available ? copy.count(people.userCount) : connected ? copy.unavailable : copy.reconnecting
  const syncLabel = !connected ? copy.connecting : synchronized ? copy.synchronized : copy.synchronizing
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant='ghost' className={`collab-online-trigger ${collaborationButtonClass}`} aria-label={copy.inspect(label, syncLabel)}>
          <span className='collab-online-sync' role='status' aria-atomic='true'>
            <i className='collab-online-dot' data-synced={connected && synchronized} aria-hidden />
            {syncLabel}
          </span>
          {available ? (
            <>
              <span className='collab-avatar-stack' aria-hidden>
                {people.items.slice(0, 5).map(person => (
                  <MemberAvatar key={person.userId} person={person} />
                ))}
              </span>
              <span>{people.userCount}</span>
            </>
          ) : (
            <Users size={16} aria-hidden />
          )}
          <ChevronDown size={12} className='collab-online-chevron' aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className='collab-online-panel max-w-[calc(100vw-1rem)]' align='end' aria-label={copy.collaborators}>
        <div className='collab-online-heading'>
          <h2>{copy.collaborators}{available ? ` · ${people.userCount}` : ''}</h2>
          {available && <span>{copy.online}</span>}
        </div>
        {available ? (
          <ul>
            {people.items.map(person => (
              <li key={person.userId}>
                <MemberAvatar person={person} />
                <span className='collab-online-name'>
                  {person.displayName}
                  {person.userId === actor ? copy.me : ''}
                </span>
                <i className='collab-online-dot' style={{ backgroundColor: memberColor(person.userId) }} aria-hidden />
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-muted-foreground'>{label}</p>
        )}
        {onLeave && (
          <Button type='button' size='sm' variant='secondary' className='w-full' onClick={onLeave}>
            {copy.leave}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}
