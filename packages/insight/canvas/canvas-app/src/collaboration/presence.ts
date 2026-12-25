import { parsePeople, unavailablePeople, type CanvasPeopleSnapshot } from './people'
import type { CanvasCollaborationApi } from './transport'
import type { Decimal, WireEvent } from './protocol'

/** Baseline presence (5d657882), scoped to one socket generation of a resident canvas. */
export class CanvasPresence {
  private busy = false
  private dirty = false
  private revision = 0
  private active = true
  snapshot = unavailablePeople()

  constructor(
    private readonly api: Pick<CanvasCollaborationApi, 'presence'>,
    private readonly publish: () => void,
  ) {}

  dispose() {
    this.active = false
    this.snapshot = unavailablePeople()
  }

  receive(event: WireEvent) {
    if (!this.active) return
    if (event.type === 'presence.changed') {
      void this.refresh()
      return
    }
    if (event.type !== 'room.ready' && event.type !== 'heartbeat.ack') return
    if (event.code && event.code !== 'OK') return
    if (!event.payload?.people) {
      if (event.type === 'room.ready') void this.refresh()
      return
    }
    let people: CanvasPeopleSnapshot
    try {
      people = parsePeople(event.payload.people)
    } catch {
      people = unavailablePeople()
    }
    if (people.nextCursor !== null) {
      void this.refresh()
      return
    }
    ++this.revision
    this.dirty = false
    this.snapshot = people
    this.publish()
  }

  private async refresh() {
    const revision = ++this.revision
    if (this.busy) {
      this.dirty = true
      return
    }
    this.busy = true
    let result = unavailablePeople()
    try {
      let cursor: Decimal | undefined
      const seen = new Set<Decimal>()
      const items = new Map<string, CanvasPeopleSnapshot['items'][number]>()
      // At most 512 users, 100 per page, as in the baseline runtime.
      for (let page = 0; page < 6; page++) {
        const latest = parsePeople(await this.api.presence(cursor))
        if (!this.active || revision !== this.revision || latest.status !== 'AVAILABLE') break
        for (const person of latest.items) items.set(person.userId, person)
        if (!latest.nextCursor) {
          if (items.size === latest.userCount) result = { ...latest, items: [...items.values()] }
          break
        }
        if (seen.has(latest.nextCursor)) break
        cursor = latest.nextCursor
        seen.add(cursor)
      }
    } catch {
      // Presence has no authority over the document, locks or editing permissions.
      result = unavailablePeople()
    } finally {
      this.busy = false
      if (this.active && this.dirty) {
        this.dirty = false
        void this.refresh()
      }
    }
    if (this.active && revision === this.revision) {
      this.snapshot = result
      this.publish()
    }
  }
}
