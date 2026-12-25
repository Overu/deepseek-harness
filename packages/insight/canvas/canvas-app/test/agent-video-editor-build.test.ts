import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { trackVideoMediaRemoval, guardVideoEditorEntry, guardVideoProjectManager, guardVideoProjectPersistence } from '../build/canvas-editors'

it('fences baseline editor bootstrap and cleanup without replacing unknown source versions', () => {
  const source = dirname(createRequire(import.meta.url).resolve('@insight/video-editor'))
  const original = readFileSync(join(source, 'host/OpenCutEditor.tsx'), 'utf8')
  const guarded = guardVideoEditorEntry(original)
  expect(guarded).toContain('const projectId = bridge.localProjectId;')
  expect(guarded).toContain('bridge.reportBootFailure(error)')
  expect(guarded).not.toContain('overwrite with empty local project')
  expect(guarded).not.toContain('await prepareLocalProjectFromHost({ projectId, document: null })')
  expect(guarded).toContain('project.getActiveOrNull() === closingProject')
  expect(guarded).toContain('await canvasVideoTeardown;')
  expect(guarded).toContain('canvasVideoTeardown = canvasVideoTeardown.then(async () => {')
  expect(guarded).toContain('bridge.canDiscardLocalProject()')
  expect(guarded).toContain('canvasStorageService.deleteProjectMedia({ projectId })')
  expect(() => guardVideoEditorEntry(original.replace('const projectId = buildStableProjectId(canvasId, nodeId);', 'const projectId = other;')))
    .toThrow('Unexpected video-editor project initialization')
})

it('refuses to replace an existing project when restoration returns no project', () => {
  const source = dirname(createRequire(import.meta.url).resolve('@insight/video-editor'))
  const original = readFileSync(join(source, 'host/host-project-persist.ts'), 'utf8')
  const guarded = guardVideoProjectPersistence(original)
  expect(guarded).toContain("throw new Error('剪辑工程无法还原，请在基线画布核对')")
  expect(guarded).not.toContain('host document parse failed, overwrite with empty local project')
  expect(() => guardVideoProjectPersistence(original.replace('host document parse failed, overwrite with empty local project', 'other')))
    .toThrow('Unexpected video-editor project restore')
})

it('prevents a late local save from reactivating a previous project', () => {
  const source = dirname(createRequire(import.meta.url).resolve('@insight/video-editor'))
  const original = readFileSync(join(source, '../vendor/opencut/core/managers/project-manager.ts'), 'utf8')
  const guarded = guardVideoProjectManager(original)
  expect(guarded).toContain('const originalProject = this.active;')
  expect(guarded).toContain('if (this.active !== originalProject) return;')
  expect(() => guardVideoProjectManager(original.replace('async saveCurrentProject(): Promise<void>', 'async other(): Promise<void>')))
    .toThrow('Unexpected video-editor project save')
})

it.each(['remove', 'add'] as const)('tracks the installed %s command and its undo', (command) => {
  const source = dirname(createRequire(import.meta.url).resolve('@insight/video-editor'))
  const code = readFileSync(join(source, `../vendor/opencut/commands/media/${command}-media-asset.ts`), 'utf8')
  const guarded = trackVideoMediaRemoval(code, command)
  expect(guarded).toContain('recordMediaRemoval(this.projectId, this.assetId, true)')
  expect(guarded).toContain('recordMediaRemoval(this.projectId, this.assetId, false)')
  expect(() => trackVideoMediaRemoval('', command)).toThrow('Unexpected video-editor removal command')
})
