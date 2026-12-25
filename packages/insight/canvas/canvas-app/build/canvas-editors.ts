import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { normalizePath, type Plugin } from 'vite'

const resolvePackage = createRequire(import.meta.url).resolve
const videoSource = dirname(resolvePackage('@insight/video-editor'))
const videoEditorEntry = normalizePath(join(videoSource, 'host/OpenCutEditor.tsx'))
const addCommand = normalizePath(join(videoSource, '../vendor/opencut/commands/media/add-media-asset.ts'))
const removeCommand = normalizePath(join(videoSource, '../vendor/opencut/commands/media/remove-media-asset.ts'))
const videoProjectManager = normalizePath(join(videoSource, '../vendor/opencut/core/managers/project-manager.ts'))
const videoProjectPersistence = normalizePath(join(videoSource, 'host/host-project-persist.ts'))
const editorProject = 'const projectId = buildStableProjectId(canvasId, nodeId);'
const editorExport = 'export function VideoEditorModal(props: OpenVideoEditorOptions) {'
const editorBoot = `    const bootFromHost = async () => {
      const editor = EditorCore.getInstance();`
const editorFallback = `      } catch (error) {
        console.warn('[video-editor] getProject failed, overwrite with empty local project', error);
        await prepareLocalProjectFromHost({ projectId, document: null });
        if (!cancelled) {
          toast.error('加载云端工程失败，已打开空工程');
        }
      }`
const editorCleanup = `    return () => {
      cancelled = true;
      void (async () => {
        try {
          await flushAndStopHostAutosave();
          await waitHostPersistSettled();
        } catch (error) {
          console.warn('[video-editor] host flush on unmount failed', error);
        } finally {
          EditorCore.getInstance().project.closeProject();
        }
      })();
    };`

/** Prevent the baseline editor from replacing an unreadable project with an empty project. */
export function guardVideoEditorEntry(code: string): string {
  if (code.split(editorProject).length !== 2 || code.split(editorFallback).length !== 2 ||
      code.split(editorExport).length !== 2 || code.split(editorBoot).length !== 2 ||
      code.split(editorCleanup).length !== 2)
    throw new Error('Unexpected video-editor project initialization')
  return "import { storageService as canvasStorageService } from '@ve/services/storage/service';\n" + code.replace(editorProject,
    "const projectId = bridge.localProjectId; if (!projectId) throw new Error('Missing local project identity');")
    .replace(editorExport, `let canvasVideoTeardown = Promise.resolve();

export function VideoEditorModal(props: OpenVideoEditorOptions) {`)
    .replace(editorBoot, `    const bootFromHost = async () => {
      await canvasVideoTeardown;
      if (cancelled) return;
      const editor = EditorCore.getInstance();`)
    .replace(editorFallback, `      } catch (error) {
        if (!cancelled) bridge.reportBootFailure(error);
        return;
      }`)
    .replace(editorCleanup, `    return () => {
      cancelled = true;
      const closingProject = EditorCore.getInstance().project.getActiveOrNull();
      canvasVideoTeardown = canvasVideoTeardown.then(async () => {
        try {
          await flushAndStopHostAutosave();
          await waitHostPersistSettled();
        } catch (error) {
          console.warn('[video-editor] host flush on unmount failed', error);
        } finally {
          const project = EditorCore.getInstance().project;
          if (closingProject && project.getActiveOrNull() === closingProject) project.closeProject();
          if (bridge.canDiscardLocalProject()) {
            await canvasStorageService.deleteProjectMedia({ projectId });
            await canvasStorageService.deleteProject({ id: projectId });
          }
        }
      }).catch(error => console.warn('[video-editor] teardown failed', error));
    };`)
}

/** Do not let a completed save from a closed editor reactivate its former project. */
export function guardVideoProjectManager(code: string): string {
  const start = `async saveCurrentProject(): Promise<void> {
		if (!this.active) return;`
  const commit = `await storageService.saveProject({ project: updatedProject });
			this.active = updatedProject;`
  if (code.split(start).length !== 2 || code.split(commit).length !== 2)
    throw new Error('Unexpected video-editor project save')
  return code.replace(start, `async saveCurrentProject(): Promise<void> {
		if (!this.active) return;
		const originalProject = this.active;`).replace(commit, `await storageService.saveProject({ project: updatedProject });
			if (this.active !== originalProject) return;
			this.active = updatedProject;`)
}

/** Only an absent project may initialize an empty timeline. */
export function guardVideoProjectPersistence(code: string): string {
  const fallback = "console.warn('[video-editor] host document parse failed, overwrite with empty local project');"
  if (code.split(fallback).length !== 2) throw new Error('Unexpected video-editor project restore')
  return code.replace(fallback, "throw new Error('剪辑工程无法还原，请在基线画布核对');")
}

/** Missing assets only count as removals after an explicit editor command. */
export function trackVideoMediaRemoval(code: string, command: 'add' | 'remove'): string {
  const remove = command === 'remove' ? 'if (this.removedAsset.url) {' : 'editor.media.setAssets({ assets: this.savedAssets });'
  const restore = command === 'remove' ? 'if (this.savedAssets && this.removedAsset) {' : 'this.savedAssets = [...editor.media.getAssets()];'
  if (code.split(remove).length !== 2 || code.split(restore).length !== 2)
    throw new Error('Unexpected video-editor removal command')
  return "import { recordMediaRemoval } from '@canvas-media-removal';\n" + code
    .replace(remove, 'recordMediaRemoval(this.projectId, this.assetId, true);\n' + remove)
    .replace(restore, restore + '\nrecordMediaRemoval(this.projectId, this.assetId, false);')
}

export const videoEditorAliases = [
  { find: '@canvas-media-removal', replacement: fileURLToPath(new URL('../src/collaboration/videoEditor/mediaRemoval.ts', import.meta.url)) },
  { find: '@ve', replacement: join(videoSource, '../vendor/opencut') },
  { find: '@insight-ve-host', replacement: join(videoSource, 'host') },
  ...['next/image', 'next/link', 'next/navigation', 'next-themes'].map(find => ({
    find, replacement: join(videoSource, 'shims', find.replace('/', '-') + (find === 'next/navigation' ? '.ts' : '.tsx')),
  })),
]

/** Isolate the editor package's local project and media storage by desktop identity. */
export function videoEditorIdentity(): Plugin {
  return {
    name: 'canvas-video-editor-identity',
    enforce: 'pre',
    transform(code, id) {
      const path = normalizePath(id.split('?')[0])
      if (path === removeCommand || path === addCommand)
        return { code: trackVideoMediaRemoval(code, path === removeCommand ? 'remove' : 'add'), map: null }
      if (path === videoEditorEntry) return { code: guardVideoEditorEntry(code), map: null }
      if (path === videoProjectManager) return { code: guardVideoProjectManager(code), map: null }
      if (path === videoProjectPersistence) return { code: guardVideoProjectPersistence(code), map: null }
    },
  }
}

/** The baseline studio expects a directory containing all three Draco files, including the JS fallback. */
export function directorAssets(): Plugin {
  const dir = dirname(resolvePackage('@insight/director-desk/styles.css'))
  const entry = normalizePath(join(dir, 'index.mjs'))
  const files = ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js'].map(file => ({
    fileName: 'draco/' + file, source: readFileSync(join(dir, 'draco', file)),
  }))
  let wasm: string | undefined
  return {
    name: 'canvas-director-assets',
    enforce: 'pre',
    buildStart() {
      if (this.meta.watchMode) return
      for (const file of files) {
        const ref = this.emitFile({ type: 'asset', ...file })
        if (file.fileName.endsWith('.wasm')) wasm = ref
      }
    },
    transform(code, id) {
      if (normalizePath(id.split('?')[0]) !== entry) return
      const original = '"/draco/"'
      if (code.split(original).length !== 2) this.error('Unexpected director-desk decoder directory')
      const path = wasm ? "new URL('.', import.meta.ROLLUP_FILE_URL_" + wasm + ').href' : '(import.meta.env.BASE_URL + "draco/")'
      return { code: code.replace(original, path), map: null }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.find(item => req.url?.split('?')[0] === server.config.base + item.fileName)
        if (!file || req.method !== 'GET') return next()
        res.setHeader('Content-Type', file.fileName.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
        res.end(file.source)
      })
    },
  }
}
