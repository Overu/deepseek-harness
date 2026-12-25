// @vitest-environment jsdom
import { act, createElement, useEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DirectorDeskControl } from '../src/collaboration/directorDesk/DirectorDeskControl'
import { createDirectorDeskHost } from '../src/collaboration/directorDesk/host'
import { prepareDirectorDeskMedia } from '../src/collaboration/directorDesk/media'
import { planDirectorExport, planDirectorProject } from '../src/collaboration/directorDesk/operations'
import type { DirectorDeskExport, DirectorDeskModule, DirectorDeskProject, DirectorDeskSession } from '../src/collaboration/directorDesk/types'
import type { ModelCatalog } from '../src/collaboration/nativeMedia'
import type { CanvasSnapshot } from '../src/collaboration/protocol'

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => createElement('div', { role: 'dialog' }, children),
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
}))
const initial: DirectorDeskProject = { document: { content: { nodes: [] } }, curves: null }
let saved: DirectorDeskProject | undefined
let doExport: (result: DirectorDeskExport) => Promise<void>
const module: DirectorDeskModule = {
  makeEmptyDraft: () => ({ content: { nodes: [] } }),
  DirectorDesk(props) {
    doExport = props.onExport
    useEffect(() => {
      props.onReady({
        session: {
          ready: true,
          save: async () => {
            await props.host.saveDocumentState(props.documentId, { content: { nodes: [] } }, null)
            return undefined
          },
        },
      })
    }, [props])
    return createElement('div', null, props.topbar.title, props.topbar.actions)
  },
}
let session: DirectorDeskSession, root: ReturnType<typeof createRoot>, container: HTMLDivElement
const button = (label: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.includes(label))!
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  saved = undefined
  session = { recordActivity: vi.fn(), canvasId: '1', nodeId: 'desk', initialProject: initial, assertActive: vi.fn(),
    saveProject: vi.fn(async (project) => { saved = project }), export: vi.fn() }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })

it('loads a locked session and saves the editor project before closing', async () => {
  await act(async () => root.render(createElement(DirectorDeskControl, { open: async () => session, load: async () => module })))
  await act(async () => button('打开导演台').click())
  expect(container.querySelector('[role=dialog]')).not.toBeNull()
  await act(async () => button('保存并退出').click())
  expect(session.saveProject).toHaveBeenCalledOnce()
  expect(saved?.document.pippitAssetId).toBe(JSON.stringify(['1', 'desk']))
  expect(container.querySelector('[role=dialog]')).toBeNull()
})

it('keeps the editor open and reports lost editing rights on save', async () => {
  await act(async () => root.render(createElement(DirectorDeskControl, { open: async () => session, load: async () => module })))
  await act(async () => button('打开导演台').click())
  vi.mocked(session.assertActive).mockImplementation(() => { throw new Error('锁已失效') })
  await act(async () => button('保存并退出').click())
  expect(container.textContent).toContain('锁已失效')
  expect(container.querySelector('[role=dialog]')).not.toBeNull()
  expect(session.saveProject).not.toHaveBeenCalled()
})

it('hands the validated export and current project to the lease-aware session before closing', async () => {
  await act(async () => root.render(createElement(DirectorDeskControl, { open: async () => session, load: async () => module })))
  await act(async () => button('打开导演台').click())
  const header = new Uint8Array(24)
  header.set([137, 80, 78, 71, 13, 10, 26, 10])
  header.set([73, 72, 68, 82], 12)
  const view = new DataView(header.buffer)
  view.setUint32(16, 20)
  view.setUint32(20, 10)
  const blob = new Blob([header], { type: 'image/png' })
  vi.spyOn(blob, 'slice').mockReturnValue({ arrayBuffer: async () => header.buffer } as Blob)
  await act(async () => doExport({ blob, mimeType: 'image/png', filename: 'scene.png' }))
  expect(session.export).toHaveBeenCalledOnce()
  expect(session.export).toHaveBeenCalledWith(expect.objectContaining({ kind: 'image', file: expect.any(File) }),
    expect.objectContaining({ document: expect.objectContaining({ pippitAssetId: JSON.stringify(['1', 'desk']) }) }))
  expect(session.saveProject).not.toHaveBeenCalled()
  expect(container.querySelector('[role=dialog]')).toBeNull()
})

it('does not mutate the original project and preserves it when persistence fails', async () => {
  const fail = vi.fn(async () => { throw new Error('锁已失效') })
  const { host, getProject } = createDirectorDeskHost(module, initial, fail)
  const document = await host.loadDocument('1')
  document.changed = true
  await expect(host.saveDocumentState('1', document, null)).rejects.toThrow('锁已失效')
  expect(getProject()).toEqual(initial)
  expect(initial.document).not.toHaveProperty('pippitAssetId')
})

it('creates and saves a native director document using the installed baseline editor', async () => {
  const actual = await import('@insight/director-desk')
  const persist = vi.fn(async () => {})
  const bridge = createDirectorDeskHost(actual, undefined, persist)
  const document = await bridge.host.loadDocument('canvas-node')
  expect(document.pippitAssetId).toBe('canvas-node')
  expect(document.content.nodes).toEqual(expect.arrayContaining([expect.objectContaining({
    id: 'character_1', type: 'character', metadata: expect.objectContaining({ rig: 'mixamorig' }),
  })]))
  await bridge.host.saveDocumentState!('canvas-node', document, null)
  expect(persist).toHaveBeenCalledWith({ document, curves: null })
})

function snapshot(): CanvasSnapshot {
  return { canvasId: '1', actorUserId: '2', ownerUserId: '2', isOwner: true, name: '', collaborationMode: 'COLLAB',
    collaborationVersion: '8', writeProtocol: 'COLLAB', permissions: { canRead: true, canEdit: true, canExecute: true },
    graph: { nodes: [{ id: 'desk', type: 'directorDeskTool', position: { x: 0, y: 0 }, data: { title: '导演台', params: {
      directorProject: { document: { content: { nodes: [] }, removed: true }, curves: null }, kept: 1,
    } } }], edges: [] }, nodeRevisions: { desk: '3' }, edgeRevisions: {} }
}
it('uses node revision and removes stale project fields without replacing other params', () => {
  expect(planDirectorProject(snapshot(), 'desk', initial)).toEqual([{ type: 'patchNode', nodeId: 'desk', nodeRevision: '3',
    patch: { data: { params: { directorProject: initial } } }, removePaths: ['/data/params/directorProject/document/removed'] }])
})
it('creates the result node, edge and source update together with a registered receipt', () => {
  const output = { id: 'new', url: 'https://assets.example/director.png', kind: 'image' as const, mimeType: 'image/png',
    exportedAt: '2026-12-24T00:00:00Z', localExportReceipt: 'receipt', width: 400, height: 300 }
  const operations = planDirectorExport(snapshot(), 'desk', output, initial, { modelsMap: {}, modelNodePermission: null } as ModelCatalog)
  expect(operations).toHaveLength(3)
  expect(operations[0]).toMatchObject({ type: 'createNode', nodeId: 'new', nodeType: 'image', data: { value: output.url, type: 'tool' } })
  expect(operations[0]).not.toHaveProperty('data.directorDeskSourceId')
  expect(operations[0]).not.toHaveProperty('data.taskInfo')
  expect(operations[0]).not.toHaveProperty('data.product')
  expect(operations[1]).toMatchObject({ type: 'createEdge', sourceNodeId: 'desk', targetNodeId: 'new', sourceHandle: 'image_source', targetHandle: 'image_target', extra: { className: 'image_source' } })
  expect(operations[2]).toMatchObject({ type: 'patchNode', nodeId: 'desk', nodeRevision: '3', localExportReceipt: 'receipt', patch: { data: { value: output.url } } })
  expect(() => planDirectorExport(snapshot(), 'desk', { ...output, localExportReceipt: '' }, initial, { modelsMap: {}, modelNodePermission: null } as ModelCatalog)).toThrow()
})

it('does not duplicate a confirmed export and rejects a conflicting result', () => {
  const state = snapshot()
  state.graph.nodes.push({ id: 'new', type: 'image', position: { x: 0, y: 0 }, data: { value: 'https://assets.example/director.png' } })
  state.graph.edges.push({ id: 'director-export-desk-new', source: 'desk', target: 'new', sourceHandle: 'image_source', targetHandle: 'image_target' })
  const output = { id: 'new', url: 'https://assets.example/director.png', kind: 'image' as const, mimeType: 'image/png',
    exportedAt: '2026-12-24T00:00:00Z', localExportReceipt: 'receipt', width: 400, height: 300 }
  const catalog = { modelsMap: {}, modelNodePermission: null } as ModelCatalog
  expect(planDirectorExport(state, 'desk', output, initial, catalog)).toEqual([])
  state.graph.nodes[1].data.value = 'https://assets.example/changed.png'
  expect(() => planDirectorExport(state, 'desk', output, initial, catalog)).toThrow('原导出产物或连线已变化')
})

it('rejects an invalid export without handing it to upload', async () => {
  await expect(prepareDirectorDeskMedia(new Blob([], { type: 'image/png' }), 'image/png')).rejects.toThrow('导出文件为空')
  await expect(prepareDirectorDeskMedia(new Blob(['not png'], { type: 'image/jpeg' }), 'image/png')).rejects.toThrow('媒体类型不一致')
})
