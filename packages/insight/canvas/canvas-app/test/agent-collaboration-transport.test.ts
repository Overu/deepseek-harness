import { expect, it, vi } from 'vitest'
import { CanvasTransport, createCanvasApi, type SocketLike } from '../src/collaboration/transport'

it('disconnects on a socket error without waiting for close and ignores late events from that socket', async () => {
  const socket: SocketLike = { readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null, send: vi.fn(), close: vi.fn() }
  const disconnect = vi.fn()
  const event = vi.fn()
  const channel = new CanvasTransport('1', 'local', event, disconnect, () => socket)
  const ready = new MessageEvent('message', { data: JSON.stringify({ type: 'room.ready', canvasId: '1', payload: { latestCommittedVersion: '2' } }) })
  const opening = channel.connect('first', null)
  socket.onmessage!(ready)
  await opening
  const staleClose = socket.onclose!
  const staleMessage = socket.onmessage!
  const pending = channel.rpc('heartbeat', {}, 'probe')
  socket.onerror!(new Event('error'))
  await expect(pending).rejects.toMatchObject({ code: 'REQUEST_RESULT_UNKNOWN' })
  expect(channel.isReady()).toBe(false)
  const reopening = channel.connect('second', null)
  socket.onmessage!(ready)
  await reopening
  staleClose(new Event('close') as CloseEvent)
  staleMessage(ready)
  expect(disconnect).toHaveBeenCalledTimes(1)
  expect(event).toHaveBeenCalledTimes(2)
  expect(channel.isReady()).toBe(true)
  channel.close()
})

it('binds project reads and saves to the current actor, node, canvas and lease', async () => {
  const api = createCanvasApi('9')
  const collaboration = { sessionId: 's', sessionEpoch: '1', connectionId: 'c', lockEpoch: '3', token: 'held' }
  const project = { canvasId: 9, nodeId: 'edit', document: {}, mediaRefs: [] }
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ userId: '42', environment: 'test' }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: null }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: project }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: { ...project, nodeId: 'other' } }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: null }))
  vi.stubGlobal('fetch', fetcher)
  try {
    await api.ensureIdentity()
    await expect(api.editorProject!('edit')).resolves.toBeNull()
    const input = { document: {}, mediaRefs: [], collaboration }
    await expect(api.editorProject!('edit', input)).resolves.toEqual({ ...project, canvasId: '9' })
    expect(fetcher.mock.calls[1][0]).toMatch(/editor-project\/get\?canvasId=9&nodeId=edit$/)
    for (const [, init] of fetcher.mock.calls.slice(1)) expect(init.headers['x-canvas-actor']).toBe('42')
    expect(fetcher.mock.calls[2][1].method).toBe('PUT')
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ ...input, nodeId: 'edit', canvasId: '9' })
    await expect(api.editorProject!('edit')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
    await expect(api.editorProject!('edit', input)).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  } finally { vi.unstubAllGlobals() }
})

it('accepts absent virtual collections but rejects ambiguous collaborative snapshots', async () => {
  const api = createCanvasApi('9')
  const node = { id: 'a', type: 'text', position: { x: 0, y: 0 }, data: {} }
  const snapshot = { canvasId: '9', actorUserId: '42', ownerUserId: '42', isOwner: true, name: '', collaborationMode: 'COLLAB',
    writeProtocol: 'COLLAB', collaborationVersion: '8', nodeRevisions: { a: '2' }, edgeRevisions: {},
    permissions: { canRead: true, canEdit: true, canExecute: true } }
  const graph = { nodes: [node], edges: [], virtualNodes: null, virtualEdges: null }
  const fetcher = vi.fn()
  for (const data of [graph, { ...graph, virtualNodes: [node] },
    { ...graph, virtualEdges: [{ id: 'e', source: 'missing', target: 'a' }] }]) {
    fetcher.mockResolvedValueOnce(Response.json({ userId: '42', environment: 'test' }))
      .mockResolvedValueOnce(Response.json({ code: 'OK', data: { ...snapshot, graph: data } }))
  }
  vi.stubGlobal('fetch', fetcher)
  try {
    const initial = await api.read()
    expect(initial.graph).toEqual({ nodes: [node], edges: [] })
    await expect(api.read()).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
    await expect(api.read()).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  } finally { vi.unstubAllGlobals() }
})

it('binds owner actions to the desktop identity and keeps graph data out of renames', async () => {
  const api = createCanvasApi('9007199254740993')
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ userId: '42', environment: 'test' }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: { id: '9007199254740993' } }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: { code: 'snapshot' } }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: {} }))
  vi.stubGlobal('fetch', fetcher)
  try {
    await api.ensureIdentity()
    await api.rename!('新名称')
    await expect(api.share!('新名称', '{}', '')).resolves.toBe('snapshot')
    await expect(api.share!('新名称', '{}', '')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
    const [, rename, share] = fetcher.mock.calls
    expect(rename[0]).toMatch(/canvas\/saveOrUpdate$/)
    expect(JSON.parse(rename[1].body)).toEqual({ id: '9007199254740993', name: '新名称', version: 'comfyui' })
    expect(share[0]).toMatch(/canvas\/share$/)
    for (const [, request] of [rename, share]) {
      expect(request.headers).toMatchObject({ 'x-canvas-actor': '42', 'x-canvas-environment': 'test' })
    }
  } finally { vi.unstubAllGlobals() }
})

it('returns to personal mode using the current session and rejects malformed responses', async () => {
  const api = createCanvasApi('9')
  const identity = { sessionId: 'session', sessionEpoch: '2', connectionId: 'connection' }
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ userId: '42', environment: 'test' }))
    .mockResolvedValueOnce(Response.json({ code: 'OK', data: { closed: true, collaborationActive: false, writeProtocol: 'LEGACY' } }))
    .mockResolvedValueOnce(Response.json({ code: 'OK', data: { closed: false, collaborationActive: true, writeProtocol: 'COLLAB' } }))
    .mockResolvedValueOnce(Response.json({ code: 'OK', data: { closed: true, collaborationActive: false, writeProtocol: 'UNKNOWN' } }))
  vi.stubGlobal('fetch', fetcher)
  try {
    await api.ensureIdentity()
    await expect(api.returnToPersonal(identity, '8', 'request')).resolves.toEqual({
      closed: true, collaborationActive: false, writeProtocol: 'LEGACY',
    })
    const [url, request] = fetcher.mock.calls[1]
    expect(url).toBe('/desktop-canvas/api/legacy/game-ai-editor-center/api/v2/canvases/9/sessions/return-to-personal')
    expect(request.method).toBe('POST')
    expect(request.headers).toMatchObject({ 'x-canvas-actor': '42', 'x-canvas-environment': 'test' })
    expect(JSON.parse(request.body)).toEqual({ ...identity, expectedCanvasVersion: '8', requestId: 'request' })
    await expect(api.returnToPersonal(identity, '8', 'second')).resolves.toEqual({
      closed: false, collaborationActive: true, writeProtocol: 'COLLAB',
    })
    await expect(api.returnToPersonal(identity, '8', 'third')).rejects.toMatchObject({ code: 'INVALID_PROTOCOL' })
  } finally { vi.unstubAllGlobals() }
})


it('reads the authoritative project after a successful save returns only a receipt', async () => {
  const api = createCanvasApi('9')
  const project = { canvasId: 9, nodeId: 'edit', document: { name: 'saved' }, mediaRefs: [] }
  const collaboration = { sessionId: 's', sessionEpoch: '1', connectionId: 'c', lockEpoch: '3', token: 'held' }
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ userId: '42', environment: 'test' }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: { canvasId: 9, nodeId: 'edit' } }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: project }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: { canvasId: 9, nodeId: 'edit' } }))
    .mockResolvedValueOnce(Response.json({ code: 'SUCCESS', data: project }))
  vi.stubGlobal('fetch', fetcher)
  try {
    await api.ensureIdentity()
    await expect(api.editorProject!('edit', { document: project.document, mediaRefs: [], collaboration })).resolves.toMatchObject({ ...project, canvasId: '9' })
    expect(fetcher.mock.calls.slice(1).map(([, init]) => init.method)).toEqual(['PUT', 'GET'])
    await expect(api.editorProject!('edit', { document: { name: 'new edit' }, mediaRefs: [], collaboration }))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  } finally { vi.unstubAllGlobals() }
})
