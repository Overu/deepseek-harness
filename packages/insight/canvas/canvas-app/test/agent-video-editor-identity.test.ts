import { webcrypto } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { videoEditorProjectId } from '../src/collaboration/videoEditor/identity'
import type { VideoEditorSession } from '../src/collaboration/videoEditor/session'

afterEach(() => vi.unstubAllGlobals())

it('gives each editor a bounded project ID scoped to its account, environment and canvas', async () => {
  vi.stubGlobal('crypto', { subtle: webcrypto.subtle, randomUUID: () => 'same-instance' })
  const session: VideoEditorSession = {
    canvasId: '1', nodeId: 'editor', actorUserId: '2', environment: 'test', isOwner: true, initialMedia: [],
    assertActive: vi.fn(), recordActivity: vi.fn(), subscribe: () => () => {},
    getProject: vi.fn(), saveProject: vi.fn(), upload: vi.fn(), attachExport: vi.fn(),
  }
  const first = await videoEditorProjectId(session)
  expect(first).toMatch(/^dsh_ve_[a-f0-9]{64}$/)
  const others = await Promise.all([
    videoEditorProjectId({ ...session, actorUserId: '3' }),
    videoEditorProjectId({ ...session, environment: 'production' }),
    videoEditorProjectId({ ...session, canvasId: '2' }),
    videoEditorProjectId({ ...session, nodeId: 'other' }),
  ])
  expect(new Set([first, ...others]).size).toBe(5)
  vi.stubGlobal('crypto', { subtle: webcrypto.subtle, randomUUID: () => 'next-instance' })
  expect(await videoEditorProjectId(session)).not.toBe(first)
})
